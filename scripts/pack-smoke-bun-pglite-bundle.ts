import { PgliteDatabase } from "@gettersethya/mira"
import { Cause, Data, Effect } from "effect"
import { SqlClient } from "effect/sql"

class ScriptError extends Data.TaggedError("ScriptError")<{
  readonly message: string
}> {}

const program = Effect.gen(function* () {
  const dataDir = process.argv[2]
  if (dataDir === undefined || dataDir.length === 0) {
    return yield* new ScriptError({
      message: "usage: pack-smoke-bun-pglite-bundle.js <absolute-data-dir>"
    })
  }

  const rows = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* sql<{ readonly n: number }>`SELECT 1 AS n`
  }).pipe(
    Effect.provide(PgliteDatabase({ dataDir }).layer),
    Effect.scoped
  )

  const value = rows[0]?.n
  if (value !== 1) {
    return yield* new ScriptError({ message: `SELECT 1 returned ${String(value)}` })
  }
  console.log("pack-smoke-bun-pglite-bundle ok - 1")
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
