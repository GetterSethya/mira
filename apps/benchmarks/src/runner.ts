import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { execSync } from "node:child_process"
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { arch, cpus, platform, totalmem } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"

import { Cause, Data, Effect, Option, Schema } from "effect"

class BenchmarkError extends Data.TaggedError("BenchmarkError")<{ readonly message: string }> {}

class TransientProbeError extends Data.TaggedError("TransientProbeError")<{ readonly message: string }> {}

type PlatformName = "node" | "bun"

type LoadResult = {
  readonly throughput: number
  readonly p50: number
  readonly p95: number
  readonly p99: number
  readonly durationMs: number
}

type PlatformRun = {
  readonly startupMs: number
  readonly create: LoadResult
  readonly list: LoadResult
  readonly listCached: LoadResult
}

type PlatformSummary = {
  readonly startupMs: number
  readonly create: LoadResult
  readonly list: LoadResult
  readonly listCached: LoadResult
  readonly runs: ReadonlyArray<PlatformRun>
}

type RequestFactory = (index: number) => Effect.Effect<Response, BenchmarkError>

const packageRoot = process.cwd()
const repoRoot = join(packageRoot, "../..")
const RUNS = Number(process.env.BENCH_RUNS ?? "5")
const NODE_LOADER = process.env.BENCH_NODE_LOADER === "tsx" ? "tsx" : "native"
const RECORDS = Number(process.env.BENCH_RECORDS ?? "500")
const SEED_RECORDS = Number(process.env.BENCH_SEED_RECORDS ?? "50")
const LIST_REQUESTS = Number(process.env.BENCH_LIST_REQUESTS ?? "2000")
const CONCURRENCY = Number(process.env.BENCH_CONCURRENCY ?? "50")
const BODY = "x".repeat(180)
const BATCH_MUTATION_ENABLED = process.env.BENCH_CREATE_BATCH !== "off"
const BATCH_MUTATION_WINDOW_MS = Number(process.env.BENCH_CREATE_BATCH_WINDOW_MS ?? "0")
const BATCH_MUTATION_MAX = Number(process.env.BENCH_CREATE_BATCH_MAX ?? "100")
const ListBodySchema = Schema.Struct({ items: Schema.Array(Schema.Unknown) })
const PostWriteSchema = Schema.Struct({ title: Schema.String, body: Schema.String })
const ListFilterSchema = Schema.Struct({
  op: Schema.Literals(["neq", "eq"]),
  field: Schema.String,
  value: Schema.String
})

const encodePostWrite = Schema.encodeSync(Schema.fromJsonString(PostWriteSchema))
const encodeListFilter = Schema.encodeSync(Schema.fromJsonString(ListFilterSchema))
const encodeBenchmarkOutput = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown, { space: 2 }))
const decodeListBody = Schema.decodeUnknownSync(Schema.fromJsonString(ListBodySchema))

if (!Number.isInteger(RUNS) || RUNS < 1) {
  throw new BenchmarkError({ message: "BENCH_RUNS must be a positive integer" })
}

const freePort = () =>
  Effect.callback<number, BenchmarkError>((resume) => {
    const server = createServer()
    server.once("error", (error) => {
      resume(
        Effect.fail(new BenchmarkError({ message: `Could not allocate a benchmark port: ${String(error)}` }))
      )
    })
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") {
        server.close()
        resume(Effect.fail(new BenchmarkError({ message: "Could not allocate a benchmark port" })))
        return
      }
      server.close((error) => {
        if (error !== undefined) {
          resume(
            Effect.fail(new BenchmarkError({ message: `Could not release benchmark port: ${String(error)}` }))
          )
          return
        }
        resume(Effect.succeed(address.port))
      })
    })
  })

const percentile = (sorted: ReadonlyArray<number>, p: number) => {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[index] ?? 0
}

