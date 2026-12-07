/**
 * Page-side eviction adapter.
 *
 * The adapter owns the typed eviction errors, the OPFS probe over the existing
 * `FileTree` port, the PGlite IndexedDB probe over a narrow port, and the
 * ordered Reset executor. It has no top-level DOM access and no `opfs-tree`
 * import: the page client supplies the tree, the storages, and the IndexedDB
 * port, so the adapter can run in Node tests with the memory tree.
 */
import { Data } from "effect"

import type { DirectoryNode, FileTree } from "@/storage/file-store.js"
import {
  decideOpfsBoot,
  foreignDatabaseAppId,
  foreignMarkerAppId,
  markerMatchesDatabase,
  readEvictionMarker,
  type EvictionMarker,
  type StorageLike
} from "@/storage/eviction-policy.js"
import {
  FILE_NAMESPACE_ROOT,
  OPFS_DATABASE_DIRECTORY,
  pgliteResetPlan,
  resetPlan,
  type ResetStep
} from "@/storage/paths.js"
import { probePgliteStore, type PgliteIdbPort } from "@/storage/pglite-idb.js"
import type { BrowserStorageResetAuthorization } from "@/storage/eviction-adapter-types.js"

export type BrowserStorageResetStep =
  | "lock"
  | "probe"
  | "state"
  | "database"
  | "indexeddb"
  | "files"
  | "marker"

export class BrowserEvictionDetectedError extends Data.TaggedError("BrowserEvictionDetectedError")<{
  readonly appId: string
  readonly databaseName: string
  readonly message: string
  readonly reset: () => Promise<void>
}> {}

export class BrowserDatabaseVersionMismatchError extends Data.TaggedError(
  "BrowserDatabaseVersionMismatchError"
)<{
  readonly appId: string
  readonly databaseName: string
  readonly storedVersion: string
  readonly runtimeVersion: string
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
  readonly foreignDatabasePresent: boolean
  /** Another app with an eviction marker exists on this origin, when known. */
  readonly foreignAppId?: string
}

const probeFilesAt = async (root: DirectoryNode, appId: string): Promise<boolean> => {
  const filesRoot = await openDirectory(root, FILE_NAMESPACE_ROOT)
  const appFiles = filesRoot === undefined ? undefined : await openDirectory(filesRoot, appId)
  return appFiles === undefined ? false : await hasEntries(appFiles)
}

/** Probe only `files/<appId>/`; never opens the database store. */
export const probeFileNamespace = async (
  tree: FileTree,
  appId: string,
  databaseName: string
): Promise<boolean> => {
  try {
    const root = await tree.root()
    return await probeFilesAt(root, appId)
  } catch (error) {
    throw new BrowserEvictionCheckError({
      appId,
      databaseName,
      message: `Could not check the app files for "${appId}": ${errorMessage(error)}`
    })
  }
}

