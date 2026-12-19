import { writeFileSync } from "node:fs"
import { Session } from "node:inspector"

import {
  BaseCollection,
  Field,
  Repository,
  BatchMutationStats,
  defineRule,
  LocalFileStorage,
  Mira,
  MiraPlugin
} from "@gettersethya/mira"
import type { MiraDatabase, MiraPlatform } from "@gettersethya/mira"
import { Data, Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"

if (process.env.BENCH_STACK_TRACES === "off") {
  Error.stackTraceLimit = 0
}

class InspectorError extends Data.TaggedError("InspectorError")<{
  readonly method: string
  readonly cause: unknown
}> {}

const InspectorProfileResultSchema = Schema.Struct({
  profile: Schema.optional(Schema.Unknown)
})

const decodeInspectorProfileResult = Schema.decodeUnknownSync(InspectorProfileResultSchema)
const encodeJsonValue = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

const port = Number(process.env.BENCH_PORT ?? "39001")
const dbPath = process.env.BENCH_DB ?? "./bench.sqlite"
const uploads = process.env.BENCH_UPLOADS ?? "./bench-uploads"

const Posts = BaseCollection.define("posts", {
  title: Field.text({ required: true }),
  body: Field.text(),
  published: Field.boolean({ default: false })
})

const postsRules = defineRule(Posts, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public()
}))

const pingRoute = HttpRouter.route("GET", "/__bench/ping", Effect.succeed(HttpServerResponse.jsonUnsafe({ ok: true })))

const repoListRoute = HttpRouter.route(
  "GET",
  "/__bench/repo-list",
  Effect.gen(function* () {
    const repo = yield* Repository
    const req = yield* HttpServerRequest.HttpServerRequest
    const params = new URLSearchParams(req.url.includes("?") ? req.url.split("?")[1] : "")
    const value = params.get("value") ?? "missing"
    const op = params.get("op") === "eq" ? "=" : "!="
    const page = yield* repo.list("posts", 30, {
      fields: ["id", "seqId", "title", "body", "published", "created", "updated"],
      where: { sql: `t."title" ${op} ?`, params: [value] }
    })
    return HttpServerResponse.jsonUnsafe(page)
  }).pipe(
    Effect.catchCause(() =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "repo-list failed" }, { status: 500 }))
    )
  )
)

const memoryRoute = HttpRouter.route(
  "GET",
  "/__bench/memory",
  Effect.sync(() => HttpServerResponse.jsonUnsafe(process.memoryUsage()))
)

// Create-batch observability: counters are recorded at the transaction
// chokepoint, so `commits` is the real number of outer commits, never derived
// from the flush count.
const batchStatsRoute = HttpRouter.route(
  "GET",
  "/__bench/batch-stats",
  Effect.gen(function* () {
    const stats = yield* BatchMutationStats
    return HttpServerResponse.jsonUnsafe(yield* stats.snapshot)
  }).pipe(
    Effect.catchCause(() =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "batch_stats_unavailable" }, { status: 503 }))
    )
  )
)

// Reset the counters after warm-up so `records === measuredRequests` and the
// commit ratio cover the measured phase only.
const resetBatchStatsRoute = HttpRouter.route(
  "POST",
  "/__bench/batch-stats/reset",
  Effect.gen(function* () {
    const stats = yield* BatchMutationStats
    yield* stats.reset
    return HttpServerResponse.jsonUnsafe({ ok: true })
  }).pipe(
    Effect.catchCause(() =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "batch_stats_unavailable" }, { status: 503 }))
    )
  )
)

// Exact row count for the cell self-checks. `Repository.list` is paginated, so
// this uses COUNT(*) directly.
const countRoute = HttpRouter.route(
  "GET",
  "/__bench/count",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ count: number }>`SELECT COUNT(*) AS count FROM ${sql("posts")}`
    return HttpServerResponse.jsonUnsafe({ count: Number(rows[0]?.count ?? 0) })
  }).pipe(
    Effect.catchCause(() => Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "count failed" }, { status: 500 })))
  )
)

let profileSession: Session | null = null
let heapProfiling = false

function sessionPost(input: { readonly session: Session; readonly method: string; readonly params?: object }) {
  return Effect.callback<unknown, InspectorError>((resume) => {
    const callback = (error: Error | null, result: unknown) => {
      if (error !== null) {
        resume(Effect.fail(new InspectorError({ method: input.method, cause: error })))
      } else {
        resume(Effect.succeed(result))
      }
    }
    if (input.params === undefined) input.session.post(input.method, callback)
    else input.session.post(input.method, input.params, callback)
  })
}

