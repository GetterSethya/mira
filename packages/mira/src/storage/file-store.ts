/**
 * DOM-free file storage policy for the in-tab browser backend.
 *
 * This module owns the key contract, the `files/<appId>/` namespace, the
 * per-app budget, and the mapping from tree failures to `FileStorageError`.
 * Adapters (`opfs-tree.ts`, `memory-tree.ts`) implement the `FileTree` port;
 * nothing here touches the DOM or the Origin Private File System.
 */
import { Data, Effect, Ref, Result, Stream } from "effect"

import { DEFAULT_BROWSER_MAX_STORE_BYTES } from "@/browser/config.js"
import { assertAppId, FILE_NAMESPACE_ROOT } from "@/storage/paths.js"
import { isQuotaError } from "@/storage/quota.js"
import { FileStorageError, FileStorageNotFound } from "@/storage/storage.js"

/** A writable stream over one file node. */
export interface FileWriter {
  write(chunk: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

/** One file node in a tree. */
export interface FileNode {
  size(): Promise<number>
  read(): Promise<Uint8Array>
  openWriter(): Promise<FileWriter>
  delete(): Promise<void>
}

/** One directory node in a tree. */
export interface DirectoryNode {
  directory(name: string, create: boolean): Promise<DirectoryNode>
  file(name: string, create: boolean): Promise<FileNode>
  remove(name: string, recursive: boolean): Promise<void>
  entries(): AsyncIterable<readonly [string, "file" | "directory"]>
}

/**
 * The structural tree port. `root()` is expected to return the origin's file
 * system root; the policy adds `files/<appId>/` itself.
 */
export interface FileTree {
  root(): Promise<DirectoryNode>
  /** Origin quota in bytes when the tree can report one. */
  quota?(): Promise<number | undefined>
}

/** A missing node, thrown by adapters so the policy can tell absence from I/O. */
export class FileTreeMissingError extends Data.TaggedError("FileTreeMissingError")<{
  readonly path: string
}> {}

/** Any other adapter failure, wrapped so the policy can map it once. */
class FileTreeIOError extends Data.TaggedError("FileTreeIOError")<{
  readonly operation: string
  readonly cause: unknown
}> {}

/** A failure raised by a writer, mapped to `FileStorageError` after cleanup. */
class FileTreeWriteError extends Data.TaggedError("FileTreeWriteError")<{
  readonly operation: string
  readonly cause: unknown
}> {}

type FileTreeFailure = FileTreeIOError | FileTreeMissingError

export interface BrowserFileStoreOptions {
  readonly appId: string
  readonly tree: FileTree
  /** Per-app file budget. Default 32 MiB. */
  readonly maxStoreBytes?: number
}

/**
 * The `FileStorage` surface plus the browser-only `clear` recovery action.
 */
export interface BrowserFileStore {
  upload<E>(
    key: string,
    stream: Stream.Stream<Uint8Array, E>,
    mimeType: string
  ): Effect.Effect<string, E | FileStorageError>
  delete(key: string): Effect.Effect<void, FileStorageError>
  url(key: string): string
  read(key: string): Effect.Effect<Uint8Array, FileStorageError | FileStorageNotFound>
  exists(key: string): Effect.Effect<boolean, FileStorageError>
  list(prefix: string): Effect.Effect<ReadonlyArray<string>, FileStorageError>
  /** Delete every file under `files/<appId>/` and return the deleted count. */
  clear(): Effect.Effect<number, FileStorageError>
  /** Monotonic counter incremented by upload, delete, and a non-empty clear. */
  revision(): number
}

const BUDGET_REASON = "file store budget exceeded; clear files to reclaim space"

const isRecordValue = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null

const isFileTreeMissing = (value: unknown): value is FileTreeMissingError =>
  isRecordValue(value) && Reflect.get(value, "_tag") === "FileTreeMissingError"

const isFileTreeWrite = (value: unknown): value is FileTreeWriteError =>
  isRecordValue(value) && Reflect.get(value, "_tag") === "FileTreeWriteError"

const causeText = (cause: unknown): string => {
  if (typeof cause === "string") return cause
  if (isRecordValue(cause)) {
    const message = Reflect.get(cause, "message")
    if (typeof message === "string" && message.length > 0) return message
  }
  return String(cause)
}

const storageFailure = (operation: string, cause: unknown) => {
  if (isQuotaError(cause)) {
    return new FileStorageError({ reason: `${operation}: ${causeText(cause)}`, quota: true })
  }
  return new FileStorageError({ reason: `${operation}: ${causeText(cause)}`, quota: false })
}

const invalidKey = (operation: string, key: string) =>
  new FileStorageError({ reason: `${operation}: invalid file key "${key}"`, quota: false })

const budgetFailure = () => new FileStorageError({ reason: BUDGET_REASON, quota: true })

const normalizeTreeError = (operation: string, cause: unknown): FileTreeFailure => {
  if (isFileTreeMissing(cause)) return cause
  return new FileTreeIOError({ operation, cause })
}

const mapTreeFailure = (operation: string, error: FileTreeFailure) =>
  isFileTreeMissing(error)
    ? storageFailure(operation, error)
    : storageFailure(error.operation, error.cause)

const treeCall = <A>(operation: string, run: () => Promise<A>): Effect.Effect<A, FileTreeFailure> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => normalizeTreeError(operation, cause)
  })

