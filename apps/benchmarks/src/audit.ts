import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"
import { DatabaseSync } from "node:sqlite"

import { Cause, Data, Effect, Option, Schema } from "effect"

type PlatformName = "node" | "bun"
type Scenario =
  | "list"
  | "list-hit"
  | "list-nocache"
  | "list-nofilter-nocache"
  | "list-scan"
  | "list-selective-fullscan"
  | "repo-list"
  | "repo-list-scan"
  | "create"
  | "ping"
  | "startup"

type LoadResult = {
  readonly throughput: number
  readonly p50: number
  readonly p95: number
  readonly p99: number
  readonly durationMs: number
}

type Memory = {
  readonly rss: number
  readonly heapTotal: number
  readonly heapUsed: number
  readonly external: number
  readonly arrayBuffers: number
}

type AuditCase = {
  readonly name: string
  readonly platform: PlatformName
  readonly scenario: Scenario
  readonly rows: number
  readonly concurrency: number
  readonly requests: number
  readonly profile: boolean
}

type CaseResult = AuditCase & {
  readonly startupMs: number
  readonly load: LoadResult | null
  readonly memory: Memory | null
  readonly profilePath: string | null
  readonly profileBytes: number | null
  readonly titleIndex: boolean
}

type ServerOptions = {
  readonly port: string
  readonly dbPath: string
  readonly uploads: string
  readonly profile: boolean
  readonly profileName: string
}

type RequestMaker = (index: number) => Effect.Effect<Response, AuditError>

class AuditError extends Data.TaggedError("AuditError")<{
  readonly message: string
}> {}

class ProbeError extends Data.TaggedError("ProbeError")<{
  readonly message: string
  readonly transient: boolean
}> {}

const packageRoot = process.cwd()
const root = join(packageRoot, "../..")
const outDir = process.env.AUDIT_OUT ?? join(root, ".egm", "perf-audit-2026-11-15")
const mode = process.env.AUDIT_MODE ?? "all"
const only = (process.env.AUDIT_ONLY ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter((value) => value.length > 0)
const platforms = (process.env.AUDIT_PLATFORMS ?? "node,bun")
  .split(",")
  .map((value) => value.trim())
  .filter((value): value is PlatformName => value === "node" || value === "bun")
const BODY = "x".repeat(180)

// Benchmark-only control: adds `posts_title_idx` after seeding so the selective
// `title = <missing>` filter can be measured once as a full scan (index absent)
// and once as an index seek. It is never part of the production collection
// definition; leave it unset for the platform comparison runs.
const titleIndexEnabled = process.env.AUDIT_INDEX_TITLE === "1"
const cacheEnabled = process.env.BENCH_CACHE !== "off"
const syncEnv = process.env.BENCH_SYNCHRONOUS
const synchronous = syncEnv === "FULL" || syncEnv === "NORMAL" || syncEnv === "OFF" ? syncEnv : "default"

const MemorySchema = Schema.Struct({
  rss: Schema.Finite,
  heapTotal: Schema.Finite,
  heapUsed: Schema.Finite,
  external: Schema.Finite,
  arrayBuffers: Schema.Finite
})

const ListFilterSchema = Schema.Struct({
  op: Schema.Literals(["neq", "eq"]),
  field: Schema.String,
  value: Schema.String
})

const CreatePostSchema = Schema.Struct({ title: Schema.String, body: Schema.String })

const encodeListFilter = Schema.encodeSync(Schema.fromJsonString(ListFilterSchema))
const encodeCreatePost = Schema.encodeSync(Schema.fromJsonString(CreatePostSchema))
const encodeAuditOutput = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown, { space: 2 }))

const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : "unknown error")

const isTransientProbeError = (error: unknown) =>
  error instanceof TypeError ||
  (typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "TimeoutError" || error.name === "AbortError"))

const toProbeError = (cause: unknown) =>
  new ProbeError({ message: errorMessage(cause), transient: isTransientProbeError(cause) })

const fetchProbe = (url: string, timeoutMs: number) =>
  Effect.tryPromise({
    try: () => fetch(url, { signal: AbortSignal.timeout(timeoutMs) }),
    catch: toProbeError
  })

const fetchRequest = (url: string, init?: RequestInit) =>
  Effect.tryPromise({
    try: () => fetch(url, init),
    catch: (cause) =>
      new AuditError({ message: `Audit request failed: ${errorMessage(cause)}` })
  })

