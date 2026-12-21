import { describe, it } from "@effect/vitest"
import { Effect, Result } from "effect"
import { expect } from "vitest"

import { pgliteEviction, sqliteWasmEviction } from "@/browser/eviction.js"
import {
  BrowserEvictionCheckError,
  BrowserStorageLockError,
  probeFileNamespace,
  probeOpfs,
  probePglite,
  resetBrowserStorage,
  resetPgliteStorage
} from "@/browser/eviction-adapter.js"
import { encodeEvictionMarker, writeEvictionMarker, type EvictionMarker, type StorageLike } from "@/storage/eviction-policy.js"
import { FileTreeIOError, type DirectoryNode, type FileTree } from "@/storage/file-store.js"
import type { BrowserStorageResetAuthorization } from "@/storage/eviction-adapter-types.js"
import { evictionMarkerKey } from "@/storage/paths.js"
import { PgliteIdbError, probeAnyPgliteStore, probePgliteStore } from "@/storage/pglite-idb.js"
import { makeMemoryFileTree } from "@/storage/memory-tree.js"
import type { PgliteIdbPort } from "@/storage/pglite-idb.js"

const appId = "example-browser"
const databaseName = "example-browser.sqlite3"
const markerKey = evictionMarkerKey(appId)

// @explicit-return -- `version` must stay the literal 1 for EvictionMarker
const marker = (
  name = databaseName,
  kind = "sqlite-wasm-opfs",
  serverVersion?: string
): EvictionMarker => ({
  version: 1,
  databaseName: name,
  kind,
  ...(serverVersion === undefined ? {} : { serverVersion })
})

const encoded = (value: EvictionMarker) => encodeEvictionMarker(value)

const pgliteCheckError = () =>
  new BrowserEvictionCheckError({
    appId,
    databaseName,
    message: `Could not check the PGlite store for app "${appId}" (database "${databaseName}").`
  })

const foreignPgliteNamed = (port: PgliteIdbPort) =>
  probePgliteStore(port, databaseName).pipe(Effect.mapError(pgliteCheckError))

const foreignAnyPglite = (port: PgliteIdbPort) =>
  probeAnyPgliteStore(port).pipe(Effect.mapError(pgliteCheckError))

interface FakeStorage {
  readonly values: Map<string, string>
  readonly storage: StorageLike
}

const makeStorage = (
  options: { readonly removeThrows?: boolean; readonly enumerate?: boolean } = {}
) => {
  const values = new Map<string, string>()
  return {
    values,
    storage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
      removeItem: (key: string) => {
        if (options.removeThrows === true) throw new Error("remove failed")
        values.delete(key)
      },
      keys: () => [...values.keys()]
    }
  }
}

const writeInto = (directory: DirectoryNode, name: string, data: Uint8Array) =>
  Effect.gen(function* () {
    const file = yield* directory.file(name, true)
    const writer = yield* file.openWriter()
    yield* writer.write(data)
    yield* writer.close()
  })

const addFile = (tree: FileTree, namespace: string, name: string) =>
  Effect.gen(function* () {
    const root = yield* tree.root()
    const directory = yield* root.directory(namespace, true)
    yield* writeInto(directory, name, new Uint8Array([1, 2, 3]))
  })

const addAppFile = (tree: FileTree) =>
  Effect.gen(function* () {
    const root = yield* tree.root()
    const files = yield* root.directory("files", true)
    const app = yield* files.directory(appId, true)
    yield* writeInto(app, "attachment.txt", new Uint8Array([7]))
  })

const addDatabaseEntry = (tree: FileTree) =>
  Effect.gen(function* () {
    const root = yield* tree.root()
    const opfs = yield* root.directory("opfs", true)
    yield* writeInto(opfs, "slot", new Uint8Array([1]))
  })

const directoryExists = (tree: FileTree, name: string) =>
  tree.root().pipe(
    Effect.flatMap((root) => root.directory(name, false)),
    Effect.result,
    Effect.map((result) => Result.isSuccess(result))
  )

