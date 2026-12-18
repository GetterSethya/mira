import { mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const source = String.raw`import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { Cause, Effect } from "effect"
import { SqlClient } from "effect/sql"

const dist = process.env["MIRA_PGLITE_DIST"]
if (dist === undefined || dist.length === 0) {
  console.log("ERROR setup MIRA_PGLITE_DIST is missing")
  process.exit(2)
}

const [mode, dataDir, holdMsRaw, instanceId] = process.argv.slice(2)
const holdMs = Number(holdMsRaw ?? "600")
const { PgliteDatabase } = await import(pathToFileURL(join(dist, "databases/pglite.js")).href)
const layer = PgliteDatabase({
  dataDir,
  ...(instanceId === undefined || instanceId.length === 0 ? {} : { instanceId }),
  closeTimeoutMs: 5_000
}).layer

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("CREATE TABLE IF NOT EXISTS kill_probe (id int primary key, v text)")
  yield* sql.unsafe("INSERT INTO kill_probe VALUES (1, 'committed') ON CONFLICT (id) DO UPDATE SET v = 'committed'")
  return yield* sql.unsafe("SELECT id, v FROM kill_probe")
})

const fail = (error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.log("LOCKED " + message.split("\n")[0])
  process.exit(1)
}

const run = (onSuccess) =>
  program.pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() => Effect.sync(onSuccess)),
    Effect.catchCause((cause) => Effect.sync(() => fail(Cause.squash(cause)))),
    Effect.runPromise
  )

if (mode === "hold") {
  const gate = new Promise((resolve) => {
    process.on("SIGTERM", resolve)
    process.on("SIGINT", resolve)
  })
  await Effect.gen(function* () {
    yield* program
    console.log("READY " + process.pid)
    yield* Effect.promise(() => gate)
  }).pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() => Effect.sync(() => process.exit(0))),
    Effect.catchCause((cause) => Effect.sync(() => fail(Cause.squash(cause)))),
    Effect.runPromise
  )
} else if (mode === "clean") {
  await run(() => {
    console.log("CLEAN " + process.pid)
    process.exit(0)
  })
} else if (mode === "verify") {
  await program.pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap((rows) =>
      Effect.sync(() => {
        console.log("VERIFY " + rows.map((row) => String(row.v)).join(","))
        process.exit(0)
      })
    ),
    Effect.catchCause((cause) => Effect.sync(() => fail(Cause.squash(cause)))),
    Effect.runPromise
  )
} else {
  await Effect.gen(function* () {
    yield* program
    console.log("HELD " + process.pid)
    yield* Effect.sleep(holdMs)
  }).pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() => Effect.sync(() => process.exit(0))),
    Effect.catchCause((cause) => Effect.sync(() => fail(Cause.squash(cause)))),
    Effect.runPromise
  )
}
`

export const makePgliteChild = () => {
  const dir = mkdtempSync(join(import.meta.dirname, ".pglite-child-"))
  const file = join(dir, "child.ts")
  writeFileSync(file, source)
  return { dir, file }
}
