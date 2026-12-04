/**
 * Origin Private File System adapter for the browser file policy.
 *
 * The root is opened lazily on the first operation and the promise is cached.
 * Spike 1 in the design showed that calling `navigator.storage.getDirectory()`
 * at module top level hangs the request worker, so nothing here touches OPFS
 * until `root()` is called. A rejected root promise is cleared so a later
 * attempt can retry.
 *
 * The handles are described by local structural types instead of the DOM
 * library, so the module also type-checks in the Node project that pulls it in
 * through `tests/browser` and `app.ts`. The Chrome smoke exercises the real
 * API.
 */
import {
  FileTreeMissingError,
  type DirectoryNode,
  type FileNode,
  type FileTree,
  type FileWriter
} from "@/storage/file-store.js"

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

const normalize = (path: string, cause: unknown) => {
  const name = errorName(cause)
  if (name === "NotFoundError" || name === "TypeMismatchError") {
    return new FileTreeMissingError({ path })
  }
  return cause
}

const attempt = async <A>(path: string, run: () => Promise<A>): Promise<A> => {
  try {
    return await run()
  } catch (cause) {
    throw normalize(path, cause)
  }
}

const joinPath = (base: string, name: string) => (base === "" ? name : `${base}/${name}`)

const fileNode = (
  directory: OpfsDirectoryHandle,
  name: string,
  path: string
): FileNode => ({
  size: () => attempt(path, () => directory.getFileHandle(name).then((handle) => handle.getFile().then((file) => file.size))),
  read: () =>
    attempt(path, () =>
      directory
        .getFileHandle(name)
        .then((handle) => handle.getFile())
        .then((file) => file.arrayBuffer())
        .then((buffer) => new Uint8Array(buffer))
    ),
  openWriter: () =>
    attempt(path, () =>
      directory.getFileHandle(name).then((handle) =>
        handle.createWritable().then((writable): FileWriter => ({
          write: (chunk) => {
            const copy = new Uint8Array(chunk.byteLength)
            copy.set(chunk)
            return writable.write(copy)
          },
          close: () => writable.close(),
          abort: () => writable.abort()
        }))
      )
    ),
  delete: () => attempt(path, () => directory.removeEntry(name))
})

const directoryNode = (handle: OpfsDirectoryHandle, path: string): DirectoryNode => ({
  directory: (name, create) =>
    attempt(joinPath(path, name), () =>
      handle
        .getDirectoryHandle(name, { create })
        .then((child) => directoryNode(child, joinPath(path, name)))
    ),
  file: (name, create) =>
    attempt(
      joinPath(path, name),
      () => handle.getFileHandle(name, { create }).then(() => fileNode(handle, name, joinPath(path, name)))
    ),
  remove: (name, recursive) =>
    attempt(
      joinPath(path, name),
      () => handle.removeEntry(name, recursive ? { recursive: true } : {})
    ),
  async *entries() {
    for await (const [name, entry] of handle.entries()) {
      const kind: "file" | "directory" = entry.kind === "directory" ? "directory" : "file"
      const tuple: readonly [string, "file" | "directory"] = [name, kind]
      yield tuple
    }
  }
})

export const makeOpfsFileTree = (): FileTree => {
  let rootPromise: Promise<OpfsDirectoryHandle> | undefined

  const openRoot = async (): Promise<OpfsDirectoryHandle> => {
    const storage = storageManager()
    const getDirectory = Reflect.get(storage, "getDirectory")
    if (typeof getDirectory !== "function") {
      throw new Error("navigator.storage.getDirectory is unavailable; this host has no OPFS capability.")
    }
    const root: unknown = await getDirectory.call(storage)
    if (!isOpfsDirectory(root)) {
      throw new Error("navigator.storage.getDirectory returned an unrecognised directory handle.")
    }
    return root
  }

  const root = () => {
    if (rootPromise === undefined) {
      rootPromise = openRoot().catch((cause: unknown) => {
        rootPromise = undefined
        throw cause
      })
    }
    return rootPromise
  }

  return {
    root: () => root().then((handle) => directoryNode(handle, "")),
    quota: async () => {
      const storage = storageManager()
      const estimate = Reflect.get(storage, "estimate")
      if (typeof estimate !== "function") return undefined
      const result: unknown = await estimate.call(storage)
      if (!isRecordValue(result)) return undefined
      const quota = Reflect.get(result, "quota")
      return typeof quota === "number" ? quota : undefined
    }
  }
}