const median = (values: ReadonlyArray<number>) => {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

const fetchEffect = (url: string, init?: RequestInit) =>
  Effect.tryPromise({
    try: () => fetch(url, init),
    catch: (error) => new BenchmarkError({ message: `Request to ${url} failed: ${String(error)}` })
  })

const readArrayBuffer = (response: Response) =>
  Effect.tryPromise({
    try: () => response.arrayBuffer(),
    catch: (error) => new BenchmarkError({ message: `Response body read failed: ${String(error)}` })
  }).pipe(Effect.asVoid)

const readText = (response: Response) =>
  Effect.tryPromise({
    try: () => response.text(),
    catch: (error) => new BenchmarkError({ message: `Response body read failed: ${String(error)}` })
  })

const runLoad = (input: { readonly total: number; readonly concurrency: number; readonly makeRequest: RequestFactory }) =>
  Effect.gen(function* () {
    const started = performance.now()
    const latencies = yield* Effect.forEach(
      Array.from({ length: input.total }, (_, index) => index),
      (index) =>
        Effect.gen(function* () {
          const requestStarted = performance.now()
          const response = yield* input.makeRequest(index)
          yield* readArrayBuffer(response)
          const latency = performance.now() - requestStarted
          if (!response.ok) {
            return yield* new BenchmarkError({
              message: `Benchmark request ${index} failed with ${response.status}`
            })
          }
          return latency
        }),
      { concurrency: input.concurrency }
    )
    const durationMs = performance.now() - started
    const sorted = [...latencies].sort((a, b) => a - b)

    return {
      throughput: input.total / (durationMs / 1000),
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      p99: percentile(sorted, 0.99),
      durationMs
    }
  })

const isTransientProbeError = (error: unknown) =>
  error instanceof TypeError ||
  (typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "TimeoutError" || error.name === "AbortError"))

const classifyProbeError = (error: unknown) =>
  isTransientProbeError(error)
    ? new TransientProbeError({ message: `Transient probe error: ${String(error)}` })
    : new BenchmarkError({ message: `Probe request failed: ${String(error)}` })

const probeReady = (url: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => fetch(url, { signal: AbortSignal.timeout(500) }),
      catch: classifyProbeError
    })
    if (!response.ok) return false
    yield* Effect.tryPromise({
      try: () => response.arrayBuffer(),
      catch: classifyProbeError
    }).pipe(Effect.asVoid)
    return true
  })

const waitForReady = (input: {
  readonly baseUrl: string
  readonly child: ChildProcess
  readonly logs: () => string
}) =>
  Effect.gen(function* () {
    const deadline = performance.now() + 30_000
    while (performance.now() < deadline) {
      if (input.child.exitCode !== null) {
        return yield* new BenchmarkError({
          message: `Benchmark server exited before readiness:\n${input.logs()}`
        })
      }
      const ready = yield* probeReady(`${input.baseUrl}/api/collections/posts?limit=1`).pipe(
        Effect.catchTag("TransientProbeError", () => Effect.succeed(false))
      )
      if (ready) return
      yield* Effect.sleep("5 millis")
    }
    return yield* new BenchmarkError({
      message: `Timed out waiting for ${input.baseUrl}:\n${input.logs()}`
    })
  })

const waitForExit = (child: ChildProcess) =>
  Effect.callback<void>((resume) => {
    if (child.exitCode !== null) {
      resume(Effect.void)
      return
    }
    const onExit = () => resume(Effect.void)
    child.once("exit", onExit)
    return Effect.sync(() => {
      child.off("exit", onExit)
    })
  })

const stopServer = (child: ChildProcess) =>
  Effect.gen(function* () {
    if (child.exitCode !== null) return
    child.kill("SIGTERM")
    const timedOut = yield* waitForExit(child).pipe(
      Effect.timeoutOption("5 seconds"),
      Effect.map(Option.isNone)
    )
    if (timedOut && child.exitCode === null) {
      child.kill("SIGKILL")
    }
  })

const removeTempDir = (dir: string) =>
  Effect.try({
    try: () => {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    },
    catch: (error) => new BenchmarkError({ message: `benchmark temp cleanup failed: ${String(error)}` })
  }).pipe(
    Effect.catchTag("BenchmarkError", (error) =>
      Effect.sync(() => {
        console.warn(error.message)
      })
    )
  )

