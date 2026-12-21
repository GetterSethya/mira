import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import { PGlite } from "@electric-sql/pglite"
import { PgliteClient } from "@effect/sql-pglite"
import { Effect, Option } from "effect"
import { expect } from "vitest"

import { PgliteDatabase } from "@/databases/pglite.js"
import {
  readPidStartTime,
  readPgliteLock,
  resolvePgliteDataDir,
  writePgliteLockPayload,
  type PgliteLockPayload
} from "@/databases/pglite-lock.js"
import { makePgliteChild } from "@tests/databases/pglite-child-fixture.js"

const distDir = join(import.meta.dirname, "..", "..", "dist")
const root = mkdtempSync(join(tmpdir(), "mira-pglite-cross-"))
const fixture = makePgliteChild()
let sequence = 0

type PgliteClose = (this: PGlite) => Promise<void>

const nextDir = () => {
  sequence += 1
  return join(root, `case-${sequence}`)
}

// @explicit-return -- fixture must satisfy PgliteLockPayload exact optional properties
const payload = (dataDir: string, overrides: Partial<PgliteLockPayload> = {}): PgliteLockPayload => ({
  v: 1,
  pid: 2_147_483_646,
  instanceId: hostname(),
  host: hostname(),
  token: "a".repeat(32),
  acquiredAt: new Date(0).toISOString(),
  dataDir,
  ...overrides
})

const start = (args: ReadonlyArray<string>) =>
  spawn(process.execPath, [fixture.file, ...args], {
    env: { ...process.env, MIRA_PGLITE_DIST: distDir },
    stdio: ["ignore", "pipe", "pipe"]
  })

const collect = (child: ReturnType<typeof start>) =>
  Effect.callback<{ code: number | null; output: string }>((resume) => {
    let output = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on("exit", (code) => resume(Effect.succeed({ code, output })))
  })

const waitFor = (child: ReturnType<typeof start>, marker: string, timeoutMs: number) =>
  Effect.gen(function* () {
    let output = ""
    let handlers:
      | {
          readonly stdout: (chunk: Buffer) => void
          readonly stderr: (chunk: Buffer) => void
          readonly exit: (code: number | null) => void
        }
      | undefined
    const detach = () => {
      const attached = handlers
      if (attached === undefined) return
      child.stdout?.off("data", attached.stdout)
      child.stderr?.off("data", attached.stderr)
      child.off("exit", attached.exit)
      handlers = undefined
    }
    const marked = Effect.callback<void>((resume) => {
      let settled = false
      const settle = (effect: Effect.Effect<void>) => {
        if (settled) return
        settled = true
        resume(effect)
      }
      const check = () => {
        if (output.includes(marker)) settle(Effect.void)
      }
      const stdout = (chunk: Buffer) => {
        output += chunk.toString()
        check()
      }
      const stderr = (chunk: Buffer) => {
        output += chunk.toString()
        check()
      }
      const exit = (code: number | null) => {
        check()
        if (output.includes(marker)) return
        settle(Effect.die(`child exited ${code} before ${marker}: ${output}`))
      }
      handlers = { stdout, stderr, exit }
      child.stdout?.on("data", stdout)
      child.stderr?.on("data", stderr)
      child.on("exit", exit)
      return Effect.sync(detach)
    })
    const settled = yield* marked.pipe(
      Effect.timeoutOption(`${timeoutMs} millis`),
      Effect.ensuring(Effect.sync(detach))
    )
    if (Option.isNone(settled)) {
      return yield* Effect.die(`timeout waiting for ${marker}: ${output}`)
    }
    return output
  })

const hardKill = (pid: number | undefined) => {
  if (pid === undefined) return
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/F", "/PID", String(pid)])
  } else {
    process.kill(pid, "SIGKILL")
  }
}

