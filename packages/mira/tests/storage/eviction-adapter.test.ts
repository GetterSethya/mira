import { describe, expect, it } from "vitest"

import { pgliteEviction, sqliteWasmEviction } from "@/browser/eviction.js"
import { probeFileNamespace, probeOpfs, probePglite, resetBrowserStorage, resetPgliteStorage } from "@/browser/eviction-adapter.js"
import { encodeEvictionMarker, writeEvictionMarker, type EvictionMarker, type StorageLike } from "@/storage/eviction-policy.js"
import type { DirectoryNode, FileTree } from "@/storage/file-store.js"
import type { BrowserStorageResetAuthorization } from "@/storage/eviction-adapter-types.js"
import { evictionMarkerKey } from "@/storage/paths.js"
import { probeAnyPgliteStore, probePgliteStore } from "@/storage/pglite-idb.js"
import { makeMemoryFileTree } from "@/storage/memory-tree.js"
import type { PgliteIdbPort } from "@/storage/pglite-idb.js"

const appId = "example-browser"
const databaseName = "example-browser.sqlite3"
const markerKey = evictionMarkerKey(appId)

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

interface FakeStorage {
  readonly values: Map<string, string>
  readonly storage: StorageLike
}

const makeStorage = (
  options: { readonly removeThrows?: boolean; readonly enumerate?: boolean } = {}
): FakeStorage => {
  const values = new Map<string, string>()
  return {
    values,
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value)
      },
      removeItem: (key) => {
        if (options.removeThrows === true) throw new Error("remove failed")
        values.delete(key)
      },
      keys: () => [...values.keys()]
    }
  }
}

const addFile = async (tree: FileTree, namespace: string, name: string): Promise<void> => {
  const root = await tree.root()
  const directory = await root.directory(namespace, true)
  const file = await directory.file(name, true)
  const writer = await file.openWriter()
  await writer.write(new Uint8Array([1, 2, 3]))
  await writer.close()
}

const addAppFile = async (tree: FileTree): Promise<void> => {
  const root = await tree.root()
  const files = await root.directory("files", true)
  const app = await files.directory(appId, true)
  const file = await app.file("attachment.txt", true)
  const writer = await file.openWriter()
  await writer.write(new Uint8Array([7]))
  await writer.close()
}

const addDatabaseEntry = async (tree: FileTree): Promise<void> => {
  const root = await tree.root()
  const opfs = await root.directory("opfs", true)
  const slot = await opfs.file("slot", true)
  const writer = await slot.openWriter()
  await writer.write(new Uint8Array([1]))
  await writer.close()
}

const directoryExists = async (tree: FileTree, name: string): Promise<boolean> => {
  try {
    const root = await tree.root()
    await root.directory(name, false)
    return true
  } catch {
    return false
  }
}

const appFileExists = async (tree: FileTree, name: string): Promise<boolean> => {
  try {
    const root = await tree.root()
    const files = await root.directory("files", false)
    const app = await files.directory(appId, false)
    await app.file(name, false)
    return true
  } catch {
    return false
  }
}

const withDatabaseRemovalFailure = async (tree: FileTree): Promise<FileTree> => {
  const root = await tree.root()
  const failing: DirectoryNode = {
    ...root,
    remove: async (name, recursive) => {
      if (name === "opfs") throw new Error("database remove failed")
      return root.remove(name, recursive)
    }
  }
  return { root: async () => failing }
}

const withFilesRemovalFailure = async (tree: FileTree): Promise<FileTree> => {
  const root = await tree.root()
  const files = await root.directory("files", true)
  const failingFiles: DirectoryNode = {
    ...files,
    remove: async () => {
      throw new Error("files remove failed")
    }
  }
  const failingRoot: DirectoryNode = {
    ...root,
    directory: async (name, create) =>
      name === "files" ? failingFiles : root.directory(name, create)
  }
  return { root: async () => failingRoot }
}

