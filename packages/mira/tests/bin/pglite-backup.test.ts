import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import { writePgliteMarker } from "@/databases/pglite-version.js"

const root = mkdtempSync(join(tmpdir(), "mira-pglite-backup-cli-"))
const bin = join(import.meta.dirname, "..", "..", "dist", "bin", "pglite-backup.js")
let sequence = 0

const nextDir = () => {
  sequence += 1
  const dir = join(root, `case-${sequence}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const run = (args: ReadonlyArray<string>) =>
  spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" })

describe("mira-pglite-backup", () => {
  it("requires a built bin", () => {
    expect(existsSync(bin)).toBe(true)
    const source = join(import.meta.dirname, "..", "..", "src", "bin", "pglite-backup.ts")
    expect(statSync(bin).mtimeMs).toBeGreaterThanOrEqual(statSync(source).mtimeMs)
  })

  it("prints help and exits 0", () => {
    const result = run(["--help"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("mira-pglite-backup backup")
  })

  it("exits 2 for an unknown flag", () => {
    const result = run(["verify", "x", "--nope"])
    expect(result.status).toBe(2)
  })

  it("prints version without a dump", () => {
    const dir = nextDir()
    writeFileSync(join(dir, "PG_VERSION"), "18\n")
    writePgliteMarker(dir, {
      engineVersion: "0.5.17",
      postgresVersion: "18.7",
      pgVersion: "18",
      miraVersion: "0.1.0",
      createdAt: "2026-11-30T00:00:00.000Z"
    })
    const result = run(["version", dir])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("engine=0.5.17")
  })

  it("exits 1 when the dump is missing", () => {
    const result = run(["verify", join(root, "missing.gz")])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("dump-missing")
  })
})
