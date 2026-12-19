/**
 * CPU-profile a batched mutation workload.
 *
 * Starts the benchmark server with the CPU profiler, seeds rows, runs the
 * requested operation with batching enabled, then stops the server. Use
 * `pnpm --filter mira-benchmarks analyze:cpu <file.cpuprofile>` to summarize.
 *
 *   PROFILE_OP=update PROFILE_REQUESTS=5000 pnpm --filter mira-benchmarks profile:mutation
 *   PROFILE_OP=create PROFILE_REQUESTS=5000 pnpm --filter mira-benchmarks profile:mutation
 *   PROFILE_OP=mixed  PROFILE_REQUESTS=3000 pnpm --filter mira-benchmarks profile:mutation
 *   PROFILE_HEAP=1 PROFILE_OP=list pnpm --filter mira-benchmarks profile:mutation
 */
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"

import { Cause, Data, Effect, Option, Schema } from "effect"

class BenchmarkError extends Data.TaggedError("BenchmarkError")<{ readonly message: string }> {}

class TransientProbeError extends Data.TaggedError("TransientProbeError")<{ readonly message: string }> {}

type RequestTarget = {
  readonly baseUrl: string
  readonly ids: ReadonlyArray<string>
  readonly index: number
}

const OperationSchema = Schema.Literals(["create", "update", "delete", "mixed", "list"])

const CreateRecordSchema = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  published: Schema.Boolean
})

const SeedRequestSchema = Schema.Struct({ records: Schema.Array(CreateRecordSchema) })

const UpdateRequestSchema = Schema.Struct({ title: Schema.String })

const FilterSchema = Schema.Struct({
  op: Schema.Literals(["neq", "eq"]),
  field: Schema.String,
  value: Schema.String
})

const decodeOperation = Schema.decodeUnknownSync(OperationSchema)
const encodeSeedRequest = Schema.encodeSync(Schema.fromJsonString(SeedRequestSchema))
const encodeCreateRequest = Schema.encodeSync(Schema.fromJsonString(CreateRecordSchema))
const encodeUpdateRequest = Schema.encodeSync(Schema.fromJsonString(UpdateRequestSchema))
const encodeFilter = Schema.encodeSync(Schema.fromJsonString(FilterSchema))
const decodeJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))

const packageRoot = process.cwd()
const repoRoot = join(packageRoot, "../..")
const operation = decodeOperation(process.env.PROFILE_OP ?? "update")
const requests = Number(process.env.PROFILE_REQUESTS ?? "5000")
const concurrency = Number(process.env.PROFILE_CONCURRENCY ?? "50")
const seedRows = Number(process.env.PROFILE_SEED ?? "3000")
const synchronous = process.env.PROFILE_SYNC === "NORMAL" ? "NORMAL" : "FULL"
const tracing = process.env.PROFILE_TRACING === "on"
const heap = process.env.PROFILE_HEAP === "1"
const profileDir =
  process.env.PROFILE_DIR ?? join(repoRoot, ".egm", "create-batch-polish-2026-11-15", "profile", operation)

const freePort = () =>
  Effect.callback<number, BenchmarkError>((resume) => {
    const server = createServer()
    server.once("error", (error) => {
      resume(Effect.fail(new BenchmarkError({ message: `Could not allocate a port: ${String(error)}` })))
    })
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") {
        server.close()
        resume(Effect.fail(new BenchmarkError({ message: "Could not allocate a port" })))
        return
      }
      server.close((error) => {
        if (error !== undefined) {
          resume(Effect.fail(new BenchmarkError({ message: `Could not release port: ${String(error)}` })))
          return
        }
        resume(Effect.succeed(address.port))
      })
    })
  })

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

const readJson = (response: Response) =>
  Effect.gen(function* () {
    const text = yield* readText(response)
    return yield* Effect.try({
      try: () => decodeJsonUnknown(text),
      catch: (error) => new BenchmarkError({ message: `Invalid JSON response: ${String(error)}` })
    })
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
        return yield* new BenchmarkError({ message: `Server exited:\n${input.logs()}` })
      }
      const ready = yield* probeReady(`${input.baseUrl}/__bench/ping`).pipe(
        Effect.catchTag("TransientProbeError", () => Effect.succeed(false))
      )
      if (ready) return
      yield* Effect.sleep("10 millis")
    }
    return yield* new BenchmarkError({ message: `Server not ready:\n${input.logs()}` })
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

const requestExit = (baseUrl: string) =>
  Effect.tryPromise({
    try: () => fetch(`${baseUrl}/__bench/exit`, { signal: AbortSignal.timeout(1_000) }),
    catch: classifyProbeError
  }).pipe(
    Effect.catchTag("TransientProbeError", () => Effect.void),
    Effect.asVoid
  )

