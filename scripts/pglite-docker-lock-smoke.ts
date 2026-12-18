import { NodeServices } from "@effect/platform-node"
import { Cause, Data, Effect, FileSystem, Path, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

class ScriptError extends Data.TaggedError("ScriptError")<{ readonly message: string }> {}

const containerName = "mira-pglite-a"

const combinedOutput = (captured: { readonly stdout: string; readonly stderr: string }) =>
  `${captured.stdout}${captured.stderr}`

const captureDocker = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const command = ChildProcess.make("docker", args, { stdout: "pipe", stderr: "pipe" })
    const captured = yield* Effect.gen(function* () {
      const handle = yield* spawner.spawn(command)
      return yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode
        ],
        { concurrency: 3 }
      )
    }).pipe(Effect.scoped)
    return {
      exitCode: captured[2],
      stdout: captured[0],
      stderr: captured[1]
    }
  })

const runDocker = (args: ReadonlyArray<string>) =>
  captureDocker(args).pipe(
    Effect.filterOrFail(
      (captured) => captured.exitCode === 0,
      (captured) =>
        new ScriptError({
          message: `docker ${args.join(" ")} failed with exit code ${captured.exitCode}: ${combinedOutput(captured)}`
        })
    )
  )

const waitForMarker = (input: { readonly name: string; readonly marker: string }) =>
  Effect.gen(function* () {
    const deadline = Date.now() + 120_000
    let lastError: string | undefined
    while (Date.now() < deadline) {
      const poll = yield* captureDocker(["logs", input.name]).pipe(
        Effect.map((captured) => {
          const output = combinedOutput(captured)
          const found = captured.exitCode === 0 && output.includes(input.marker)
          const error =
            captured.exitCode === 0
              ? undefined
              : `docker logs ${input.name} failed with exit code ${captured.exitCode}: ${output}`
          return { found, error }
        }),
        Effect.catchCause((cause) =>
          Effect.succeed({ found: false, error: Cause.pretty(cause) })
        )
      )
      if (poll.found) return
      if (poll.error !== undefined) lastError = poll.error
      yield* Effect.sleep("250 millis")
    }
    return yield* new ScriptError({
      message: `timeout waiting for ${input.marker} in ${input.name}: ${String(lastError)}`
    })
  })

const lockPresent = (input: { readonly volume: string; readonly image: string }) =>
  captureDocker([
    "run",
    "--rm",
    "-v",
    `${input.volume}:/data`,
    "--entrypoint",
    "sh",
    input.image,
    "-c",
    "test -f /data/db.lock && echo yes || echo no"
  ]).pipe(
    Effect.flatMap((captured) => {
      if (captured.exitCode !== 0) {
        return Effect.sync(() => {
          console.warn(
            `lock check command failed with exit code ${captured.exitCode}: ${combinedOutput(captured)}`
          )
          return false
        })
      }
      return Effect.succeed(combinedOutput(captured).includes("yes"))
    }),
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        console.warn(`lock check failed: ${Cause.pretty(cause)}`)
        return false
      })
    )
  )

const cleanupDocker = (volume: string) =>
  Effect.gen(function* () {
    yield* runDocker(["rm", "-f", containerName]).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          console.warn(`docker rm failed for ${containerName}: ${Cause.pretty(cause)}`)
        })
      )
    )
    yield* runDocker(["volume", "rm", "-f", volume]).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          console.warn(`docker volume cleanup failed for ${volume}: ${Cause.pretty(cause)}`)
        })
      )
    )
  })

const child = String.raw`import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { Cause, Effect } from "effect"
import { SqlClient } from "effect/sql"

const [mode, dataDir, instanceId, forceRaw] = process.argv.slice(2)
const force = forceRaw === "force"

const fail = (error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.log("LOCKED " + message.split("\n")[0])
  process.exitCode = 1
}

const main = Effect.gen(function* () {
  const { PgliteDatabase, forceUnlockPglite } = yield* Effect.tryPromise({
    try: () => import(pathToFileURL(join("/app/dist", "databases/pglite.js")).href),
    catch: (error) => error
  })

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

  const executeMode = Effect.gen(function* () {
    if (mode === "hold") {
      yield* program
      yield* Effect.sync(() => console.log("READY " + process.pid))
      const gate = new Promise((resolve) => {
        process.on("SIGTERM", resolve)
        process.on("SIGINT", resolve)
      })
      yield* Effect.promise(() => gate)
      return
    }
    const rows = yield* program
    if (mode === "clean") {
      yield* Effect.sync(() => console.log("CLEAN " + process.pid))
      return
    }
    yield* Effect.sync(() =>
      console.log("VERIFY " + rows.map((row) => String(row.v)).join(","))
    )
  })

  yield* executeMode.pipe(Effect.provide(layer), Effect.scoped)
})

void main.pipe(
  Effect.catchCause((cause) => Effect.sync(() => fail(Cause.squash(cause)))),
  Effect.runPromise
)
`

