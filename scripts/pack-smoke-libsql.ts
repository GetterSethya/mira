import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { LibsqlDatabase } from "@gettersethya/mira"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"

const dir = mkdtempSync(join(tmpdir(), "mira-pack-libsql-"))
const filename = join(dir, "libsql.db").replaceAll("\\", "/")
const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE IF NOT EXISTS pack_smoke (id text primary key, value text)`
  yield* sql`INSERT OR REPLACE INTO pack_smoke (id, value) VALUES ('a', 'ok')`
  const rows = yield* sql<{ readonly id: string; readonly value: string }>`SELECT id, value FROM pack_smoke`
  return rows
})

const rows = await Effect.runPromise(
  Effect.scoped(program.pipe(Effect.provide(LibsqlDatabase({ url: `file:${filename}` }).layer)))
)
console.log(`pack-smoke-libsql ok - ${rows.length} row(s)`)