const appFileExists = (tree: FileTree, name: string) =>
  tree.root().pipe(
    Effect.flatMap((root) => root.directory("files", false)),
    Effect.flatMap((files) => files.directory(appId, false)),
    Effect.flatMap((app) => app.file(name, false)),
    Effect.result,
    Effect.map((result) => Result.isSuccess(result))
  )

const withDatabaseRemovalFailure = (tree: FileTree) =>
  Effect.gen(function* () {
    const root = yield* tree.root()
    const failing: DirectoryNode = {
      ...root,
      remove: (name, recursive) =>
        name === "opfs"
          ? Effect.fail(
              new FileTreeIOError({
                operation: "remove",
                cause: new Error("database remove failed")
              })
            )
          : root.remove(name, recursive)
    }
    return { root: () => Effect.succeed(failing) }
  })

const withFilesRemovalFailure = (tree: FileTree) =>
  Effect.gen(function* () {
    const root = yield* tree.root()
    const files = yield* root.directory("files", true)
    const failingFiles: DirectoryNode = {
      ...files,
      remove: () =>
        Effect.fail(
          new FileTreeIOError({ operation: "remove", cause: new Error("files remove failed") })
        )
    }
    const failingRoot: DirectoryNode = {
      ...root,
      directory: (name, create) =>
        name === "files" ? Effect.succeed(failingFiles) : root.directory(name, create)
    }
    return { root: () => Effect.succeed(failingRoot) }
  })

const makeLock = (options: { readonly throws?: boolean } = {}) => {
  let releases = 0
  return {
    releases: () => releases,
    lock: () =>
      options.throws === true
        ? Effect.fail(new BrowserStorageLockError({ cause: new Error("lock failed") }))
        : Effect.succeed(() => {
            releases += 1
          })
  }
}

interface FakeIdb {
  readonly names: Set<string>
  readonly keys: Map<string, number>
  readonly deleted: Array<string>
  readonly port: PgliteIdbPort
  readonly failDelete: boolean
}

const makeIdb = (options: {
  readonly listed?: boolean
  readonly keys?: number
  readonly failDelete?: boolean
} = {}) => {
  const name = `/pglite/${databaseName}`
  const names = new Set(options.listed === false ? [] : [name])
  const keys = new Map([[`${name}:FILE_DATA`, options.keys ?? 1]])
  const deleted: Array<string> = []
  const failDelete = options.failDelete ?? false
  const port: PgliteIdbPort = {
    list: () => Effect.succeed([...names]),
    count: (database, store) => Effect.succeed(keys.get(`${database}:${store}`) ?? 0),
    delete: (database) => {
      if (failDelete) {
        return Effect.fail(
          new PgliteIdbError({ operation: "delete", cause: new Error("delete blocked") })
        )
      }
      deleted.push(database)
      names.delete(database)
      keys.delete(`${database}:FILE_DATA`)
      return Effect.void
    }
  }
  return { names, keys, deleted, port, failDelete }
}

const reset = (
  tree: FileTree,
  options: {
    readonly local?: FakeStorage
    readonly session?: FakeStorage
    readonly lock?: ReturnType<typeof makeLock>
    readonly authorization?: BrowserStorageResetAuthorization
  } = {}
) =>
  Effect.gen(function* () {
    const local = options.local ?? makeStorage()
    const session = options.session ?? makeStorage()
    const lock = options.lock ?? makeLock()
    yield* resetBrowserStorage({
      appId,
      databaseName,
      tree,
      storages: [local.storage, session.storage],
      lock: lock.lock,
      authorization: options.authorization ?? { kind: "evicted" }
    })
    return { local, session, lock }
  })

const resetPglite = (
  tree: FileTree,
  idb: FakeIdb,
  options: {
    readonly local?: FakeStorage
    readonly session?: FakeStorage
    readonly lock?: ReturnType<typeof makeLock>
    readonly authorization?: BrowserStorageResetAuthorization
  } = {}
) =>
  Effect.gen(function* () {
    const local = options.local ?? makeStorage()
    const session = options.session ?? makeStorage()
    const lock = options.lock ?? makeLock()
    yield* resetPgliteStorage({
      appId,
      databaseName,
      tree,
      port: idb.port,
      storages: [local.storage, session.storage],
      lock: lock.lock,
      authorization: options.authorization ?? { kind: "evicted" }
    })
    return { local, session, lock }
  })

