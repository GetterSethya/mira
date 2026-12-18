#!/usr/bin/env node
import { existsSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"

import { Effect } from "effect"

import {
  backupPglite,
  restorePglite,
  resumePgliteRestore,
  verifyPgliteDump,
  type MetadataPair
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

const fail = (message: string, code = 1) => {
  console.error(message)
  process.exitCode = code
}

const parseMetadata = (value: string): MetadataPair | undefined => {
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

const parse = (argv: ReadonlyArray<string>): Parsed | undefined => {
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
    if (!existsSync(`${dataDir}.restore-journal`)) {
      fail(`no restore journal at ${dataDir}.restore-journal`)
      return
    }
    const outcome = yield* resumePgliteRestore(dataDir, {
      cleanupPrevious: flags.has("--cleanup-previous"),
      continueSwap: flags.has("--continue-swap")
    })
    if (outcome._tag === "ok") {
      console.log(`restore resumed: ${outcome.result.dataDir}`)
      return
    }
    fail(`${outcome._tag}: ${outcome.reason}: ${outcome.message}`)
  })

const runResumeCommand = (parsed: Parsed) =>
  Effect.gen(function* () {
    const [dataDir] = parsed.positionals
    if (dataDir === undefined || parsed.positionals.length !== 1) {
      fail(USAGE, 2)
      return
    }
    return yield* runResume(dataDir, parsed.flags)
  })

const runBackup = (parsed: Parsed) =>
  Effect.gen(function* () {
    if (parsed.positionals.length !== 2) {
      fail(USAGE, 2)
      return
    }
    const [dataDir, outputFile] = parsed.positionals
    if (dataDir === undefined || outputFile === undefined) return
    const metadataValue = parsed.values.get("--metadata")
    const metadata = metadataValue === undefined ? undefined : parseMetadata(metadataValue)
    if (metadataValue !== undefined && metadata === undefined) {
      fail("--metadata must be <schemaTable>:<migrationsTable>", 2)
      return
    }
    mkdirSync(dirname(outputFile), { recursive: true })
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
      console.log(`backup ok: ${outcome.result.outputFile} (${outcome.result.bytes} bytes)`)
      return
    }
    fail(`${outcome._tag}: ${outcome.reason}: ${outcome.message}`)
  })

const runRestore = (parsed: Parsed) =>
  Effect.gen(function* () {
    if (parsed.flags.has("--resume")) return yield* runResumeCommand(parsed)
    if (parsed.positionals.length !== 2) {
      fail(USAGE, 2)
      return
    }
    const [dumpFile, dataDir] = parsed.positionals
    if (dumpFile === undefined || dataDir === undefined) return
    const metadataValue = parsed.values.get("--target-metadata")
    const targetMetadata = metadataValue === undefined ? undefined : parseMetadata(metadataValue)
    if (metadataValue !== undefined && targetMetadata === undefined) {
      fail("--target-metadata must be <schemaTable>:<migrationsTable>", 2)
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
      console.log(`restore ok: ${outcome.result.dataDir}`)
      return
    }
    fail(`${outcome._tag}: ${outcome.reason}: ${outcome.message}`)
  })

const runVerify = (parsed: Parsed) =>
  Effect.gen(function* () {
    const [dumpFile] = parsed.positionals
    if (dumpFile === undefined || parsed.positionals.length !== 1) {
      fail(USAGE, 2)
      return
    }
    const outcome = yield* verifyPgliteDump(dumpFile)
    if (outcome._tag === "ok") {
      console.log(parsed.flags.has("--json") ? `{"ok":true}` : "verify ok")
      return
    }
    fail(`${outcome._tag}: ${outcome.reason}: ${outcome.message}`)
  })

const runVersion = (parsed: Parsed) =>
  Effect.sync(() => {
    const [dataDir] = parsed.positionals
    if (dataDir === undefined || parsed.positionals.length !== 1) {
      fail(USAGE, 2)
      return
    }
    const marker = readPgliteMarker(dataDir)
    console.log(
      [
        `engine=${resolvePgliteEngineVersion() ?? "unknown"}`,
        `mira=${resolveMiraVersion()}`,
        `pgVersion=${readPglitePgVersion(dataDir) ?? "missing"}`,
        `marker=${marker.ok ? marker.marker.postgresVersion : marker.issue}`,
        `path=${pgliteMarkerPath(dataDir)}`
      ].join(" ")
    )
  })

const main = Effect.gen(function* () {
  if (process.argv.length <= 2 || process.argv.includes("--help")) {
    console.log(USAGE)
    return
  }
  const parsed = parse(process.argv.slice(2))
  if (parsed === undefined) {
    fail(USAGE, 2)
    return
  }
  for (const flag of [...parsed.flags, ...parsed.values.keys()]) {
    if (knownFlags.has(flag)) continue
    fail(`unknown flag: ${flag}`, 2)
    return
  }
  if (parsed.command === "backup") return yield* runBackup(parsed)
  if (parsed.command === "restore") return yield* runRestore(parsed)
  if (parsed.command === "verify") return yield* runVerify(parsed)
  if (parsed.command === "version") return yield* runVersion(parsed)
  fail(`unknown command: ${parsed.command}`, 2)
})

runCliProgram(main)
