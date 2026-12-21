#!/usr/bin/env node
import { Console, Effect, FileSystem, Match, Path, Terminal } from "effect"

import {
  backupPglite,
  restorePglite,
  resumePgliteRestore,
  verifyPgliteDump
} from "@/databases/pglite-backup.js"
import {
  pgliteMarkerPath,
  readPgliteMarker,
  readPglitePgVersion,
  resolveMiraVersion,
  resolvePgliteEngineVersion
} from "@/databases/pglite-version.js"
import { runCliProgram } from "@/platforms/node-cli.js"

const USAGE = `Usage:
  mira-pglite-backup backup <dataDir> <outputFile> [--output-force] [--recover-stale] [--allow-version-mismatch] [--allow-unsafe-filesystem] [--instance-id <id>] [--metadata <schemaTable>:<migrationsTable>]
  mira-pglite-backup restore <dumpFile> <dataDir> [--replace] [--recover-stale] [--allow-version-mismatch] [--target-metadata <schemaTable>:<migrationsTable>] [--allow-unsafe-filesystem] [--instance-id <id>] [--cleanup-stale-staging]
  mira-pglite-backup restore --resume <dataDir> [--cleanup-previous] [--continue-swap]
  mira-pglite-backup verify <dumpFile> [--json]
  mira-pglite-backup version <dataDir>
  mira-pglite-backup --help`

const fail = (message: string, code = 1) =>
  Effect.gen(function* () {
    yield* Console.error(message)
    yield* Effect.sync(() => {
      process.exitCode = code
    })
  })

const parseMetadata = (value: string) => {
  const [schemaTable, migrationsTable] = value.split(":")
  if (schemaTable === undefined || migrationsTable === undefined) return undefined
  return { schemaTable, migrationsTable }
}

interface Parsed {
  readonly command: string
  readonly positionals: ReadonlyArray<string>
  readonly flags: ReadonlySet<string>
  readonly values: ReadonlyMap<string, string>
}

const parse = (argv: ReadonlyArray<string>) => {
  const [command, ...rest] = argv
  if (command === undefined || command.startsWith("-")) return undefined
  const positionals: Array<string> = []
  const flags = new Set<string>()
  const values = new Map<string, string>()
  const valueFlags = new Set(["--instance-id", "--metadata", "--target-metadata"])
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    if (arg === undefined) continue
    if (arg === "--") {
      positionals.push(...rest.slice(index + 1))
      break
    }
    if (!arg.startsWith("--")) {
      positionals.push(arg)
      continue
    }
    if (!valueFlags.has(arg)) {
      flags.add(arg)
      continue
    }
    const next = rest[index + 1]
    if (next === undefined) return undefined
    values.set(arg, next)
    index += 1
  }
  return { command, positionals, flags, values }
}

const knownFlags = new Set([
  "--output-force",
  "--recover-stale",
  "--allow-version-mismatch",
  "--allow-unsafe-filesystem",
  "--instance-id",
  "--metadata",
  "--target-metadata",
  "--cleanup-stale-staging",
  "--cleanup-previous",
  "--continue-swap",
  "--replace",
  "--resume",
  "--json"
])

const runResume = (dataDir: string, flags: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const journalPresent = yield* fs.exists(`${dataDir}.restore-journal`).pipe(
      Effect.catchTag("PlatformError", () => Effect.succeed(false))
    )
    if (!journalPresent) {
      yield* fail(`no restore journal at ${dataDir}.restore-journal`)
      return
    }
    const outcome = yield* resumePgliteRestore(dataDir, {
      cleanupPrevious: flags.has("--cleanup-previous"),
      continueSwap: flags.has("--continue-swap")
    })
    if (outcome._tag === "ok") {
      const terminal = yield* Terminal.Terminal
      yield* terminal.display(`restore resumed: ${outcome.result.dataDir}\n`)
      return
    }
    yield* fail(`${outcome._tag}: ${outcome.reason}: ${outcome.message}`)
  })

const runResumeCommand = (parsed: Parsed) =>
  Effect.gen(function* () {
    const [dataDir] = parsed.positionals
    if (dataDir === undefined || parsed.positionals.length !== 1) {
      yield* fail(USAGE, 2)
      return
    }
    return yield* runResume(dataDir, parsed.flags)
  })

const runBackup = (parsed: Parsed) =>
  Effect.gen(function* () {
    if (parsed.positionals.length !== 2) {
      yield* fail(USAGE, 2)
      return
    }
    const [dataDir, outputFile] = parsed.positionals
    if (dataDir === undefined || outputFile === undefined) return
    const metadataValue = parsed.values.get("--metadata")
    const metadata = metadataValue === undefined ? undefined : parseMetadata(metadataValue)
    if (metadataValue !== undefined && metadata === undefined) {
      yield* fail("--metadata must be <schemaTable>:<migrationsTable>", 2)
      return
    }
    const fs = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    yield* fs.makeDirectory(pathSvc.dirname(outputFile), { recursive: true })
    const instanceId = parsed.values.get("--instance-id")
    const outcome = yield* backupPglite({
      dataDir,
      outputFile,
      outputForce: parsed.flags.has("--output-force"),
      recoverStale: parsed.flags.has("--recover-stale"),
      allowVersionMismatch: parsed.flags.has("--allow-version-mismatch"),
      allowUnsafeFilesystem: parsed.flags.has("--allow-unsafe-filesystem"),
      ...(instanceId === undefined ? {} : { instanceId }),
      ...(metadata === undefined ? {} : { metadata })
    })
    if (outcome._tag === "ok") {
      const terminal = yield* Terminal.Terminal
      yield* terminal.display(
        `backup ok: ${outcome.result.outputFile} (${outcome.result.bytes} bytes)\n`
      )
      return
    }
    yield* fail(`${outcome._tag}: ${outcome.reason}: ${outcome.message}`)
  })

