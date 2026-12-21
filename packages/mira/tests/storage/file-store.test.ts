import { assert, describe, it } from "@effect/vitest"
import { Effect, Result, Stream } from "effect"

import { DEFAULT_BROWSER_MAX_STORE_BYTES } from "@/browser/config.js"
import { CONTENT_OVERHEAD_BYTES, DEFAULT_MAX_FILE_SIZE } from "@/http/files.js"
import type { DirectoryNode, FileNode, FileTree } from "@/storage/file-store.js"
import { FileTreeIOError, makeBrowserFileStore } from "@/storage/file-store.js"
import { FileStorageError, FileStorageNotFound } from "@/storage/storage.js"
import { makeMemoryFileTree } from "@/storage/memory-tree.js"

const bytes = (...values: Array<number>) => new Uint8Array(values)

const upload = (store: ReturnType<typeof makeBrowserFileStore>, key: string, data: Uint8Array) =>
  store.upload(key, Stream.fromArray([data]), "application/octet-stream")

const readAll = <A, E>(effect: Effect.Effect<A, E>) => Effect.result(effect)

const quotaError = () => ({ name: "QuotaExceededError", message: "quota exceeded", code: 22 })

const ioError = () => new Error("tree io failure")

type FailOperation = "root" | "directory" | "file" | "size" | "read" | "write" | "delete" | "entries" | "remove"

interface RecordingTree {
  readonly tree: FileTree
  readonly created: ReadonlyArray<string>
  setFail(operation: FailOperation | undefined): void
  setQuota(value: number | undefined): void
}

/**
 * Wrap the memory tree so a test can see `create: true` directory calls and
 * inject one adapter failure at a time.
 */
// @explicit-return -- Returning RecordingTree contextually types the wrapped tree methods.
const makeRecordingTree = (): RecordingTree => {
  const inner = makeMemoryFileTree()
  const created: Array<string> = []
  let fail: FailOperation | undefined
  let quota: number | undefined

  const childPath = (base: string, name: string) => (base === "" ? name : `${base}/${name}`)

  const injected = (operation: FailOperation, cause: unknown) =>
    Effect.fail(new FileTreeIOError({ operation, cause }))

  // @explicit-return -- FileNode contextually types the wrapped file methods.
  const wrapFile = (node: FileNode): FileNode => ({
    size: () => (fail === "size" ? injected("size", ioError()) : node.size()),
    read: () => (fail === "read" ? injected("read", ioError()) : node.read()),
    openWriter: () =>
      Effect.gen(function* () {
        const writer = yield* node.openWriter()
        return {
          write: (chunk: Uint8Array) =>
            fail === "write" ? injected("write", quotaError()) : writer.write(chunk),
          close: () => writer.close(),
          abort: () => writer.abort()
        }
      }),
    delete: () => (fail === "delete" ? injected("delete", ioError()) : node.delete())
  })

  // @explicit-return -- DirectoryNode contextually types the tree methods and breaks recursive inference.
  const wrapDirectory = (node: DirectoryNode, path: string): DirectoryNode => ({
    directory: (name, create) => {
      if (fail === "directory") return injected("directory", ioError())
      const child = childPath(path, name)
      if (create) created.push(child)
      return Effect.map(node.directory(name, create), (next) => wrapDirectory(next, child))
    },
    file: (name, create) =>
      fail === "file" ? injected("file", ioError()) : Effect.map(node.file(name, create), wrapFile),
    remove: (name, recursive) =>
      fail === "remove" ? injected("remove", ioError()) : node.remove(name, recursive),
    entries: () => (fail === "entries" ? injected("entries", ioError()) : node.entries())
  })

  const tree: FileTree = {
    root: () =>
      fail === "root"
        ? injected("root", ioError())
        : Effect.map(inner.root(), (root) => wrapDirectory(root, "")),
    quota: () => Effect.succeed(quota)
  }

  return {
    tree,
    created,
    setFail: (operation) => {
      fail = operation
    },
    setQuota: (value) => {
      quota = value
    }
  }
}

const tagOf = (failure: unknown) => {
  if (typeof failure !== "object" || failure === null) return undefined
  const tag = Reflect.get(failure, "_tag")
  return typeof tag === "string" ? tag : undefined
}