const program = Effect.gen(function* () {
  if (process.env["MIRA_TEST_DOCKER"] !== "1") {
    console.log("PGlite Docker smoke skipped: set MIRA_TEST_DOCKER=1")
    return
  }

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const dist = path.join(repoRoot, "packages", "mira", "dist")
  const image = `mira-pglite-lock-smoke:${process.pid}`
  const volume = `mira-pglite-lock-smoke-${process.pid}`
  const context = yield* fs.makeTempDirectoryScoped({ prefix: "mira-pglite-docker-" })

  yield* fs.writeFileString(
    path.join(context, "package.json"),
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
  yield* fs.writeFileString(
    path.join(context, "Dockerfile"),
    [
      "FROM node:24-bookworm-slim",
      "WORKDIR /app",
      "COPY package.json ./package.json",
      "RUN npm install --omit=dev --no-audit --no-fund",
      "COPY dist ./dist",
      "COPY child.ts ./child.ts",
      'ENTRYPOINT ["node", "child.ts"]'
    ].join("\n")
  )
  yield* fs.copy(dist, path.join(context, "dist"))
  yield* fs.writeFileString(path.join(context, "child.ts"), child)

  const smoke = Effect.gen(function* () {
    console.log("Building the PGlite lock smoke image")
    yield* runDocker(["build", "-q", "-t", image, context])
    yield* runDocker(["volume", "create", volume])

    yield* runDocker([
      "run",
      "-d",
      "--name",
      containerName,
      "-v",
      `${volume}:/data`,
      image,
      "hold",
      "/data/db",
      "pinned",
      "no"
    ])
    yield* waitForMarker({ name: containerName, marker: "READY" })
    if (!(yield* lockPresent({ volume, image }))) {
      return yield* new ScriptError({ message: "the lock is not on the mounted volume" })
    }

    const second = yield* captureDocker([
      "run",
      "--rm",
      "-v",
      `${volume}:/data`,
      image,
      "clean",
      "/data/db",
      "pinned",
      "no"
    ])
    const secondOutput = combinedOutput(second)
    if (second.exitCode === 0 || !secondOutput.includes("LOCKED")) {
      return yield* new ScriptError({
        message: `the second container did not fail closed: ${secondOutput}`
      })
    }

    yield* runDocker(["kill", containerName])
    yield* runDocker(["rm", "-f", containerName])
    if (!(yield* lockPresent({ volume, image }))) {
      return yield* new ScriptError({ message: "hard kill did not leave a lock" })
    }

    const recovered = yield* runDocker([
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
    if (!combinedOutput(recovered).includes("VERIFY committed")) {
      return yield* new ScriptError({ message: "force recovery did not read the row" })
    }

    const clean = yield* runDocker([
      "run",
      "--rm",
      "-v",
      `${volume}:/data`,
      image,
      "clean",
      "/data/db",
      "pinned",
      "no"
    ])
    if (!combinedOutput(clean).includes("CLEAN")) {
      return yield* new ScriptError({ message: "clean container did not close" })
    }
    if (yield* lockPresent({ volume, image })) {
      return yield* new ScriptError({ message: "clean close left a lock" })
    }

    console.log("PGlite Docker lock smoke ok")
  })

  yield* smoke.pipe(Effect.ensuring(cleanupDocker(volume)))
}).pipe(Effect.scoped)

void program.pipe(
  Effect.provide(NodeServices.layer),
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      console.error(Cause.pretty(cause))
      process.exitCode = 1
    })
  ),
  Effect.runPromise
)
