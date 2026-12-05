/**
 * Page-side eviction adapter.
 *
 * The runtime core owns the marker lifecycle, but the database owns what
 * "evicted" means. SQLite WASM supplies the OPFS adapter; a preset without an
 * adapter performs no marker, probe, or Reset work.
 */
import { makeOpfsFileTree } from "@/browser/opfs-tree.js"
import { probeOpfs, resetBrowserStorage } from "@/browser/eviction-adapter.js"
import type { BrowserEvictionAdapter } from "@/storage/eviction-adapter-types.js"
import type { FileTree } from "@/storage/file-store.js"
import {
  decideOpfsBoot,
  markerMatchesDatabase,
  readEvictionMarker,
  shouldWriteMarker,
  writeEvictionMarker
} from "@/storage/eviction-policy.js"

export type {
  BrowserEvictionAdapter,
  BrowserEvictionResetOptions,
  EvictionDecision,
  EvictionInputs,
  EvictionPresence,
  MarkerRead,
  MarkerWrite,
  StorageLike
} from "@/storage/eviction-adapter-types.js"

/**
 * The SQLite WASM/OPFS adapter: the #92 behavior behind the generic interface.
 *
 * The OPFS tree opens nothing until the probe or Reset; constructing the
 * adapter is side-effect free.
 */
export const sqliteWasmEviction = (tree: FileTree = makeOpfsFileTree()): BrowserEvictionAdapter => {
  return {
    readMarker: (storages, appId) => readEvictionMarker(storages, appId),
    writeMarker: (storages, appId, databaseName) =>
      writeEvictionMarker(storages, appId, databaseName),
    probe: (appId, databaseName) => probeOpfs(tree, appId, databaseName),
    decide: (input) => decideOpfsBoot(input),
    shouldWrite: (decision) => shouldWriteMarker(decision),
    matchesDatabase: (value, databaseName) => markerMatchesDatabase(value, databaseName),
    reset: (options) => resetBrowserStorage({ ...options, tree })
  }
}