describe("probeFileNamespace", () => {
  it.effect("reports the app file namespace without opening the database", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      expect(yield* probeFileNamespace(tree, appId, databaseName)).toBe(false)
      yield* addAppFile(tree)
      expect(yield* probeFileNamespace(tree, appId, databaseName)).toBe(true)
    })
  )

  it.effect("does not count a file outside the app namespace", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addFile(tree, "files", "other.txt")
      expect(yield* probeFileNamespace(tree, appId, databaseName)).toBe(false)
    })
  )
})

describe("probeOpfs", () => {
  it.effect("reports missing directories as absent", () =>
    Effect.gen(function* () {
      expect(yield* probeOpfs(makeMemoryFileTree(), appId, databaseName)).toEqual({
        databasePresent: false,
        filesPresent: false,
        foreignDatabasePresent: false
      })
    })
  )

  it.effect("reports an empty opfs directory as absent", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const root = yield* tree.root()
      yield* root.directory("opfs", true)
      expect(yield* probeOpfs(tree, appId, databaseName)).toEqual({
        databasePresent: false,
        filesPresent: false,
        foreignDatabasePresent: false
      })
    })
  )

  it.effect("reports an opfs entry and an app file as present", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addDatabaseEntry(tree)
      yield* addAppFile(tree)
      expect(yield* probeOpfs(tree, appId, databaseName)).toEqual({
        databasePresent: true,
        filesPresent: true,
        foreignDatabasePresent: false
      })
    })
  )

  it.effect("wraps a root failure as a check error", () =>
    Effect.gen(function* () {
      const tree: FileTree = {
        root: () =>
          Effect.fail(new FileTreeIOError({ operation: "root", cause: new Error("root failed") }))
      }
      const error = yield* Effect.flip(probeOpfs(tree, appId, databaseName))
      expect(error).toMatchObject({ _tag: "BrowserEvictionCheckError" })
    })
  )

  it.effect("reports a PGlite store as a foreign store", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const presence = yield* probeOpfs(tree, appId, databaseName, () =>
        foreignPgliteNamed(idb.port)
      )
      expect(presence).toMatchObject({ foreignDatabasePresent: true })
    })
  )

  it.effect("reports any PGlite store as a foreign store", () =>
    Effect.gen(function* () {
      const port: PgliteIdbPort = {
        list: () => Effect.succeed(["/pglite/other"]),
        count: () => Effect.succeed(1),
        delete: () => Effect.void
      }
      expect(yield* probeAnyPgliteStore(port)).toBe(true)
    })
  )

  it.effect("ignores non-PGlite names and empty PGlite stores", () =>
    Effect.gen(function* () {
      const nonPglite: PgliteIdbPort = {
        list: () => Effect.succeed(["other-db"]),
        count: () => Effect.succeed(1),
        delete: () => Effect.void
      }
      const emptyPglite: PgliteIdbPort = {
        list: () => Effect.succeed(["/pglite/empty"]),
        count: () => Effect.succeed(0),
        delete: () => Effect.void
      }
      expect(yield* probeAnyPgliteStore(nonPglite)).toBe(false)
      expect(yield* probeAnyPgliteStore(emptyPglite)).toBe(false)
    })
  )
})