/** Probe the driver directory and the app file namespace without creating either. */
export const probeOpfs = async (
  tree: FileTree,
  appId: string,
  databaseName: string,
  foreignProbe?: () => Promise<boolean>
): Promise<OpfsPresence> => {
  try {
    const root = await tree.root()
    const database = await openDirectory(root, OPFS_DATABASE_DIRECTORY)
    const databasePresent = database === undefined ? false : await hasEntries(database)
    const filesPresent = await probeFilesAt(root, appId)
    const foreignDatabasePresent = foreignProbe === undefined ? false : await foreignProbe()
    return { databasePresent, filesPresent, foreignDatabasePresent }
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

/** Probe PGlite's IndexedDB store and the app file namespace without opening PGlite. */
export const probePglite = async (
  port: PgliteIdbPort,
  tree: FileTree,
  appId: string,
  databaseName: string
): Promise<OpfsPresence> => {
  try {
    const opfs = await probeOpfs(tree, appId, databaseName)
    const databasePresent = await probePgliteStore(port, databaseName)
    return {
      databasePresent,
      filesPresent: opfs.filesPresent,
      foreignDatabasePresent: opfs.databasePresent
    }
  } catch (error) {
    throw new BrowserEvictionCheckError({
      appId,
      databaseName,
      message:
        `Could not check the PGlite IndexedDB store for app "${appId}" (database "${databaseName}"): ` +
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
  readonly authorization: BrowserStorageResetAuthorization
  /** A store of another family on the origin, such as any PGlite IndexedDB store. */
  readonly foreignProbe?: () => Promise<boolean>
}

export interface ResetPgliteStorageOptions extends ResetBrowserStorageOptions {
  readonly port: PgliteIdbPort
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
  options: ResetBrowserStorageOptions,
  deleteIndexedDb: ((name: string) => Promise<void>) | undefined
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
  if (step.kind === "indexeddb") {
    if (deleteIndexedDb === undefined) {
      throw resetError("indexeddb", `No IndexedDB port was supplied for "${step.name}".`, undefined)
    }
    try {
      await deleteIndexedDb(step.name)
    } catch (error) {
      throw resetError("indexeddb", `Could not delete the PGlite store: ${errorMessage(error)}`, error)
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
  let failure: unknown
  for (const storage of options.storages) {
    try {
      storage.removeItem(step.key)
    } catch (error) {
      failure = error
    }
  }
  if (failure !== undefined) {
    throw resetError(
      "marker",
      `Could not remove the eviction marker: ${errorMessage(failure)}`,
      failure
    )
  }
}

export type ResetRefusal = "version" | "instance" | "state" | "foreign-app"

/**
 * Decide whether a Reset authorization still describes the current store.
 *
 * A version mismatch is cleanable even after the IndexedDB store is already
 * gone, so a partial reset can finish on retry. An eviction still requires the
 * evicted table row. The caller maps the refusal to a user-facing message.
 */
export const authorizeReset = (
  authorization: BrowserStorageResetAuthorization,
  // oxlint-disable-next-line typescript/no-redundant-type-constituents -- oxlint's type program does not resolve the `@/*` alias for the excluded `src/browser` file; `tsc` resolves `EvictionMarker`
  marker: EvictionMarker | null,
  presence: OpfsPresence,
  storeKind: string
): ResetRefusal | undefined => {
  if (presence.foreignAppId !== undefined) return "foreign-app"
  if (presence.foreignDatabasePresent) return "state"
  if (marker !== null && marker.kind !== "unknown" && marker.kind !== storeKind) {
    return "state"
  }
  if (authorization.kind === "version-mismatch") {
    if (
      marker === null ||
      marker.serverVersion === undefined ||
      marker.serverVersion !== authorization.serverVersion
    ) {
      return "version"
    }
    if (authorization.instanceId !== undefined && marker.instanceId !== authorization.instanceId) {
      return "instance"
    }
    return undefined
  }
  const decision = decideOpfsBoot({
    markerPresent: marker !== null,
    databasePresent: presence.databasePresent,
    filesPresent: presence.filesPresent
  })
  if (decision !== "evicted") return "state"
  if (authorization.instanceId !== undefined && marker?.instanceId !== authorization.instanceId) {
    return "instance"
  }
  return undefined
}

const resetRefusalMessage = (refusal: ResetRefusal, foreignAppId: string | undefined): string => {
  if (refusal === "foreign-app") {
    return foreignAppId === "unknown" || foreignAppId === undefined
      ? "Another app may use this database store on this origin, or its marker could not be read; " +
          "Reset would delete shared data. Clear this site's data to recover."
      : `Another app ("${foreignAppId}") also uses this database store on this origin; ` +
          "Reset would delete shared data. Clear this site's data to recover."
  }
  if (refusal === "version") {
    return "The store no longer matches the version error; reload instead of resetting."
  }
  if (refusal === "instance") {
    return "The marker belongs to a different boot; reload instead of resetting."
  }
  return "The database is present or not initialized; reload instead of resetting."
}

const runReset = async (
  options: ResetBrowserStorageOptions,
  probe: () => Promise<OpfsPresence>,
  steps: ReadonlyArray<ResetStep>,
  deleteIndexedDb: ((name: string) => Promise<void>) | undefined,
  storeKind: string
): Promise<void> => {
  let release: (() => void) | undefined
  try {
    try {
      release = await options.lock()
    } catch (error) {
      throw resetError("lock", `Could not acquire the database lock: ${errorMessage(error)}`, error)
    }

    let presence: OpfsPresence
    try {
      presence = await probe()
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
    // A blocking foreign app only matters while a database is present: with
    // no store present, deleting the (empty or absent) store destroys
    // nothing, and refusing would deadlock two apps evicted together.
    const foreignAppId = !presence.databasePresent
      ? undefined
      : storeKind === "sqlite-wasm-opfs"
        ? foreignMarkerAppId(options.storages, options.appId)
        : foreignDatabaseAppId(options.storages, options.appId, options.databaseName, storeKind)
    const checkedPresence: OpfsPresence =
      foreignAppId === undefined ? presence : { ...presence, foreignAppId }
    const refusal = authorizeReset(options.authorization, marker.value, checkedPresence, storeKind)
    if (refusal !== undefined) {
      throw new BrowserStorageResetError({
        step: "state",
        message: resetRefusalMessage(refusal, foreignAppId)
      })
    }

    let root: DirectoryNode
    try {
      root = await options.tree.root()
    } catch (error) {
      throw resetError("database", `Could not open the file system root: ${errorMessage(error)}`, error)
    }
    for (const step of steps) {
      await executeStep(step, root, options, deleteIndexedDb)
    }
  } finally {
    release?.()
  }
}

/**
 * Delete the app's OPFS database, files, and marker after re-checking the state
 * under the Web Lock. A populated database is never deleted.
 */
export const resetBrowserStorage = async (
  options: ResetBrowserStorageOptions
): Promise<void> =>
  runReset(
    options,
    () =>
      probeOpfs(
        options.tree,
        options.appId,
        options.databaseName,
        options.foreignProbe
      ),
    resetPlan(options.appId),
    undefined,
    "sqlite-wasm-opfs"
  )

/**
 * Delete the PGlite IndexedDB database, the app files, and the marker after
 * re-checking the authorized state under the Web Lock.
 */
export const resetPgliteStorage = async (
  options: ResetPgliteStorageOptions
): Promise<void> =>
  runReset(
    options,
    () => probePglite(options.port, options.tree, options.appId, options.databaseName),
    pgliteResetPlan(options.appId, options.databaseName),
    options.port.delete,
    "pglite-idb"
  )

export const isBrowserEvictionDetectedError = (
  error: unknown
): error is BrowserEvictionDetectedError => {
  if (typeof error !== "object" || error === null) return false
  return (
    Reflect.get(error, "_tag") === "BrowserEvictionDetectedError" &&
    typeof Reflect.get(error, "reset") === "function"
  )
}

export const isBrowserDatabaseVersionMismatchError = (
  error: unknown
): error is BrowserDatabaseVersionMismatchError => {
  if (typeof error !== "object" || error === null) return false
  return (
    Reflect.get(error, "_tag") === "BrowserDatabaseVersionMismatchError" &&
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
