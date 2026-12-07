/**
 * Page-side database descriptors.
 *
 * These helpers keep the lock name and the eviction adapter with the database
 * that needs them. The request worker builds the matching `MiraDatabase` and
 * checks the kind before boot.
 */
import type { BrowserDatabaseOptions } from "@/browser/database-plan.js"
import { pgliteEviction, sqliteWasmEviction } from "@/browser/eviction.js"
import { makeIndexedDbPort } from "@/browser/pglite-idb.js"
import { makeOpfsFileTree } from "@/browser/opfs-tree.js"

/** Page descriptor for the dedicated SQLite WASM worker. */
export const browserSqliteWasm = (options: {
  readonly workerUrl: string | URL
  readonly lockName?: string
}): BrowserDatabaseOptions => ({
  kind: "sqlite-wasm-opfs",
  workerUrl: options.workerUrl,
  ...(options.lockName === undefined ? {} : { lockName: options.lockName }),
  eviction: sqliteWasmEviction(makeOpfsFileTree(), makeIndexedDbPort())
})

/**
 * Page descriptor for PGlite.
 *
 * PGlite runs inside the request worker, so there is no page worker. The Web
 * Lock still serializes tabs that share the same origin database. Without an
 * explicit lock, the plan derives one lock per database name, so different
 * PGlite databases on one origin can boot side by side.
 */
export const browserPglite = (options?: {
  readonly mode?: "idb" | "memory"
  readonly lockName?: string
}): BrowserDatabaseOptions => {
  const memory = options?.mode === "memory"
  return {
    kind: memory ? "pglite-memory" : "pglite-idb",
    ...(options?.lockName === undefined ? {} : { lockName: options.lockName }),
    ...(memory ? {} : { eviction: pgliteEviction() })
  }
}