const stopServer = (input: { readonly child: ChildProcess; readonly baseUrl: string }) =>
  Effect.gen(function* () {
    if (input.child.exitCode !== null) return
    yield* requestExit(input.baseUrl)
    const timedOut = yield* waitForExit(input.child).pipe(
      Effect.timeoutOption("5 seconds"),
      Effect.map(Option.isNone)
    )
    if (timedOut && input.child.exitCode === null) {
      input.child.kill("SIGKILL")
    }
  }).pipe(Effect.orDie)

const removeTempDir = (dir: string) =>
  Effect.try({
    try: () => {
      rmSync(dir, { recursive: true, force: true })
    },
    catch: (error) => new BenchmarkError({ message: `profile temp cleanup failed: ${String(error)}` })
  }).pipe(
    Effect.catchTag("BenchmarkError", (error) =>
      Effect.sync(() => {
        console.warn(error.message)
      })
    )
  )

const startServer = (input: { readonly directory: string; readonly port: number }) => {
  const child = spawn(process.execPath, ["src/server-node.ts"], {
    cwd: packageRoot,
    env: {
      ...process.env,
      BENCH_PLATFORM: "node",
      BENCH_PORT: String(input.port),
      BENCH_DB: join(input.directory, "bench.sqlite"),
      BENCH_UPLOADS: join(input.directory, "uploads"),
      BENCH_SYNCHRONOUS: synchronous,
      BENCH_CACHE: "off",
      BENCH_TRACING: tracing ? "on" : "off",
      BENCH_STACK_TRACES: "off",
      BENCH_CREATE_BATCH: "on",
      BENCH_UPDATE_BATCH: "on",
      BENCH_DELETE_BATCH: "on",
      BENCH_CREATE_BATCH_WINDOW_MS: "0",
      BENCH_CREATE_BATCH_MAX: "100"
    },
    stdio: ["ignore", "pipe", "pipe"]
  })
  let logs = ""
  child.stdout?.on("data", (value: Buffer) => {
    logs += value.toString()
  })
  child.stderr?.on("data", (value: Buffer) => {
    logs += value.toString()
  })
  return { child, logs: () => logs }
}

const seed = (baseUrl: string) =>
  Effect.gen(function* () {
    const ids: Array<string> = []
    for (let start = 0; start < seedRows; start += 1_000) {
      const records = Array.from({ length: Math.min(1_000, seedRows - start) }, (_, index) => ({
        title: `seed-${start + index}`,
        body: "seed",
        published: false
      }))
      const response = yield* fetchEffect(`${baseUrl}/api/collections/posts/bulk`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: encodeSeedRequest({ records })
      })
      if (!response.ok) {
        const detail = yield* readText(response)
        return yield* new BenchmarkError({ message: `Seed failed: ${response.status} ${detail}` })
      }
      const payload = yield* readJson(response)
      if (typeof payload !== "object" || payload === null || !("records" in payload)) {
        return yield* new BenchmarkError({ message: "Seed response has no records" })
      }
      const recordsOut = payload.records
      if (!Array.isArray(recordsOut)) {
        return yield* new BenchmarkError({ message: "Seed records is not an array" })
      }
      for (const record of recordsOut) {
        if (typeof record === "object" && record !== null && "id" in record && typeof record.id === "string") {
          ids.push(record.id)
        }
      }
    }
    return ids
  })

const requestOk = (input: { readonly url: string; readonly init?: RequestInit }) =>
  Effect.gen(function* () {
    const response = yield* fetchEffect(input.url, input.init)
    yield* readArrayBuffer(response)
    return response.ok
  })

const create = (baseUrl: string, index: number) =>
  requestOk({
    url: `${baseUrl}/api/collections/posts`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: encodeCreateRequest({ title: `create-${index}`, body: "x", published: false })
    }
  })

const update = (baseUrl: string, id: string, index: number) =>
  requestOk({
    url: `${baseUrl}/api/collections/posts/${id}`,
    init: {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: encodeUpdateRequest({ title: `update-${index}` })
    }
  })

const remove = (baseUrl: string, id: string) =>
  requestOk({
    url: `${baseUrl}/api/collections/posts/${id}`,
    init: { method: "DELETE" }
  })

const list = (baseUrl: string, index: number) =>
  requestOk({
    url: `${baseUrl}/api/collections/posts?limit=20&filter=${encodeURIComponent(
      encodeFilter({ op: "neq", field: "title", value: `read-${index}` })
    )}`
  })

const percentile = (sorted: ReadonlyArray<number>, fraction: number) => {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * fraction)))
  return sorted[index] ?? 0
}

