import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import {
  PGLITE_MARKER_FILE,
  checkPgliteMarker,
  pgliteMarkerPath,
  readPgliteMarker,
  readPglitePgVersion,
  resolveMiraVersion,
  resolvePgliteEngineVersion,
  writePgliteMarker
} from "@/databases/pglite-version.js"

const root = mkdtempSync(join(tmpdir(), "mira-pglite-marker-"))
let sequence = 0
const nextDir = () => {
  sequence += 1
  const dir = join(root, `case-${sequence}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const marker = (overrides: Partial<Parameters<typeof writePgliteMarker>[1]> = {}) => ({
  engineVersion: "0.5.17",
  postgresVersion: "18.7",
  pgVersion: "18",
  miraVersion: resolveMiraVersion(),
  createdAt: "2026-11-30T00:00:00.000Z",
  ...overrides
})

describe("PGlite version marker", () => {
  it("writes and reads a marker", () => {
    const dir = nextDir()
    writePgliteMarker(dir, marker())
    const read = readPgliteMarker(dir)
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.marker.engine).toBe("@electric-sql/pglite")
    expect(pgliteMarkerPath(dir).endsWith(PGLITE_MARKER_FILE)).toBe(true)
  })

  it("reports a missing marker", () => {
    const dir = nextDir()
    expect(readPgliteMarker(dir)).toEqual({ ok: false, issue: "missing" })
  })

  it("reports a corrupt marker", () => {
    const dir = nextDir()
    writeFileSync(pgliteMarkerPath(dir), "not json")
    expect(readPgliteMarker(dir)).toEqual({ ok: false, issue: "unparseable" })
  })

  it("rejects pending, unknown, patch, and major mismatches", () => {
    const installed = { engineVersion: "0.5.17", postgresVersion: "18.7", miraVersion: "0.1.0" }
    expect(checkPgliteMarker({ v: 1, engine: "@electric-sql/pglite", ...marker({ pending: true }) }, installed)).toMatchObject({ ok: false, issue: "pending" })
    expect(checkPgliteMarker({ v: 1, engine: "@electric-sql/pglite", ...marker({ engineVersion: "unknown" }) }, installed)).toMatchObject({ ok: false, issue: "engine-version-mismatch" })
    expect(checkPgliteMarker({ v: 1, engine: "@electric-sql/pglite", ...marker({ engineVersion: "0.6.0" }) }, installed)).toMatchObject({ ok: false, issue: "engine-version-mismatch" })
    expect(checkPgliteMarker({ v: 1, engine: "@electric-sql/pglite", ...marker({ postgresVersion: "17.12", pgVersion: "17" }) }, installed)).toMatchObject({ ok: false, issue: "pg-version-mismatch" })
  })

  it("accepts a matching marker", () => {
    const installed = { engineVersion: "0.5.17", postgresVersion: "18.7", miraVersion: resolveMiraVersion() }
    expect(checkPgliteMarker({ v: 1, engine: "@electric-sql/pglite", ...marker() }, installed).ok).toBe(true)
  })

  it("reads PG_VERSION and resolves package versions", () => {
    const dir = nextDir()
    writeFileSync(join(dir, "PG_VERSION"), "18\n")
    expect(readPglitePgVersion(dir)).toBe("18")
    expect(resolvePgliteEngineVersion()).toBe("0.5.17")
    expect(resolveMiraVersion()).toMatch(/^\d+\.\d+\.\d+/)
  })
})