describe("probePglite", () => {
  it.effect("wraps a PGlite list failure as a check error", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const port: PgliteIdbPort = {
        list: () =>
          Effect.fail(new PgliteIdbError({ operation: "list", cause: new Error("list failed") })),
        count: () => Effect.succeed(0),
        delete: () => Effect.void
      }
      const error = yield* Effect.flip(probePglite(port, tree, appId, databaseName))
      expect(error).toMatchObject({ _tag: "BrowserEvictionCheckError" })
    })
  )

  it.effect("wraps a PGlite count failure as a check error", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const port: PgliteIdbPort = {
        list: () => idb.port.list(),
        count: () =>
          Effect.fail(new PgliteIdbError({ operation: "count", cause: new Error("count failed") })),
        delete: (name) => idb.port.delete(name)
      }
      const error = yield* Effect.flip(probePglite(port, tree, appId, databaseName))
      expect(error).toMatchObject({ _tag: "BrowserEvictionCheckError" })
    })
  )

  it.effect("reports a SQLite OPFS store as foreign", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addDatabaseEntry(tree)
      const presence = yield* probePglite(makeIdb().port, tree, appId, databaseName)
      expect(presence).toMatchObject({ foreignDatabasePresent: true })
    })
  )

  it.effect("reports present only for a listed store with keys", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addAppFile(tree)
      expect(yield* probePglite(makeIdb().port, tree, appId, databaseName)).toEqual({
        databasePresent: true,
        filesPresent: true,
        foreignDatabasePresent: false
      })
      expect(yield* probePglite(makeIdb({ keys: 0 }).port, tree, appId, databaseName)).toEqual({
        databasePresent: false,
        filesPresent: true,
        foreignDatabasePresent: false
      })
      expect(
        yield* probePglite(makeIdb({ listed: false }).port, tree, appId, databaseName)
      ).toEqual({
        databasePresent: false,
        filesPresent: true,
        foreignDatabasePresent: false
      })
    })
  )
})

