/**
 * Page-side eviction adapters.
 *
 * The runtime core owns the marker lifecycle, but the database owns what
 * "evicted" means. SQLite WASM supplies the OPFS adapter; PGlite supplies an
 * IndexedDB adapter; a preset without an adapter performs no marker, probe, or
 * Reset work.
 */
import { Cause, Effect } from "effect"

import { makeOpfsFileTree } from "@/browser/opfs-tree.js"
import { makeIndexedDbPort } from "@/browser/pglite-idb.js"
import {
  BrowserEvictionCheckError,
  probeFileNamespace,
  probeOpfs,
  probePglite,
  resetBrowserStorage,
  resetPgliteStorage
} from "@/browser/eviction-adapter.js"
import type { BrowserEvictionAdapter } from "@/storage/eviction-adapter-types.js"
import type { FileTree } from "@/storage/file-store.js"
import {
  decideOpfsBoot,
  markerMatchesDatabase,
  readEvictionMarker,
  shouldWriteMarker,
  writeEvictionMarker
} from "@/storage/eviction-policy.js"
import { probeAnyPgliteStore, type PgliteIdbPort } from "@/storage/pglite-idb.js"

export type {
  BrowserEvictionAdapter,
  BrowserEvictionResetOptions,
  BrowserStorageResetAuthorization,
  EvictionDecision,
  EvictionInputs,
  EvictionMarker,
  EvictionPresence,
  MarkerRead,
  MarkerWrite,
  StorageLike
} from "@/storage/eviction-adapter-types.js"

type ForeignProbe = () => Effect.Effect<boolean, BrowserEvictionCheckError>

const foreignPgliteProbe = (
  port: PgliteIdbPort,
  appId: string,
  databaseName: string
): ForeignProbe =>
  () =>
    probeAnyPgliteStore(port).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
        return Effect.fail(
          new BrowserEvictionCheckError({
            appId,
            databaseName,
            message: `Could not check the PGlite store for app "${appId}" (database "${databaseName}").`
          })
        )
      })
    )

/**
 * The SQLite WASM/OPFS adapter: the #92 behavior behind the generic interface.
 *
 * The OPFS tree opens nothing until the probe or Reset; constructing the
 * adapter is side-effect free.
 */
export const sqliteWasmEviction = (
  tree: FileTree = makeOpfsFileTree(),
  pglitePort?: PgliteIdbPort
): BrowserEvictionAdapter => {
  return {
    kind: "sqlite-wasm-opfs",
    readMarker: (storages, appId) => readEvictionMarker(storages, appId),
    writeMarker: (storages, appId, marker) => writeEvictionMarker(storages, appId, marker),
    probe: (appId, databaseName) =>
      probeOpfs(
        tree,
        appId,
        databaseName,
        pglitePort === undefined ? undefined : foreignPgliteProbe(pglitePort, appId, databaseName)
      ),
    probeFiles: (appId, databaseName) => probeFileNamespace(tree, appId, databaseName),
    decide: (input) => decideOpfsBoot(input),
    shouldWrite: (decision, marker) => shouldWriteMarker(decision, marker, "sqlite-wasm-opfs"),
    matchesDatabase: (value, databaseName) => markerMatchesDatabase(value, databaseName),
    reset: (options) =>
      resetBrowserStorage({
        ...options,
        tree,
        ...(pglitePort === undefined
          ? {}
          : { foreignProbe: foreignPgliteProbe(pglitePort, options.appId, options.databaseName) })
      })
  }
}

/**
 * The PGlite adapter: IndexedDB presence, OPFS app files, and the PGlite Reset
 * order. The default port is the page's raw `indexedDB`; tests inject a fake.
 */
export const pgliteEviction = (options?: {
  readonly tree?: FileTree
  readonly port?: PgliteIdbPort
}): BrowserEvictionAdapter => {
  const tree = options?.tree ?? makeOpfsFileTree()
  const port = options?.port ?? makeIndexedDbPort()
  return {
    kind: "pglite-idb",
    readMarker: (storages, appId) => readEvictionMarker(storages, appId),
    writeMarker: (storages, appId, marker) => writeEvictionMarker(storages, appId, marker),
    probe: (appId, databaseName) => probePglite(port, tree, appId, databaseName),
    probeFiles: (appId, databaseName) => probeFileNamespace(tree, appId, databaseName),
    decide: (input) => decideOpfsBoot(input),
    shouldWrite: (decision, marker) => shouldWriteMarker(decision, marker, "pglite-idb"),
    matchesDatabase: (value, databaseName) => markerMatchesDatabase(value, databaseName),
    reset: (resetOptions) => resetPgliteStorage({ ...resetOptions, tree, port })
  }
}
