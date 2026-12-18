/**
 * Page-side eviction adapter.
 *
 * The adapter owns the typed eviction errors, the OPFS probe over the existing
 * `FileTree` port, the PGlite IndexedDB probe over a narrow port, and the
 * ordered Reset executor. It has no top-level DOM access and no `opfs-tree`
 * import: the page client supplies the tree, the storages, and the IndexedDB
 * port, so the adapter can run in Node tests with the memory tree.
 */
import { Cause, Data, Effect, Result } from "effect"

import type { DirectoryNode, FileTree, FileTreeFailure } from "@/storage/file-store.js"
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
import type { PgliteIdbError } from "@/storage/pglite-idb.js"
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
  readonly reset: () => Effect.Effect<void, BrowserStorageResetError>
}> {}

export class BrowserDatabaseVersionMismatchError extends Data.TaggedError(
  "BrowserDatabaseVersionMismatchError"
)<{
  readonly appId: string
  readonly databaseName: string
  readonly storedVersion: string
  readonly runtimeVersion: string
  readonly message: string
  readonly reset: () => Effect.Effect<void, BrowserStorageResetError>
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

export class BrowserStorageLockError extends Data.TaggedError("BrowserStorageLockError")<{
  readonly cause: unknown
}> {}

class MarkerRemovalError extends Data.TaggedError("MarkerRemovalError")<{
  readonly cause: unknown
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

const openDirectory = (
  parent: DirectoryNode,
  name: string
): Effect.Effect<DirectoryNode | undefined, FileTreeFailure> =>
  parent.directory(name, false).pipe(
    Effect.catchTag("FileTreeMissingError", () => Effect.undefined)
  )

const hasEntries = (directory: DirectoryNode): Effect.Effect<boolean, FileTreeFailure> =>
  directory.entries().pipe(Effect.map((entries) => entries.length > 0))

export interface OpfsPresence {
  readonly databasePresent: boolean
  readonly filesPresent: boolean
  readonly foreignDatabasePresent: boolean
  /** Another app with an eviction marker exists on this origin, when known. */
  readonly foreignAppId?: string
}

const probeFilesAt = (root: DirectoryNode, appId: string): Effect.Effect<boolean, FileTreeFailure> =>
  Effect.gen(function* () {
    const filesRoot = yield* openDirectory(root, FILE_NAMESPACE_ROOT)
    if (filesRoot === undefined) return false
    const appFiles = yield* openDirectory(filesRoot, appId)
    if (appFiles === undefined) return false
    return yield* hasEntries(appFiles)
  })

/** Probe only `files/<appId>/`; never opens the database store. */
export const probeFileNamespace = (
  tree: FileTree,
  appId: string,
  databaseName: string
): Effect.Effect<boolean, BrowserEvictionCheckError> =>
  Effect.gen(function* () {
    const root = yield* tree.root()
    return yield* probeFilesAt(root, appId)
  }).pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
      return Effect.fail(
        new BrowserEvictionCheckError({
          appId,
          databaseName,
          message: `Could not check the app files for "${appId}": ${errorMessage(Cause.squash(cause))}`
        })
      )
    })
  )

/** Probe the driver directory and the app file namespace without creating either. */
export const probeOpfs = (
  tree: FileTree,
  appId: string,
  databaseName: string,
  foreignProbe?: () => Effect.Effect<boolean, BrowserEvictionCheckError>
): Effect.Effect<OpfsPresence, BrowserEvictionCheckError> =>
  Effect.gen(function* () {
    const root = yield* tree.root()
    const database = yield* openDirectory(root, OPFS_DATABASE_DIRECTORY)
    const databasePresent = database === undefined ? false : yield* hasEntries(database)
    const filesPresent = yield* probeFilesAt(root, appId)
    const foreignDatabasePresent = foreignProbe === undefined ? false : yield* foreignProbe()
    return { databasePresent, filesPresent, foreignDatabasePresent }
  }).pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
      return Effect.fail(
        new BrowserEvictionCheckError({
          appId,
          databaseName,
          message:
            `Could not check OPFS for app "${appId}" (database "${databaseName}"): ` +
            errorMessage(Cause.squash(cause))
        })
      )
    })
  )

/** Probe PGlite's IndexedDB store and the app file namespace without opening PGlite. */
export const probePglite = (
  port: PgliteIdbPort,
  tree: FileTree,
  appId: string,
  databaseName: string
): Effect.Effect<OpfsPresence, BrowserEvictionCheckError> =>
  Effect.gen(function* () {
    const opfs = yield* probeOpfs(tree, appId, databaseName)
    const databasePresent = yield* probePgliteStore(port, databaseName)
    return {
      databasePresent,
      filesPresent: opfs.filesPresent,
      foreignDatabasePresent: opfs.databasePresent
    }
  }).pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
      return Effect.fail(
        new BrowserEvictionCheckError({
          appId,
          databaseName,
          message:
            `Could not check the PGlite IndexedDB store for app "${appId}" (database "${databaseName}"): ` +
            errorMessage(Cause.squash(cause))
        })
      )
    })
  )

