import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const enabled = process.env["MIRA_TEST_DOCKER"] === "1"
if (!enabled) {
  console.log("PGlite Docker smoke skipped: set MIRA_TEST_DOCKER=1")
  process.exit(0)
}

const repoRoot = join(import.meta.dirname, "..")
const dist = join(repoRoot, "packages", "mira", "dist")
const image = `mira-pglite-lock-smoke:${process.pid}`
const volume = `mira-pglite-lock-smoke-${process.pid}`
const context = mkdtempSync(join(tmpdir(), "mira-pglite-docker-"))

const child = String.raw`import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { Effect } from "effect"
import { SqlClient } from "effect/sql"

const [mode, dataDir, instanceId, forceRaw] = process.argv.slice(2)
const force = forceRaw === "force"
const { PgliteDatabase, forceUnlockPglite } = await import(
  pathToFileURL(join("/app/dist", "databases/pglite.js")).href
)

if (force) {
  forceUnlockPglite(dataDir, { force: true })
}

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

if (mode === "hold") {
  const gate = new Promise((resolve) => {
    process.on("SIGTERM", resolve)
    process.on("SIGINT", resolve)
  })
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* program
        console.log("READY " + process.pid)
        yield* Effect.promise(() => gate)
      }).pipe(Effect.provide(layer))
    )
  ).then(() => process.exit(0)).catch(fail)
} else if (mode === "clean") {
  Effect.runPromise(Effect.scoped(program.pipe(Effect.provide(layer))))
    .then(() => {
      console.log("CLEAN " + process.pid)
      process.exit(0)
    })
    .catch(fail)
} else {
  Effect.runPromise(Effect.scoped(program.pipe(Effect.provide(layer))))
    .then((rows) => {
      console.log("VERIFY " + rows.map((row) => String(row.v)).join(","))
      process.exit(0)
    })
    .catch(fail)
}
`

writeFileSync(
  join(context, "package.json"),
  [
    "{",
    '  "name": "mira-pglite-docker-smoke",',
    '  "private": true,',
    '  "type": "module",',
    '  "dependencies": {',
    '    "effect": "4.0.0",',
    '    "@effect/sql-pglite": "4.0.0",',
    '    "@electric-sql/pglite": "0.5.17"',
    "  }",
    "}"
  ].join("\n")
)
writeFileSync(
  join(context, "Dockerfile"),
  [
    "FROM node:24-bookworm-slim",
    "WORKDIR /app",
    "COPY package.json ./package.json",
    "RUN npm install --omit=dev --no-audit --no-fund",
    "COPY dist ./dist",
    "COPY child.mjs ./child.mjs",
    'ENTRYPOINT ["node", "child.mjs"]'
  ].join("\n")
)
cpSync(dist, join(context, "dist"), { recursive: true })
writeFileSync(join(context, "child.mjs"), child)

const docker = (args: ReadonlyArray<string>) =>
  execFileSync("docker", [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })

const runContainer = (name: string, args: ReadonlyArray<string>) =>
  docker(["run", "-d", "--name", name, "-v", `${volume}:/data`, image, ...args])

const waitFor = (name: string, marker: string) => {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    try {
      const output = docker(["logs", name])
      if (output.includes(marker)) return output
    } catch {
      // container still starting
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)
  }
  throw new Error(`timeout waiting for ${marker} in ${name}`)
}

const lockPresent = () => {
  try {
    const result = docker([
      "run",
      "--rm",
      "-v",
      `${volume}:/data`,
      "--entrypoint",
      "sh",
      image,
      "-c",
      "test -f /data/db.lock && echo yes || echo no"
    ])
    return result.includes("yes")
  } catch {
    return false
  }
}

try {
  console.log("Building the PGlite lock smoke image")
  docker(["build", "-q", "-t", image, context])
  docker(["volume", "create", volume])

  runContainer("mira-pglite-a", ["hold", "/data/db", "pinned", "no"])
  waitFor("mira-pglite-a", "READY")
  if (!lockPresent()) throw new Error("the lock is not on the mounted volume")

  const second = spawnSync(
    "docker",
    ["run", "--rm", "-v", `${volume}:/data`, image, "clean", "/data/db", "pinned", "no"],
    { encoding: "utf8" }
  )
  const secondOutput = `${second.stdout ?? ""}${second.stderr ?? ""}`
  if (second.status === 0 || !secondOutput.includes("LOCKED")) {
    throw new Error(`the second container did not fail closed: ${secondOutput}`)
  }

  docker(["kill", "mira-pglite-a"])
  docker(["rm", "-f", "mira-pglite-a"])
  if (!lockPresent()) throw new Error("hard kill did not leave a lock")

  const recovered = docker([
    "run",
    "--rm",
    "-v",
    `${volume}:/data`,
    image,
    "verify",
    "/data/db",
    "pinned",
    "force"
  ])
  if (!recovered.includes("VERIFY committed")) throw new Error("force recovery did not read the row")

  const clean = docker(["run", "--rm", "-v", `${volume}:/data`, image, "clean", "/data/db", "pinned", "no"])
  if (!clean.includes("CLEAN")) throw new Error("clean container did not close")
  if (lockPresent()) throw new Error("clean close left a lock")

  console.log("PGlite Docker lock smoke ok")
} finally {
  for (const name of ["mira-pglite-a"]) {
    try {
      docker(["rm", "-f", name])
    } catch {
      // already gone
    }
  }
  try {
    docker(["volume", "rm", "-f", volume])
  } catch {
    // already gone
  }
  rmSync(context, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