const readArrayBuffer = (response: Response) =>
  Effect.tryPromise({
    try: () => response.arrayBuffer(),
    catch: (cause) =>
      new AuditError({ message: `Could not read response body: ${errorMessage(cause)}` })
  })

const readJson = (response: Response) =>
  Effect.tryPromise({
    try: () => response.json(),
    catch: (cause) =>
      new AuditError({ message: `Could not read response JSON: ${errorMessage(cause)}` })
  })

const freePort = () =>
  Effect.callback<number, AuditError>((resume) => {
    const server = createServer()
    server.once("error", (cause) => {
      resume(Effect.fail(new AuditError({ message: `Could not allocate a port: ${errorMessage(cause)}` })))
    })
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") {
        server.close()
        resume(Effect.fail(new AuditError({ message: "Could not allocate a port" })))
        return
      }
      server.close(() => resume(Effect.succeed(address.port)))
    })
  })

const percentile = (sorted: ReadonlyArray<number>, p: number) => {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[index] ?? 0
}

const runLoad = (total: number, concurrency: number, makeRequest: RequestMaker) =>
  Effect.gen(function* () {
    const latencies: Array<number> = []
    let next = 0
    const started = performance.now()
    const worker = Effect.gen(function* () {
      while (true) {
        const index = next
        next += 1
        if (index >= total) return
        const startedAt = performance.now()
        const response = yield* makeRequest(index)
        yield* readArrayBuffer(response)
        latencies.push(performance.now() - startedAt)
        if (!response.ok) {
          return yield* new AuditError({ message: `Audit request ${index} failed with ${response.status}` })
        }
      }
    })

    yield* Effect.forEach(Array.from({ length: concurrency }), () => worker, { concurrency })
    const durationMs = performance.now() - started
    const sorted = [...latencies].sort((a, b) => a - b)
    return {
      throughput: total / (durationMs / 1000),
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      p99: percentile(sorted, 0.99),
      durationMs
    }
  })

const startServer = (platform: PlatformName, options: ServerOptions) => {
  const profileArgs = options.profile
    ? ["--cpu-prof", `--cpu-prof-dir=${outDir}`, `--cpu-prof-name=${options.profileName}`]
    : []
  const args =
    platform === "node"
      ? [...profileArgs, "src/server-node.ts"]
      : [...profileArgs, "run", "src/server-bun.ts"]
  const child = spawn(platform === "node" ? process.execPath : "bun", args, {
    cwd: packageRoot,
    env: {
      ...process.env,
      BENCH_PLATFORM: platform,
      BENCH_PORT: options.port,
      BENCH_DB: options.dbPath,
      BENCH_UPLOADS: options.uploads
    },
    stdio: ["ignore", "pipe", "pipe"]
  })

  let output = ""
  const append = (value: Buffer) => {
    output = `${output}${value.toString()}`.slice(-8_000)
  }
  child.stdout?.on("data", append)
  child.stderr?.on("data", append)

  return { child, logs: () => output }
}

const launchServer = (platform: PlatformName, options: ServerOptions) =>
  Effect.try({
    try: () => startServer(platform, options),
    catch: (cause) => new AuditError({ message: `Could not start server: ${errorMessage(cause)}` })
  })

const waitForExit = (child: ChildProcess, timeoutMs: number) =>
  Effect.gen(function* () {
    if (child.exitCode !== null) return true
    const exited = yield* Effect.callback<void>((resume) => {
      if (child.exitCode !== null) {
        resume(Effect.void)
        return
      }
      const onExit = () => resume(Effect.void)
      child.once("exit", onExit)
      return Effect.sync(() => child.off("exit", onExit))
    }).pipe(Effect.timeoutOption(`${timeoutMs} millis`))
    return Option.isSome(exited)
  })

const probeReadyOnce = (baseUrl: string) =>
  fetchProbe(`${baseUrl}/__bench/ping`, 500).pipe(
    Effect.flatMap((response) => {
      if (!response.ok) return Effect.succeed(false)
      return readArrayBuffer(response).pipe(Effect.as(true))
    }),
    Effect.catchTag("ProbeError", (error) =>
      error.transient ? Effect.succeed(false) : Effect.fail(error)
    )
  )