describe("resetBrowserStorage", () => {
  it.effect("refuses to reset a present database and keeps the marker", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addDatabaseEntry(tree)
      const local = makeStorage()
      const session = makeStorage()
      const value = marker()
      writeEvictionMarker([local.storage, session.storage], appId, value)
      const lock = makeLock()

      const error = yield* Effect.flip(reset(tree, { local, session, lock }))
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })

      expect(yield* directoryExists(tree, "opfs")).toBe(true)
      expect(local.values.get(markerKey)).toBe(encoded(value))
      expect(session.values.get(markerKey)).toBe(encoded(value))
      expect(lock.releases()).toBe(1)
    })
  )

  it.effect("refuses a SQLite reset while another app's marker exists", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addDatabaseEntry(tree)
      const local = makeStorage({ enumerate: true })
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker())
      writeEvictionMarker(
        [local.storage],
        "other-app",
        marker("other.sqlite3", "sqlite-wasm-opfs")
      )

      const error = yield* Effect.flip(reset(tree, { local, session }))
      expect(error).toMatchObject({
        _tag: "BrowserStorageResetError",
        step: "state",
        message: expect.stringContaining(`Another app ("other-app")`)
      })
      expect(yield* directoryExists(tree, "opfs")).toBe(true)
      expect(local.values.get(markerKey)).toBe(encoded(marker()))
      expect(local.values.has(evictionMarkerKey("other-app"))).toBe(true)
    })
  )

  it.effect("resets when no database is present even if another app's marker exists", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const root = yield* tree.root()
      yield* root.directory("opfs", true)
      const local = makeStorage({ enumerate: true })
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker())
      writeEvictionMarker(
        [local.storage],
        "other-app",
        marker("other.sqlite3", "sqlite-wasm-opfs")
      )

      yield* reset(tree, { local, session })

      expect(yield* directoryExists(tree, "opfs")).toBe(false)
      expect(local.values.has(markerKey)).toBe(false)
      expect(session.values.has(markerKey)).toBe(false)
      expect(local.values.has(evictionMarkerKey("other-app"))).toBe(true)
    })
  )

  it.effect("deletes the database, app files, and both markers when evicted", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const root = yield* tree.root()
      yield* root.directory("opfs", true)
      yield* addAppFile(tree)
      yield* addFile(tree, "files", "keep-me.txt")
      const local = makeStorage()
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker())

      const result = yield* reset(tree, { local, session })

      expect(yield* directoryExists(tree, "opfs")).toBe(false)
      expect(yield* appFileExists(tree, "attachment.txt")).toBe(false)
      expect(yield* directoryExists(tree, "files")).toBe(true)
      expect(local.values.has(markerKey)).toBe(false)
      expect(session.values.has(markerKey)).toBe(false)
      expect(result.lock.releases()).toBe(1)
    })
  )

  it.effect("resets with no marker when files survive", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addAppFile(tree)
      const result = yield* reset(tree)

      expect(yield* appFileExists(tree, "attachment.txt")).toBe(false)
      expect(result.lock.releases()).toBe(1)
    })
  )

  it.effect("keeps the marker when the database removal fails", () =>
    Effect.gen(function* () {
      const tree = yield* withDatabaseRemovalFailure(makeMemoryFileTree())
      const root = yield* tree.root()
      yield* root.directory("opfs", true)
      const local = makeStorage()
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker())

      const error = yield* Effect.flip(reset(tree, { local, session }))
      expect(error).toMatchObject({
        _tag: "BrowserStorageResetError",
        step: "database"
      })
      expect(local.values.get(markerKey)).toBe(encoded(marker()))
      expect(session.values.get(markerKey)).toBe(encoded(marker()))
    })
  )

  it.effect("keeps the marker when the file removal fails", () =>
    Effect.gen(function* () {
      const tree = yield* withFilesRemovalFailure(makeMemoryFileTree())
      const root = yield* tree.root()
      yield* root.directory("opfs", true)
      const files = yield* root.directory("files", true)
      const app = yield* files.directory(appId, true)
      yield* app.file("attachment.txt", true)
      const local = makeStorage()
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker())

      const error = yield* Effect.flip(reset(tree, { local, session }))
      expect(error).toMatchObject({
        _tag: "BrowserStorageResetError",
        step: "files"
      })
      expect(local.values.get(markerKey)).toBe(encoded(marker()))
      expect(session.values.get(markerKey)).toBe(encoded(marker()))
    })
  )

  it.effect("reports a marker removal failure after the data is gone", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const root = yield* tree.root()
      yield* root.directory("opfs", true)
      const local = makeStorage({ removeThrows: true })
      const session = makeStorage({ removeThrows: true })
      writeEvictionMarker([local.storage, session.storage], appId, marker())

      const error = yield* Effect.flip(reset(tree, { local, session }))
      expect(error).toMatchObject({
        _tag: "BrowserStorageResetError",
        step: "marker"
      })
      expect(yield* directoryExists(tree, "opfs")).toBe(false)
    })
  )

  it.effect("reports a lock failure without deleting", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const root = yield* tree.root()
      yield* root.directory("opfs", true)
      const lock = makeLock({ throws: true })

      const error = yield* Effect.flip(reset(tree, { lock }))
      expect(error).toMatchObject({
        _tag: "BrowserStorageResetError",
        step: "lock"
      })
      expect(yield* directoryExists(tree, "opfs")).toBe(true)
    })
  )

  it.effect("ignores missing reset targets", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const local = makeStorage()
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker())

      const result = yield* reset(tree, { local, session })
      expect(result).toBeDefined()
      expect(local.values.has(markerKey)).toBe(false)
      expect(session.values.has(markerKey)).toBe(false)
    })
  )

  it.effect("uses a typed reset error", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const lock = makeLock({ throws: true })
      const error = yield* Effect.flip(reset(tree, { lock }))
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError" })
    })
  )
})

