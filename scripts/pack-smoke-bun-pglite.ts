import {
  BunCryptoLayer,
  BunPlatformLayer,
  makeTelemetryLayer,
  PgliteDatabase,
  TelemetryStore
} from "@gettersethya/mira/bun"
import { Cause, Data, Effect, FileSystem, Layer } from "effect"
import { SqlClient } from "effect/sql"

class ScriptError extends Data.TaggedError("ScriptError")<{
  readonly message: string
}> {}

const LOG_MESSAGE = "packed-bun-pglite-log"
const SPAN_NAME = "packed-bun-pglite-span"

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "mira-pack-bun-pglite-" })

  const database = PgliteDatabase({ dataDir: dir })
  const telemetryLayer = makeTelemetryLayer({ storage: { mode: "shared" } }).pipe(
    Layer.provide(database.layer),
    Layer.provide(BunCryptoLayer)
  )
  const appLayer = Layer.merge(database.layer, telemetryLayer)

  const smoke = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE TABLE IF NOT EXISTS pack_smoke (id text primary key, value text)`
    yield* sql`INSERT INTO pack_smoke (id, value) VALUES ('a', 'one') ON CONFLICT (id) DO UPDATE SET value = 'one'`
    const inserted = yield* sql<{ readonly value: string }>`SELECT value FROM pack_smoke WHERE id = 'a'`
    yield* sql`UPDATE pack_smoke SET value = 'two' WHERE id = 'a'`
    const updated = yield* sql<{ readonly value: string }>`SELECT value FROM pack_smoke WHERE id = 'a'`
    yield* sql`DELETE FROM pack_smoke WHERE id = 'a'`
    const deleted = yield* sql<{ readonly value: string }>`SELECT value FROM pack_smoke WHERE id = 'a'`

    yield* Effect.logInfo(LOG_MESSAGE)
    yield* Effect.void.pipe(Effect.withSpan(SPAN_NAME))
    yield* Effect.sleep("250 millis")

    const store = yield* TelemetryStore
    if (store.read === null) {
      return yield* new ScriptError({
        message: "shared telemetry store has no read capability"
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

    return {
      inserted: inserted[0]?.value,
      updated: updated[0]?.value,
      deleted: deleted.length,
      logs: logs.items.filter((row) => row.message === LOG_MESSAGE).length,
      spans: spans.items.filter((row) => row.name === SPAN_NAME).length
    }
  })

  const result = yield* smoke.pipe(Effect.provide(appLayer), Effect.scoped)
  if (result.inserted !== "one" || result.updated !== "two" || result.deleted !== 0) {
    return yield* new ScriptError({
      message: `Bun PGlite CRUD failed: inserted=${result.inserted} updated=${result.updated} remaining=${result.deleted}`
    })
  }
  if (result.logs === 0 || result.spans === 0) {
    return yield* new ScriptError({
      message: `Bun PGlite shared telemetry rows missing: logs=${result.logs} spans=${result.spans}`
    })
  }
  console.log("pack-smoke-bun-pglite ok - CRUD and shared telemetry")
})

void program.pipe(
  Effect.provide(BunPlatformLayer),
  Effect.scoped,
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      console.error(Cause.pretty(cause))
      process.exitCode = 1
    })
  ),
  Effect.runPromise
)
