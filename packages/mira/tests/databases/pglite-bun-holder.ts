import { writeFileSync } from "node:fs"

import { Effect } from "effect"
import { SqlClient } from "effect/sql"

import { PgliteDatabase } from "@/databases/pglite.js"

const [dataDir, readyPath] = process.argv.slice(2)

if (dataDir === undefined || readyPath === undefined) {
  console.log("LOCKED missing arguments")
  process.exit(2)
}

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("CREATE TABLE IF NOT EXISTS bun_pglite (id int primary key, v text)")
  yield* sql.unsafe("INSERT INTO bun_pglite VALUES (1, 'bun') ON CONFLICT (id) DO UPDATE SET v = 'bun'")
  writeFileSync(readyPath, `READY ${process.pid}`)
  yield* Effect.promise(
    () =>
      new Promise<void>((resolve) => {
        process.on("SIGTERM", resolve)
        process.on("SIGINT", resolve)
      })
  )
})

try {
  await Effect.runPromise(
    Effect.scoped(program.pipe(Effect.provide(PgliteDatabase({ dataDir }).layer)))
  )
  process.exit(0)
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.log(`LOCKED ${message.split("\n")[0]}`)
  process.exit(1)
}
