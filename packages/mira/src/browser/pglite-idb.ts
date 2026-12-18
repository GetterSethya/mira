/**
 * Page-side PGlite IndexedDB access.
 *
 * The probe never constructs PGlite. It lists the raw IndexedDB databases,
 * opens the existing database without creating one, and counts the `FILE_DATA`
 * keys. Reset deletes the same database and fails on `blocked` instead of
 * claiming success.
 *
 * The handles are described by local structural types instead of the DOM
 * library, so the module also type-checks in the Node project that pulls it in
 * through the browser eviction tests. The Chrome smoke exercises the real API.
 */
import { Effect } from "effect"

import { PgliteIdbError, type PgliteIdbPort } from "@/storage/pglite-idb.js"

interface IdbRequest<T> {
  onsuccess: (() => void) | null
  onerror: (() => void) | null
  onupgradeneeded: (() => void) | null
  onblocked: (() => void) | null
  readonly result: T
  readonly error: unknown
  readonly transaction: { abort(): void } | null
}

interface IdbObjectStore {
  count(): IdbRequest<number>
}

interface IdbTransaction {
  objectStore(name: string): IdbObjectStore
}

interface IdbDatabase {
  readonly objectStoreNames: { contains(name: string): boolean }
  transaction(name: string, mode: "readonly"): IdbTransaction
  close(): void
}

interface IdbFactory {
  open(name: string): IdbRequest<IdbDatabase>
  deleteDatabase(name: string): IdbRequest<unknown>
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null

const isIdbFactory = (value: unknown): value is IdbFactory =>
  isRecord(value) &&
  typeof Reflect.get(value, "open") === "function" &&
  typeof Reflect.get(value, "deleteDatabase") === "function"

const indexedDb = (): IdbFactory => {
  const value: unknown = Reflect.get(globalThis, "indexedDB")
  if (!isIdbFactory(value)) {
    throw new Error("indexedDB is unavailable; the PGlite store cannot be checked.")
  }
  return value
}

const factory = (): Effect.Effect<IdbFactory, PgliteIdbError> =>
  Effect.try({
    try: () => indexedDb(),
    catch: (cause) => new PgliteIdbError({ operation: "open", cause })
  })

const openExisting = (name: string): Effect.Effect<IdbDatabase | undefined, PgliteIdbError> =>
  Effect.gen(function* () {
    const idb = yield* factory()
    const request = yield* Effect.try({
      try: () => idb.open(name),
      catch: (cause) => new PgliteIdbError({ operation: "open", cause })
    })
    return yield* Effect.callback<IdbDatabase | undefined, PgliteIdbError>((resume) => {
      let settled = false
      let interrupted = false
      let upgradeStarted = false
      request.onupgradeneeded = () => {
        upgradeStarted = true
        const transaction = request.transaction
        if (transaction === null) {
          settled = true
          resume(
            Effect.fail(
              new PgliteIdbError({
                operation: "open",
                cause: new Error(`IndexedDB open for "${name}" started an unexpected upgrade.`)
              })
            )
          )
          return
        }
        transaction.abort()
      }
      request.onblocked = () => {
        if (settled) return
        settled = true
        resume(
          Effect.fail(
            new PgliteIdbError({
              operation: "open",
              cause: new Error(`IndexedDB open for "${name}" was blocked.`)
            })
          )
        )
      }
      request.onerror = () => {
        if (settled) return
        settled = true
        if (upgradeStarted) {
          resume(Effect.undefined)
          return
        }
        resume(
          Effect.fail(
            new PgliteIdbError({
              operation: "open",
              cause: request.error ?? new Error(`Could not open IndexedDB database "${name}".`)
            })
          )
        )
      }
      request.onsuccess = () => {
        if (settled || interrupted) {
          request.result.close()
          return
        }
        settled = true
        resume(Effect.succeed(request.result))
      }
      // A timed-out probe interrupts the fiber while `open` is pending. The
      // connection that arrives afterwards has no owner, so close it here.
      return Effect.sync(() => {
        interrupted = true
      })
    })
  })

const countStoreKeys = (
  database: IdbDatabase,
  storeName: string
): Effect.Effect<number, PgliteIdbError> =>
  Effect.gen(function* () {
    const request = yield* Effect.try({
      try: () => database.transaction(storeName, "readonly").objectStore(storeName).count(),
      catch: (cause) => new PgliteIdbError({ operation: "count", cause })
    })
    return yield* Effect.callback<number, PgliteIdbError>((resume) => {
      request.onsuccess = () => resume(Effect.succeed(request.result))
      request.onerror = () =>
        resume(
          Effect.fail(
            new PgliteIdbError({
              operation: "count",
              cause: request.error ?? new Error(`Could not count "${storeName}" keys.`)
            })
          )
        )
    })
  })

const countKeys = (databaseName: string, storeName: string): Effect.Effect<number, PgliteIdbError> =>
  Effect.gen(function* () {
    const database = yield* openExisting(databaseName)
    if (database === undefined) return 0
    const counted = Effect.gen(function* () {
      if (!database.objectStoreNames.contains(storeName)) return 0
      return yield* countStoreKeys(database, storeName)
    })
    return yield* counted.pipe(Effect.ensuring(Effect.sync(() => database.close())))
  })

const deleteDatabase = (name: string): Effect.Effect<void, PgliteIdbError> =>
  Effect.gen(function* () {
    const idb = yield* factory()
    const request = yield* Effect.try({
      try: () => idb.deleteDatabase(name),
      catch: (cause) => new PgliteIdbError({ operation: "delete", cause })
    })
    return yield* Effect.callback<void, PgliteIdbError>((resume) => {
      request.onsuccess = () => resume(Effect.void)
      request.onerror = () =>
        resume(
          Effect.fail(
            new PgliteIdbError({
              operation: "delete",
              cause: request.error ?? new Error(`Could not delete IndexedDB database "${name}".`)
            })
          )
        )
      request.onblocked = () =>
        resume(
          Effect.fail(
            new PgliteIdbError({
              operation: "delete",
              cause: new Error(
                `Deleting IndexedDB database "${name}" was blocked by another connection.`
              )
            })
          )
        )
    })
  })

const listDatabases = (): Effect.Effect<ReadonlyArray<string>, PgliteIdbError> =>
  Effect.gen(function* () {
    const idb = yield* factory()
    const databases: unknown = Reflect.get(idb, "databases")
    if (typeof databases !== "function") {
      return yield* new PgliteIdbError({
        operation: "list",
        cause: new Error(
          "indexedDB.databases() is unavailable; the PGlite store cannot be checked."
        )
      })
    }
    const infos: unknown = yield* Effect.tryPromise({
      try: () => Promise.resolve(Reflect.apply(databases, idb, [])),
      catch: (cause) => new PgliteIdbError({ operation: "list", cause })
    })
    if (!Array.isArray(infos)) return []
    return infos.flatMap((info: unknown) => {
      if (!isRecord(info)) return []
      const name: unknown = Reflect.get(info, "name")
      return typeof name === "string" ? [name] : []
    })
  })

/** The default port over the page's `indexedDB`. */
export const makeIndexedDbPort = (): PgliteIdbPort => ({
  list: listDatabases,
  count: countKeys,
  delete: deleteDatabase
})
