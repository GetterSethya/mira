import { describe, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber } from "effect"
import { expect, vi } from "vitest"

import { makeIndexedDbPort } from "@/browser/pglite-idb.js"
import { PgliteIdbError } from "@/storage/pglite-idb.js"

interface FakeRequest<T> {
  onsuccess: (() => void) | null
  onerror: (() => void) | null
  onupgradeneeded: (() => void) | null
  onblocked: (() => void) | null
  result: T
  error: unknown
  transaction: { abort(): void } | null
}

const makeRequest = <T>(result: T): FakeRequest<T> => ({
  onsuccess: null,
  onerror: null,
  onupgradeneeded: null,
  onblocked: null,
  result,
  error: undefined,
  transaction: null
})

const withIndexedDb = <A, E, R>(
  value: unknown,
  run: () => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB")
    Object.defineProperty(globalThis, "indexedDB", {
      value,
      configurable: true,
      writable: true
    })
    return yield* run().pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (original === undefined) {
            Reflect.deleteProperty(globalThis, "indexedDB")
            return
          }
          Object.defineProperty(globalThis, "indexedDB", original)
        })
      )
    )
  })

describe("PGlite IndexedDB port", () => {
  it.effect("maps a synchronous open throw to a typed PgliteIdbError", () =>
    withIndexedDb(
      {
        databases: () => Promise.resolve([{ name: "/pglite/db" }]),
        open: () => {
          throw new Error("sync-open-boom")
        },
        deleteDatabase: () => makeRequest(undefined)
      },
      () =>
        Effect.gen(function* () {
          const port = makeIndexedDbPort()
          const error = yield* Effect.flip(port.count("db", "FILE_DATA"))
          expect(error).toBeInstanceOf(PgliteIdbError)
          expect(error.operation).toBe("open")
        })
    )
  )

  it.live("closes an IndexedDB connection opened after interruption", () =>
    Effect.gen(function* () {
      const requested = yield* Deferred.make<FakeRequest<unknown>>()
      const registered = yield* Deferred.make<void>()
      const close = vi.fn()
      const database = {
        objectStoreNames: { contains: () => true },
        transaction: () => ({ objectStore: () => ({ count: () => makeRequest(0) }) }),
        close
      }
      const request = makeRequest(database)
      let onsuccess: (() => void) | null = null
      Object.defineProperty(request, "onsuccess", {
        get: () => onsuccess,
        set: (handler: (() => void) | null) => {
          onsuccess = handler
          if (handler !== null) Deferred.doneUnsafe(registered, Exit.succeed(undefined))
        },
        configurable: true
      })
      yield* withIndexedDb(
        {
          databases: () => Promise.resolve([{ name: "/pglite/db" }]),
          open: () => {
            Deferred.doneUnsafe(requested, Exit.succeed(request))
            return request
          },
          deleteDatabase: () => makeRequest(undefined)
        },
        () =>
          Effect.gen(function* () {
            const port = makeIndexedDbPort()
            const fiber = yield* Effect.forkChild(port.count("db", "FILE_DATA"))
            yield* Deferred.await(requested)
            yield* Deferred.await(registered)
            yield* Fiber.interrupt(fiber)
            onsuccess?.()
            expect(close).toHaveBeenCalledOnce()
          })
      )
    })
  )
})
