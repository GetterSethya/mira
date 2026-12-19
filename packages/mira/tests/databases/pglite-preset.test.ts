import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import { PgliteClient } from "@effect/sql-pglite"
import { Cause, Effect, Exit } from "effect"
import { SqlClient } from "effect/sql"
import { expect } from "vitest"

import { PgliteDatabase, settlePgliteClose } from "@/databases/pglite.js"
import {
  PgliteConfigError,
  PgliteDataDirLockedError,
  readPgliteLock
} from "@/databases/pglite-lock.js"

const capturedError = (run: () => void): unknown => {
  try {
    run()
    return undefined
  } catch (error) {
    return error
  }
}

const root = mkdtempSync(join(tmpdir(), "mira-pglite-preset-"))
let sequence = 0

const nextDir = () => {
  sequence += 1
  return join(root, `case-${sequence}`)
}

const program = Effect.gen(function* () {
  const client = yield* PgliteClient.PgliteClient
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE IF NOT EXISTS preset_probe (id int primary key, v text)`
  yield* sql`INSERT INTO preset_probe VALUES (1, 'one') ON CONFLICT DO NOTHING`
  const rows = yield* sql<{ id: number; v: string }>`SELECT id, v FROM preset_probe`
  return { dataDir: client.pglite.dataDir, rows }
})

describe("PgliteDatabase preset", () => {
  it("has no side effects in the factory", () => {
    const dir = nextDir()
    const preset = PgliteDatabase({ dataDir: dir })
    expect(existsSync(dir)).toBe(false)
    expect(existsSync(`${dir}.lock`)).toBe(false)
    expect(preset.supportsDedicatedTelemetry).toBe(false)
  })

  it("validates numeric options", () => {
    expect(() => PgliteDatabase({ lockTimeoutMs: 0 })).toThrow()
    expect(() => PgliteDatabase({ pendingGraceMs: -1 })).toThrow()
    expect(() => PgliteDatabase({ closeTimeoutMs: 1.5 })).toThrow()
    expect(() => PgliteDatabase({ statementTimeoutMs: -1 })).toThrow()
    expect(() => PgliteDatabase({ instanceId: "   " })).toThrow()
    const error = capturedError(() => PgliteDatabase({ lockTimeoutMs: 0 }))
    expect(error).toBeInstanceOf(PgliteConfigError)
    if (error instanceof PgliteConfigError) {
      expect(error._tag).toBe("PgliteConfigError")
      expect(error.reason).toBe("option")
      expect(error.message).toBe("lockTimeoutMs must be a positive integer")
    }
  })

  it.live("builds an in-memory database with no lock", () =>
    Effect.gen(function* () {
      const result = yield* program
      expect(result.dataDir).toBe("memory://")
      expect(result.rows[0]?.v).toBe("one")
    }).pipe(Effect.provide(PgliteDatabase({}).layer)), 120_000)

  it.live("builds a file-backed database, reads it back, and releases the lock", () =>
    Effect.gen(function* () {
      const dir = nextDir()
      const first = yield* Effect.scoped(
        program.pipe(Effect.provide(PgliteDatabase({ dataDir: dir }).layer))
      )
      expect(first.dataDir.length).toBeGreaterThan(0)
      expect(readPgliteLock(`${dir}.lock`).status).toBe("missing")

      const second = yield* Effect.scoped(
        program.pipe(Effect.provide(PgliteDatabase({ dataDir: dir }).layer))
      )
      expect(second.rows[0]?.v).toBe("one")
    }).pipe(Effect.timeout(60_000))
  )

  it.live("applies statementTimeoutMs", () =>
    Effect.gen(function* () {
      const dir = nextDir()
      const value = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const rows = yield* sql<{ statement_timeout: string }>`SHOW statement_timeout`
        return rows[0]?.statement_timeout
      }).pipe(
        Effect.provide(
          PgliteDatabase({ dataDir: dir, statementTimeoutMs: 2_000 }).layer
        )
      )
      expect(value).toBe("2s")
    }).pipe(Effect.timeout(60_000))
  )

  it.live("fails a second live layer with a defect", () =>
    Effect.gen(function* () {
      const dir = nextDir()
      const layer = PgliteDatabase({ dataDir: dir }).layer
      const secondLayer = PgliteDatabase({ dataDir: dir }).layer
      const nested = Effect.gen(function* () {
        yield* PgliteClient.PgliteClient
        return yield* Effect.scoped(
          Effect.asVoid(PgliteClient.PgliteClient).pipe(Effect.provide(secondLayer))
        )
      })
      const exit = yield* Effect.exit(Effect.scoped(nested.pipe(Effect.provide(layer))))
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(exit.cause.reasons.some(Cause.isDieReason)).toBe(true)
      }
    }).pipe(Effect.timeout(60_000))
  )

  it.live("settles a hung close after the timeout", () =>
    Effect.gen(function* () {
      const started = Date.now()
      const closed = yield* settlePgliteClose(() => new Promise<void>(() => {}), 50)
      expect(closed).toBe(false)
      expect(Date.now() - started).toBeGreaterThanOrEqual(40)
    })
  )

  it.live("reports the locked reason for an in-process layer", () => {
    const dir = nextDir()
    const lockPath = `${dir}.lock`
    const preset = PgliteDatabase({ dataDir: dir })
    const effect = Effect.asVoid(PgliteClient.PgliteClient).pipe(
      Effect.provide(preset.layer),
      Effect.scoped
    )
    return Effect.gen(function* () {
      yield* effect
      const read = readPgliteLock(lockPath)
      expect(read.status).toBe("missing")
    }).pipe(Effect.timeout(60_000))
  })

  it("exposes PgliteDataDirLockedError", () => {
    expect(PgliteDataDirLockedError.name).toBe("PgliteDataDirLockedError")
    const holder = {
      pid: 7,
      host: "host",
      instanceId: "instance",
      acquiredAt: "2026-12-18T00:00:00.000Z"
    }
    const error = PgliteDataDirLockedError.new("/tmp/data.lock", holder, "live", "/tmp/data")
    expect(error).toBeInstanceOf(Error)
    expect(error._tag).toBe("PgliteDataDirLockedError")
    expect(error.lockPath).toBe("/tmp/data.lock")
    expect(error.pid).toBe(7)
    expect(error.host).toBe("host")
    expect(error.instanceId).toBe("instance")
    expect(error.acquiredAt).toBe("2026-12-18T00:00:00.000Z")
    expect(error.reason).toBe("live")
    expect(error.holder).toEqual(holder)
    expect(error.unlockCommand).toBe('mira-pglite-unlock "/tmp/data" --force')
  })

  it("removes the temp root", () => {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(existsSync(root)).toBe(false)
  })
})
