import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { PgliteDatabase } from "@gettersethya/mira"
import { Cause, Effect, Exit, Layer } from "effect"
import { SqlClient } from "effect/sql"

const mode = process.argv[2]
if (mode !== "absent" && mode !== "present") {
  throw new Error(`usage: pack-smoke-pglite.ts <absent|present> [dataDir]`)
}

const expectInstallText =
  "Install @electric-sql/pglite and @effect/sql-pglite: pnpm add @electric-sql/pglite @effect/sql-pglite, or bun add @electric-sql/pglite @effect/sql-pglite"

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE IF NOT EXISTS pack_smoke (id text primary key, value text)`
  yield* sql`INSERT INTO pack_smoke (id, value) VALUES ('a', 'ok') ON CONFLICT (id) DO UPDATE SET value = 'ok'`
  const rows = yield* sql<{ readonly id: string; readonly value: string }>`SELECT id, value FROM pack_smoke`
  const version = yield* sql<{ readonly version: string }>`SELECT current_setting('server_version') AS version`
  return { rows, version: version[0]?.version ?? "" }
})

if (mode === "absent") {
  const exit = await Effect.runPromise(
    Effect.exit(Effect.scoped(Layer.build(PgliteDatabase({ dataDir: "memory://" }).layer)))
  )
  if (Exit.isSuccess(exit)) throw new Error("expected missing-peer layer build to fail")
  const reasons = exit.cause.reasons.filter(Cause.isDieReason)
  if (reasons.length === 0) throw new Error("missing-peer failure was not a defect")
  const rendered = Cause.pretty(exit.cause)
  if (!rendered.includes("PgliteConfigError")) throw new Error("expected PgliteConfigError defect")
  if (!rendered.includes(expectInstallText)) throw new Error("missing install command in PgliteConfigError")
  console.log("pack-smoke-pglite ok - absent install reports PgliteConfigError")
} else {
  const memory = await Effect.runPromise(Effect.scoped(program.pipe(Effect.provide(PgliteDatabase({ dataDir: "memory://" }).layer))))
  if (memory.rows.length !== 1 || memory.rows[0]?.value !== "ok") throw new Error("memory CRUD failed")
  if (!memory.version.startsWith("18.")) throw new Error(`unexpected server version: ${memory.version}`)

  const dir = process.argv[3] ?? mkdtempSync(join(tmpdir(), "mira-pack-pglite-"))
  const file = await Effect.runPromise(Effect.scoped(program.pipe(Effect.provide(PgliteDatabase({ dataDir: dir }).layer))))
  if (file.rows.length !== 1 || file.rows[0]?.value !== "ok") throw new Error("file-backed CRUD failed")
  if (dir !== process.argv[3]) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  console.log(`pack-smoke-pglite ok - ${memory.version}, memory and file-backed CRUD`)
}