describe("resetPgliteStorage", () => {
  it.effect("deletes IndexedDB, app files, and the marker for a version mismatch", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addAppFile(tree)
      yield* addFile(tree, "files", "keep-me.txt")
      const idb = makeIdb()
      const local = makeStorage()
      const session = makeStorage()
      const value = marker(databaseName, "pglite-idb", "18.7")
      writeEvictionMarker([local.storage, session.storage], appId, value)

      const result = yield* resetPglite(tree, idb, {
        local,
        session,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })

      expect(idb.deleted).toEqual([`/pglite/${databaseName}`])
      expect(yield* appFileExists(tree, "attachment.txt")).toBe(false)
      expect(yield* directoryExists(tree, "files")).toBe(true)
      expect(local.values.has(markerKey)).toBe(false)
      expect(session.values.has(markerKey)).toBe(false)
      expect(result.lock.releases()).toBe(1)
    })
  )

  it.effect("is not blocked by another app's marker", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const local = makeStorage({ enumerate: true })
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker(databaseName, "pglite-idb", "18.7"))
      writeEvictionMarker(
        [local.storage],
        "other-app",
        marker("other.sqlite3", "sqlite-wasm-opfs")
      )

      yield* resetPglite(tree, idb, {
        local,
        session,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })

      expect(idb.deleted).toEqual([`/pglite/${databaseName}`])
      expect(local.values.has(markerKey)).toBe(false)
      expect(local.values.has(evictionMarkerKey("other-app"))).toBe(true)
    })
  )

  it.effect("refuses a PGlite reset while another app names the same database", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const local = makeStorage({ enumerate: true })
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker(databaseName, "pglite-idb", "18.7"))
      writeEvictionMarker(
        [local.storage],
        "other-app",
        marker(databaseName, "pglite-idb", "18.7")
      )

      const error = yield* Effect.flip(
        resetPglite(tree, idb, {
          local,
          session,
          authorization: { kind: "version-mismatch", serverVersion: "18.7" }
        })
      )
      expect(error).toMatchObject({
        _tag: "BrowserStorageResetError",
        step: "state",
        message: expect.stringContaining(`Another app ("other-app")`)
      })
      expect(idb.deleted).toEqual([])
      expect(local.values.has(markerKey)).toBe(true)
    })
  )

  it.effect("resets an absent PGlite store even if another app names it", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb({ keys: 0 })
      const local = makeStorage({ enumerate: true })
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker(databaseName, "pglite-idb", "18.7"))
      writeEvictionMarker(
        [local.storage],
        "other-app",
        marker(databaseName, "pglite-idb", "18.7")
      )

      yield* resetPglite(tree, idb, { local, session })

      expect(local.values.has(markerKey)).toBe(false)
      expect(local.values.has(evictionMarkerKey("other-app"))).toBe(true)
    })
  )

  it.effect("refuses a PGlite reset when the other app's marker cannot be read", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const local = makeStorage({ enumerate: true })
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker(databaseName, "pglite-idb", "18.7"))
      local.values.set(evictionMarkerKey("other-app"), "{corrupt")

      const error = yield* Effect.flip(
        resetPglite(tree, idb, {
          local,
          session,
          authorization: { kind: "version-mismatch", serverVersion: "18.7" }
        })
      )
      expect(error).toMatchObject({
        _tag: "BrowserStorageResetError",
        step: "state",
        message: expect.stringContaining("could not be read")
      })
      expect(idb.deleted).toEqual([])
    })
  )

  it.effect("refuses a version mismatch whose marker changed", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const local = makeStorage()
      writeEvictionMarker(
        [local.storage],
        appId,
        marker(databaseName, "pglite-idb", "18.8")
      )

      const error = yield* Effect.flip(
        resetPglite(tree, idb, {
          local,
          authorization: { kind: "version-mismatch", serverVersion: "18.7" }
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
      expect(idb.deleted).toEqual([])
    })
  )

  it.effect("refuses to reset while a foreign SQLite store is present", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addDatabaseEntry(tree)
      const idb = makeIdb()
      const local = makeStorage()
      writeEvictionMarker(
        [local.storage],
        appId,
        marker(databaseName, "pglite-idb", "18.7")
      )

      const error = yield* Effect.flip(
        resetPglite(tree, idb, {
          local,
          authorization: { kind: "version-mismatch", serverVersion: "18.7" }
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
      expect(idb.deleted).toEqual([])
      expect(local.values.has(markerKey)).toBe(true)
    })
  )

  it.effect("refuses a marker from a different store kind", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const local = makeStorage()
      writeEvictionMarker([local.storage], appId, marker(databaseName, "sqlite-wasm-opfs", "18.7"))

      const error = yield* Effect.flip(
        resetPglite(tree, idb, {
          local,
          authorization: { kind: "version-mismatch", serverVersion: "18.7" }
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
      expect(idb.deleted).toEqual([])
    })
  )

  it.effect("refuses a marker for another database", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const local = makeStorage()
      writeEvictionMarker([local.storage], appId, marker("other.db", "pglite-idb", "18.7"))

      const error = yield* Effect.flip(
        resetPglite(tree, idb, {
          local,
          authorization: { kind: "version-mismatch", serverVersion: "18.7" }
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
      expect(idb.deleted).toEqual([])
    })
  )

  it.effect("refuses when the marker cannot be read", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const storage: StorageLike = {
        getItem: () => {
          throw new Error("read failed")
        },
        setItem: () => undefined,
        removeItem: () => undefined
      }

      const error = yield* Effect.flip(
        resetPgliteStorage({
          appId,
          databaseName,
          tree,
          port: idb.port,
          storages: [storage],
          lock: makeLock().lock,
          authorization: { kind: "version-mismatch", serverVersion: "18.7" }
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
      expect(idb.deleted).toEqual([])
    })
  )

  it.effect("attempts every storage when one marker removal fails", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const local = makeStorage({ removeThrows: true })
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker(databaseName, "pglite-idb", "18.7"))

      const error = yield* Effect.flip(
        resetPglite(tree, idb, {
          local,
          session,
          authorization: { kind: "version-mismatch", serverVersion: "18.7" }
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "marker" })
      expect(local.values.has(markerKey)).toBe(true)
      expect(session.values.has(markerKey)).toBe(false)
    })
  )

  it.effect("refuses a version mismatch from a different boot generation", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const local = makeStorage()
      writeEvictionMarker(
        [local.storage],
        appId,
        {
          ...marker(databaseName, "pglite-idb", "18.7"),
          instanceId: "instance-1"
        }
      )

      const error = yield* Effect.flip(
        resetPglite(tree, idb, {
          local,
          authorization: {
            kind: "version-mismatch",
            serverVersion: "18.7",
            instanceId: "instance-2"
          }
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
      expect(idb.deleted).toEqual([])
    })
  )

  it.effect("reports a blocked IndexedDB delete as an indexeddb step", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb({ failDelete: true })
      const local = makeStorage()
      writeEvictionMarker(
        [local.storage],
        appId,
        marker(databaseName, "pglite-idb", "18.7")
      )

      const error = yield* Effect.flip(
        resetPglite(tree, idb, {
          local,
          authorization: { kind: "version-mismatch", serverVersion: "18.7" }
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "indexeddb" })
      expect(local.values.has(markerKey)).toBe(true)
    })
  )
})

describe("sqliteWasmEviction", () => {
  it("delegates marker reads, writes, decisions, and matches", () => {
    const adapter = sqliteWasmEviction(makeMemoryFileTree())
    const local = makeStorage()
    const session = makeStorage()
    const value = marker()

    expect(adapter.readMarker([local.storage, session.storage], appId)).toEqual({
      ok: true,
      value: null
    })
    expect(adapter.writeMarker([local.storage, session.storage], appId, value)).toEqual({
      wrote: true
    })
    expect(local.values.get(markerKey)).toBe(encoded(value))
    expect(session.values.get(markerKey)).toBe(encoded(value))
    expect(adapter.matchesDatabase(value, databaseName)).toBe(true)
    expect(adapter.matchesDatabase(marker("other"), databaseName)).toBe(false)
    expect(
      adapter.decide({ markerPresent: false, databasePresent: false, filesPresent: false })
    ).toBe("first-boot")
    expect(adapter.shouldWrite("first-boot", null)).toBe(true)
    expect(adapter.shouldWrite("existing", value)).toBe(false)
  })

  it.effect("reports a PGlite store as foreign through the SQLite adapter", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const idb = makeIdb()
      const adapter = sqliteWasmEviction(tree, idb.port)
      const presence = yield* adapter.probe(appId, databaseName)
      expect(presence).toMatchObject({ foreignDatabasePresent: true })
    })
  )

  it.effect("reports a differently named PGlite store as foreign", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const port: PgliteIdbPort = {
        list: () => Effect.succeed(["/pglite/other"]),
        count: () => Effect.succeed(1),
        delete: () => Effect.void
      }
      const adapter = sqliteWasmEviction(tree, port)
      const presence = yield* adapter.probe(appId, databaseName)
      expect(presence).toMatchObject({ foreignDatabasePresent: true })
    })
  )

  it.effect("refuses a SQLite reset while a differently named PGlite store exists", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const local = makeStorage()
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker())
      const port: PgliteIdbPort = {
        list: () => Effect.succeed(["/pglite/other"]),
        count: () => Effect.succeed(1),
        delete: () => Effect.void
      }

      const error = yield* Effect.flip(
        resetBrowserStorage({
          appId,
          databaseName,
          tree,
          storages: [local.storage, session.storage],
          lock: makeLock().lock,
          authorization: { kind: "evicted" },
          foreignProbe: () => foreignAnyPglite(port)
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
      expect(local.values.has(markerKey)).toBe(true)
    })
  )

  it.effect("probes the injected tree and resets under the injected lock", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addDatabaseEntry(tree)
      yield* addAppFile(tree)
      const adapter = sqliteWasmEviction(tree)

      expect(yield* adapter.probe(appId, databaseName)).toEqual({
        databasePresent: true,
        filesPresent: true,
        foreignDatabasePresent: false
      })

      const root = yield* tree.root()
      yield* root.remove("opfs", true)
      const local = makeStorage()
      const session = makeStorage()
      const lock = makeLock()
      adapter.writeMarker([local.storage, session.storage], appId, marker())

      yield* adapter.reset({
        appId,
        databaseName,
        storages: [local.storage, session.storage],
        lock: lock.lock,
        authorization: { kind: "evicted" }
      })

      expect(yield* appFileExists(tree, "attachment.txt")).toBe(false)
      expect(local.values.has(markerKey)).toBe(false)
      expect(session.values.has(markerKey)).toBe(false)
      expect(lock.releases()).toBe(1)
    })
  )

  it.effect("refuses a SQLite adapter reset while a differently named PGlite store exists", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const local = makeStorage()
      const session = makeStorage()
      writeEvictionMarker([local.storage, session.storage], appId, marker())
      const port: PgliteIdbPort = {
        list: () => Effect.succeed(["/pglite/other"]),
        count: () => Effect.succeed(1),
        delete: () => Effect.void
      }
      const adapter = sqliteWasmEviction(tree, port)

      const error = yield* Effect.flip(
        adapter.reset({
          appId,
          databaseName,
          storages: [local.storage, session.storage],
          lock: makeLock().lock,
          authorization: { kind: "evicted" }
        })
      )
      expect(error).toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
      expect(local.values.has(markerKey)).toBe(true)
    })
  )
})

