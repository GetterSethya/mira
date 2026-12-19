import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import {
  parsePgliteDataDir,
  PgliteConfigError,
  resolveExistingPgliteDataDir,
  resolvePgliteDataDir
} from "@/databases/pglite-lock.js"

const root = mkdtempSync(join(tmpdir(), "mira-pglite-path-"))
let sequence = 0

const nextDir = () => {
  sequence += 1
  const dir = join(root, `case-${sequence}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const capturedError = (run: () => void): unknown => {
  try {
    run()
    return undefined
  } catch (error) {
    return error
  }
}

describe("parsePgliteDataDir", () => {
  it("parses memory forms", () => {
    expect(parsePgliteDataDir(undefined)).toEqual({ kind: "memory" })
    expect(parsePgliteDataDir("")).toEqual({ kind: "memory" })
    expect(parsePgliteDataDir("memory://")).toEqual({ kind: "memory" })
  })

  it("rejects whitespace-only, NUL, and non-strings", () => {
    expect(() => parsePgliteDataDir("   ")).toThrow(PgliteConfigError)
    expect(() => parsePgliteDataDir("a\0b")).toThrow(PgliteConfigError)
    expect(() => parsePgliteDataDir(42)).toThrow(PgliteConfigError)
    const error = capturedError(() => parsePgliteDataDir("   "))
    expect(error).toBeInstanceOf(PgliteConfigError)
    if (error instanceof PgliteConfigError) {
      expect(error._tag).toBe("PgliteConfigError")
      expect(error.reason).toBe("path")
      expect(error.message).toBe("dataDir must not be whitespace-only")
    }
  })

  it("rejects extended-length and UNC paths", () => {
    expect(() => parsePgliteDataDir("\\\\?\\C:\\data")).toThrow()
    expect(() => parsePgliteDataDir("\\\\server\\share\\db")).toThrow()
  })

  it("rejects browser schemes", () => {
    expect(() => parsePgliteDataDir("idb://db")).toThrow()
    expect(() => parsePgliteDataDir("opfs-ahp://db")).toThrow()
    expect(() => parsePgliteDataDir("memfs2opfs://db")).toThrow()
    expect(() => parsePgliteDataDir("https://example.com/db")).toThrow()
  })

  it("rejects a drive-relative path", () => {
    expect(() => parsePgliteDataDir("C:data")).toThrow()
  })

  it("parses a bare path", () => {
    const dir = nextDir()
    expect(parsePgliteDataDir(dir)).toEqual({ kind: "file", path: dir })
  })

  it("parses a POSIX file URL and rejects a host", () => {
    if (process.platform === "win32") return
    const dir = nextDir()
    expect(parsePgliteDataDir(`file://${dir}`)).toEqual({ kind: "file", path: dir })
    expect(() => parsePgliteDataDir("file://localhost/tmp/db")).toThrow()
  })

  it("rejects file URLs on Windows", () => {
    if (process.platform !== "win32") return
    expect(() => parsePgliteDataDir("file:///C:/data")).toThrow()
  })
})

describe("resolvePgliteDataDir", () => {
  it("creates the directory and resolves one lock path", () => {
    const dir = nextDir()
    const resolved = resolvePgliteDataDir(dir)
    expect(statSync(dir).isDirectory()).toBe(true)
    expect(resolved.lockKey.endsWith("case-1") || resolved.lockKey.length > 0).toBe(true)
    expect(resolved.lockPath).toBe(`${resolved.lockKey}.lock`)
  })

  it("collapses trailing separators and dot segments", () => {
    const dir = nextDir()
    const a = resolvePgliteDataDir(dir)
    const b = resolvePgliteDataDir(join(dir, "..", basename(dir)))
    const c = resolvePgliteDataDir(`${dir}/`)
    expect(a.lockKey).toBe(b.lockKey)
    expect(a.lockKey).toBe(c.lockKey)
  })

  it("rejects a filesystem root", () => {
    expect(() => resolvePgliteDataDir("/")).toThrow(PgliteConfigError)
    if (process.platform === "win32") expect(() => resolvePgliteDataDir("C:\\")).toThrow(PgliteConfigError)
    const error = capturedError(() => resolvePgliteDataDir("/"))
    expect(error).toBeInstanceOf(PgliteConfigError)
    if (error instanceof PgliteConfigError) {
      expect(error._tag).toBe("PgliteConfigError")
      expect(error.reason).toBe("path")
    }
  })

  it("rejects a file at the data path", () => {
    const dir = nextDir()
    const file = join(dir, "db")
    writeFileSync(file, "not a directory")
    expect(() => resolvePgliteDataDir(file)).toThrow()
  })

  it("resolves a junction or symlink to the same lock key", () => {
    const dir = nextDir()
    const link = `${dir}-link`
    try {
      symlinkSync(dir, link, process.platform === "win32" ? "junction" : "dir")
    } catch {
      return
    }
    expect(resolvePgliteDataDir(link).lockKey).toBe(resolvePgliteDataDir(dir).lockKey)
  })

  it("creates the directory with owner-only permissions on POSIX", () => {
    if (process.platform === "win32") return
    const dir = join(root, "mode-case")
    resolvePgliteDataDir(dir)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
  })
})

describe("resolveExistingPgliteDataDir", () => {
  it("does not create a missing directory", () => {
    const dir = join(root, "missing-case")
    expect(() => resolveExistingPgliteDataDir(dir)).toThrow()
    expect(() => statSync(dir)).toThrow()
  })

  it("resolves an existing directory", () => {
    const dir = nextDir()
    expect(resolveExistingPgliteDataDir(dir).lockKey.length).toBeGreaterThan(0)
  })
})

describe("path cleanup", () => {
  it("removes the temp root", () => {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(existsSync(root)).toBe(false)
  })
})