const failureTag = (result: Result.Result<unknown, unknown>) => {
  if (Result.isSuccess(result)) return "success"
  return tagOf(result.failure) ?? "unknown"
}

const failureQuota = (result: Result.Result<unknown, unknown>) => {
  if (Result.isFailure(result) && typeof result.failure === "object" && result.failure !== null) {
    return Reflect.get(result.failure, "quota") === true
  }
  return false
}

describe("browser file store", () => {
  it.effect("upload, read, exists, list, delete round trip", () =>
    Effect.gen(function* () {
      const store = makeBrowserFileStore({ appId: "app-a", tree: makeMemoryFileTree() })
      const data = bytes(1, 2, 3)
      yield* upload(store, "a/one.png", data)
      yield* upload(store, "root.png", bytes(4))

      assert.deepStrictEqual(yield* store.read("a/one.png"), data)
      assert.strictEqual(yield* store.exists("a/one.png"), true)
      assert.deepStrictEqual(yield* store.list("a/"), ["a/one.png"])
      assert.deepStrictEqual(yield* store.list(""), ["a/one.png", "root.png"])

      yield* store.delete("a/one.png")
      assert.strictEqual(yield* store.exists("a/one.png"), false)
      const after = yield* readAll(store.read("a/one.png"))
      assert.strictEqual(failureTag(after), "FileStorageNotFound")
    })
  )

  it.effect("delete is idempotent", () =>
    Effect.gen(function* () {
      const store = makeBrowserFileStore({ appId: "app-a", tree: makeMemoryFileTree() })
      yield* store.delete("missing-key.bin")
      yield* store.delete("missing-key.bin")
      assert.strictEqual(yield* store.exists("missing-key.bin"), false)
    })
  )

  it("url is the bare key", () => {
    const store = makeBrowserFileStore({ appId: "app-a", tree: makeMemoryFileTree() })
    assert.strictEqual(store.url("4f1c.png"), "4f1c.png")
  })

  it.effect("list of a missing prefix creates no directory", () =>
    Effect.gen(function* () {
      const recording = makeRecordingTree()
      const store = makeBrowserFileStore({ appId: "app-a", tree: recording.tree })
      yield* upload(store, "root.png", bytes(1))
      const before = recording.created.length
      assert.deepStrictEqual(yield* store.list("missing/"), [])
      assert.deepStrictEqual(yield* store.list("_thumbs/root.png/"), [])
      assert.deepStrictEqual(yield* store.list("root.png/"), [])
      assert.strictEqual(recording.created.length, before)
    })
  )

  it.effect("unsafe keys fail before any tree call", () =>
    Effect.gen(function* () {
      const unsafeKeys = ["", ".", "..", "a/../b", "../a", "a\\b", "a\u0000b", "/a", "a/", "a..b", "a//b"]
      for (const key of unsafeKeys) {
        const store = makeBrowserFileStore({ appId: "app-a", tree: makeMemoryFileTree() })
        const uploadResult = yield* readAll(upload(store, key, bytes(1)))
        const readResult = yield* readAll(store.read(key))
        const existsResult = yield* readAll(store.exists(key))
        const deleteResult = yield* readAll(store.delete(key))
        const listResult = yield* readAll(store.list(`${key}/`))
        assert.strictEqual(failureTag(uploadResult), "FileStorageError")
        assert.strictEqual(failureTag(readResult), "FileStorageError")
        assert.strictEqual(failureTag(existsResult), "FileStorageError")
        assert.strictEqual(failureTag(deleteResult), "FileStorageError")
        assert.strictEqual(failureTag(listResult), "FileStorageError")
      }
    })
  )

  it.effect("a writer quota error is a quota-marked storage error with no key", () =>
    Effect.gen(function* () {
      const recording = makeRecordingTree()
      const store = makeBrowserFileStore({ appId: "app-a", tree: recording.tree })
      recording.setFail("write")
      const result = yield* readAll(upload(store, "quota.png", bytes(1)))
      assert.strictEqual(failureTag(result), "FileStorageError")
      assert.strictEqual(failureQuota(result), true)
      recording.setFail(undefined)
      assert.strictEqual(yield* store.exists("quota.png"), false)
    })
  )

  it.effect("budget walk rejects a new key over the cap and keeps existing bytes", () =>
    Effect.gen(function* () {
      const store = makeBrowserFileStore({
        appId: "app-a",
        tree: makeMemoryFileTree(),
        maxStoreBytes: 10
      })
      yield* upload(store, "a.bin", new Uint8Array(5))
      const result = yield* readAll(upload(store, "b.bin", new Uint8Array(6)))
      assert.strictEqual(failureTag(result), "FileStorageError")
      assert.strictEqual(failureQuota(result), true)
      assert.strictEqual(yield* store.exists("a.bin"), true)
      assert.strictEqual(yield* store.exists("b.bin"), false)
    })
  )

  it.effect("same-key overwrite subtracts the old node", () =>
    Effect.gen(function* () {
      const store = makeBrowserFileStore({
        appId: "app-a",
        tree: makeMemoryFileTree(),
        maxStoreBytes: 10
      })
      yield* upload(store, "a.bin", new Uint8Array(5))
      yield* upload(store, "a.bin", new Uint8Array(6))
      assert.strictEqual((yield* store.read("a.bin")).byteLength, 6)
    })
  )

  it.effect("new-key replacement beside the old file returns 507 until delete", () =>
    Effect.gen(function* () {
      const store = makeBrowserFileStore({
        appId: "app-a",
        tree: makeMemoryFileTree(),
        maxStoreBytes: 10
      })
      yield* upload(store, "a.bin", new Uint8Array(5))
      yield* upload(store, "b.bin", new Uint8Array(5))
      const replacement = yield* readAll(upload(store, "c.bin", new Uint8Array(1)))
      assert.strictEqual(failureTag(replacement), "FileStorageError")
      assert.strictEqual(failureQuota(replacement), true)
      yield* store.delete("a.bin")
      yield* upload(store, "c.bin", new Uint8Array(1))
      assert.strictEqual(yield* store.exists("c.bin"), true)
    })
  )

  it.effect("a reported quota caps at one quarter", () =>
    Effect.gen(function* () {
      const recording = makeRecordingTree()
      recording.setQuota(20)
      const store = makeBrowserFileStore({ appId: "app-a", tree: recording.tree, maxStoreBytes: 100 })
      const result = yield* readAll(upload(store, "big.bin", new Uint8Array(6)))
      assert.strictEqual(failureTag(result), "FileStorageError")
      assert.strictEqual(failureQuota(result), true)
    })
  )

  it.effect("an effective cap of zero rejects every upload", () =>
    Effect.gen(function* () {
      const recording = makeRecordingTree()
      recording.setQuota(0)
      const store = makeBrowserFileStore({ appId: "app-a", tree: recording.tree, maxStoreBytes: 100 })
      const result = yield* readAll(upload(store, "tiny.bin", new Uint8Array(1)))
      assert.strictEqual(failureTag(result), "FileStorageError")
      assert.strictEqual(failureQuota(result), true)
    })
  )

  it.effect("clear returns the file count and leaves the tree empty", () =>
    Effect.gen(function* () {
      const store = makeBrowserFileStore({ appId: "app-a", tree: makeMemoryFileTree() })
      yield* upload(store, "a/one.bin", bytes(1))
      yield* upload(store, "two.bin", bytes(2))
      assert.strictEqual(yield* store.clear(), 2)
      assert.deepStrictEqual(yield* store.list(""), [])
    })
  )

  it.effect("clear reclaims the budget", () =>
    Effect.gen(function* () {
      const store = makeBrowserFileStore({
        appId: "app-a",
        tree: makeMemoryFileTree(),
        maxStoreBytes: 10
      })
      yield* upload(store, "a.bin", new Uint8Array(5))
      yield* upload(store, "b.bin", new Uint8Array(5))
      const blocked = yield* readAll(upload(store, "c.bin", new Uint8Array(1)))
      assert.strictEqual(failureQuota(blocked), true)
      assert.strictEqual(yield* store.clear(), 2)
      const after = yield* readAll(upload(store, "c.bin", new Uint8Array(1)))
      assert.strictEqual(failureTag(after), "success")
    })
  )

  it.effect("generic tree I/O failures map to FileStorageError", () =>
    Effect.gen(function* () {
      const scenarios: ReadonlyArray<{
        readonly operation: FailOperation
        readonly run: (store: ReturnType<typeof makeBrowserFileStore>) => Effect.Effect<unknown, FileStorageError | FileStorageNotFound>
      }> = [
        {
          operation: "file",
          run: (store) => upload(store, "x.bin", bytes(1))
        },
        {
          operation: "read",
          run: (store) => store.read("x.bin")
        },
        {
          operation: "file",
          run: (store) => store.exists("x.bin")
        },
        {
          operation: "delete",
          run: (store) => store.delete("x.bin")
        },
        {
          operation: "entries",
          run: (store) => store.list("")
        }
      ]

      for (const scenario of scenarios) {
        const recording = makeRecordingTree()
        const store = makeBrowserFileStore({ appId: "app-a", tree: recording.tree })
        yield* upload(store, "x.bin", bytes(1))
        recording.setFail(scenario.operation)
        const result = yield* readAll(scenario.run(store))
        assert.strictEqual(failureTag(result), "FileStorageError")
        recording.setFail(undefined)
      }
    })
  )

  it.effect("a missing app namespace is empty without creating a directory", () =>
    Effect.gen(function* () {
      const recording = makeRecordingTree()
      const store = makeBrowserFileStore({ appId: "app-a", tree: recording.tree })
      assert.strictEqual(recording.created.length, 0)
      assert.strictEqual(yield* store.exists("x.bin"), false)
      assert.deepStrictEqual(yield* store.list(""), [])
      yield* store.delete("x.bin")
      assert.strictEqual(recording.created.length, 0)
    })
  )

  it.effect("missing read stays NotFound, missing exists false, missing list empty, delete succeeds", () =>
    Effect.gen(function* () {
      const store = makeBrowserFileStore({ appId: "app-a", tree: makeMemoryFileTree() })
      const readResult = yield* readAll(store.read("missing.bin"))
      assert.strictEqual(failureTag(readResult), "FileStorageNotFound")
      assert.ok(Result.isFailure(readResult))
      const failure = readResult.failure
      if (typeof failure === "object" && failure !== null) {
        assert.strictEqual(Reflect.get(failure, "key"), "missing.bin")
      }
      assert.strictEqual(yield* store.exists("missing.bin"), false)
      assert.deepStrictEqual(yield* store.list("missing/"), [])
      yield* store.delete("missing.bin")
    })
  )
})

