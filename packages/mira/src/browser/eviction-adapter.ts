/**
 * Page-side eviction adapter.
 *
 * The adapter owns the typed eviction errors, the OPFS probe over the existing
 * `FileTree` port, and the ordered Reset executor. It has no top-level DOM
 * access and no `opfs-tree` import: the page client supplies the tree and the
 * storage list, so the adapter can run in Node tests with the memory tree.
 */
import { Data } from "effect"

import type { DirectoryNode, FileTree } from "@/storage/file-store.js"
import {
  decideOpfsBoot,
  markerMatchesDatabase,
  readEvictionMarker,
  type StorageLike
} from "@/storage/eviction-policy.js"
import {
  FILE_NAMESPACE_ROOT,
  OPFS_DATABASE_DIRECTORY,
  resetPlan,
  type ResetStep
} from "@/storage/paths.js"

export type BrowserStorageResetStep =
  | "lock"
  | "probe"
  | "state"
  | "database"
  | "files"
  | "marker"

export class BrowserEvictionDetectedError extends Data.TaggedError("BrowserEvictionDetectedError")<{
  readonly appId: string
  readonly databaseName: string
  readonly message: string
  readonly reset: () => Promise<void>
}> {}

export class BrowserEvictionCheckError extends Data.TaggedError("BrowserEvictionCheckError")<{
  readonly appId: string
  readonly databaseName: string
  readonly message: string
}> {}

export class BrowserStorageResetError extends Data.TaggedError("BrowserStorageResetError")<{
  readonly step: BrowserStorageResetStep
  readonly message: string
  readonly cause?: unknown
}> {}

const errorMessage = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const message: unknown = Reflect.get(error, "message")
    if (typeof message === "string" && message.length > 0) return message
    const name: unknown = Reflect.get(error, "name")
    if (typeof name === "string" && name.length > 0) return name
  }
  return String(error)
}

const isMissingTreeError = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  Reflect.get(error, "_tag") === "FileTreeMissingError"

const openDirectory = async (parent: DirectoryNode, name: string) => {
  try {
    return await parent.directory(name, false)
  } catch (error) {
    if (isMissingTreeError(error)) return undefined
    throw error
  }
}

const hasEntries = async (directory: DirectoryNode): Promise<boolean> => {
  for await (const _entry of directory.entries()) return true
  return false
}

export interface OpfsPresence {
  readonly databasePresent: boolean
  readonly filesPresent: boolean
}

/** Probe the driver directory and the app file namespace without creating either. */
export const probeOpfs = async (
  tree: FileTree,
  appId: string,
  databaseName: string
): Promise<OpfsPresence> => {
  try {
    const root = await tree.root()
    const database = await openDirectory(root, OPFS_DATABASE_DIRECTORY)
    const databasePresent = database === undefined ? false : await hasEntries(database)
    const filesRoot = await openDirectory(root, FILE_NAMESPACE_ROOT)
    const appFiles = filesRoot === undefined ? undefined : await openDirectory(filesRoot, appId)
    const filesPresent = appFiles === undefined ? false : await hasEntries(appFiles)
    return { databasePresent, filesPresent }
  } catch (error) {
    throw new BrowserEvictionCheckError({
      appId,
      databaseName,
      message:
        `Could not check OPFS for app "${appId}" (database "${databaseName}"): ` +
        errorMessage(error)
    })
  }
}

export interface ResetBrowserStorageOptions {
  readonly appId: string
  readonly databaseName: string
  readonly tree: FileTree
  readonly storages: ReadonlyArray<StorageLike>
  readonly lock: () => Promise<() => void>
}

const resetError = (
  step: BrowserStorageResetStep,
  message: string,
  cause: unknown
): BrowserStorageResetError =>
  new BrowserStorageResetError({
    step,
    message,
    cause
  })

const executeStep = async (
  step: ResetStep,
  root: DirectoryNode,
  options: ResetBrowserStorageOptions
): Promise<void> => {
  if (step.kind === "database") {
    try {
      await root.remove(step.path, true)
    } catch (error) {
      if (!isMissingTreeError(error)) {
        throw resetError("database", `Could not remove the database directory: ${errorMessage(error)}`, error)
      }
    }
    return
  }
  if (step.kind === "files") {
    try {
      const files = await openDirectory(root, FILE_NAMESPACE_ROOT)
      if (files !== undefined) await files.remove(options.appId, true)
    } catch (error) {
      if (!isMissingTreeError(error)) {
        throw resetError("files", `Could not remove the app files: ${errorMessage(error)}`, error)
      }
    }
    return
  }
  try {
    for (const storage of options.storages) storage.removeItem(step.key)
  } catch (error) {
    throw resetError("marker", `Could not remove the eviction marker: ${errorMessage(error)}`, error)
  }
}

/**
 * Delete the app's database, files, and marker after re-checking the state
 * under the Web Lock. A populated database is never deleted.
 */
export const resetBrowserStorage = async (options: ResetBrowserStorageOptions): Promise<void> => {
  let release: (() => void) | undefined
  try {
    try {
      release = await options.lock()
    } catch (error) {
      throw resetError("lock", `Could not acquire the database lock: ${errorMessage(error)}`, error)
    }

    let presence: OpfsPresence
    try {
      presence = await probeOpfs(options.tree, options.appId, options.databaseName)
    } catch (error) {
      throw resetError("probe", `Could not check the database state: ${errorMessage(error)}`, error)
    }

    const marker = readEvictionMarker(options.storages, options.appId)
    if (!marker.ok) {
      throw new BrowserStorageResetError({ step: "state", message: marker.message })
    }
    if (marker.value !== null && !markerMatchesDatabase(marker.value, options.databaseName)) {
      throw new BrowserStorageResetError({
        step: "state",
        message: "The marker belongs to a different database; reload instead."
      })
    }
    const decision = decideOpfsBoot({
      markerPresent: marker.value !== null,
      ...presence
    })
    if (decision !== "evicted") {
      throw new BrowserStorageResetError({
        step: "state",
        message: "The database is present or not initialized; reload instead of resetting."
      })
    }

    let root: DirectoryNode
    try {
      root = await options.tree.root()
    } catch (error) {
      throw resetError("database", `Could not open the file system root: ${errorMessage(error)}`, error)
    }
    for (const step of resetPlan(options.appId)) {
      await executeStep(step, root, options)
    }
  } finally {
    release?.()
  }
}

export const isBrowserEvictionDetectedError = (
  error: unknown
): error is BrowserEvictionDetectedError => {
  if (typeof error !== "object" || error === null) return false
  return (
    Reflect.get(error, "_tag") === "BrowserEvictionDetectedError" &&
    typeof Reflect.get(error, "reset") === "function"
  )
}

export const isBrowserEvictionCheckError = (
  error: unknown
): error is BrowserEvictionCheckError => {
  if (typeof error !== "object" || error === null) return false
  return (
    Reflect.get(error, "_tag") === "BrowserEvictionCheckError" &&
    typeof Reflect.get(error, "appId") === "string" &&
    typeof Reflect.get(error, "databaseName") === "string" &&
    typeof Reflect.get(error, "message") === "string"
  )
}