const makeLock = (options: { readonly throws?: boolean } = {}) => {
  let releases = 0
  return {
    releases: () => releases,
    lock: async () => {
      if (options.throws === true) throw new Error("lock failed")
      return () => {
        releases += 1
      }
    }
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
} = {}): FakeIdb => {
  const name = `/pglite/${databaseName}`
  const names = new Set(options.listed === false ? [] : [name])
  const keys = new Map([[`${name}:FILE_DATA`, options.keys ?? 1]])
  const deleted: Array<string> = []
  const failDelete = options.failDelete ?? false
  const port: PgliteIdbPort = {
    list: async () => [...names],
    count: async (database, store) => keys.get(`${database}:${store}`) ?? 0,
    delete: async (database) => {
      if (failDelete) throw new Error("delete blocked")
      deleted.push(database)
      names.delete(database)
      keys.delete(`${database}:FILE_DATA`)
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
) => {
  const local = options.local ?? makeStorage()
  const session = options.session ?? makeStorage()
  const lock = options.lock ?? makeLock()
  return resetBrowserStorage({
    appId,
    databaseName,
    tree,
    storages: [local.storage, session.storage],
    lock: lock.lock,
    authorization: options.authorization ?? { kind: "evicted" }
  }).then(() => ({ local, session, lock }))
}

const resetPglite = (
  tree: FileTree,
  idb: FakeIdb,
  options: {
    readonly local?: FakeStorage
    readonly session?: FakeStorage
    readonly lock?: ReturnType<typeof makeLock>
    readonly authorization?: BrowserStorageResetAuthorization
  } = {}
) => {
  const local = options.local ?? makeStorage()
  const session = options.session ?? makeStorage()
  const lock = options.lock ?? makeLock()
  return resetPgliteStorage({
    appId,
    databaseName,
    tree,
    port: idb.port,
    storages: [local.storage, session.storage],
    lock: lock.lock,
    authorization: options.authorization ?? { kind: "evicted" }
  }).then(() => ({ local, session, lock }))
}

describe("probeFileNamespace", () => {
  it("reports the app file namespace without opening the database", async () => {
    const tree = makeMemoryFileTree()
    await expect(probeFileNamespace(tree, appId, databaseName)).resolves.toBe(false)
    await addAppFile(tree)
    await expect(probeFileNamespace(tree, appId, databaseName)).resolves.toBe(true)
  })

  it("does not count a file outside the app namespace", async () => {
    const tree = makeMemoryFileTree()
    await addFile(tree, "files", "other.txt")
    await expect(probeFileNamespace(tree, appId, databaseName)).resolves.toBe(false)
  })
})

describe("probeOpfs", () => {
  it("reports missing directories as absent", async () => {
    await expect(probeOpfs(makeMemoryFileTree(), appId, databaseName)).resolves.toEqual({
      databasePresent: false,
      filesPresent: false,
      foreignDatabasePresent: false
    })
  })

  it("reports an empty opfs directory as absent", async () => {
    const tree = makeMemoryFileTree()
    const root = await tree.root()
    await root.directory("opfs", true)
    await expect(probeOpfs(tree, appId, databaseName)).resolves.toEqual({
      databasePresent: false,
      filesPresent: false,
      foreignDatabasePresent: false
    })
  })

  it("reports an opfs entry and an app file as present", async () => {
    const tree = makeMemoryFileTree()
    await addDatabaseEntry(tree)
    await addAppFile(tree)
    await expect(probeOpfs(tree, appId, databaseName)).resolves.toEqual({
      databasePresent: true,
      filesPresent: true,
      foreignDatabasePresent: false
    })
  })

  it("wraps a root failure as a check error", async () => {
    const tree: FileTree = {
      root: async () => {
        throw new Error("root failed")
      }
    }
    await expect(probeOpfs(tree, appId, databaseName)).rejects.toMatchObject({
      _tag: "BrowserEvictionCheckError"
    })
  })

  it("reports a PGlite store as a foreign store", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb()
    await expect(
      probeOpfs(tree, appId, databaseName, () => probePgliteStore(idb.port, databaseName))
    ).resolves.toMatchObject({ foreignDatabasePresent: true })
  })

  it("reports any PGlite store as a foreign store", async () => {
    const port: PgliteIdbPort = {
      list: async () => ["/pglite/other"],
      count: async () => 1,
      delete: async () => undefined
    }
    await expect(probeAnyPgliteStore(port)).resolves.toBe(true)
  })

  it("ignores non-PGlite names and empty PGlite stores", async () => {
    const nonPglite: PgliteIdbPort = {
      list: async () => ["other-db"],
      count: async () => 1,
      delete: async () => undefined
    }
    const emptyPglite: PgliteIdbPort = {
      list: async () => ["/pglite/empty"],
      count: async () => 0,
      delete: async () => undefined
    }
    await expect(probeAnyPgliteStore(nonPglite)).resolves.toBe(false)
    await expect(probeAnyPgliteStore(emptyPglite)).resolves.toBe(false)
  })
})

describe("probePglite", () => {
  it("wraps a PGlite list failure as a check error", async () => {
    const tree = makeMemoryFileTree()
    const port: PgliteIdbPort = {
      list: async () => {
        throw new Error("list failed")
      },
      count: async () => 0,
      delete: async () => undefined
    }
    await expect(probePglite(port, tree, appId, databaseName)).rejects.toMatchObject({
      _tag: "BrowserEvictionCheckError"
    })
  })

  it("wraps a PGlite count failure as a check error", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb()
    const port: PgliteIdbPort = {
      list: () => idb.port.list(),
      count: async () => {
        throw new Error("count failed")
      },
      delete: (name) => idb.port.delete(name)
    }
    await expect(probePglite(port, tree, appId, databaseName)).rejects.toMatchObject({
      _tag: "BrowserEvictionCheckError"
    })
  })

  it("reports a SQLite OPFS store as foreign", async () => {
    const tree = makeMemoryFileTree()
    await addDatabaseEntry(tree)
    await expect(probePglite(makeIdb().port, tree, appId, databaseName)).resolves.toMatchObject({
      foreignDatabasePresent: true
    })
  })

  it("reports present only for a listed store with keys", async () => {
    const tree = makeMemoryFileTree()
    await addAppFile(tree)
    await expect(probePglite(makeIdb().port, tree, appId, databaseName)).resolves.toEqual({
      databasePresent: true,
      filesPresent: true,
      foreignDatabasePresent: false
    })
    await expect(probePglite(makeIdb({ keys: 0 }).port, tree, appId, databaseName)).resolves.toEqual({
      databasePresent: false,
      filesPresent: true,
      foreignDatabasePresent: false
    })
    await expect(probePglite(makeIdb({ listed: false }).port, tree, appId, databaseName)).resolves.toEqual({
      databasePresent: false,
      filesPresent: true,
      foreignDatabasePresent: false
    })
  })
})