const performMixedRequest = (input: RequestTarget) =>
  Effect.gen(function* () {
    const lane = input.index % 3
    if (lane === 0) return yield* create(input.baseUrl, input.index)
    if (lane === 1) {
      const id = input.ids[input.index % input.ids.length]
      if (id === undefined) return false
      return yield* update(input.baseUrl, id, input.index)
    }
    const id = input.ids[(input.index + 1) % input.ids.length]
    if (id === undefined) return false
    return yield* remove(input.baseUrl, id)
  })

const performRequest = (input: RequestTarget) =>
  Effect.gen(function* () {
    const requestStarted = performance.now()
    let ok = false
    if (operation === "list") {
      ok = yield* list(input.baseUrl, input.index)
    } else if (operation === "create") {
      ok = yield* create(input.baseUrl, input.index)
    } else if (operation === "update") {
      const id = input.ids[input.index % input.ids.length]
      if (id !== undefined) ok = yield* update(input.baseUrl, id, input.index)
    } else if (operation === "delete") {
      const id = input.ids[input.index % input.ids.length]
      if (id !== undefined) ok = yield* remove(input.baseUrl, id)
    } else {
      ok = yield* performMixedRequest(input)
    }
    return { ok, latency: performance.now() - requestStarted }
  })

const run = (input: { readonly baseUrl: string; readonly ids: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const started = performance.now()
    const outcomes = yield* Effect.forEach(
      Array.from({ length: requests }, (_, index) => index),
      (index) => performRequest({ baseUrl: input.baseUrl, ids: input.ids, index }),
      { concurrency }
    )
    const durationMs = performance.now() - started
    const successes = outcomes.filter((outcome) => outcome.ok).length
    const failures = outcomes.length - successes
    const sorted = outcomes.map((outcome) => outcome.latency).sort((left, right) => left - right)
    return {
      successes,
      failures,
      durationMs,
      rps: successes / (durationMs / 1000),
      p50: percentile(sorted, 0.5),
      p99: percentile(sorted, 0.99)
    }
  })

const profile = (input: {
  readonly baseUrl: string
  readonly child: ChildProcess
  readonly logs: () => string
}) =>
  Effect.gen(function* () {
    yield* waitForReady(input)
    const ids = yield* seed(input.baseUrl)
    const warmupIds = operation === "delete" ? ids.slice(-200) : ids.slice(0, Math.min(200, ids.length))
    yield* run({ baseUrl: input.baseUrl, ids: warmupIds })
    const measuredIds = operation === "delete" ? ids.slice(0, requests) : ids
    const stamp = Date.now()
    const profileFile = join(profileDir, `${operation}-${synchronous}-${stamp}.cpuprofile`)
    const heapFile = heap ? join(profileDir, `${operation}-${synchronous}-${stamp}.heapprofile`) : null
    const startResponse = yield* fetchEffect(`${input.baseUrl}/__bench/profile/start${heap ? "?heap=1" : ""}`)
    if (!startResponse.ok) {
      const detail = yield* readText(startResponse)
      return yield* new BenchmarkError({ message: `Profile start failed: ${startResponse.status} ${detail}` })
    }
    const result = yield* run({ baseUrl: input.baseUrl, ids: measuredIds })
    const heapParam = heapFile === null ? "" : `&heapFile=${encodeURIComponent(heapFile)}`
    const stopResponse = yield* fetchEffect(
      `${input.baseUrl}/__bench/profile/stop?file=${encodeURIComponent(profileFile)}${heapParam}`
    )
    if (!stopResponse.ok) {
      const detail = yield* readText(stopResponse)
      return yield* new BenchmarkError({ message: `Profile stop failed: ${stopResponse.status} ${detail}` })
    }
    yield* Effect.sync(() => {
      process.stdout.write(
        `${operation} ${synchronous} tracing=${tracing ? "on" : "off"}: ${result.successes}/${requests} ok, ${result.failures} failed, ${result.rps.toFixed(0)} rps, p50 ${result.p50.toFixed(1)}ms, p99 ${result.p99.toFixed(1)}ms\n`
      )
      process.stdout.write(`profile=${profileFile}\n`)
      if (heapFile !== null) process.stdout.write(`heapProfile=${heapFile}\n`)
    })
  })

const program = Effect.gen(function* () {
  yield* Effect.sync(() => {
    mkdirSync(profileDir, { recursive: true })
  })
  const directory = mkdtempSync(join(tmpdir(), "mira-profile-mutation-"))
  const work = Effect.gen(function* () {
    const port = yield* freePort()
    const baseUrl = `http://127.0.0.1:${port}`
    const { child, logs } = startServer({ directory, port })
    yield* profile({ baseUrl, child, logs }).pipe(Effect.ensuring(stopServer({ child, baseUrl })))
  })
  yield* work.pipe(Effect.ensuring(removeTempDir(directory)))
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
