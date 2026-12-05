import { describe, expect, it } from "vitest"

import { sqliteWasmEviction } from "@/browser/eviction.js"
import { probeOpfs, resetBrowserStorage } from "@/browser/eviction-adapter.js"
import type { DirectoryNode, FileTree } from "@/storage/file-store.js"
import { writeEvictionMarker, type StorageLike } from "@/storage/eviction-policy.js"
import { evictionMarkerKey } from "@/storage/paths.js"
import { makeMemoryFileTree } from "@/storage/memory-tree.js"

const appId = "example-browser"
const databaseName = "example-browser.sqlite3"
const markerKey = evictionMarkerKey(appId)

interface FakeStorage {
  readonly values: Map<string, string>
  readonly storage: StorageLike
}

const makeStorage = (options: { readonly removeThrows?: boolean } = {}): FakeStorage => {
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
      }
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

const reset = (
  tree: FileTree,
  options: {
    readonly local?: FakeStorage
    readonly session?: FakeStorage
    readonly lock?: ReturnType<typeof makeLock>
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
    lock: lock.lock
  }).then(() => ({ local, session, lock }))
}

describe("probeOpfs", () => {
  it("reports missing directories as absent", async () => {
    await expect(probeOpfs(makeMemoryFileTree(), appId, databaseName)).resolves.toEqual({
      databasePresent: false,
      filesPresent: false
    })
  })

  it("reports an empty opfs directory as absent", async () => {
    const tree = makeMemoryFileTree()
    const root = await tree.root()
    await root.directory("opfs", true)
    await expect(probeOpfs(tree, appId, databaseName)).resolves.toEqual({
      databasePresent: false,
      filesPresent: false
    })
  })

  it("reports an opfs entry and an app file as present", async () => {
    const tree = makeMemoryFileTree()
    await addDatabaseEntry(tree)
    await addAppFile(tree)
    await expect(probeOpfs(tree, appId, databaseName)).resolves.toEqual({
      databasePresent: true,
      filesPresent: true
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
})

describe("resetBrowserStorage", () => {
  it("refuses to reset a present database and keeps the marker", async () => {
    const tree = makeMemoryFileTree()
    await addDatabaseEntry(tree)
    const local = makeStorage()
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, databaseName)
    const lock = makeLock()

    await expect(
      reset(tree, { local, session, lock }).catch((error: unknown) => {
        throw error
      })
    ).rejects.toMatchObject({ _tag: "BrowserStorageResetError", step: "state" })

    expect(await directoryExists(tree, "opfs")).toBe(true)
    expect(local.values.get(markerKey)).toBe(databaseName)
    expect(session.values.get(markerKey)).toBe(databaseName)
    expect(lock.releases()).toBe(1)
  })

  it("deletes the database, app files, and both markers when evicted", async () => {
    const tree = makeMemoryFileTree()
    const root = await tree.root()
    await root.directory("opfs", true)
    await addAppFile(tree)
    await addFile(tree, "files", "keep-me.txt")
    const local = makeStorage()
    const session = makeStorage()
    writeEvictionMarker([local.storage, session.storage], appId, databaseName)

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
    writeEvictionMarker([local.storage, session.storage], appId, databaseName)

    await expect(reset(tree, { local, session })).rejects.toMatchObject({
      _tag: "BrowserStorageResetError",
      step: "database"
    })
    expect(local.values.get(markerKey)).toBe(databaseName)
    expect(session.values.get(markerKey)).toBe(databaseName)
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
    writeEvictionMarker([local.storage, session.storage], appId, databaseName)

    await expect(reset(tree, { local, session })).rejects.toMatchObject({
      _tag: "BrowserStorageResetError",
      step: "files"
    })
    expect(local.values.get(markerKey)).toBe(databaseName)
    expect(session.values.get(markerKey)).toBe(databaseName)
  })

  it("reports a marker removal failure after the data is gone", async () => {
    const tree = makeMemoryFileTree()
    const root = await tree.root()
    await root.directory("opfs", true)
    const local = makeStorage({ removeThrows: true })
    const session = makeStorage({ removeThrows: true })
    writeEvictionMarker([local.storage, session.storage], appId, databaseName)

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
    writeEvictionMarker([local.storage, session.storage], appId, databaseName)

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

describe("sqliteWasmEviction", () => {
  it("delegates marker reads, writes, decisions, and matches", () => {
    const adapter = sqliteWasmEviction(makeMemoryFileTree())
    const local = makeStorage()
    const session = makeStorage()

    expect(adapter.readMarker([local.storage, session.storage], appId)).toEqual({
      ok: true,
      value: null
    })
    expect(adapter.writeMarker([local.storage, session.storage], appId, databaseName)).toEqual({
      wrote: true
    })
    expect(local.values.get(markerKey)).toBe(databaseName)
    expect(session.values.get(markerKey)).toBe(databaseName)
    expect(adapter.matchesDatabase(databaseName, databaseName)).toBe(true)
    expect(adapter.matchesDatabase("other", databaseName)).toBe(false)
    expect(
      adapter.decide({ markerPresent: false, databasePresent: false, filesPresent: false })
    ).toBe("first-boot")
    expect(adapter.shouldWrite("first-boot")).toBe(true)
    expect(adapter.shouldWrite("existing")).toBe(false)
  })

  it("probes the injected tree and resets under the injected lock", async () => {
    const tree = makeMemoryFileTree()
    await addDatabaseEntry(tree)
    await addAppFile(tree)
    const adapter = sqliteWasmEviction(tree)

    await expect(adapter.probe(appId, databaseName)).resolves.toEqual({
      databasePresent: true,
      filesPresent: true
    })

    const root = await tree.root()
    await root.remove("opfs", true)
    const local = makeStorage()
    const session = makeStorage()
    const lock = makeLock()
    adapter.writeMarker([local.storage, session.storage], appId, databaseName)

    await adapter.reset({
      appId,
      databaseName,
      storages: [local.storage, session.storage],
      lock: lock.lock
    })

    expect(await appFileExists(tree, "attachment.txt")).toBe(false)
    expect(local.values.has(markerKey)).toBe(false)
    expect(session.values.has(markerKey)).toBe(false)
    expect(lock.releases()).toBe(1)
  })
})
