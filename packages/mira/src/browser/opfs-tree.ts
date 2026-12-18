/**
 * Origin Private File System adapter for the browser file policy.
 *
 * The root is opened lazily on the first operation and the handle is cached.
 * Spike 1 in the design showed that calling `navigator.storage.getDirectory()`
 * at module top level hangs the request worker, so nothing here touches OPFS
 * until `root()` runs. A failed open is not cached, so a later attempt can
 * retry.
 *
 * The handles are described by local structural types instead of the DOM
 * library, so the module also type-checks in the Node project that pulls it in
 * through `tests/browser` and `app.ts`. The Chrome smoke exercises the real
 * API.
 */
import { Effect } from "effect"

import {
  FileTreeIOError,
  FileTreeMissingError,
  type DirectoryNode,
  type FileNode,
  type FileTree,
  type FileTreeFailure,
  type FileWriter
} from "@/storage/file-store.js"

type TreeEntry = readonly [string, "file" | "directory"]

const isRecordValue = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null

interface OpfsWritable {
  write(chunk: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

interface OpfsFile {
  readonly size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

interface OpfsFileHandle {
  getFile(): Promise<OpfsFile>
  createWritable(): Promise<OpfsWritable>
}

interface OpfsEntry {
  readonly kind: string
}

interface OpfsDirectoryHandle {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandle>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle>
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>
  entries(): AsyncIterableIterator<[string, OpfsEntry]>
}

const isOpfsDirectory = (value: unknown): value is OpfsDirectoryHandle =>
  isRecordValue(value) &&
  typeof Reflect.get(value, "getDirectoryHandle") === "function" &&
  typeof Reflect.get(value, "getFileHandle") === "function" &&
  typeof Reflect.get(value, "removeEntry") === "function" &&
  typeof Reflect.get(value, "entries") === "function"

const isStorageManager = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null

const storageManager = (): Readonly<Record<string, unknown>> => {
  const navigatorValue: unknown = Reflect.get(globalThis, "navigator")
  if (!isStorageManager(navigatorValue)) {
    throw new Error("The browser navigator is unavailable; OPFS needs a worker navigator.")
  }
  const storage: unknown = Reflect.get(navigatorValue, "storage")
  if (!isStorageManager(storage)) {
    throw new Error("navigator.storage is unavailable; this host has no OPFS capability.")
  }
  return storage
}

const errorName = (cause: unknown) => {
  if (!isRecordValue(cause)) return undefined
  const name = Reflect.get(cause, "name")
  return typeof name === "string" ? name : undefined
}

const normalize = (operation: string, path: string, cause: unknown): FileTreeFailure => {
  const name = errorName(cause)
  if (name === "NotFoundError" || name === "TypeMismatchError") {
    return new FileTreeMissingError({ path })
  }
  return new FileTreeIOError({ operation, cause })
}

const attempt = <A>(
  operation: string,
  path: string,
  run: () => Promise<A>
): Effect.Effect<A, FileTreeFailure> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => normalize(operation, path, cause)
  })

const storage = (): Effect.Effect<Readonly<Record<string, unknown>>, FileTreeIOError> =>
  Effect.try({
    try: () => storageManager(),
    catch: (cause) => new FileTreeIOError({ operation: "read navigator storage", cause })
  })

const joinPath = (base: string, name: string) => (base === "" ? name : `${base}/${name}`)

const readEntry = (
  source: AsyncIterator<[string, OpfsEntry]>,
  path: string
): Effect.Effect<IteratorResult<[string, OpfsEntry]>, FileTreeIOError> =>
  Effect.tryPromise({
    try: () => source.next(),
    catch: (cause) => new FileTreeIOError({ operation: `entries ${path || "/"}`, cause })
  })

const collectEntries = (
  handle: OpfsDirectoryHandle,
  path: string
): Effect.Effect<ReadonlyArray<TreeEntry>, FileTreeFailure> =>
  Effect.gen(function* () {
    const source = handle.entries()
    const collected: Array<TreeEntry> = []
    let next = yield* readEntry(source, path)
    while (next.done !== true) {
      const [name, entry] = next.value
      collected.push([name, entry.kind === "directory" ? "directory" : "file"])
      next = yield* readEntry(source, path)
    }
    return collected
  })

const fileNode = (directory: OpfsDirectoryHandle, name: string, path: string): FileNode => ({
  size: () =>
    Effect.gen(function* () {
      const handle = yield* attempt(`open file ${path}`, path, () => directory.getFileHandle(name))
      const file = yield* attempt(`read ${path}`, path, () => handle.getFile())
      return file.size
    }),
  read: () =>
    Effect.gen(function* () {
      const handle = yield* attempt(`open file ${path}`, path, () => directory.getFileHandle(name))
      const file = yield* attempt(`read ${path}`, path, () => handle.getFile())
      const buffer = yield* attempt(`read ${path}`, path, () => file.arrayBuffer())
      return new Uint8Array(buffer)
    }),
  openWriter: () =>
    Effect.gen(function* () {
      const handle = yield* attempt(`open writer ${path}`, path, () => directory.getFileHandle(name))
      const writable = yield* attempt(`open writer ${path}`, path, () => handle.createWritable())
      const writer: FileWriter = {
        write: (chunk) => {
          const copy = new Uint8Array(chunk.byteLength)
          copy.set(chunk)
          return attempt(`write ${path}`, path, () => writable.write(copy))
        },
        close: () => attempt(`close ${path}`, path, () => writable.close()),
        abort: () => attempt(`abort ${path}`, path, () => writable.abort())
      }
      return writer
    }),
  delete: () => attempt(`delete ${path}`, path, () => directory.removeEntry(name))
})

const directoryNode = (handle: OpfsDirectoryHandle, path: string): DirectoryNode => ({
  directory: (name, create) =>
    Effect.gen(function* () {
      const child = joinPath(path, name)
      const opened = yield* attempt(`open directory ${child}`, child, () =>
        handle.getDirectoryHandle(name, { create })
      )
      return directoryNode(opened, child)
    }),
  file: (name, create) =>
    Effect.gen(function* () {
      const child = joinPath(path, name)
      yield* attempt(`open file ${child}`, child, () => handle.getFileHandle(name, { create }))
      return fileNode(handle, name, child)
    }),
  remove: (name, recursive) =>
    attempt(`remove ${joinPath(path, name)}`, joinPath(path, name), () =>
      handle.removeEntry(name, recursive ? { recursive: true } : {})
    ),
  entries: () => Effect.suspend(() => collectEntries(handle, path))
})

const openRoot = (): Effect.Effect<OpfsDirectoryHandle, FileTreeIOError> =>
  Effect.gen(function* () {
    const manager = yield* storage()
    const getDirectory: unknown = Reflect.get(manager, "getDirectory")
    if (typeof getDirectory !== "function") {
      return yield* new FileTreeIOError({
        operation: "open tree root",
        cause: new Error("navigator.storage.getDirectory is unavailable; this host has no OPFS capability.")
      })
    }
    const root: unknown = yield* Effect.tryPromise({
      try: () => Promise.resolve(Reflect.apply(getDirectory, manager, [])),
      catch: (cause) => new FileTreeIOError({ operation: "open tree root", cause })
    })
    if (!isOpfsDirectory(root)) {
      return yield* new FileTreeIOError({
        operation: "open tree root",
        cause: new Error("navigator.storage.getDirectory returned an unrecognised directory handle.")
      })
    }
    return root
  })

const readQuota = (): Effect.Effect<number | undefined, FileTreeIOError> =>
  Effect.gen(function* () {
    const manager = yield* storage()
    const estimate: unknown = Reflect.get(manager, "estimate")
    if (typeof estimate !== "function") return undefined
    const result: unknown = yield* Effect.tryPromise({
      try: () => Promise.resolve(Reflect.apply(estimate, manager, [])),
      catch: (cause) => new FileTreeIOError({ operation: "read tree quota", cause })
    })
    if (!isRecordValue(result)) return undefined
    const quota = Reflect.get(result, "quota")
    return typeof quota === "number" ? quota : undefined
  })

export const makeOpfsFileTree = (): FileTree => {
  let rootHandle: OpfsDirectoryHandle | undefined

  const root = (): Effect.Effect<OpfsDirectoryHandle, FileTreeIOError> =>
    Effect.gen(function* () {
      if (rootHandle !== undefined) return rootHandle
      const handle = yield* openRoot()
      rootHandle = handle
      return handle
    })

  return {
    root: () => root().pipe(Effect.map((handle) => directoryNode(handle, ""))),
    quota: () => readQuota()
  }
}