const runRestore = (parsed: Parsed) =>
  Effect.gen(function* () {
    if (parsed.flags.has("--resume")) return yield* runResumeCommand(parsed)
    if (parsed.positionals.length !== 2) {
      yield* fail(USAGE, 2)
      return
    }
    const [dumpFile, dataDir] = parsed.positionals
    if (dumpFile === undefined || dataDir === undefined) return
    const metadataValue = parsed.values.get("--target-metadata")
    const targetMetadata = metadataValue === undefined ? undefined : parseMetadata(metadataValue)
    if (metadataValue !== undefined && targetMetadata === undefined) {
      yield* fail("--target-metadata must be <schemaTable>:<migrationsTable>", 2)
      return
    }
    const instanceId = parsed.values.get("--instance-id")
    const outcome = yield* restorePglite({
      dumpFile,
      dataDir,
      replace: parsed.flags.has("--replace"),
      recoverStale: parsed.flags.has("--recover-stale"),
      allowVersionMismatch: parsed.flags.has("--allow-version-mismatch"),
      allowUnsafeFilesystem: parsed.flags.has("--allow-unsafe-filesystem"),
      ...(instanceId === undefined ? {} : { instanceId }),
      ...(targetMetadata === undefined ? {} : { targetMetadata }),
      cleanupStaleStaging: parsed.flags.has("--cleanup-stale-staging")
    })
    if (outcome._tag === "ok") {
      const terminal = yield* Terminal.Terminal
      yield* terminal.display(`restore ok: ${outcome.result.dataDir}\n`)
      return
    }
    yield* fail(`${outcome._tag}: ${outcome.reason}: ${outcome.message}`)
  })

const runVerify = (parsed: Parsed) =>
  Effect.gen(function* () {
    const [dumpFile] = parsed.positionals
    if (dumpFile === undefined || parsed.positionals.length !== 1) {
      yield* fail(USAGE, 2)
      return
    }
    const outcome = yield* verifyPgliteDump(dumpFile)
    if (outcome._tag === "ok") {
      const terminal = yield* Terminal.Terminal
      yield* terminal.display(
        `${parsed.flags.has("--json") ? `{"ok":true}` : "verify ok"}\n`
      )
      return
    }
    yield* fail(`${outcome._tag}: ${outcome.reason}: ${outcome.message}`)
  })

const runVersion = (parsed: Parsed) =>
  Effect.gen(function* () {
    const [dataDir] = parsed.positionals
    if (dataDir === undefined || parsed.positionals.length !== 1) {
      yield* fail(USAGE, 2)
      return
    }
    const marker = readPgliteMarker(dataDir)
    const terminal = yield* Terminal.Terminal
    yield* terminal.display(
      `${[
        `engine=${resolvePgliteEngineVersion() ?? "unknown"}`,
        `mira=${resolveMiraVersion()}`,
        `pgVersion=${readPglitePgVersion(dataDir) ?? "missing"}`,
        `marker=${marker.ok ? marker.marker.postgresVersion : marker.issue}`,
        `path=${pgliteMarkerPath(dataDir)}`
      ].join(" ")}\n`
    )
  })

const firstUnknownFlag = (parsed: Parsed) =>
  [...parsed.flags, ...parsed.values.keys()].find((flag) => !knownFlags.has(flag))

const runCommand = (parsed: Parsed) =>
  Match.value(parsed.command).pipe(
    Match.when("backup", () => runBackup(parsed)),
    Match.when("restore", () => runRestore(parsed)),
    Match.when("verify", () => runVerify(parsed)),
    Match.when("version", () => runVersion(parsed)),
    Match.orElse(() => fail(`unknown command: ${parsed.command}`, 2))
  )

const runParsed = (parsed: Parsed) =>
  Match.value(firstUnknownFlag(parsed)).pipe(
    Match.when(undefined, () => runCommand(parsed)),
    Match.orElse((flag) => fail(`unknown flag: ${flag}`, 2))
  )

const parseArguments = (argv: ReadonlyArray<string>) =>
  Match.value(parse(argv)).pipe(
    Match.when(undefined, () => fail(USAGE, 2)),
    Match.orElse((parsed) => runParsed(parsed))
  )

const main = Match.value(process.argv).pipe(
  Match.when(
    (argv) => argv.length <= 2 || argv.includes("--help"),
    () =>
      Effect.gen(function* () {
        const terminal = yield* Terminal.Terminal
        yield* terminal.display(`${USAGE}\n`)
      })
  ),
  Match.orElse((argv) => parseArguments(argv.slice(2)))
)

runCliProgram(
  main.pipe(Effect.catchTag("PlatformError", (error) => fail(error.message, 1)))
)