describe("browser file store constants", () => {
  it("the browser defaults match the shared server limits", () => {
    assert.strictEqual(DEFAULT_BROWSER_MAX_STORE_BYTES, 32 * 1024 * 1024)
    assert.strictEqual(CONTENT_OVERHEAD_BYTES, 1024 * 1024)
    assert.strictEqual(DEFAULT_MAX_FILE_SIZE, 8 * 1024 * 1024)
  })
})

describe("FileStorageError quota marker", () => {
  it("keeps the quota marker on the typed error", () => {
    const error = new FileStorageError({ reason: "full", quota: true })
    assert.strictEqual(error.quota, true)
    const missing = new FileStorageNotFound({ key: "a" })
    assert.strictEqual(missing._tag, "FileStorageNotFound")
  })
})

describe("file store revision", () => {
  it.effect("increments on upload, delete, and non-empty clear only", () =>
    Effect.gen(function* () {
      const store = makeBrowserFileStore({
        appId: "app",
        tree: makeMemoryFileTree()
      })
      assert.strictEqual(store.revision(), 0)
      yield* upload(store, "a.txt", bytes(1))
      assert.strictEqual(store.revision(), 1)
      yield* store.delete("a.txt")
      assert.strictEqual(store.revision(), 2)
      yield* upload(store, "b.txt", bytes(1))
      assert.strictEqual(store.revision(), 3)
      assert.strictEqual(yield* store.clear(), 1)
      assert.strictEqual(store.revision(), 4)
      assert.strictEqual(yield* store.clear(), 0)
      assert.strictEqual(store.revision(), 4)

      const failingTree = makeRecordingTree()
      const failingStore = makeBrowserFileStore({
        appId: "app",
        tree: failingTree.tree
      })
      failingTree.setFail("write")
      const failed = yield* Effect.result(upload(failingStore, "c.txt", bytes(1)))
      assert.isTrue(Result.isFailure(failed))
      assert.strictEqual(failingStore.revision(), 0)
      failingTree.setFail(undefined)
      yield* failingStore.delete("missing.txt")
      assert.strictEqual(failingStore.revision(), 0)
    })
  )
})