export interface ResetBrowserStorageOptions {
  readonly appId: string
  readonly databaseName: string
  readonly tree: FileTree
  readonly storages: ReadonlyArray<StorageLike>
  readonly lock: () => Effect.Effect<() => void, BrowserStorageLockError>
  readonly authorization: BrowserStorageResetAuthorization
  /** A store of another family on the origin, such as any PGlite IndexedDB store. */
  readonly foreignProbe?: () => Effect.Effect<boolean, BrowserEvictionCheckError>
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

const removeDatabaseDirectory = (
  root: DirectoryNode,
  path: string
): Effect.Effect<void, BrowserStorageResetError> =>
  root.remove(path, true).pipe(
    Effect.catchTag("FileTreeMissingError", () => Effect.void),
    Effect.mapError((error) =>
      resetError("database", `Could not remove the database directory: ${errorMessage(error)}`, error)
    )
  )

const removeIndexedDbStore = (
  name: string,
  deleteIndexedDb: ((name: string) => Effect.Effect<void, PgliteIdbError>) | undefined
): Effect.Effect<void, BrowserStorageResetError> => {
  if (deleteIndexedDb === undefined) {
    return Effect.fail(
      resetError("indexeddb", `No IndexedDB port was supplied for "${name}".`, undefined)
    )
  }
  return deleteIndexedDb(name).pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
      const error = Cause.squash(cause)
      return Effect.fail(
        resetError("indexeddb", `Could not delete the PGlite store: ${errorMessage(error)}`, error)
      )
    })
  )
}

const removeAppFiles = (
  root: DirectoryNode,
  appId: string
): Effect.Effect<void, BrowserStorageResetError> =>
  Effect.gen(function* () {
    const files = yield* openDirectory(root, FILE_NAMESPACE_ROOT)
    if (files !== undefined) yield* files.remove(appId, true)
  }).pipe(
    Effect.catchTag("FileTreeMissingError", () => Effect.void),
    Effect.mapError((error) =>
      resetError("files", `Could not remove the app files: ${errorMessage(error)}`, error)
    )
  )

const removeMarker = (
  storage: StorageLike,
  key: string
): Effect.Effect<void, MarkerRemovalError> =>
  Effect.try({
    try: () => storage.removeItem(key),
    catch: (cause) => new MarkerRemovalError({ cause })
  })

const removeMarkers = (
  key: string,
  storages: ReadonlyArray<StorageLike>
): Effect.Effect<void, BrowserStorageResetError> =>
  Effect.gen(function* () {
    let failure: unknown
    for (const storage of storages) {
      const outcome = yield* Effect.result(removeMarker(storage, key))
      if (Result.isFailure(outcome)) failure = outcome.failure.cause
    }
    if (failure !== undefined) {
      return yield* resetError(
        "marker",
        `Could not remove the eviction marker: ${errorMessage(failure)}`,
        failure
      )
    }
  })

const executeStep = (
  step: ResetStep,
  root: DirectoryNode,
  options: ResetBrowserStorageOptions,
  deleteIndexedDb: ((name: string) => Effect.Effect<void, PgliteIdbError>) | undefined
): Effect.Effect<void, BrowserStorageResetError> => {
  if (step.kind === "database") return removeDatabaseDirectory(root, step.path)
  if (step.kind === "indexeddb") return removeIndexedDbStore(step.name, deleteIndexedDb)
  if (step.kind === "files") return removeAppFiles(root, options.appId)
  return removeMarkers(step.key, options.storages)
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

const resetUnderLock = (
  options: ResetBrowserStorageOptions,
  probe: () => Effect.Effect<OpfsPresence, BrowserEvictionCheckError>,
  steps: ReadonlyArray<ResetStep>,
  deleteIndexedDb: ((name: string) => Effect.Effect<void, PgliteIdbError>) | undefined,
  storeKind: string
): Effect.Effect<void, BrowserStorageResetError> =>
  Effect.gen(function* () {
    const presence = yield* probe().pipe(
      Effect.mapError((error) =>
        resetError("probe", `Could not check the database state: ${errorMessage(error)}`, error)
      )
    )

    const marker = readEvictionMarker(options.storages, options.appId)
    if (!marker.ok) {
      return yield* new BrowserStorageResetError({ step: "state", message: marker.message })
    }
    if (marker.value !== null && !markerMatchesDatabase(marker.value, options.databaseName)) {
      return yield* new BrowserStorageResetError({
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
      return yield* new BrowserStorageResetError({
        step: "state",
        message: resetRefusalMessage(refusal, foreignAppId)
      })
    }

    const root = yield* options.tree.root().pipe(
      Effect.mapError((error) =>
        resetError("database", `Could not open the file system root: ${errorMessage(error)}`, error)
      )
    )
    for (const step of steps) {
      yield* executeStep(step, root, options, deleteIndexedDb)
    }
  })

const runReset = (
  options: ResetBrowserStorageOptions,
  probe: () => Effect.Effect<OpfsPresence, BrowserEvictionCheckError>,
  steps: ReadonlyArray<ResetStep>,
  deleteIndexedDb: ((name: string) => Effect.Effect<void, PgliteIdbError>) | undefined,
  storeKind: string
): Effect.Effect<void, BrowserStorageResetError> =>
  Effect.gen(function* () {
    const release = yield* options.lock().pipe(
      Effect.mapError((error) =>
        resetError("lock", `Could not acquire the database lock: ${errorMessage(error)}`, error)
      )
    )
    return yield* resetUnderLock(options, probe, steps, deleteIndexedDb, storeKind).pipe(
      Effect.ensuring(Effect.sync(() => release()))
    )
  })

/**
 * Delete the app's OPFS database, files, and marker after re-checking the state
 * under the Web Lock. A populated database is never deleted.
 */
export const resetBrowserStorage = (
  options: ResetBrowserStorageOptions
): Effect.Effect<void, BrowserStorageResetError> =>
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
export const resetPgliteStorage = (
  options: ResetPgliteStorageOptions
): Effect.Effect<void, BrowserStorageResetError> =>
  runReset(
    options,
    () => probePglite(options.port, options.tree, options.appId, options.databaseName),
    pgliteResetPlan(options.appId, options.databaseName),
    (name) => options.port.delete(name),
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