const waitForReady = (baseUrl: string, child: ChildProcess, logs: () => string) =>
  Effect.gen(function* () {
    const deadline = performance.now() + 30_000
    while (performance.now() < deadline) {
      if (child.exitCode !== null) {
        return yield* new AuditError({ message: `Server exited before readiness:\n${logs()}` })
      }
      const ready = yield* probeReadyOnce(baseUrl)
      if (ready) return
      yield* Effect.sleep("5 millis")
    }
    return yield* new AuditError({ message: `Timed out waiting for ${baseUrl}:\n${logs()}` })
  })

const stopServer = (baseUrl: string, child: ChildProcess) =>
  Effect.gen(function* () {
    if (child.exitCode !== null) return
    yield* fetchProbe(`${baseUrl}/__bench/exit`, 1_000).pipe(
      Effect.catchTag("ProbeError", (error) =>
        error.transient ? Effect.void : Effect.fail(error)
      )
    )
    const exited = yield* waitForExit(child, 5_000)
    if (!exited && child.exitCode === null) {
      child.kill("SIGKILL")
      yield* waitForExit(child, 2_000)
    }
  })

const ensureStopped = (baseUrl: string, child: ChildProcess) =>
  stopServer(baseUrl, child).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() => console.error(Cause.pretty(cause)))
    )
  )

const withDatabase = (dbPath: string, run: (database: DatabaseSync) => void) =>
  Effect.scoped(
    Effect.gen(function* () {
      const database = yield* Effect.acquireRelease(
        Effect.try({
          try: () => new DatabaseSync(dbPath),
          catch: (cause) =>
            new AuditError({ message: `Could not open database ${dbPath}: ${errorMessage(cause)}` })
        }),
        (db) => Effect.sync(() => db.close())
      )
      yield* Effect.try({
        try: () => run(database),
        catch: (cause) =>
          new AuditError({ message: `Database operation failed: ${errorMessage(cause)}` })
      })
    })
  )

const seedRows = (dbPath: string, rows: number) =>
  rows === 0
    ? Effect.void
    : withDatabase(dbPath, (db) => {
        const insert = db.prepare(
          "INSERT INTO posts (id, title, body, published, created, updated) VALUES (?, ?, ?, ?, ?, ?)"
        )
        const now = new Date().toISOString()
        db.exec("BEGIN")
        for (let i = 0; i < rows; i += 1) {
          insert.run(randomUUID(), `Post ${i}`, BODY, 0, now, now)
        }
        db.exec("COMMIT")
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
      })

/**
 * Adds a title index out-of-band, after seeding, so the selective filter can be
 * measured with and without one. The migrator diffs schemas (not the physical
 * `sqlite_master`), so this index survives the measured server's boot migration.
 */
const createTitleIndex = (dbPath: string) =>
  withDatabase(dbPath, (db) => {
    db.exec("CREATE INDEX IF NOT EXISTS posts_title_idx ON posts(title)")
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  })

const prepareDatabase = (platform: PlatformName, rows: number, dir: string) =>
  Effect.gen(function* () {
    const dbPath = join(dir, "bench.sqlite")
    const uploads = join(dir, "uploads")
    const port = yield* freePort()
    const baseUrl = `http://127.0.0.1:${port}`
    const server = yield* launchServer(platform, {
      port: String(port),
      dbPath,
      uploads,
      profile: false,
      profileName: "unused"
    })
    yield* waitForReady(baseUrl, server.child, server.logs).pipe(
      Effect.ensuring(ensureStopped(baseUrl, server.child))
    )
    yield* seedRows(dbPath, rows)
    if (titleIndexEnabled) yield* createTitleIndex(dbPath)
    return { dbPath, uploads }
  })

const listUrl = (baseUrl: string, prefix: string, index: number) => {
  const filter = encodeURIComponent(encodeListFilter({ op: "neq", field: "title", value: `${prefix}-${index}` }))
  return `${baseUrl}/api/collections/posts?limit=30&filter=${filter}`
}

// `title = <missing>` matches no row, so without an index on `title` SQLite must
// read the whole table for every request. `list-selective-fullscan` is the case
// name that says so; `list-scan` is the older name for the same probe.
const listHitUrl = (baseUrl: string) => {
  const filter = encodeURIComponent(encodeListFilter({ op: "neq", field: "title", value: "cache-hit" }))
  return `${baseUrl}/api/collections/posts?limit=30&filter=${filter}`
}

