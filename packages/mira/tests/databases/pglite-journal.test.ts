import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { expect } from "vitest"

import { resumePgliteRestore } from "@/databases/pglite-backup.js"
import { writePgliteMarker } from "@/databases/pglite-version.js"

const root = mkdtempSync(join(tmpdir(), "mira-pglite-journal-"))
let sequence = 0
const nextDir = () => {
  sequence += 1
  return join(root, `case-${sequence}`)
}

type Phase = "prepared" | "staged" | "target-moved" | "swapping" | "swapped" | "complete" | "verified" | "rolling-back" | "failed"

const JournalSchema = Schema.Struct({
  v: Schema.Literal(1),
  token: Schema.String,
  target: Schema.String,
  staging: Schema.String,
  previous: Schema.String,
  phase: Schema.Literals(["prepared", "staged", "target-moved", "swapping", "swapped", "complete", "verified", "rolling-back", "failed"]),
  dumpFile: Schema.String,
  sidecarFile: Schema.String,
  metadata: Schema.Struct({ schemaTable: Schema.String, migrationsTable: Schema.String })
})
const encodeJournal = Schema.encodeSync(Schema.fromJsonString(JournalSchema))

const cluster = async (dir: string, tokenValue: string) => {
  mkdirSync(dir, { recursive: true })
  const engine = await PGlite.create({ dataDir: dir })
  await engine.query("SELECT 1")
  await engine.close()
  writePgliteMarker(dir, {
    engineVersion: "0.5.17",
    postgresVersion: "18.7",
    pgVersion: "18",
    miraVersion: "0.1.0-alpha.38",
    createdAt: "2026-11-30T00:00:00.000Z"
  })
  writeFileSync(join(dir, ".mira-restore-token"), tokenValue)
}

const journal = (
  target: string,
  staging: string,
  previous: string,
  phase: Phase,
  tokenValue: string
) => {
  const value = {
    v: 1 as const,
    token: tokenValue,
    target,
    staging,
    previous,
    phase,
    dumpFile: join(root, "dump.gz"),
    sidecarFile: join(root, "dump.gz.mira-version.json"),
    metadata: { schemaTable: "_collections", migrationsTable: "_migrations" }
  }
  writeFileSync(`${target}.restore-journal`, encodeJournal(value))
}

const enabled = process.env["MIRA_PGLITE_E2E"] === "1"
const describeE2E = enabled ? describe : describe.skip

describeE2E("PGlite restore journal", () => {
  it.live("removes staging at prepared", () =>
    Effect.gen(function* () {
      const target = nextDir()
      const staging = `${target}.restore-a`
      const previous = `${target}.previous-a`
      yield* Effect.promise(() => cluster(target, "token-a"))
      mkdirSync(staging)
      journal(target, staging, previous, "prepared", "token-a")
      const outcome = yield* Effect.promise(() => resumePgliteRestore(target))
      expect(outcome._tag).toBe("ok")
      expect(existsSync(staging)).toBe(false)
    }).pipe(Effect.timeout("60 seconds")), 120_000)

  it.live("rolls back at staged by default", () =>
    Effect.gen(function* () {
      const target = nextDir()
      const staging = `${target}.restore-b`
      const previous = `${target}.previous-b`
      yield* Effect.promise(() => cluster(staging, "token-b"))
      yield* Effect.promise(() => cluster(previous, "token-b"))
      journal(target, staging, previous, "staged", "token-b")
      const outcome = yield* Effect.promise(() => resumePgliteRestore(target))
      expect(outcome._tag).toBe("ok")
      expect(existsSync(target)).toBe(true)
    }).pipe(Effect.timeout("60 seconds")), 120_000)

  it.live("continues the swap at staged with continueSwap", () =>
    Effect.gen(function* () {
      const target = nextDir()
      const staging = `${target}.restore-c`
      const previous = `${target}.previous-c`
      yield* Effect.promise(() => cluster(staging, "token-c"))
      yield* Effect.promise(() => cluster(previous, "token-c"))
      journal(target, staging, previous, "staged", "token-c")
      const outcome = yield* Effect.promise(() => resumePgliteRestore(target, { continueSwap: true }))
      expect(outcome._tag).toBe("ok")
      expect(existsSync(target)).toBe(true)
    }).pipe(Effect.timeout("60 seconds")), 120_000)

  it.live("completes a target-moved swap", () =>
    Effect.gen(function* () {
      const target = nextDir()
      const staging = `${target}.restore-d`
      const previous = `${target}.previous-d`
      yield* Effect.promise(() => cluster(staging, "token-d"))
      yield* Effect.promise(() => cluster(previous, "token-d"))
      journal(target, staging, previous, "target-moved", "token-d")
      const outcome = yield* Effect.promise(() => resumePgliteRestore(target))
      expect(outcome._tag).toBe("ok")
      expect(existsSync(target)).toBe(true)
    }).pipe(Effect.timeout("60 seconds")), 120_000)

  it.live("verifies swapping with the target present", () =>
    Effect.gen(function* () {
      const target = nextDir()
      const staging = `${target}.restore-e`
      const previous = `${target}.previous-e`
      yield* Effect.promise(() => cluster(target, "token-e"))
      yield* Effect.promise(() => cluster(previous, "token-e"))
      journal(target, staging, previous, "swapping", "token-e")
      const outcome = yield* Effect.promise(() => resumePgliteRestore(target))
      expect(outcome._tag).toBe("ok")
    }).pipe(Effect.timeout("60 seconds")), 120_000)

  it.live("cleans previous at complete", () =>
    Effect.gen(function* () {
      const target = nextDir()
      const staging = `${target}.restore-f`
      const previous = `${target}.previous-f`
      yield* Effect.promise(() => cluster(target, "token-f"))
      yield* Effect.promise(() => cluster(previous, "token-f"))
      journal(target, staging, previous, "complete", "token-f")
      const outcome = yield* Effect.promise(() => resumePgliteRestore(target, { cleanupPrevious: true }))
      expect(outcome._tag).toBe("ok")
      expect(existsSync(previous)).toBe(false)
    }).pipe(Effect.timeout("60 seconds")), 120_000)

  it.live("refuses a missing journal", () =>
    Effect.gen(function* () {
      const target = nextDir()
      const outcome = yield* Effect.promise(() => resumePgliteRestore(target))
      expect(outcome._tag).toBe("refused")
      if (outcome._tag === "refused") expect(outcome.reason).toBe("journal-invalid")
    }).pipe(Effect.timeout("30 seconds")), 60_000)
})

process.on("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 10 }))
