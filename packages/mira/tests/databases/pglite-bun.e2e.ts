import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Effect } from "effect"
import { SqlClient } from "effect/sql"

import { PgliteDatabase } from "@/databases/pglite.js"
import { PgliteConfigError } from "@/databases/pglite-lock.js"

const root = mkdtempSync(join(tmpdir(), "mira-bun-pglite-"))
const holder = join(import.meta.dirname, "pglite-bun-holder.ts")

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("CREATE TABLE IF NOT EXISTS bun_pglite (id int primary key, v text)")
  yield* sql.unsafe("INSERT INTO bun_pglite VALUES (1, 'bun') ON CONFLICT (id) DO UPDATE SET v = 'bun'")
  return yield* sql.unsafe<{ readonly id: number; readonly v: string }>(
    "SELECT id, v FROM bun_pglite"
  )
})

const waitReady = async (child: ReturnType<typeof Bun.spawn>, path: string) => {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (await Bun.file(path).exists()) return await Bun.file(path).text()
    await Bun.sleep(100)
  }
  throw new Error("timeout waiting for the Bun holder")
}

try {
  const dir = join(root, "file")
  const rows = await Effect.runPromise(
    Effect.scoped(program.pipe(Effect.provide(PgliteDatabase({ dataDir: dir }).layer)))
  )
  if (rows[0]?.v !== "bun") throw new Error("file-backed row mismatch")

  const memoryRows = await Effect.runPromise(
    Effect.scoped(program.pipe(Effect.provide(PgliteDatabase({}).layer)))
  )
  if (memoryRows[0]?.v !== "bun") throw new Error("memory row mismatch")

  let rejected = false
  try {
    PgliteDatabase({ dataDir: "idb://db" })
  } catch (error) {
    rejected = error instanceof PgliteConfigError
  }
  if (!rejected) throw new Error("idb:// was not rejected")

  const lockDir = join(root, "lock")
  const ready = join(root, "ready.txt")
  const first = Bun.spawn([process.execPath, holder, lockDir, ready], {
    stdout: "pipe",
    stderr: "pipe"
  })
  await waitReady(first, ready)
  const second = Bun.spawn([process.execPath, holder, lockDir, join(root, "second.txt")], {
    stdout: "pipe",
    stderr: "pipe"
  })
  const secondExit = await second.exited
  const secondOutput = await new Response(second.stdout).text()
  if (secondExit !== 1 || !secondOutput.includes("LOCKED")) {
    throw new Error(`second Bun process did not fail closed: ${secondExit} ${secondOutput}`)
  }
  first.kill()
  await first.exited
  console.log(`bun pglite smoke ok: ${rows.length} row(s)`)
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