describe("PGlite cross-process lock", () => {
  it.live(
    "allows one holder and rejects a second process",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        const first = start(["hold", dir, "600"])
        const ready = yield* waitFor(first, "READY", 60_000)
        const pid = Number(/READY (\d+)/.exec(ready)?.[1])

        const second = yield* collect(start(["clean", dir, "600"]))
        expect(second.code).toBe(1)
        expect(second.output).toContain("LOCKED")

        hardKill(pid)
        yield* collect(first)
      }).pipe(Effect.timeout(120_000))
  )

  it.live(
    "produces one holder in an eight-way stale race",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        const resolved = resolvePgliteDataDir(dir)
        writePgliteLockPayload(resolved.lockPath, payload(resolved.lockKey))
        const children = Array.from({ length: 8 }, () => start(["race", dir, "600"]))
        const results = yield* Effect.forEach(children, (child) => collect(child), { concurrency: "unbounded" })
        const held = results.filter((result) => result.output.includes("HELD")).length
        expect(held).toBe(1)
      }).pipe(Effect.timeout(180_000))
  )

  it.live(
    "recovers after a hard kill and reads the committed row",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        const first = start(["hold", dir, "600"])
        const ready = yield* waitFor(first, "READY", 60_000)
        const pid = Number(/READY (\d+)/.exec(ready)?.[1])
        hardKill(pid)
        yield* collect(first)
        expect(readPgliteLock(`${dir}.lock`).status).toBe("holder")

        const verified = yield* collect(start(["verify", dir, "1"]))
        expect(verified.code).toBe(0)
        expect(verified.output).toContain("VERIFY committed")
        expect(readPgliteLock(`${dir}.lock`).status).toBe("missing")
      }).pipe(Effect.timeout(180_000))
  )

  it.live(
    "rejects a fresh directory before PG_VERSION exists",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        const resolved = resolvePgliteDataDir(dir)
        const startTime = readPidStartTime(process.pid)
        writePgliteLockPayload(
          resolved.lockPath,
          payload(resolved.lockKey, {
            pid: process.pid,
            host: hostname(),
            instanceId: hostname(),
            ...(startTime === undefined ? {} : { pidStartTime: startTime })
          })
        )
        const result = yield* collect(start(["clean", dir, "1"]))
        expect(result.code).toBe(1)
        expect(result.output).toContain("LOCKED")
        expect(existsSync(join(dir, "PG_VERSION"))).toBe(false)
        rmSync(resolved.lockPath, { force: true })
      }).pipe(Effect.timeout(120_000))
  )

  it.live(
    "releases the lock on a clean close",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        const result = yield* collect(start(["clean", dir, "1"]))
        expect(result.code).toBe(0)
        expect(result.output).toContain("CLEAN")
        expect(readPgliteLock(`${dir}.lock`).status).toBe("missing")
      }).pipe(Effect.timeout(120_000))
  )

  it.live(
    "closes PGlite before releasing the lock",
    () => {
      const dir = nextDir()
      const sentinel = `${dir}-closed`
      const original: PgliteClose = PGlite.prototype["close"]
      PGlite.prototype.close = function closeAndMark() {
        writeFileSync(sentinel, "closed")
        return original.call(this)
      }
      return Effect.gen(function* () {
        yield* Effect.asVoid(PgliteClient.PgliteClient).pipe(
          Effect.provide(PgliteDatabase({ dataDir: dir }).layer),
          Effect.scoped
        )
        expect(existsSync(sentinel)).toBe(true)
        expect(readPgliteLock(`${dir}.lock`).status).toBe("missing")
      }).pipe(
        Effect.timeout(120_000),
        Effect.ensuring(
          Effect.sync(() => {
            PGlite.prototype.close = original
            rmSync(sentinel, { force: true })
          })
        )
      )
    }
  )

  it.live(
    "treats a different instance as locked",
    () =>
      Effect.gen(function* () {
        const dir = nextDir()
        const resolved = resolvePgliteDataDir(dir)
        writePgliteLockPayload(
          resolved.lockPath,
          payload(resolved.lockKey, { instanceId: "other-instance" })
        )
        const result = yield* collect(start(["clean", dir, "1"]))
        expect(result.code).toBe(1)
        expect(result.output).toContain("LOCKED")
        rmSync(resolved.lockPath, { force: true })
      }).pipe(Effect.timeout(120_000))
  )

  it("removes the temp root", () => {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    rmSync(fixture.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(existsSync(root)).toBe(false)
    expect(existsSync(fixture.dir)).toBe(false)
  })
})
