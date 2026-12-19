/**
 * Bulk-create evidence run (P2: transactional bulk create).
 *
 * Compares 500 individual `POST /api/collections/posts` requests against one
 * `POST /api/collections/posts/bulk` carrying the same 500 records, against the
 * real benchmark server with `BENCH_SYNCHRONOUS=FULL` (the production SQLite
 * setting, where every commit fsyncs).
 *
 * This is deliberately NOT part of the published platform benchmark
 * (`apps/landing/src/lib/benchmarks.json`) - it measures one feature, not the
 * Node-vs-Bun comparison. Run it directly:
 *
 *   pnpm --filter mira-benchmarks bulk-create:audit
 *
 * The script spawns the benchmark server itself, uses a throwaway temp
 * database, and always stops the server before exiting.
 */
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { performance } from "node:perf_hooks"

import { Cause, Data, Effect, Schema } from "effect"

class BenchmarkError extends Data.TaggedError("BenchmarkError")<{
  readonly message: string
  readonly transient: boolean
}> {}

const BenchRecordSchema = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  published: Schema.Boolean
})

const BulkCreateRequestSchema = Schema.Struct({ records: Schema.Array(BenchRecordSchema) })

const RequestBodySchema = Schema.Union([BenchRecordSchema, BulkCreateRequestSchema])
type RequestBody = typeof RequestBodySchema.Type

const StatsSchema = Schema.Struct({
  batch: Schema.Finite,
  runs: Schema.Finite,
  synchronous: Schema.Literal("FULL"),
  recordsPerRun: Schema.Array(Schema.Struct({ individual: Schema.Finite, bulk: Schema.Finite })),
  individualMs: Schema.Array(Schema.Finite),
  bulkMs: Schema.Array(Schema.Finite),
  individualMeanMs: Schema.Finite,
  bulkMeanMs: Schema.Finite,
  speedup: Schema.Finite
})

const encodeRequestBody = Schema.encodeSync(Schema.fromJsonString(RequestBodySchema))
const encodeStats = Schema.encodeSync(Schema.fromJsonString(StatsSchema, { space: 2 }))

const BATCH = 500
const RUNS = 3

const packageRoot = process.cwd()

const errorMessage = (error: unknown) => {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
    return error.message
  }
  return String(error)
}

const isTransientProbeError = (error: unknown) =>
  error instanceof TypeError ||
  (typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "TimeoutError" || error.name === "AbortError"))

const freePort = Effect.callback<number, BenchmarkError>((resume) => {
  const server = createServer()
  server.once("error", (error) => {
    resume(Effect.fail(new BenchmarkError({ message: errorMessage(error), transient: false })))
  })
  server.listen(0, "127.0.0.1", () => {
    const address = server.address()
    if (address === null || typeof address === "string") {
      server.close()
      resume(Effect.fail(new BenchmarkError({ message: "Could not allocate a port", transient: false })))
      return
    }
    server.close(() => resume(Effect.succeed(address.port)))
  })
})

const probeReady = (baseUrl: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => fetch(`${baseUrl}/__bench/ping`, { signal: AbortSignal.timeout(500) }),
      catch: (error) => new BenchmarkError({ message: errorMessage(error), transient: isTransientProbeError(error) })
    })
    if (!response.ok) return false
    yield* Effect.tryPromise({
      try: () => response.arrayBuffer(),
      catch: (error) => new BenchmarkError({ message: errorMessage(error), transient: isTransientProbeError(error) })
    })
    return true
  })

const waitForReady = (baseUrl: string, child: ChildProcess, logs: () => string) =>
  Effect.gen(function* () {
    const deadline = performance.now() + 30_000
    while (performance.now() < deadline) {
      if (child.exitCode !== null) {
        return yield* new BenchmarkError({ message: `Server exited before readiness:\n${logs()}`, transient: false })
      }
      const ready = yield* probeReady(baseUrl).pipe(
        Effect.catchTag("BenchmarkError", (error) => (error.transient ? Effect.succeed(false) : Effect.fail(error)))
      )
      if (ready) return
      yield* Effect.sleep("5 millis")
    }
    return yield* new BenchmarkError({ message: `Timed out waiting for ${baseUrl}:\n${logs()}`, transient: false })
  })

const stopServer = (baseUrl: string, child: ChildProcess) =>
  Effect.gen(function* () {
    if (child.exitCode !== null) return
    yield* Effect.tryPromise({
      try: () => fetch(`${baseUrl}/__bench/exit`, { signal: AbortSignal.timeout(1_000) }),
      catch: (error) => new BenchmarkError({ message: errorMessage(error), transient: isTransientProbeError(error) })
    }).pipe(Effect.catchTag("BenchmarkError", (error) => (error.transient ? Effect.void : Effect.fail(error))))
    const deadline = performance.now() + 5_000
    while (child.exitCode === null && performance.now() < deadline) {
      yield* Effect.sleep("20 millis")
    }
    if (child.exitCode === null) child.kill("SIGKILL")
  })

