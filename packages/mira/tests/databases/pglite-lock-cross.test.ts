import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import { PGlite } from "@electric-sql/pglite"
import { Effect } from "effect"
import { expect } from "vitest"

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

const nextDir = () => {
  sequence += 1
  return join(root, `case-${sequence}`)
}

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
  new Promise<{ code: number | null; output: string }>((resolve) => {
    let output = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on("exit", (code) => resolve({ code, output }))
  })

const waitFor = (child: ReturnType<typeof start>, marker: string, timeoutMs: number) =>
  new Promise<string>((resolve, reject) => {
    let output = ""
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${marker}: ${output}`)), timeoutMs)
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
      if (output.includes(marker)) {
        clearTimeout(timer)
        resolve(output)
      }
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on("exit", (code) => {
      if (!output.includes(marker)) {
        clearTimeout(timer)
        reject(new Error(`child exited ${code} before ${marker}: ${output}`))
      }
    })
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
        const ready = yield* Effect.promise(() => waitFor(first, "READY", 60_000))
        const pid = Number(/READY (\d+)/.exec(ready)?.[1])

        const second = yield* Effect.promise(() => collect(start(["clean", dir, "600"])))
        expect(second.code).toBe(1)
        expect(second.output).toContain("LOCKED")

        hardKill(pid)
        yield* Effect.promise(() => collect(first))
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
        const results = yield* Effect.promise(() => Promise.all(children.map(collect)))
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
        const ready = yield* Effect.promise(() => waitFor(first, "READY", 60_000))
        const pid = Number(/READY (\d+)/.exec(ready)?.[1])
        hardKill(pid)
        yield* Effect.promise(() => collect(first))
        expect(readPgliteLock(`${dir}.lock`).status).toBe("holder")

        const verified = yield* Effect.promise(() => collect(start(["verify", dir, "1"])))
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
        const result = yield* Effect.promise(() => collect(start(["clean", dir, "1"])))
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
        const result = yield* Effect.promise(() => collect(start(["clean", dir, "1"])))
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
      // oxlint-disable-next-line typescript/unbound-method
      const original = PGlite.prototype.close
      PGlite.prototype.close = function closeAndMark() {
        writeFileSync(sentinel, "closed")
        return original.call(this)
      }
      return Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const { PgliteClient } = yield* Effect.promise(() => import("@effect/sql-pglite"))
          yield* PgliteClient.PgliteClient
        }).pipe(
          Effect.provide(
            (yield* Effect.promise(() => import("@/databases/pglite.js"))).PgliteDatabase({
              dataDir: dir
            }).layer
          ),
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
        const result = yield* Effect.promise(() => collect(start(["clean", dir, "1"])))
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