const profileStartRoute = HttpRouter.route(
  "GET",
  "/__bench/profile/start",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const params = new URLSearchParams(req.url.includes("?") ? req.url.split("?")[1] : "")
    const heap = params.get("heap") === "1"
    if (profileSession !== null) {
      return HttpServerResponse.jsonUnsafe({ error: "already profiling" }, { status: 409 })
    }
    const session = new Session()
    session.connect()
    yield* sessionPost({ session, method: "Profiler.enable" })
    yield* sessionPost({ session, method: "Profiler.start" })
    if (heap) {
      yield* sessionPost({ session, method: "HeapProfiler.enable" })
      yield* sessionPost({
        session,
        method: "HeapProfiler.startSampling",
        params: {
          samplingInterval: 16_384,
          includeObjectsCollectedByMajorGC: true,
          includeObjectsCollectedByMinorGC: true
        }
      })
    }
    profileSession = session
    heapProfiling = heap
    return HttpServerResponse.jsonUnsafe({ ok: true, heap })
  }).pipe(
    Effect.catchCause(() =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "profile_start_failed" }, { status: 500 }))
    )
  )
)

const profileStopRoute = HttpRouter.route(
  "GET",
  "/__bench/profile/stop",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const params = new URLSearchParams(req.url.includes("?") ? req.url.split("?")[1] : "")
    const file = params.get("file")
    if (file === null) {
      return HttpServerResponse.jsonUnsafe({ error: "file required" }, { status: 400 })
    }
    const heapFile = params.get("heapFile")
    const session = profileSession
    if (session === null) {
      return HttpServerResponse.jsonUnsafe({ error: "not profiling" }, { status: 409 })
    }
    const wasHeapProfiling = heapProfiling
    profileSession = null
    heapProfiling = false
    const cpu = yield* sessionPost({ session, method: "Profiler.stop" })
    const heap = wasHeapProfiling
      ? yield* sessionPost({ session, method: "HeapProfiler.stopSampling" })
      : null
    session.disconnect()
    const cpuResult = decodeInspectorProfileResult(cpu)
    yield* Effect.sync(() => writeFileSync(file, encodeJsonValue(cpuResult.profile ?? cpu)))
    if (heap !== null && heapFile !== null) {
      const heapResult = decodeInspectorProfileResult(heap)
      yield* Effect.sync(() => writeFileSync(heapFile, encodeJsonValue(heapResult.profile ?? heap)))
    }
    return HttpServerResponse.jsonUnsafe({ ok: true, file, heapFile })
  }).pipe(
    Effect.catchCause(() =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "profile_stop_failed" }, { status: 500 }))
    )
  )
)

const exitRoute = HttpRouter.route(
  "GET",
  "/__bench/exit",
  Effect.gen(function* () {
    yield* Effect.forkDetach(Effect.sleep(100).pipe(Effect.andThen(Effect.sync(() => process.exit(0)))))
    return HttpServerResponse.empty({ status: 204 })
  })
)

const benchPlugin = MiraPlugin.define<Repository | BatchMutationStats | SqlClient.SqlClient>({
  routes: [
    pingRoute,
    repoListRoute,
    memoryRoute,
    batchStatsRoute,
    resetBatchStatsRoute,
    countRoute,
    profileStartRoute,
    profileStopRoute,
    exitRoute
  ]
})

const syncEnv = process.env.BENCH_SYNCHRONOUS
const synchronous = syncEnv === "FULL" || syncEnv === "NORMAL" || syncEnv === "OFF" ? syncEnv : undefined
const cacheEnabled = process.env.BENCH_CACHE !== "off"

const createBatchEnabled = process.env.BENCH_CREATE_BATCH !== "off"
const createBatchWindowMs = Number(process.env.BENCH_CREATE_BATCH_WINDOW_MS ?? "0")
const createBatchMax = Number(process.env.BENCH_CREATE_BATCH_MAX ?? "100")
const updateBatchEnabled = process.env.BENCH_UPDATE_BATCH === "on"
const deleteBatchEnabled = process.env.BENCH_DELETE_BATCH === "on"
const schemaJitEnabled = process.env.BENCH_SCHEMA_JIT === "on"

export function serveBenchmark(input: {
  readonly preset: MiraPlatform
  readonly database: (config: { filename: string; synchronous?: "FULL" | "NORMAL" | "OFF" }) => MiraDatabase
}) {
  Mira.builder()
    .platform(input.preset)
    .database(input.database({ filename: dbPath, synchronous }))
    .storage(LocalFileStorage({ directory: uploads }))
    .collections([Posts])
    .rules([postsRules])
    .cache({ enabled: cacheEnabled })
    .schemaCompiler({ mode: schemaJitEnabled ? "jit" : "off" })
    .batchMutation({
      create: {
        enabled: createBatchEnabled,
        windowMs: createBatchWindowMs,
        maxBatchSize: createBatchMax
      },
      ...(updateBatchEnabled ? { update: { enabled: true } } : {}),
      ...(deleteBatchEnabled ? { delete: { enabled: true } } : {})
    })
    .telemetry(Layer.empty)
    .build()
    .extend(benchPlugin)
    .serve({
      port,
      maxPortAttempts: 1,
      disableLogger: true,
      disableTracing: process.env.BENCH_TRACING !== "on"
    })
}