describe("pgliteEviction", () => {
  it.effect("probes IndexedDB and writes a PGlite marker", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addAppFile(tree)
      const idb = makeIdb()
      const adapter = pgliteEviction({ tree, port: idb.port })
      const local = makeStorage()

      expect(yield* adapter.probe(appId, databaseName)).toEqual({
        databasePresent: true,
        filesPresent: true,
        foreignDatabasePresent: false
      })
      const value = marker(databaseName, "pglite-idb", "18.7")
      adapter.writeMarker([local.storage], appId, value)
      expect(local.values.get(markerKey)).toBe(encoded(value))
      expect(adapter.kind).toBe("pglite-idb")
      expect(adapter.shouldWrite("existing", value)).toBe(false)
      expect(adapter.shouldWrite("existing", marker(databaseName, "pglite-idb"))).toBe(true)
    })
  )

  it.effect("resets the IndexedDB store under the injected lock", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      yield* addAppFile(tree)
      const idb = makeIdb()
      const adapter = pgliteEviction({ tree, port: idb.port })
      const local = makeStorage()
      const lock = makeLock()
      const value = marker(databaseName, "pglite-idb", "18.7")
      adapter.writeMarker([local.storage], appId, value)

      yield* adapter.reset({
        appId,
        databaseName,
        storages: [local.storage],
        lock: lock.lock,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })

      expect(idb.deleted).toEqual([`/pglite/${databaseName}`])
      expect(yield* appFileExists(tree, "attachment.txt")).toBe(false)
      expect(local.values.has(markerKey)).toBe(false)
      expect(lock.releases()).toBe(1)
    })
  )
})