/**
 * Key contract: slash-separated, every segment non-empty, not `.` or `..`,
 * no backslash, no NUL, and no `..` anywhere. No leading or trailing slash.
 */
export const isValidKey = (key: string): boolean => {
  if (key.length === 0) return false
  if (key.startsWith("/") || key.endsWith("/")) return false
  if (key.includes("..") || key.includes("\\") || key.includes("\u0000")) return false
  for (const segment of key.split("/")) {
    if (segment.length === 0 || segment === "." || segment === "..") return false
  }
  return true
}

/**
 * A list prefix may be empty (the app root) and may end in one slash. Every
 * other rule is the key contract. A prefix naming a file is legal as a
 * request; the walk simply finds no directory.
 */
export const listSegments = (prefix: string): ReadonlyArray<string> | undefined => {
  if (prefix === "") return []
  const trimmed = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix
  if (!isValidKey(trimmed)) return undefined
  return trimmed.split("/")
}

export const effectiveCap = (maxStoreBytes: number, quota: number | undefined): number => {
  if (quota === undefined || !Number.isFinite(quota)) return maxStoreBytes
  return Math.min(maxStoreBytes, Math.floor(quota / 4))
}

const entriesOf = (directory: DirectoryNode, operation: string) =>
  Effect.tryPromise({
    try: async () => {
      const entries: Array<readonly [string, "file" | "directory"]> = []
      for await (const entry of directory.entries()) entries.push(entry)
      return entries
    },
    catch: (cause) => normalizeTreeError(operation, cause)
  })

interface WalkedFile {
  readonly key: string
  readonly size: number
}

