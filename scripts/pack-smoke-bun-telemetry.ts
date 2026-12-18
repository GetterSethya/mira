import { BunCryptoLayer, BunSqliteDatabase, makeTelemetryLayer, TelemetryStore } from "@gettersethya/mira/bun"
import { Cause, Data, Effect, Layer, Schema } from "effect"

class ScriptError extends Data.TaggedError("ScriptError")<{
  readonly message: string
}> {}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

const LOG_MESSAGE = "packed-bun-telemetry-log"
const SPAN_NAME = "packed-bun-telemetry-span"

const telemetryLayer = makeTelemetryLayer({
  storage: {
    mode: "dedicated",
    database: BunSqliteDatabase({ filename: "packed-telemetry.db" })
  }
}).pipe(Layer.provide(BunSqliteDatabase({ filename: "packed-app.db" }).layer), Layer.provide(BunCryptoLayer))

const program = Effect.gen(function* () {
  yield* Effect.logInfo(LOG_MESSAGE)
  yield* Effect.void.pipe(Effect.withSpan(SPAN_NAME))
  yield* Effect.sleep("250 millis")

  const store = yield* TelemetryStore
  if (store.read === null) {
    return yield* new ScriptError({
      message: "packed telemetry store has no read capability"
    })
  }
  const logs = yield* store.read.listLogs({
    limit: 1000,
    after: null,
    filter: null,
    traceId: null
  })
  const spans = yield* store.read.listSpans({
    limit: 1000,
    after: null,
    filter: null,
    traceId: null
  })

  const logCount = logs.items.filter((row) => row.message === LOG_MESSAGE).length
  const spanCount = spans.items.filter((row) => row.name === SPAN_NAME).length
  if (logCount === 0 || spanCount === 0) {
    return yield* new ScriptError({
      message: `packed telemetry rows missing: logs=${logCount} spans=${spanCount}`
    })
  }

  return { logs: logCount, spans: spanCount }
})

void program.pipe(
  Effect.provide(telemetryLayer),
  Effect.scoped,
  Effect.tap((result) =>
    Effect.sync(() => {
      console.log(encodeJson({ ok: true, ...result }))
    })
  ),
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      console.error(Cause.pretty(cause))
      process.exitCode = 1
    })
  ),
  Effect.runPromise
)
