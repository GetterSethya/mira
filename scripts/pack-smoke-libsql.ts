import { LibsqlDatabase, NodePlatformLayer, TursoDatabase } from "@gettersethya/mira"
import { Cause, Data, Effect, FileSystem, Path, Schedule } from "effect"
import { SqlClient } from "effect/sql"

class ScriptError extends Data.TaggedError("ScriptError")<{
  readonly message: string
}> {}

const removeTempDir = (fs: FileSystem.FileSystem, dir: string) =>
  fs.remove(dir, { recursive: true, force: true }).pipe(
    Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 10 }),
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        console.warn(`pack libSQL temp cleanup failed: ${Cause.pretty(cause)}`)
      })
    )
  )

const program = Effect.gen(function* () {
  if (TursoDatabase !== LibsqlDatabase) {
    return yield* new ScriptError({
      message: "TursoDatabase is not the LibsqlDatabase alias"
    })
  }

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectory({ prefix: "mira-pack-libsql-" })
  const filename = path.join(dir, "libsql.db").replaceAll("\\", "/")

  const smoke = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE TABLE IF NOT EXISTS pack_smoke (id text primary key, value text)`
    yield* sql`INSERT OR REPLACE INTO pack_smoke (id, value) VALUES ('a', 'ok')`
    const rows = yield* sql<{ readonly id: string; readonly value: string }>`SELECT id, value FROM pack_smoke`
    if (rows.length !== 1 || rows[0]?.value !== "ok") {
      return yield* new ScriptError({
        message: `unexpected libSQL rows: count=${rows.length} value=${rows[0]?.value}`
      })
    }
    return rows
  })

  yield* Effect.gen(function* () {
    const rows = yield* smoke.pipe(
      Effect.provide(LibsqlDatabase({ url: `file:${filename}` }).layer),
      Effect.scoped
    )
    console.log(`pack-smoke-libsql ok - ${rows.length} row(s)`)
  }).pipe(Effect.ensuring(removeTempDir(fs, dir)))
})

void program.pipe(
  Effect.provide(NodePlatformLayer),
  Effect.scoped,
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      console.error(Cause.pretty(cause))
      process.exitCode = 1
    })
  ),
  Effect.runPromise
)
