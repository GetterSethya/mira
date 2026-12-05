/**
 * SQLite WASM browser preset entry: `@gettersethya/mira/browser/sqlite-wasm`.
 *
 * Importing this subpath does not pull PGlite. The driver is a static part of
 * this subpath, not the driver-free browser barrel.
 */
export type {
  SqliteWasmDatabaseConfig,
  SqliteWasmMemoryConfig,
  SqliteWasmOpfsConfig
} from "@/databases/sqlite-wasm.js"
export { SqliteWasmDatabase } from "@/databases/sqlite-wasm.js"
export type { SqliteWorkerOptions } from "@/databases/sqlite-wasm-worker.js"
export { startSqliteWorker } from "@/databases/sqlite-wasm-worker.js"