const makeTempDir = () =>
  Effect.try({
    try: () => mkdtempSync(join(tmpdir(), "mira-bulk-create-")),
    catch: (error) => new BenchmarkError({ message: errorMessage(error), transient: false })
  })

const removeTempDir = (dir: string) =>
  Effect.try({
    try: () => rmSync(dir, { recursive: true, force: true }),
    catch: (error) => new BenchmarkError({ message: errorMessage(error), transient: false })
  }).pipe(
    Effect.catchTag("BenchmarkError", (error) =>
      Effect.sync(() => {
        console.warn(`audit temp cleanup failed: ${error.message}`)
      })
    )
  )

const stopServerSafely = (baseUrl: string, child: ChildProcess) =>
  stopServer(baseUrl, child).pipe(
    Effect.catchTag("BenchmarkError", (error) =>
      Effect.sync(() => {
        console.warn(`server stop failed: ${error.message}`)
      })
    )
  )

const spawnBenchmarkServer = (dir: string, port: number) =>
  Effect.try({
    try: () => {
      const child = spawn(process.execPath, ["src/server-node.ts"], {
        cwd: packageRoot,
        env: {
          ...process.env,
          BENCH_PLATFORM: "node",
          BENCH_PORT: String(port),
          BENCH_DB: join(dir, "bench.sqlite"),
          BENCH_UPLOADS: join(dir, "uploads"),
          BENCH_SYNCHRONOUS: "FULL"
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
    },
    catch: (error) => new BenchmarkError({ message: errorMessage(error), transient: false })
  })

const makeRecords = (prefix: string) =>
  Array.from({ length: BATCH }, (_, i) => ({
    title: `${prefix}-${i}`,
    body: "x".repeat(180),
    published: false
  }))

const postJson = (url: string, body: RequestBody) =>
  Effect.gen(function* () {
    const started = performance.now()
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeRequestBody(body)
        }),
      catch: (error) => new BenchmarkError({ message: errorMessage(error), transient: isTransientProbeError(error) })
    })
    yield* Effect.tryPromise({
      try: () => response.arrayBuffer(),
      catch: (error) => new BenchmarkError({ message: errorMessage(error), transient: isTransientProbeError(error) })
    })
    if (!response.ok) {
      return yield* new BenchmarkError({
        message: `POST ${url} failed with ${response.status}`,
        transient: false
      })
    }
    return performance.now() - started
  })

const mean = (values: ReadonlyArray<number>) => values.reduce((sum, value) => sum + value, 0) / values.length

const main = Effect.gen(function* () {
  const dir = yield* makeTempDir()
  return yield* Effect.gen(function* () {
    const port = yield* freePort
    const baseUrl = `http://127.0.0.1:${port}`
    const server = yield* spawnBenchmarkServer(dir, port)
    const child = server.child
    return yield* Effect.gen(function* () {
      yield* waitForReady(baseUrl, child, server.logs)

      // Warm up both paths so the first-request JIT/statement cache is not measured.
      yield* postJson(`${baseUrl}/api/collections/posts`, { title: "warmup", body: "x", published: false })
      yield* postJson(`${baseUrl}/api/collections/posts/bulk`, {
        records: [{ title: "warmup-bulk", body: "x", published: false }]
      })

      const individual: Array<number> = []
      const bulk: Array<number> = []
      const recordsPerRun: Array<{ individual: number; bulk: number }> = []

      for (let run = 0; run < RUNS; run += 1) {
        const individualRecords = makeRecords(`single-${run}`)
        const individualStart = performance.now()
        for (const record of individualRecords) {
          yield* postJson(`${baseUrl}/api/collections/posts`, record)
        }
        const individualMs = performance.now() - individualStart
        individual.push(individualMs)

        const bulkMs = yield* postJson(`${baseUrl}/api/collections/posts/bulk`, {
          records: makeRecords(`bulk-${run}`)
        })
        bulk.push(bulkMs)
        recordsPerRun.push({ individual: individualRecords.length, bulk: BATCH })
      }

      const individualMean = mean(individual)
      const bulkMean = mean(bulk)

      yield* Effect.sync(() => {
        console.log(
          encodeStats({
            batch: BATCH,
            runs: RUNS,
            synchronous: "FULL",
            recordsPerRun,
            individualMs: individual,
            bulkMs: bulk,
            individualMeanMs: Number(individualMean.toFixed(1)),
            bulkMeanMs: Number(bulkMean.toFixed(1)),
            speedup: Number((individualMean / bulkMean).toFixed(1))
          })
        )
      })
    }).pipe(Effect.ensuring(stopServerSafely(baseUrl, child)))
  }).pipe(Effect.ensuring(removeTempDir(dir)))
})

void main.pipe(
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      console.error(Cause.pretty(cause))
      process.exitCode = 1
    })
  ),
  Effect.runPromise
)
