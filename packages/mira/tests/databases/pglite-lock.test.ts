import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import {
  classifyFilesystemMagic,
  forceUnlockPglite,
  isSameFilesystem,
  parseWindowsDriveType,
  PgliteConfigError,
  readPgliteLock,
  releasePgliteLock,
  tryAcquirePgliteLock,
  writePgliteLockPayload,
  type PgliteLockAcquireOptions,
  type PgliteLockPayload
} from "@/databases/pglite-lock.js"

const capturedError = (run: () => void) => {
  try {
    run()
    return undefined
  } catch (error) {
    return error
  }
}

const root = mkdtempSync(join(tmpdir(), "mira-pglite-lock-"))
let sequence = 0

const nextDir = () => {
  sequence += 1
  const dir = join(root, `case-${sequence}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const lockFor = (dir: string) => `${dir}.lock`

// @explicit-return -- fixture must satisfy PgliteLockPayload exact optional properties
const holder = (dataDir: string, overrides: Partial<PgliteLockPayload> = {}): PgliteLockPayload => ({
  v: 1,
  pid: 2_147_483_646,
  instanceId: "test-instance",
  host: "test-host",
  token: "a".repeat(32),
  acquiredAt: new Date(0).toISOString(),
  dataDir,
  ...overrides
})

// @explicit-return -- fixture must satisfy PgliteLockAcquireOptions exact optional properties
const options = (overrides: Partial<PgliteLockAcquireOptions> = {}): PgliteLockAcquireOptions => ({
  instanceId: "test-instance",
  filesystem: "local",
  recoverStaleLock: "never",
  pendingGraceMs: 1_000,
  ...overrides
})

describe("PGlite lock", () => {
  it("creates and reads a holder", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    const payload = holder(dir)
    writePgliteLockPayload(lockPath, payload)
    const read = readPgliteLock(lockPath)
    expect(read.status).toBe("holder")
    if (read.status === "holder") {
      expect(read.holder.pid).toBe(payload.pid)
      expect(read.holder.token).toBe(payload.token)
    }
    rmSync(lockPath, { force: true })
  })

  it("rejects a second layer in the same process as in-process", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    const first = tryAcquirePgliteLock(lockPath, dir, options())
    expect(first._tag).toBe("acquired")
    const second = tryAcquirePgliteLock(lockPath, dir, options())
    expect(second._tag).toBe("locked")
    if (second._tag === "locked") expect(second.reason).toBe("in-process")
    if (first._tag === "acquired") releasePgliteLock(lockPath, first.holder)
  })

  it("classifies a dead PID on a local filesystem as stale", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    writePgliteLockPayload(lockPath, holder(dir))
    const attempt = tryAcquirePgliteLock(lockPath, dir, options())
    expect(attempt._tag).toBe("acquired")
    if (attempt._tag === "acquired") releasePgliteLock(lockPath, attempt.holder)
  })

  it("classifies a dead PID on an unknown filesystem as liveness-unverified", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    writePgliteLockPayload(lockPath, holder(dir))
    const attempt = tryAcquirePgliteLock(lockPath, dir, options({ filesystem: "unknown" }))
    expect(attempt._tag).toBe("locked")
    if (attempt._tag === "locked") expect(attempt.reason).toBe("liveness-unverified")
  })

  it("classifies a different instance as locked", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    writePgliteLockPayload(lockPath, holder(dir, { instanceId: "other" }))
    const attempt = tryAcquirePgliteLock(lockPath, dir, options())
    expect(attempt._tag).toBe("locked")
    if (attempt._tag === "locked") expect(attempt.reason).toBe("different-instance")
  })

  it("classifies a dataDir mismatch as locked", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    writePgliteLockPayload(lockPath, holder(`${dir}-other`))
    const attempt = tryAcquirePgliteLock(lockPath, dir, options())
    expect(attempt._tag).toBe("locked")
    if (attempt._tag === "locked") expect(attempt.reason).toBe("data-dir-mismatch")
  })

  it("classifies a live foreign PID as live", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    writePgliteLockPayload(
      lockPath,
      holder(dir, { pid: process.pid, host: "other-host", pidStartTime: "1" })
    )
    const attempt = tryAcquirePgliteLock(lockPath, dir, options())
    expect(attempt._tag).toBe("locked")
    if (attempt._tag === "locked") {
      expect(["live", "start-time-mismatch"]).toContain(attempt.reason)
    }
  })

  it("reads a young unparseable lock as retry and an old one as unparseable", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    writeFileSync(lockPath, "not a lock")
    const young = tryAcquirePgliteLock(lockPath, dir, options({ pendingGraceMs: 60_000 }))
    expect(young._tag).toBe("retry")
    utimesSync(lockPath, new Date(0), new Date(0))
    const old = tryAcquirePgliteLock(lockPath, dir, options({ pendingGraceMs: 1 }))
    expect(old._tag).toBe("unparseable")
    rmSync(lockPath, { force: true })
  })

  it("releases a lock and treats a second release as missing", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    const acquired = tryAcquirePgliteLock(lockPath, dir, options())
    expect(acquired._tag).toBe("acquired")
    if (acquired._tag !== "acquired") return
    expect(releasePgliteLock(lockPath, acquired.holder)).toBe("released")
    expect(releasePgliteLock(lockPath, acquired.holder)).toBe("missing")
  })

  it("does not release a different token", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    const acquired = tryAcquirePgliteLock(lockPath, dir, options())
    expect(acquired._tag).toBe("acquired")
    if (acquired._tag !== "acquired") return
    const other = { ...acquired.holder, token: "b".repeat(32) }
    expect(releasePgliteLock(lockPath, other)).toBe("mismatch")
    expect(readPgliteLock(lockPath).status).toBe("holder")
    releasePgliteLock(lockPath, acquired.holder)
  })

  it("force unlock refuses a missing lock", () => {
    const dir = nextDir()
    expect(() => forceUnlockPglite(dir)).toThrow(/no PGlite lock/)
    const error = capturedError(() => forceUnlockPglite(dir))
    expect(error).toBeInstanceOf(PgliteConfigError)
    if (error instanceof PgliteConfigError) {
      expect(error._tag).toBe("PgliteConfigError")
      expect(error.reason).toBe("lock")
    }
  })
  it("force unlock refuses the current process", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    const acquired = tryAcquirePgliteLock(lockPath, dir, options())
    expect(acquired._tag).toBe("acquired")
    expect(() => forceUnlockPglite(dir, { force: true })).toThrow(/already holds/)
    if (acquired._tag === "acquired") releasePgliteLock(lockPath, acquired.holder)
  })

  it("force unlock moves a dead holder", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    writePgliteLockPayload(
      lockPath,
      holder(dir, { instanceId: hostname(), host: hostname() })
    )
    const result = forceUnlockPglite(dir)
    expect(result.holder?.pid).toBe(2_147_483_646)
    expect(readPgliteLock(lockPath).status).toBe("missing")
  })

  it("force unlock requires force for an unparseable lock", () => {
    const dir = nextDir()
    const lockPath = lockFor(dir)
    writeFileSync(lockPath, "not a lock")
    expect(() => forceUnlockPglite(dir)).toThrow(/unreadable/)
    const result = forceUnlockPglite(dir, { force: true })
    expect(result.holder).toBeNull()
  })

  it("classifies filesystem magic values", () => {
    expect(classifyFilesystemMagic(0xef53, "linux")).toBe("local")
    expect(classifyFilesystemMagic(0x6969, "linux")).toBe("network")
    expect(classifyFilesystemMagic(0xff534d42, "linux")).toBe("network")
    expect(classifyFilesystemMagic(0x12345678, "linux")).toBe("unknown")
    expect(classifyFilesystemMagic(0, "win32")).toBe("unknown")
  })

  it("parses the Windows drive type", () => {
    expect(parseWindowsDriveType("4\n")).toBe("network")
    expect(parseWindowsDriveType("2\n")).toBe("local")
    expect(parseWindowsDriveType("3\n")).toBe("local")
    expect(parseWindowsDriveType("")).toBe("unknown")
    expect(parseWindowsDriveType("9")).toBe("unknown")
  })

  it("compares filesystem device ids", () => {
    expect(isSameFilesystem(1, 1)).toBe(true)
    expect(isSameFilesystem(1, 2)).toBe(false)
  })
})

describe("PGlite lock cleanup", () => {
  it("removes the temp root", () => {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(existsSync(root)).toBe(false)
  })
})