describe("resetBrowserStorage", () => {
  it("refuses to reset a present database and keeps the marker", async () => {
    const tree = makeMemoryFileTree()
    await addDatabaseEntry(tree)
    const local = makeStorage()
    const session = makeStorage()
    const value = marker()
    writeEvictionMarker([local.storage, session.storage], appId, value)
    const lock = makeLock()

    await expect(
      reset(tree, { local, session, lock }).catch((error: unknown) => {
        throw error
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })

    expect(await directoryExists(tree, "opfs")).toBe(true)
    expect(local.values.get(markerKey)).toBe(encoded(value))
    expect(session.values.get(markerKey)).toBe(encoded(value))
    expect(lock.releases()).toBe(1)
  })

  it("refuses a SQLite reset while another app's marker exists", async () => {
    const tree = makeMemoryFileTree()
    await addDatabaseEntry(tree)
    const local = makeStorage({ enumerate: true })
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker())
    writeEvictionMarker(
      [local.storage],
      "other-app",
      marker("other.sqlite3", "sqlite-wasm-opfs")
    )

    await expect(reset(tree, { local, session })).rejects.toMatchObject({
      _tag: "BrowserStorageResetError",
      step: "state",
      message: expect.stringContaining(`Another app ("other-app")`)
    })
    expect(await directoryExists(tree, "opfs")).toBe(true)
    expect(local.values.get(markerKey)).toBe(encoded(marker()))
    expect(local.values.has(evictionMarkerKey("other-app"))).toBe(true)
  })

  it("resets when no database is present even if another app's marker exists", async () => {
    const tree = makeMemoryFileTree()
    const root = await tree.root()
    await root.directory("opfs", true)
    const local = makeStorage({ enumerate: true })
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker())
    writeEvictionMarker(
      [local.storage],
      "other-app",
      marker("other.sqlite3", "sqlite-wasm-opfs")
    )

    await reset(tree, { local, session })

    expect(await directoryExists(tree, "opfs")).toBe(false)
    expect(local.values.has(markerKey)).toBe(false)
    expect(session.values.has(markerKey)).toBe(false)
    expect(local.values.has(evictionMarkerKey("other-app"))).toBe(true)
  })

  it("deletes the database, app files, and both markers when evicted", async () => {
    const tree = makeMemoryFileTree()
    const root = await tree.root()
    await root.directory("opfs", true)
    await addAppFile(tree)
    await addFile(tree, "files", "keep-me.txt")
    const local = makeStorage()
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker())

    const result = await reset(tree, { local, session })

    expect(await directoryExists(tree, "opfs")).toBe(false)
    expect(await appFileExists(tree, "attachment.txt")).toBe(false)
    expect(await directoryExists(tree, "files")).toBe(true)
    expect(local.values.has(markerKey)).toBe(false)
    expect(session.values.has(markerKey)).toBe(false)
    expect(result.lock.releases()).toBe(1)
  })

  it("resets with no marker when files survive", async () => {
    const tree = makeMemoryFileTree()
    await addAppFile(tree)
    const result = await reset(tree)

    expect(await appFileExists(tree, "attachment.txt")).toBe(false)
    expect(result.lock.releases()).toBe(1)
  })

  it("keeps the marker when the database removal fails", async () => {
    const tree = await withDatabaseRemovalFailure(makeMemoryFileTree())
    const root = await tree.root()
    await root.directory("opfs", true)
    const local = makeStorage()
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker())

    await expect(reset(tree, { local, session })).rejects.toMatchObject({
      _tag: "BrowserStorageResetError",
      step: "database"
    })
    expect(local.values.get(markerKey)).toBe(encoded(marker()))
    expect(session.values.get(markerKey)).toBe(encoded(marker()))
  })

  it("keeps the marker when the file removal fails", async () => {
    const tree = await withFilesRemovalFailure(makeMemoryFileTree())
    const root = await tree.root()
    await root.directory("opfs", true)
    const files = await root.directory("files", true)
    const app = await files.directory(appId, true)
    await app.file("attachment.txt", true)
    const local = makeStorage()
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker())

    await expect(reset(tree, { local, session })).rejects.toMatchObject({
      _tag: "BrowserStorageResetError",
      step: "files"
    })
    expect(local.values.get(markerKey)).toBe(encoded(marker()))
    expect(session.values.get(markerKey)).toBe(encoded(marker()))
  })

  it("reports a marker removal failure after the data is gone", async () => {
    const tree = makeMemoryFileTree()
    const root = await tree.root()
    await root.directory("opfs", true)
    const local = makeStorage({ removeThrows: true })
    const session = makeStorage({ removeThrows: true })
    writeEvictionMarker([local.storage, session.storage], appId, marker())

    await expect(reset(tree, { local, session })).rejects.toMatchObject({
      _tag: "BrowserStorageResetError",
      step: "marker"
    })
    expect(await directoryExists(tree, "opfs")).toBe(false)
  })

  it("reports a lock failure without deleting", async () => {
    const tree = makeMemoryFileTree()
    const root = await tree.root()
    await root.directory("opfs", true)
    const lock = makeLock({ throws: true })

    await expect(reset(tree, { lock })).rejects.toMatchObject({
      _tag: "BrowserStorageResetError",
      step: "lock"
    })
    expect(await directoryExists(tree, "opfs")).toBe(true)
  })

  it("ignores missing reset targets", async () => {
    const tree = makeMemoryFileTree()
    const local = makeStorage()
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker())

    await expect(reset(tree, { local, session })).resolves.toBeDefined()
    expect(local.values.has(markerKey)).toBe(false)
    expect(session.values.has(markerKey)).toBe(false)
  })

  it("uses a typed reset error", async () => {
    const tree = makeMemoryFileTree()
    const lock = makeLock({ throws: true })
    await expect(reset(tree, { lock })).rejects.toMatchObject({
      _tag: "BrowserStorageResetError"
    })
  })
})

