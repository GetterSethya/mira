import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { describe, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { expect } from "vitest"

import { PgliteDatabase } from "@/databases/pglite.js"
import { pgliteMarkerPath, readPgliteMarker, writePgliteMarker } from "@/databases/pglite-version.js"

const root = mkdtempSync(join(tmpdir(), "mira-pglite-marker-fixture-"))
let sequence = 0
const nextDir = () => {
  sequence += 1
  return join(root, `case-${sequence}`)
}

const enabled = process.env["MIRA_PGLITE_E2E"] === "1"
const describeE2E = enabled ? describe : describe.skip

const boot = (dataDir: string, allowUnmarkedAdopt = false) =>
  Effect.scoped(
    Effect.gen(function* () {
      const ctx = yield* Layer.build(
        PgliteDatabase({
          dataDir,
          ...(allowUnmarkedAdopt ? { allowUnmarkedAdopt: true } : {})
        }).layer
      )
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`SELECT 1`
      }).pipe(Effect.provide(ctx))
    })
  )

const rawCluster = async (dataDir: string) => {
  const engine = await PGlite.create({ dataDir })
  await engine.query("SELECT 1")
  await engine.close()
}

describeE2E("PGlite marker fixtures", () => {
  it.live(
    "writes a marker after a fresh cluster boot",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        yield* boot(dir).pipe(Effect.timeout("60 seconds"))
        const marker = readPgliteMarker(dir)
        expect(marker.ok).toBe(true)
        if (marker.ok) {
          expect(marker.marker.pgVersion).toBe("18")
          expect(marker.marker.engineVersion).toBe("0.5.17")
        }
      }),
    120_000
  )

  it.live(
    "adopts a #80-era markerless directory with allowUnmarkedAdopt",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        yield* Effect.promise(() => rawCluster(dir))
        rmSync(pgliteMarkerPath(dir), { force: true })
        expect(readPgliteMarker(dir)).toEqual({ ok: false, issue: "missing" })
        yield* boot(dir, true).pipe(Effect.timeout("60 seconds"))
        const marker = readPgliteMarker(dir)
        expect(marker.ok).toBe(true)
        if (marker.ok) expect(marker.marker.adoptedAt).toBeDefined()
      }),
    120_000
  )

  it.live(
    "refuses a markerless directory without allowUnmarkedAdopt",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        yield* Effect.promise(() => rawCluster(dir))
        rmSync(pgliteMarkerPath(dir), { force: true })
        const exit = yield* Effect.exit(boot(dir).pipe(Effect.timeout("30 seconds")))
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(exit.cause.reasons.some(Cause.isDieReason)).toBe(true)
        }
      }),
    120_000
  )

  it.live(
    "quarantines a corrupt marker and fails closed",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        yield* Effect.promise(() => rawCluster(dir))
        writeFileSync(pgliteMarkerPath(dir), "not json")
        const exit = yield* Effect.exit(boot(dir).pipe(Effect.timeout("30 seconds")))
        expect(Exit.isFailure(exit)).toBe(true)
        expect(readdirSync(dir).some((name) => name.includes(".corrupt-"))).toBe(true)
      }),
    120_000
  )

  it.live(
    "preserves a patch-drift marker before rewriting",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        yield* Effect.promise(() => rawCluster(dir))
        writePgliteMarker(dir, {
          engineVersion: "0.5.18",
          postgresVersion: "18.7",
          pgVersion: "18",
          miraVersion: "0.1.0-alpha.38",
          createdAt: "2026-11-30T00:00:00.000Z"
        })
        yield* boot(dir).pipe(Effect.timeout("60 seconds"))
        expect(readdirSync(dir).some((name) => name.startsWith(".mira-pglite-version.pre-0.5.18-"))).toBe(true)
      }),
    120_000
  )

  it.live(
    "refuses a pending marker",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        yield* Effect.promise(() => rawCluster(dir))
        writePgliteMarker(dir, {
          engineVersion: "0.5.17",
          postgresVersion: "18.7",
          pgVersion: "18",
          miraVersion: "0.1.0-alpha.38",
          createdAt: "2026-11-30T00:00:00.000Z",
          pending: true
        })
        const exit = yield* Effect.exit(boot(dir).pipe(Effect.timeout("30 seconds")))
        expect(Exit.isFailure(exit)).toBe(true)
      }),
    120_000
  )
})

process.on("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 10 }))
