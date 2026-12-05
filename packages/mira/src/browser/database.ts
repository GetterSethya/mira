/**
 * Page-side database descriptors.
 *
 * These helpers keep the lock name and the eviction adapter with the database
 * that needs them. The request worker builds the matching `MiraDatabase` and
 * checks the kind before boot.
 */
import type { BrowserDatabaseOptions } from "@/browser/database-plan.js"
import { sqliteWasmEviction } from "@/browser/eviction.js"

/** Page descriptor for the dedicated SQLite WASM worker. */
export const browserSqliteWasm = (options: {
  readonly workerUrl: string | URL
  readonly lockName?: string
}): BrowserDatabaseOptions => ({
  kind: "sqlite-wasm-opfs",
  workerUrl: options.workerUrl,
  lockName: options.lockName ?? "mira-browser-db",
  eviction: sqliteWasmEviction()
})

/**
 * Page descriptor for PGlite.
 *
 * PGlite runs inside the request worker, so there is no page worker. The Web
 * Lock still serializes tabs that share the same origin database.
 */
export const browserPglite = (options?: {
  readonly mode?: "idb" | "memory"
  readonly lockName?: string
}): BrowserDatabaseOptions => ({
  kind: options?.mode === "memory" ? "pglite-memory" : "pglite-idb",
  lockName: options?.lockName ?? "mira-browser-db"
})
