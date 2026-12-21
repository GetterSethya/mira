import { describe, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber } from "effect"
import { expect } from "vitest"

import type { BrowserClientConfig } from "@/browser/client.js"
import { createBrowserClient } from "@/browser/client.js"

const APP_ID = "cleanup-test"
const DATABASE_NAME = "cleanup-db"
const DATABASE_LOCK = "mira-browser-db"
const APP_LOCK = `mira-browser-app-${APP_ID}`

const config: BrowserClientConfig = {
  appId: APP_ID,
  databaseName: DATABASE_NAME,
  database: { kind: "sqlite-wasm-opfs" },
  requestWorkerUrl: "https://localhost/request-worker.js",
  evictionDetection: "off"
}

interface FakeLock {
  readonly name: string
  readonly mode: "exclusive" | "shared"
}

interface FakeLockOptions {
  readonly ifAvailable?: boolean
}

type LockCallback = (lock: FakeLock | null) => unknown

// @explicit-return -- Preserves the exclusive lock mode literal.
const makeLock = (name: string): FakeLock => ({ name, mode: "exclusive" })

interface FakeLocksConfig {
  readonly grant: (name: string) => boolean
  readonly onRequest: (name: string) => void
}

interface FakeLocks {
  readonly locks: {
    request(name: string, options: FakeLockOptions, callback: LockCallback): Promise<unknown>
  }
  readonly holds: Map<string, Promise<unknown>>
  readonly pending: Map<string, LockCallback>
}

const makeLocks = (input: FakeLocksConfig) => {
  const holds = new Map<string, Promise<unknown>>()
  const pending = new Map<string, LockCallback>()
  const locks = {
    request: (name: string, _options: FakeLockOptions, callback: LockCallback) => {
      input.onRequest(name)
      if (!input.grant(name)) {
        pending.set(name, callback)
        return new Promise<unknown>(() => undefined)
      }
      const hold = Promise.resolve(callback(makeLock(name)))
      holds.set(name, hold)
      return hold
    }
  }
  return { locks, holds, pending }
}

const holdOf = (holds: Map<string, Promise<unknown>>, name: string) => {
  const hold = holds.get(name)
  if (hold === undefined) throw new Error(`no lock hold recorded for ${name}`)
  return hold
}

const awaitHold = (hold: Promise<unknown>) =>
  Effect.promise(() => hold).pipe(Effect.timeout("2 seconds"))

class FakeWorker {
  static instances: Array<FakeWorker> = []
  static onCreated: (() => void) | undefined
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: (() => void) | null = null
  terminated = false
  constructor() {
    FakeWorker.instances.push(this)
    FakeWorker.onCreated?.()
  }
  postMessage(_message: unknown, _transfer?: ReadonlyArray<unknown>) {
    return undefined
  }
  addEventListener(_type: string, _listener: unknown) {
    return undefined
  }
  terminate() {
    this.terminated = true
  }
}

const globalKeys = ["Worker", "navigator", "location", "isSecureContext"] as const

const installGlobals = (locks: FakeLocks["locks"]) => {
  const originals = globalKeys.map((key) => ({
    key,
    descriptor: Object.getOwnPropertyDescriptor(globalThis, key)
  }))
  Object.defineProperty(globalThis, "Worker", {
    value: FakeWorker,
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, "navigator", {
    value: { locks },
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, "location", {
    value: { protocol: "https:", hostname: "localhost" },
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, "isSecureContext", {
    value: true,
    configurable: true,
    writable: true
  })
  return () => {
    FakeWorker.instances = []
    FakeWorker.onCreated = undefined
    for (const original of originals) {
      if (original.descriptor === undefined) {
        Reflect.deleteProperty(globalThis, original.key)
        continue
      }
      Object.defineProperty(globalThis, original.key, original.descriptor)
    }
  }
}

describe("createBrowserClient cleanup", () => {
  it.live("releases the database lock when interrupted while waiting for the app lock", () =>
    Effect.gen(function* () {
      const appLockRequested = yield* Deferred.make<void>()
      const fake = makeLocks({
        grant: (name) => name !== APP_LOCK,
        onRequest: (name) => {
          if (name === APP_LOCK) Deferred.doneUnsafe(appLockRequested, Exit.succeed(undefined))
        }
      })
      const restore = installGlobals(fake.locks)
      return yield* Effect.gen(function* () {
        const fiber = yield* Effect.forkScoped(createBrowserClient(config))
        yield* Deferred.await(appLockRequested)
        yield* Fiber.interrupt(fiber)
        yield* awaitHold(holdOf(fake.holds, DATABASE_LOCK))
        expect(FakeWorker.instances).toEqual([])
      }).pipe(Effect.ensuring(Effect.sync(restore)))
    })
  )

  it.live("gives back a lock granted after the acquiring fiber was interrupted", () =>
    Effect.gen(function* () {
      const databaseLockRequested = yield* Deferred.make<void>()
      const fake = makeLocks({
        grant: () => false,
        onRequest: (name) => {
          if (name === DATABASE_LOCK) {
            Deferred.doneUnsafe(databaseLockRequested, Exit.succeed(undefined))
          }
        }
      })
      const restore = installGlobals(fake.locks)
      return yield* Effect.gen(function* () {
        const fiber = yield* Effect.forkScoped(createBrowserClient(config))
        yield* Deferred.await(databaseLockRequested)
        yield* Fiber.interrupt(fiber)
        const callback = fake.pending.get(DATABASE_LOCK)
        if (callback === undefined) throw new Error("database lock callback was not registered")
        const granted = callback(makeLock(DATABASE_LOCK))
        yield* Effect.promise(() => Promise.resolve(granted)).pipe(Effect.timeout("2 seconds"))
        expect(FakeWorker.instances).toEqual([])
      }).pipe(Effect.ensuring(Effect.sync(restore)))
    })
  )

  it.live("terminates the request worker and releases both locks when interrupted after acquisition", () =>
    Effect.gen(function* () {
      const workerCreated = yield* Deferred.make<void>()
      FakeWorker.onCreated = () => Deferred.doneUnsafe(workerCreated, Exit.succeed(undefined))
      const fake = makeLocks({ grant: () => true, onRequest: () => undefined })
      const restore = installGlobals(fake.locks)
      return yield* Effect.gen(function* () {
        const fiber = yield* Effect.forkScoped(createBrowserClient(config))
        yield* Deferred.await(workerCreated)
        yield* Fiber.interrupt(fiber)
        yield* awaitHold(holdOf(fake.holds, DATABASE_LOCK))
        yield* awaitHold(holdOf(fake.holds, APP_LOCK))
        expect(FakeWorker.instances.length).toBe(1)
        expect(FakeWorker.instances[0]?.terminated).toBe(true)
      }).pipe(Effect.ensuring(Effect.sync(restore)))
    })
  )
})
