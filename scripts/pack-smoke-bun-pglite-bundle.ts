import { PgliteDatabase } from "@gettersethya/mira"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"

const dataDir = process.argv[2]
if (dataDir === undefined || dataDir.length === 0) {
  throw new Error("usage: pack-smoke-bun-pglite-bundle.js <absolute-data-dir>")
}

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly n: number }>`SELECT 1 AS n`
  return rows[0]?.n
})

try {
  const value = await Effect.runPromise(Effect.scoped(program.pipe(Effect.provide(PgliteDatabase({ dataDir }).layer))))
  if (value !== 1) throw new Error(`SELECT 1 returned ${String(value)}`)
  console.log("pack-smoke-bun-pglite-bundle ok - 1")
} catch (error) {
  console.error(error)
  process.exit(1)
}