const startServer = (input: {
  readonly platform: PlatformName
  readonly port: number
  readonly dbPath: string
  readonly uploads: string
}) => {
  const command =
    input.platform === "node"
      ? {
          executable: process.execPath,
          args:
            NODE_LOADER === "native"
              ? ["src/server-node.ts"]
              : ["--import", "tsx", "src/server-node.ts"]
        }
      : { executable: "bun", args: ["run", "src/server-bun.ts"] }

  const child = spawn(command.executable, command.args, {
    cwd: packageRoot,
    env: {
      ...process.env,
      BENCH_PLATFORM: input.platform,
      BENCH_PORT: String(input.port),
      BENCH_DB: input.dbPath,
      BENCH_UPLOADS: input.uploads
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

const listUrl = (input: { readonly baseUrl: string; readonly prefix: string; readonly index: number }) => {
  const filter = encodeURIComponent(
    encodeListFilter({ op: "neq", field: "title", value: `${input.prefix}-${input.index}` })
  )
  return `${input.baseUrl}/api/collections/posts?limit=30&filter=${filter}`
}

const listEqUrl = (input: { readonly baseUrl: string; readonly title: string }) => {
  const filter = encodeURIComponent(encodeListFilter({ op: "eq", field: "title", value: input.title }))
  return `${input.baseUrl}/api/collections/posts?limit=30&filter=${filter}`
}

const validateListResponse = (input: {
  readonly url: string
  readonly expected: number
  readonly message: string
}) =>
  Effect.gen(function* () {
    const response = yield* fetchEffect(input.url)
    const text = yield* readText(response)
    const body = yield* Effect.try({
      try: () => decodeListBody(text),
      catch: (error) => new BenchmarkError({ message: `Invalid list response: ${String(error)}` })
    })
    if (!response.ok || body.items.length !== input.expected) {
      return yield* new BenchmarkError({ message: input.message })
    }
  })

const runOnce = (platform: PlatformName) =>
  Effect.gen(function* () {
    const dir = mkdtempSync(join(tmpdir(), `mira-bench-${platform}-`))
    const dbPath = join(dir, "bench.sqlite")
    const uploads = join(dir, "uploads")
    const port = yield* freePort()
    const baseUrl = `http://127.0.0.1:${port}`
    const started = performance.now()
    const { child, logs } = startServer({ platform, port, dbPath, uploads })

    const work = Effect.gen(function* () {
      yield* waitForReady({ baseUrl, child, logs })
      const startupMs = performance.now() - started

      yield* runLoad({
        total: SEED_RECORDS,
        concurrency: 10,
        makeRequest: (index) =>
          fetchEffect(`${baseUrl}/api/collections/posts`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: encodePostWrite({ title: `Seed ${index}`, body: BODY })
          })
      })

      const create = yield* runLoad({
        total: RECORDS,
        concurrency: CONCURRENCY,
        makeRequest: (index) =>
          fetchEffect(`${baseUrl}/api/collections/posts`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: encodePostWrite({ title: `Post ${index}`, body: BODY })
          })
      })

      yield* validateListResponse({
        url: listUrl({ baseUrl, prefix: "validate", index: 0 }),
        expected: 30,
        message: "Filtered list validation failed: expected 30 items"
      })
      yield* validateListResponse({
        url: listEqUrl({ baseUrl, title: "Post 0" }),
        expected: 1,
        message: "Filter positive control failed: expected one Post 0"
      })
      yield* validateListResponse({
        url: listEqUrl({ baseUrl, title: "__absent__" }),
        expected: 0,
        message: "Filter negative control failed: expected no rows"
      })

      yield* runLoad({
        total: 100,
        concurrency: 10,
        makeRequest: (index) => fetchEffect(listUrl({ baseUrl, prefix: "warm", index }))
      })
      const list = yield* runLoad({
        total: LIST_REQUESTS,
        concurrency: CONCURRENCY,
        makeRequest: (index) => fetchEffect(listUrl({ baseUrl, prefix: "cache-miss", index }))
      })

      // Cache-hit path: one stable URL, warmed after the write phase so the
      // create invalidation cannot hide the cache metric.
      const cachedListUrl = `${baseUrl}/api/collections/posts?limit=30`
      yield* validateListResponse({
        url: cachedListUrl,
        expected: 30,
        message: "Cached list validation failed: expected 30 items"
      })
      yield* runLoad({
        total: 100,
        concurrency: 10,
        makeRequest: () => fetchEffect(cachedListUrl)
      })
      const listCached = yield* runLoad({
        total: LIST_REQUESTS,
        concurrency: CONCURRENCY,
        makeRequest: () => fetchEffect(cachedListUrl)
      })

      return { startupMs, create, list, listCached }
    })

    return yield* work.pipe(
      Effect.ensuring(stopServer(child).pipe(Effect.andThen(removeTempDir(dir))))
    )
  })

const summarize = (runs: ReadonlyArray<PlatformRun>): PlatformSummary => ({
  startupMs: median(runs.map((run) => run.startupMs)),
  create: {
    throughput: median(runs.map((run) => run.create.throughput)),
    p50: median(runs.map((run) => run.create.p50)),
    p95: median(runs.map((run) => run.create.p95)),
    p99: median(runs.map((run) => run.create.p99)),
    durationMs: median(runs.map((run) => run.create.durationMs))
  },
  list: {
    throughput: median(runs.map((run) => run.list.throughput)),
    p50: median(runs.map((run) => run.list.p50)),
    p95: median(runs.map((run) => run.list.p95)),
    p99: median(runs.map((run) => run.list.p99)),
    durationMs: median(runs.map((run) => run.list.durationMs))
  },
  listCached: {
    throughput: median(runs.map((run) => run.listCached.throughput)),
    p50: median(runs.map((run) => run.listCached.p50)),
    p95: median(runs.map((run) => run.listCached.p95)),
    p99: median(runs.map((run) => run.listCached.p99)),
    durationMs: median(runs.map((run) => run.listCached.durationMs))
  },
  runs
})

const execTrimmed = (input: { readonly command: string; readonly cwd?: string }) =>
  Effect.try({
    try: () =>
      (input.cwd === undefined
        ? execSync(input.command, { encoding: "utf8" })
        : execSync(input.command, { cwd: input.cwd, encoding: "utf8" })
      ).trim(),
    catch: (error) => new BenchmarkError({ message: `Command failed: ${input.command}: ${String(error)}` })
  })

const program = Effect.gen(function* () {
  const nodeRuns: Array<PlatformRun> = []
  const bunRuns: Array<PlatformRun> = []

  for (let run = 0; run < RUNS; run += 1) {
    const nodeFirst = run % 2 === 0
    const order: ReadonlyArray<PlatformName> = nodeFirst ? ["node", "bun"] : ["bun", "node"]
    for (const platformName of order) {
      yield* Effect.sync(() => {
        console.log(`run ${run + 1}/${RUNS}: ${platformName}`)
      })
      const result = yield* runOnce(platformName)
      if (platformName === "node") nodeRuns.push(result)
      else bunRuns.push(result)
    }
  }

  const bunVersion = yield* execTrimmed({ command: "bun --version" })
  const gitCommit = yield* execTrimmed({ command: "git rev-parse --short HEAD", cwd: repoRoot })

  const data = {
    generatedAt: new Date().toISOString(),
    environment: {
      os: `${platform()} ${arch()}`,
      cpu: cpus()[0]?.model ?? "unknown",
      cores: cpus().length,
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      node: process.version,
      bun: bunVersion,
      harnessCommit: gitCommit
    },
    method: {
      runs: RUNS,
      nodeLoader: NODE_LOADER,
      runOrder: "alternating node-first / bun-first",
      seedRecords: SEED_RECORDS,
      seedConcurrency: 10,
      records: SEED_RECORDS + RECORDS,
      createRequests: RECORDS,
      listRequests: LIST_REQUESTS,
      warmupRequests: 100,
      warmupConcurrency: 10,
      concurrency: CONCURRENCY,
      responseLimit: 30,
      payloadBytes: BODY.length,
      listFilter: "unique title neq value per request (cache bypass)",
      listCached: "same URL repeated after warm-up (cache hit)",
      batchMutation: {
        create: {
          enabled: BATCH_MUTATION_ENABLED,
          windowMs: BATCH_MUTATION_WINDOW_MS,
          maxBatchSize: BATCH_MUTATION_MAX
        }
      },
      cache: {
        enabled: process.env.BENCH_CACHE !== "off",
        listTtlMs: 10_000,
        maxLists: 5_000
      },
      telemetry: "off",
      schemaCompiler: process.env.BENCH_SCHEMA_JIT === "on" ? "jit" : "off",
      validation: {
        filteredItems: 30,
        positiveItems: 1,
        negativeItems: 0
      }
    },
    results: {
      node: summarize(nodeRuns),
      bun: summarize(bunRuns)
    }
  }

  const outputPath = process.env.BENCH_OUTPUT ?? join(repoRoot, "apps/landing/src/lib/benchmarks.json")
  const tempPath = `${outputPath}.tmp`
  yield* Effect.try({
    try: () => {
      writeFileSync(tempPath, `${encodeBenchmarkOutput(data)}\n`)
      renameSync(tempPath, outputPath)
    },
    catch: (error) => new BenchmarkError({ message: `Failed to write ${outputPath}: ${String(error)}` })
  })
  yield* Effect.sync(() => {
    console.log(`Wrote ${outputPath}`)
  })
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