describe("resetPgliteStorage", () => {
  it("deletes IndexedDB, app files, and the marker for a version mismatch", async () => {
    const tree = makeMemoryFileTree()
    await addAppFile(tree)
    await addFile(tree, "files", "keep-me.txt")
    const idb = makeIdb()
    const local = makeStorage()
    const session = makeStorage()
    const value = marker(databaseName, "pglite-idb", "18.7")
    writeEvictionMarker([local.storage, session.storage], appId, value)

    const result = await resetPglite(tree, idb, {
      local,
      session,
      authorization: { kind: "version-mismatch", serverVersion: "18.7" }
    })

    expect(idb.deleted).toEqual([`/pglite/${databaseName}`])
    expect(await appFileExists(tree, "attachment.txt")).toBe(false)
    expect(await directoryExists(tree, "files")).toBe(true)
    expect(local.values.has(markerKey)).toBe(false)
    expect(session.values.has(markerKey)).toBe(false)
    expect(result.lock.releases()).toBe(1)
  })

  it("is not blocked by another app's marker", async () => {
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

    await resetPglite(tree, idb, {
      local,
      session,
      authorization: { kind: "version-mismatch", serverVersion: "18.7" }
    })

    expect(idb.deleted).toEqual([`/pglite/${databaseName}`])
    expect(local.values.has(markerKey)).toBe(false)
    expect(local.values.has(evictionMarkerKey("other-app"))).toBe(true)
  })

  it("refuses a PGlite reset while another app names the same database", async () => {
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

    await expect(
      resetPglite(tree, idb, {
        local,
        session,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })
    ).rejects.toMatchObject({
      _tag: "BrowserStorageResetError",
      step: "state",
      message: expect.stringContaining(`Another app ("other-app")`)
    })
    expect(idb.deleted).toEqual([])
    expect(local.values.has(markerKey)).toBe(true)
  })

  it("resets an absent PGlite store even if another app names it", async () => {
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

    await resetPglite(tree, idb, { local, session })

    expect(local.values.has(markerKey)).toBe(false)
    expect(local.values.has(evictionMarkerKey("other-app"))).toBe(true)
  })

  it("refuses a PGlite reset when the other app's marker cannot be read", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb()
    const local = makeStorage({ enumerate: true })
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker(databaseName, "pglite-idb", "18.7"))
    local.values.set(evictionMarkerKey("other-app"), "{corrupt")

    await expect(
      resetPglite(tree, idb, {
        local,
        session,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })
    ).rejects.toMatchObject({
      _tag: "BrowserStorageResetError",
      step: "state",
      message: expect.stringContaining("could not be read")
    })
    expect(idb.deleted).toEqual([])
  })

  it("refuses a version mismatch whose marker changed", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb()
    const local = makeStorage()
    writeEvictionMarker(
      [local.storage],
      appId,
      marker(databaseName, "pglite-idb", "18.8")
    )

    await expect(
      resetPglite(tree, idb, {
        local,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
    expect(idb.deleted).toEqual([])
  })

  it("refuses to reset while a foreign SQLite store is present", async () => {
    const tree = makeMemoryFileTree()
    await addDatabaseEntry(tree)
    const idb = makeIdb()
    const local = makeStorage()
    writeEvictionMarker(
      [local.storage],
      appId,
      marker(databaseName, "pglite-idb", "18.7")
    )

    await expect(
      resetPglite(tree, idb, {
        local,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
    expect(idb.deleted).toEqual([])
    expect(local.values.has(markerKey)).toBe(true)
  })

  it("refuses a marker from a different store kind", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb()
    const local = makeStorage()
    writeEvictionMarker([local.storage], appId, marker(databaseName, "sqlite-wasm-opfs", "18.7"))

    await expect(
      resetPglite(tree, idb, {
        local,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
    expect(idb.deleted).toEqual([])
  })

  it("refuses a marker for another database", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb()
    const local = makeStorage()
    writeEvictionMarker([local.storage], appId, marker("other.db", "pglite-idb", "18.7"))

    await expect(
      resetPglite(tree, idb, {
        local,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
    expect(idb.deleted).toEqual([])
  })

  it("refuses when the marker cannot be read", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb()
    const storage: StorageLike = {
      getItem: () => {
        throw new Error("read failed")
      },
      setItem: () => undefined,
      removeItem: () => undefined
    }

    await expect(
      resetPgliteStorage({
        appId,
        databaseName,
        tree,
        port: idb.port,
        storages: [storage],
        lock: makeLock().lock,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
    expect(idb.deleted).toEqual([])
  })

  it("attempts every storage when one marker removal fails", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb()
    const local = makeStorage({ removeThrows: true })
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker(databaseName, "pglite-idb", "18.7"))

    await expect(
      resetPglite(tree, idb, {
        local,
        session,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "marker" })
    expect(local.values.has(markerKey)).toBe(true)
    expect(session.values.has(markerKey)).toBe(false)
  })

  it("refuses a version mismatch from a different boot generation", async () => {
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

    await expect(
      resetPglite(tree, idb, {
        local,
        authorization: {
          kind: "version-mismatch",
          serverVersion: "18.7",
          instanceId: "instance-2"
        }
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
    expect(idb.deleted).toEqual([])
  })

  it("reports a blocked IndexedDB delete as an indexeddb step", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb({ failDelete: true })
    const local = makeStorage()
    writeEvictionMarker(
      [local.storage],
      appId,
      marker(databaseName, "pglite-idb", "18.7")
    )

    await expect(
      resetPglite(tree, idb, {
        local,
        authorization: { kind: "version-mismatch", serverVersion: "18.7" }
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "indexeddb" })
    expect(local.values.has(markerKey)).toBe(true)
  })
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

  it("reports a PGlite store as foreign through the SQLite adapter", async () => {
    const tree = makeMemoryFileTree()
    const idb = makeIdb()
    const adapter = sqliteWasmEviction(tree, idb.port)
    await expect(adapter.probe(appId, databaseName)).resolves.toMatchObject({
      foreignDatabasePresent: true
    })
  })

  it("reports a differently named PGlite store as foreign", async () => {
    const tree = makeMemoryFileTree()
    const port: PgliteIdbPort = {
      list: async () => ["/pglite/other"],
      count: async () => 1,
      delete: async () => undefined
    }
    const adapter = sqliteWasmEviction(tree, port)
    await expect(adapter.probe(appId, databaseName)).resolves.toMatchObject({
      foreignDatabasePresent: true
    })
  })

  it("refuses a SQLite reset while a differently named PGlite store exists", async () => {
    const tree = makeMemoryFileTree()
    const local = makeStorage()
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker())
    const port: PgliteIdbPort = {
      list: async () => ["/pglite/other"],
      count: async () => 1,
      delete: async () => undefined
    }

    await expect(
      resetBrowserStorage({
        appId,
        databaseName,
        tree,
        storages: [local.storage, session.storage],
        lock: makeLock().lock,
        authorization: { kind: "evicted" },
        foreignProbe: () => probeAnyPgliteStore(port)
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
    expect(local.values.has(markerKey)).toBe(true)
  })

  it("probes the injected tree and resets under the injected lock", async () => {
    const tree = makeMemoryFileTree()
    await addDatabaseEntry(tree)
    await addAppFile(tree)
    const adapter = sqliteWasmEviction(tree)

    await expect(adapter.probe(appId, databaseName)).resolves.toEqual({
      databasePresent: true,
      filesPresent: true,
      foreignDatabasePresent: false
    })

    const root = await tree.root()
    await root.remove("opfs", true)
    const local = makeStorage()
    const session = makeStorage()
    const lock = makeLock()
    adapter.writeMarker([local.storage, session.storage], appId, marker())

    await adapter.reset({
      appId,
      databaseName,
      storages: [local.storage, session.storage],
      lock: lock.lock,
      authorization: { kind: "evicted" }
    })

    expect(await appFileExists(tree, "attachment.txt")).toBe(false)
    expect(local.values.has(markerKey)).toBe(false)
    expect(session.values.has(markerKey)).toBe(false)
    expect(lock.releases()).toBe(1)
  })

  it("refuses a SQLite adapter reset while a differently named PGlite store exists", async () => {
    const tree = makeMemoryFileTree()
    const local = makeStorage()
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, marker())
    const port: PgliteIdbPort = {
      list: async () => ["/pglite/other"],
      count: async () => 1,
      delete: async () => undefined
    }
    const adapter = sqliteWasmEviction(tree, port)

    await expect(
      adapter.reset({
        appId,
        databaseName,
        storages: [local.storage, session.storage],
        lock: makeLock().lock,
        authorization: { kind: "evicted" }
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })
    expect(local.values.has(markerKey)).toBe(true)
  })


})

describe("pgliteEviction", () => {
  it("probes IndexedDB and writes a PGlite marker", async () => {
    const tree = makeMemoryFileTree()
    await addAppFile(tree)
    const idb = makeIdb()
    const adapter = pgliteEviction({ tree, port: idb.port })
    const local = makeStorage()

    await expect(adapter.probe(appId, databaseName)).resolves.toEqual({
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

  it("resets the IndexedDB store under the injected lock", async () => {
    const tree = makeMemoryFileTree()
    await addAppFile(tree)
    const idb = makeIdb()
    const adapter = pgliteEviction({ tree, port: idb.port })
    const local = makeStorage()
    const lock = makeLock()
    const value = marker(databaseName, "pglite-idb", "18.7")
    adapter.writeMarker([local.storage], appId, value)

    await adapter.reset({
      appId,
      databaseName,
      storages: [local.storage],
      lock: lock.lock,
      authorization: { kind: "version-mismatch", serverVersion: "18.7" }
    })

    expect(idb.deleted).toEqual([`/pglite/${databaseName}`])
    expect(await appFileExists(tree, "attachment.txt")).toBe(false)
    expect(local.values.has(markerKey)).toBe(false)
    expect(lock.releases()).toBe(1)
  })
})