export const makeBrowserFileStore = (options: BrowserFileStoreOptions): BrowserFileStore => {
  const { appId, tree } = options
  assertAppId(appId)
  const maxStoreBytes = options.maxStoreBytes ?? DEFAULT_BROWSER_MAX_STORE_BYTES
  let revision = 0

  const resolveAppDirectory = (create: boolean): Effect.Effect<DirectoryNode, FileTreeFailure> =>
    Effect.gen(function* () {
      const root = yield* treeCall("open tree root", () => tree.root())
      const files = yield* treeCall(`open ${FILE_NAMESPACE_ROOT}`, () =>
        root.directory(FILE_NAMESPACE_ROOT, create)
      )
      return yield* treeCall(`open ${FILE_NAMESPACE_ROOT}/${appId}`, () =>
        files.directory(appId, create)
      )
    })

  const resolveFile = (
    directory: DirectoryNode,
    segments: ReadonlyArray<string>,
    create: boolean
  ): Effect.Effect<FileNode, FileTreeFailure> =>
    Effect.gen(function* () {
      const last = segments.length - 1
      let current = directory
      for (let index = 0; index <= last; index += 1) {
        const name = segments[index]
        if (name === undefined) {
          return yield* new FileTreeIOError({ operation: "resolve key", cause: "empty key segment" })
        }
        if (index === last) {
          return yield* treeCall(`open file ${name}`, () => current.file(name, create))
        }
        current = yield* treeCall(`open directory ${name}`, () =>
          current.directory(name, create)
        )
      }
      return yield* new FileTreeIOError({ operation: "resolve key", cause: "empty key" })
    })

  const resolveDirectory = (
    directory: DirectoryNode,
    segments: ReadonlyArray<string>,
    create: boolean
  ): Effect.Effect<DirectoryNode, FileTreeFailure> =>
    Effect.gen(function* () {
      let current = directory
      for (const name of segments) {
        current = yield* treeCall(`open directory ${name}`, () =>
          current.directory(name, create)
        )
      }
      return current
    })

  /** Walk every file under `directory`, keys relative to that directory. */
  const walkFiles = (
    directory: DirectoryNode,
    base: string
  ): Effect.Effect<ReadonlyArray<WalkedFile>, FileTreeFailure> =>
    Effect.gen(function* () {
      const entries = yield* entriesOf(directory, `entries ${base || "/"}`)
      const files: Array<WalkedFile> = []
      for (const [name, kind] of entries) {
        const key = base === "" ? name : `${base}/${name}`
        if (kind === "file") {
          const node = yield* treeCall(`open file ${key}`, () => directory.file(name, false))
          const size = yield* treeCall(`stat ${key}`, () => node.size())
          files.push({ key, size })
          continue
        }
        const child = yield* treeCall(`open directory ${key}`, () =>
          directory.directory(name, false)
        )
        files.push(...(yield* walkFiles(child, key)))
      }
      return files
    })

  const appDirectoryOrMissing = (
    create: boolean
  ): Effect.Effect<DirectoryNode | undefined, FileTreeIOError> =>
    resolveAppDirectory(create).pipe(
      Effect.map((directory): DirectoryNode | undefined => directory),
      Effect.catchTag("FileTreeMissingError", () => Effect.undefined)
    )

  const nodeSize = (
    directory: DirectoryNode,
    key: string
  ): Effect.Effect<number | undefined, FileTreeFailure> =>
    Effect.gen(function* () {
      const outcome = yield* Effect.result(resolveFile(directory, key.split("/"), false))
      if (Result.isFailure(outcome)) {
        if (isFileTreeMissing(outcome.failure)) return undefined
        return yield* outcome.failure
      }
      return yield* treeCall(`stat ${key}`, () => outcome.success.size())
    })

  const quotaOf = (): Effect.Effect<number | undefined> =>
    Effect.gen(function* () {
      if (tree.quota === undefined) return undefined
      const outcome = yield* Effect.result(
        treeCall("read tree quota", () => (tree.quota === undefined ? Promise.resolve(undefined) : tree.quota()))
      )
      return Result.isFailure(outcome) ? undefined : outcome.success
    })

  const upload = <E>(key: string, stream: Stream.Stream<Uint8Array, E>) =>
    Effect.gen(function* () {
      if (!isValidKey(key)) return yield* invalidKey("upload", key)

      const appDirectory = yield* resolveAppDirectory(true).pipe(
        Effect.mapError((error) => mapTreeFailure("upload", error))
      )
      const existing = yield* nodeSize(appDirectory, key).pipe(
        Effect.mapError((error) => mapTreeFailure("upload", error))
      )
      const usageFiles = yield* walkFiles(appDirectory, "").pipe(
        Effect.mapError((error) => mapTreeFailure("upload", error))
      )
      const quota = yield* quotaOf()
      const cap = effectiveCap(maxStoreBytes, quota)
      if (cap <= 0) return yield* budgetFailure()

      const usage = usageFiles.reduce((total, file) => total + file.size, 0)
      const base = usage - (existing ?? 0)

      const file = yield* resolveFile(appDirectory, key.split("/"), true).pipe(
        Effect.mapError((error) => mapTreeFailure("upload", error))
      )

      const writerOutcome = yield* Effect.result(
        treeCall(`open writer ${key}`, () => file.openWriter())
      )
      if (Result.isFailure(writerOutcome)) {
        yield* Effect.ignore(treeCall(`delete partial ${key}`, () => file.delete()))
        return yield* mapTreeFailure("open writer", writerOutcome.failure)
      }
      const writer = writerOutcome.success
      const written = yield* Ref.make(0)

      const writeChunk = (chunk: Uint8Array) =>
        Effect.gen(function* () {
          const next = yield* Ref.updateAndGet(written, (value) => value + chunk.byteLength)
          if (base + next > cap) return yield* budgetFailure()
          yield* treeCall(`write ${key}`, () => writer.write(chunk)).pipe(
            Effect.mapError(
              (error) =>
                new FileTreeWriteError({
                  operation: isFileTreeMissing(error) ? "write" : error.operation,
                  cause: error
                })
            )
          )
        })

      const run = Stream.runForEach(stream, writeChunk)
      const outcome = yield* Effect.result(run)
      if (Result.isFailure(outcome)) {
        yield* Effect.ignore(treeCall(`abort ${key}`, () => writer.abort()))
        yield* Effect.ignore(treeCall(`delete partial ${key}`, () => file.delete()))
        if (isFileTreeWrite(outcome.failure)) {
          return yield* storageFailure(outcome.failure.operation, outcome.failure.cause)
        }
        return yield* Effect.fail(outcome.failure)
      }

      const closed = yield* Effect.result(treeCall(`close ${key}`, () => writer.close()))
      if (Result.isFailure(closed)) {
        yield* Effect.ignore(treeCall(`abort ${key}`, () => writer.abort()))
        yield* Effect.ignore(treeCall(`delete partial ${key}`, () => file.delete()))
        return yield* mapTreeFailure("close writer", closed.failure)
      }
      revision += 1
      return key
    })

  const read = (key: string) =>
    Effect.gen(function* () {
      if (!isValidKey(key)) return yield* invalidKey("read", key)
      const appDirectory = yield* appDirectoryOrMissing(false).pipe(
        Effect.mapError((error) => mapTreeFailure("read", error))
      )
      if (appDirectory === undefined) return yield* new FileStorageNotFound({ key })
      const fileOutcome = yield* Effect.result(resolveFile(appDirectory, key.split("/"), false))
      if (Result.isFailure(fileOutcome)) {
        if (isFileTreeMissing(fileOutcome.failure)) {
          return yield* new FileStorageNotFound({ key })
        }
        return yield* mapTreeFailure("read", fileOutcome.failure)
      }
      const bytes = yield* Effect.result(treeCall(`read ${key}`, () => fileOutcome.success.read()))
      if (Result.isFailure(bytes)) return yield* mapTreeFailure("read", bytes.failure)
      return bytes.success
    })

  const exists = (key: string) =>
    Effect.gen(function* () {
      if (!isValidKey(key)) return yield* invalidKey("exists", key)
      const appDirectory = yield* appDirectoryOrMissing(false).pipe(
        Effect.mapError((error) => mapTreeFailure("exists", error))
      )
      if (appDirectory === undefined) return false
      const outcome = yield* Effect.result(resolveFile(appDirectory, key.split("/"), false))
      if (Result.isFailure(outcome)) {
        if (isFileTreeMissing(outcome.failure)) return false
        return yield* mapTreeFailure("exists", outcome.failure)
      }
      return true
    })

  const remove = (key: string) =>
    Effect.gen(function* () {
      if (!isValidKey(key)) return yield* invalidKey("delete", key)
      const appDirectory = yield* appDirectoryOrMissing(false).pipe(
        Effect.mapError((error) => mapTreeFailure("delete", error))
      )
      if (appDirectory === undefined) return
      const outcome = yield* Effect.result(resolveFile(appDirectory, key.split("/"), false))
      if (Result.isFailure(outcome)) {
        if (isFileTreeMissing(outcome.failure)) return
        return yield* mapTreeFailure("delete", outcome.failure)
      }
      const deleted = yield* Effect.result(treeCall(`delete ${key}`, () => outcome.success.delete()))
      if (Result.isFailure(deleted)) {
        return yield* mapTreeFailure("delete", deleted.failure)
      }
      revision += 1
      return
    })

  const list = (prefix: string) =>
    Effect.gen(function* () {
      const segments = listSegments(prefix)
      if (segments === undefined) return yield* invalidKey("list", prefix)
      const appDirectory = yield* appDirectoryOrMissing(false).pipe(
        Effect.mapError((error) => mapTreeFailure("list", error))
      )
      if (appDirectory === undefined) return []
      const startOutcome = yield* Effect.result(
        resolveDirectory(appDirectory, segments, false)
      )
      if (Result.isFailure(startOutcome)) {
        if (isFileTreeMissing(startOutcome.failure)) return []
        return yield* mapTreeFailure("list", startOutcome.failure)
      }
      const files = yield* walkFiles(startOutcome.success, segments.join("/")).pipe(
        Effect.mapError((error) => mapTreeFailure("list", error))
      )
      return files.map((file) => file.key).sort()
    })

  const clearDirectory = (
    directory: DirectoryNode,
    base: string
  ): Effect.Effect<number, FileTreeFailure> =>
    Effect.gen(function* () {
      const entries = yield* entriesOf(directory, `entries ${base || "/"}`)
      let deleted = 0
      for (const [name, kind] of entries) {
        const key = base === "" ? name : `${base}/${name}`
        if (kind === "file") {
          const node = yield* treeCall(`open file ${key}`, () => directory.file(name, false))
          yield* treeCall(`delete ${key}`, () => node.delete())
          deleted += 1
          continue
        }
        const child = yield* treeCall(`open directory ${key}`, () =>
          directory.directory(name, false)
        )
        deleted += yield* clearDirectory(child, key)
        yield* treeCall(`remove directory ${key}`, () => directory.remove(name, true))
      }
      return deleted
    })

  const clear = () =>
    Effect.gen(function* () {
      const appDirectory = yield* appDirectoryOrMissing(false)
      if (appDirectory === undefined) return 0
      const deleted = yield* clearDirectory(appDirectory, "")
      if (deleted > 0) revision += 1
      return deleted
    }).pipe(Effect.mapError((error) => mapTreeFailure("clear", error)))

  return {
    upload: (key, stream, _mimeType) => upload(key, stream),
    delete: remove,
    url: (key) => key,
    read,
    exists,
    list,
    clear,
    revision: () => revision
  }
}
