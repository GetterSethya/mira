import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { basename, join } from "node:path"

import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import {
  readPidStartTime,
  writePgliteLockPayload,
  type PgliteLockPayload
} from "@/databases/pglite-lock.js"

const root = mkdtempSync(join(tmpdir(), "mira-pglite-cli-"))
const bin = join(import.meta.dirname, "..", "..", "dist", "bin", "pglite-unlock.js")
let sequence = 0

const nextDir = () => {
  sequence += 1
  const dir = join(root, `case-${sequence}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

// @explicit-return -- fixture must satisfy PgliteLockPayload literal union types
const payload = (dataDir: string): PgliteLockPayload => ({
  v: 1,
  pid: 2_147_483_646,
  instanceId: hostname(),
  host: hostname(),
  token: "a".repeat(32),
  acquiredAt: new Date(0).toISOString(),
  dataDir
})

const run = (args: ReadonlyArray<string>, cwd?: string) =>
  spawnSync(process.execPath, [bin, ...args], {
    encoding: "utf8",
    ...(cwd === undefined ? {} : { cwd })
  })

describe("mira-pglite-unlock", () => {
  it("requires a built bin", () => {
    expect(existsSync(bin)).toBe(true)
    const source = join(import.meta.dirname, "..", "..", "src", "bin", "pglite-unlock.ts")
    expect(statSync(bin).mtimeMs).toBeGreaterThanOrEqual(statSync(source).mtimeMs)
  })

  it("prints help and exits 0", () => {
    const result = run(["--help"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("Usage: mira-pglite-unlock")
  })

  it("exits 2 without a data directory", () => {
    const result = run([])
    expect(result.status).toBe(2)
  })

  it("exits 1 when there is no lock", () => {
    const dir = nextDir()
    const result = run([dir])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("no PGlite lock")
  })

  it("moves a dead holder", () => {
    const dir = nextDir()
    const lockPath = `${dir}.lock`
    writePgliteLockPayload(lockPath, payload(dir))
    const result = run([dir])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("Moved lock")
    expect(existsSync(lockPath)).toBe(false)
  })

  it("refuses a live holder without --force and moves it with --force", () => {
    const dir = nextDir()
    const lockPath = `${dir}.lock`
    const startTime = readPidStartTime(process.pid)
    writePgliteLockPayload(lockPath, {
      ...payload(dir),
      pid: process.pid,
      ...(startTime === undefined ? {} : { pidStartTime: startTime })
    })
    const refused = run([dir])
    expect(refused.status).toBe(1)
    const forced = run([dir, "--force"])
    expect(forced.status).toBe(0)
    expect(existsSync(lockPath)).toBe(false)
  })

  it("prints the resolved path for a relative argument", () => {
    const dir = nextDir()
    writePgliteLockPayload(`${dir}.lock`, payload(dir))
    const result = run([basename(dir)], root)
    expect(result.status).toBe(0)
    expect(result.stdout.toLowerCase()).toContain(dir.toLowerCase())
  })

  it("removes the temp root", () => {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(true).toBe(true)
  })
})
