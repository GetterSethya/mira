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
import type { PgliteIdbPort } from "@/storage/pglite-idb.js"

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

const openExisting = (name: string): Promise<IdbDatabase | undefined> =>
  new Promise((resolve, reject) => {
    let settled = false
    let upgradeStarted = false
    const request = indexedDb().open(name)
    request.onupgradeneeded = () => {
      upgradeStarted = true
      const transaction = request.transaction
      if (transaction === null) {
        settled = true
        reject(new Error(`IndexedDB open for "${name}" started an unexpected upgrade.`))
        return
      }
      transaction.abort()
    }
    request.onblocked = () => {
      if (settled) return
      settled = true
      reject(new Error(`IndexedDB open for "${name}" was blocked.`))
    }
    request.onerror = () => {
      if (settled) return
      settled = true
      if (upgradeStarted) {
        resolve(undefined)
        return
      }
      reject(request.error ?? new Error(`Could not open IndexedDB database "${name}".`))
    }
    request.onsuccess = () => {
      if (settled) {
        request.result.close()
        return
      }
      settled = true
      resolve(request.result)
    }
  })

const countKeys = async (databaseName: string, storeName: string): Promise<number> => {
  const database = await openExisting(databaseName)
  if (database === undefined) return 0
  try {
    if (!database.objectStoreNames.contains(storeName)) return 0
    return await new Promise<number>((resolve, reject) => {
      const transaction = database.transaction(storeName, "readonly")
      const request = transaction.objectStore(storeName).count()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () =>
        reject(request.error ?? new Error(`Could not count "${storeName}" keys.`))
    })
  } finally {
    database.close()
  }
}

const deleteDatabase = (name: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = indexedDb().deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () =>
      reject(request.error ?? new Error(`Could not delete IndexedDB database "${name}".`))
    request.onblocked = () =>
      reject(new Error(`Deleting IndexedDB database "${name}" was blocked by another connection.`))
  })

const listDatabases = async (): Promise<ReadonlyArray<string>> => {
  const factory = indexedDb()
  const databases: unknown = Reflect.get(factory, "databases")
  if (typeof databases !== "function") {
    throw new Error("indexedDB.databases() is unavailable; the PGlite store cannot be checked.")
  }
  const infos: unknown = await Reflect.apply(databases, factory, [])
  if (!Array.isArray(infos)) return []
  return infos.flatMap((info: unknown) => {
    if (!isRecord(info)) return []
    const name: unknown = Reflect.get(info, "name")
    return typeof name === "string" ? [name] : []
  })
}

/** The default port over the page's `indexedDB`. */
export const makeIndexedDbPort = (): PgliteIdbPort => ({
  list: listDatabases,
  count: countKeys,
  delete: deleteDatabase
})