const scanUrl = (baseUrl: string, prefix: string, index: number) => {
  const filter = encodeURIComponent(encodeListFilter({ op: "eq", field: "title", value: `${prefix}-${index}` }))
  return `${baseUrl}/api/collections/posts?limit=30&filter=${filter}`
}

// A non-empty `expand` makes the cached service bypass the cache without
// adding a join, because `__none__` is not a relation field.
const listNoCacheUrl = (baseUrl: string, prefix: string, index: number) => {
  const filter = encodeURIComponent(encodeListFilter({ op: "neq", field: "title", value: `${prefix}-${index}` }))
  return `${baseUrl}/api/collections/posts?limit=30&filter=${filter}&expand=__none__`
}

const listNoFilterNoCacheUrl = (baseUrl: string) => `${baseUrl}/api/collections/posts?limit=30&expand=__none__`

const repoListUrl = (baseUrl: string, prefix: string, index: number) =>
  `${baseUrl}/__bench/repo-list?value=${encodeURIComponent(`${prefix}-${index}`)}`

const repoScanUrl = (baseUrl: string, prefix: string, index: number) =>
  `${baseUrl}/__bench/repo-list?op=eq&value=${encodeURIComponent(`${prefix}-${index}`)}`

const requestFor = (scenario: Scenario, baseUrl: string, prefix: string, index: number) => {
  switch (scenario) {
    case "list":
      return fetchRequest(listUrl(baseUrl, prefix, index))
    case "list-hit":
      return fetchRequest(listHitUrl(baseUrl))
    case "list-nocache":
      return fetchRequest(listNoCacheUrl(baseUrl, prefix, index))
    case "list-nofilter-nocache":
      return fetchRequest(listNoFilterNoCacheUrl(baseUrl))
    case "list-scan":
      return fetchRequest(scanUrl(baseUrl, prefix, index))
    case "list-selective-fullscan":
      return fetchRequest(scanUrl(baseUrl, prefix, index))
    case "repo-list":
      return fetchRequest(repoListUrl(baseUrl, prefix, index))
    case "repo-list-scan":
      return fetchRequest(repoScanUrl(baseUrl, prefix, index))
    case "ping":
    case "startup":
      return fetchRequest(`${baseUrl}/__bench/ping`)
    case "create":
      return fetchRequest(`${baseUrl}/api/collections/posts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: encodeCreatePost({ title: `Post ${index}`, body: BODY })
      })
  }
}

const ensureOutDir = () =>
  Effect.try({
    try: () => mkdirSync(outDir, { recursive: true }),
    catch: (cause) =>
      new AuditError({ message: `Could not create output directory: ${errorMessage(cause)}` })
  })

const makeTempDir = (platform: PlatformName) =>
  Effect.try({
    try: () => mkdtempSync(join(tmpdir(), `mira-audit-${platform}-`)),
    catch: (cause) =>
      new AuditError({ message: `Could not create temp directory: ${errorMessage(cause)}` })
  })

const removeTempDir = (dir: string) =>
  Effect.try({
    try: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
    catch: (cause) => new AuditError({ message: String(cause) })
  }).pipe(
    Effect.catchTag("AuditError", (error) =>
      Effect.sync(() => console.warn(`benchmark temp cleanup failed: ${error.message}`))
    )
  )

const removeProfile = (profilePath: string) =>
  Effect.try({
    try: () => rmSync(profilePath, { force: true }),
    catch: (cause) =>
      new AuditError({ message: `Could not remove profile ${profilePath}: ${errorMessage(cause)}` })
  })

const readProfileBytes = (profilePath: string) =>
  Effect.gen(function* () {
    if (!existsSync(profilePath)) return null
    return yield* Effect.try({
      try: () => statSync(profilePath).size,
      catch: (cause) =>
        new AuditError({ message: `Could not read profile ${profilePath}: ${errorMessage(cause)}` })
    })
  })

const decodeMemory = (value: unknown) =>
  Schema.decodeUnknownEffect(MemorySchema)(value).pipe(
    Effect.mapError(
      (cause) =>
        new AuditError({ message: `Unexpected memory payload: ${errorMessage(cause)}` })
    )
  )

const runCaseWithServer = (testCase: AuditCase, dir: string) =>
  Effect.gen(function* () {
    const { dbPath, uploads } = yield* prepareDatabase(testCase.platform, testCase.rows, dir)
    const port = yield* freePort()
    const baseUrl = `http://127.0.0.1:${port}`
    const profileName = `${testCase.platform}-${testCase.name}.cpuprofile`
    const profilePath = join(outDir, profileName)
    if (existsSync(profilePath)) yield* removeProfile(profilePath)

    const started = performance.now()
    const server = yield* launchServer(testCase.platform, {
      port: String(port),
      dbPath,
      uploads,
      profile: testCase.profile,
      profileName
    })

    return yield* Effect.gen(function* () {
      yield* waitForReady(baseUrl, server.child, server.logs)
      const startupMs = performance.now() - started

      let load: LoadResult | null = null
      if (testCase.requests > 0) {
        if (testCase.scenario !== "create") {
          const warmup = testCase.scenario === "ping" ? 1_000 : 100
          yield* runLoad(warmup, 10, (index) => requestFor(testCase.scenario, baseUrl, "warm", index))
        }
        load = yield* runLoad(testCase.requests, testCase.concurrency, (index) =>
          requestFor(testCase.scenario, baseUrl, "measured", index)
        )
      }

      const memoryResponse = yield* fetchRequest(`${baseUrl}/__bench/memory`)
      const memory = yield* readJson(memoryResponse).pipe(Effect.flatMap(decodeMemory))

      yield* stopServer(baseUrl, server.child)
      yield* Effect.sleep("250 millis")

      const profileBytes = yield* readProfileBytes(profilePath)
      return {
        ...testCase,
        startupMs,
        load,
        memory,
        profilePath: profileBytes === null ? null : profilePath,
        profileBytes,
        titleIndex: titleIndexEnabled
      }
    }).pipe(Effect.ensuring(ensureStopped(baseUrl, server.child)))
  })

const runCase = (testCase: AuditCase) =>
  Effect.gen(function* () {
    yield* ensureOutDir()
    const dir = yield* makeTempDir(testCase.platform)
    return yield* runCaseWithServer(testCase, dir).pipe(Effect.ensuring(removeTempDir(dir)))
  })

// @explicit-return -- Preserves literal scenario fields as AuditCase.
const profileCases = (platform: PlatformName): ReadonlyArray<AuditCase> => [
  { name: "startup", platform, scenario: "startup", rows: 0, concurrency: 1, requests: 0, profile: true },
  { name: "ping", platform, scenario: "ping", rows: 0, concurrency: 50, requests: 30_000, profile: true },
  { name: "list-small", platform, scenario: "list", rows: 550, concurrency: 50, requests: 4_000, profile: true },
  {
    name: "list-nocache-small",
    platform,
    scenario: "list-nocache",
    rows: 550,
    concurrency: 50,
    requests: 4_000,
    profile: true
  },
  {
    name: "list-nofilter-nocache-small",
    platform,
    scenario: "list-nofilter-nocache",
    rows: 550,
    concurrency: 50,
    requests: 4_000,
    profile: true
  },
  { name: "list-large", platform, scenario: "list", rows: 50_000, concurrency: 50, requests: 4_000, profile: true },
  {
    name: "list-scan-large",
    platform,
    scenario: "list-scan",
    rows: 50_000,
    concurrency: 50,
    requests: 2_000,
    profile: true
  },
  {
    name: "list-selective-fullscan-large",
    platform,
    scenario: "list-selective-fullscan",
    rows: 50_000,
    concurrency: 50,
    requests: 2_000,
    profile: true
  },
  {
    name: "repo-list-small",
    platform,
    scenario: "repo-list",
    rows: 550,
    concurrency: 50,
    requests: 4_000,
    profile: true
  },
  {
    name: "repo-list-large",
    platform,
    scenario: "repo-list",
    rows: 50_000,
    concurrency: 50,
    requests: 4_000,
    profile: true
  },
  { name: "create", platform, scenario: "create", rows: 0, concurrency: 50, requests: 4_000, profile: true }
]

const loadCases = (platform: PlatformName) => {
  const cases: Array<AuditCase> = []
  for (const rows of [550, 50_000]) {
    for (const concurrency of [1, 10, 50, 100]) {
      cases.push({
        name: `list-${rows}-c${concurrency}`,
        platform,
        scenario: "list",
        rows,
        concurrency,
        requests: concurrency === 1 ? 300 : 2_000,
        profile: false
      })
    }
  }
  for (const rows of [550, 50_000]) {
    cases.push({
      name: `list-hit-${rows}-c50`,
      platform,
      scenario: "list-hit",
      rows,
      concurrency: 50,
      requests: 2_000,
      profile: false
    })
    cases.push({
      name: `list-nocache-${rows}-c50`,
      platform,
      scenario: "list-nocache",
      rows,
      concurrency: 50,
      requests: 2_000,
      profile: false
    })
    cases.push({
      name: `list-nofilter-nocache-${rows}-c50`,
      platform,
      scenario: "list-nofilter-nocache",
      rows,
      concurrency: 50,
      requests: 2_000,
      profile: false
    })
  }
  for (const concurrency of [1, 10, 50, 100]) {
    cases.push({
      name: `create-c${concurrency}`,
      platform,
      scenario: "create",
      rows: 0,
      concurrency,
      requests: 500,
      profile: false
    })
  }
  for (const rows of [550, 50_000]) {
    cases.push({
      name: `repo-list-${rows}-c50`,
      platform,
      scenario: "repo-list",
      rows,
      concurrency: 50,
      requests: 2_000,
      profile: false
    })
    cases.push({
      name: `repo-scan-${rows}-c50`,
      platform,
      scenario: "repo-list-scan",
      rows,
      concurrency: 50,
      requests: rows === 50_000 ? 500 : 2_000,
      profile: false
    })
  }
  for (const rows of [550, 50_000]) {
    cases.push({
      name: `list-selective-fullscan-${rows}-c50`,
      platform,
      scenario: "list-selective-fullscan",
      rows,
      concurrency: 50,
      requests: rows === 50_000 ? 500 : 2_000,
      profile: false
    })
  }
  return cases
}

const allCases =
  mode === "profiles"
    ? platforms.flatMap(profileCases)
    : mode === "load"
      ? platforms.flatMap(loadCases)
      : platforms.flatMap((platform) => [...profileCases(platform), ...loadCases(platform)])
const cases = only.length === 0 ? allCases : allCases.filter((testCase) => only.includes(testCase.name))

const program = Effect.gen(function* () {
  const results: Array<CaseResult> = []
  for (const testCase of cases) {
    console.log(`[${testCase.platform}] ${testCase.name}`)
    const result = yield* runCase(testCase)
    results.push(result)
    const load = result.load
    console.log(
      `  startup=${result.startupMs.toFixed(0)}ms ` +
        `rps=${load === null ? "-" : load.throughput.toFixed(0)} ` +
        `p50=${load === null ? "-" : load.p50.toFixed(1)} ` +
        `p95=${load === null ? "-" : load.p95.toFixed(1)} ` +
        `rss=${((result.memory?.rss ?? 0) / 1024 / 1024).toFixed(0)}MB ` +
        `titleIndex=${result.titleIndex ? "on" : "off"} ` +
        `profile=${result.profileBytes ?? "-"}`
    )
  }

  const outputPath = join(outDir, `audit-${mode}.json`)
  yield* ensureOutDir()
  const tempPath = `${outputPath}.tmp`
  yield* Effect.try({
    try: () =>
      writeFileSync(
        tempPath,
        `${encodeAuditOutput({
          mode,
          method: {
            titleIndex: titleIndexEnabled,
            cache: cacheEnabled ? "enabled" : "disabled",
            synchronous,
            schemaCompiler: process.env.BENCH_SCHEMA_JIT === "on" ? "jit" : "off"
          },
          results
        })}\n`
      ),
    catch: (cause) =>
      new AuditError({ message: `Could not write audit output: ${errorMessage(cause)}` })
  })
  yield* Effect.try({
    try: () => renameSync(tempPath, outputPath),
    catch: (cause) =>
      new AuditError({ message: `Could not finalize audit output: ${errorMessage(cause)}` })
  })
  console.log(`Wrote ${outputPath}`)
})

void program.pipe(
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      console.error(Cause.pretty(cause))
      process.exitCode = 1
    })
  ),
  Effect.runPromise
)
