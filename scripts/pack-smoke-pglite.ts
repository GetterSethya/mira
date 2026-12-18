import { createRequire } from "node:module"

import { NodePlatformLayer, PgliteDatabase } from "@gettersethya/mira"
import { Cause, Data, Effect, FileSystem } from "effect"
import { SqlClient } from "effect/sql"

class ScriptError extends Data.TaggedError("ScriptError")<{
  readonly message: string
}> {}

const errorMessage = (cause: unknown) =>
  cause instanceof Error ? cause.message : "unknown error"

const resolveEngine = Effect.gen(function* () {
  const miraEntry = yield* Effect.try({
    try: () => createRequire(import.meta.url).resolve("@gettersethya/mira"),
    catch: (cause) =>
      new ScriptError({ message: `cannot resolve @gettersethya/mira: ${errorMessage(cause)}` })
  })
  const resolveFromMira = createRequire(miraEntry)
  for (const pkg of ["@electric-sql/pglite", "@effect/sql-pglite"]) {
    yield* Effect.try({
      try: () => resolveFromMira.resolve(pkg),
      catch: (cause) =>
        new ScriptError({
          message: `cannot resolve ${pkg} from @gettersethya/mira: ${errorMessage(cause)}`
        })
    })
  }
})

const runCrud = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE IF NOT EXISTS pack_smoke (id text primary key, value text)`
  yield* sql`INSERT INTO pack_smoke (id, value) VALUES ('a', 'ok') ON CONFLICT (id) DO UPDATE SET value = 'ok'`
  const rows = yield* sql<{ readonly id: string; readonly value: string }>`SELECT id, value FROM pack_smoke`
  const version = yield* sql<{ readonly version: string }>`SELECT current_setting('server_version') AS version`
  return { rows, version: version[0]?.version ?? "" }
})

const program = Effect.gen(function* () {
  // PGlite is a regular dependency of the packed package. Resolve the engine from
  // the installed entry so a missing or peer-only install fails here.
  yield* resolveEngine

  const memory = yield* runCrud.pipe(
    Effect.provide(PgliteDatabase({ dataDir: "memory://" }).layer),
    Effect.scoped
  )
  if (memory.rows.length !== 1 || memory.rows[0]?.value !== "ok") {
    return yield* new ScriptError({ message: "memory CRUD failed" })
  }
  if (!memory.version.startsWith("18.")) {
    return yield* new ScriptError({ message: `unexpected server version: ${memory.version}` })
  }

  const argDir = process.argv[2]
  const fs = yield* FileSystem.FileSystem
  const dir =
    argDir !== undefined
      ? argDir
      : yield* fs.makeTempDirectoryScoped({ prefix: "mira-pack-pglite-" })

  const file = yield* runCrud.pipe(
    Effect.provide(PgliteDatabase({ dataDir: dir }).layer),
    Effect.scoped
  )
  if (file.rows.length !== 1 || file.rows[0]?.value !== "ok") {
    return yield* new ScriptError({ message: "file-backed CRUD failed" })
  }

  console.log(
    `pack-smoke-pglite ok - ${memory.version}, bundled engine, memory and file-backed CRUD`
  )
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
