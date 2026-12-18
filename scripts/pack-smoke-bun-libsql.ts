import { LibsqlDatabase, TursoDatabase } from "@gettersethya/mira"
import { BunPlatformLayer } from "@gettersethya/mira/bun"
import { Cause, Data, Effect, FileSystem, Path, Schedule, Schema } from "effect"
import { SqlClient } from "effect/sql"

class ScriptError extends Data.TaggedError("ScriptError")<{
  readonly message: string
}> {}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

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
  const directory = yield* fs.makeTempDirectory({ prefix: "mira-pack-bun-libsql-" })
  const filename = path.join(directory, "smoke.db").replaceAll("\\", "/")
  const layer = LibsqlDatabase({ url: `file:${filename}`, synchronous: "NORMAL" }).layer

  const smoke = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE TABLE smoke (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)`
    yield* sql`INSERT INTO smoke (name) VALUES (${"bun-packed"})`
    const rows = yield* sql`SELECT name FROM smoke`
    if (rows.length !== 1 || rows[0]?.["name"] !== "bun-packed") {
      return yield* new ScriptError({ message: `unexpected libSQL rows: ${encodeJson(rows)}` })
    }
  })

  yield* Effect.gen(function* () {
    yield* smoke.pipe(Effect.provide(layer), Effect.scoped)
    console.log("pack bun libsql smoke ok")
  }).pipe(Effect.ensuring(removeTempDir(fs, directory)))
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
