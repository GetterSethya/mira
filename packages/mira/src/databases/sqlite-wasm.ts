import { SqliteClient } from "@effect/sql-sqlite-wasm"
import { Effect, Layer } from "effect"

import type { MiraDatabase } from "@/app/types.js"
import { withBrowserSqlitePragmas } from "@/databases/pragmas.js"
import { Dialect } from "@/dialect/dialect.js"
import { sqliteDialect } from "@/dialect/dialect-sqlite.js"

/** In-memory WASM SQLite. Data is lost when the connection closes. */
export interface SqliteWasmMemoryConfig {
  readonly mode: "memory"
}

/**
 * OPFS-backed WASM SQLite.
 *
 * `worker` is the `MessagePort` the page transferred to the request worker.
 * The OPFS connection itself belongs to a page-created dedicated SQLite worker;
 * `@effect/sql-sqlite-wasm`'s `OpfsWorker.run` owns it there. This config only
 * wires the request worker to that port.
 */
export interface SqliteWasmOpfsConfig {
  readonly mode: "opfs"
  readonly worker: MessagePort
}

export type SqliteWasmDatabaseConfig = SqliteWasmMemoryConfig | SqliteWasmOpfsConfig

/**
 * SQLite WASM database preset for the in-tab browser backend.
 *
 * Browser-only: exported from `@gettersethya/mira/browser`, never from the Node
 * or Bun entries. Memory mode needs no worker. OPFS mode needs the page-created
 * SQLite worker and a transferred `MessagePort`.
 *
 * @example
 * // Worker side, memory mode
 * createBrowserApp({ database: { mode: "memory" }, ... })
 *
 * @example
 * // Worker side, OPFS mode (port received from the page)
 * createBrowserApp({ database: { mode: "opfs", worker: port }, ... })
 */
export const SqliteWasmDatabase = (config: SqliteWasmDatabaseConfig): MiraDatabase => {
  const clientLayer =
    config.mode === "memory"
      ? SqliteClient.layerMemory({}).pipe(Layer.orDie)
      : SqliteClient.layer({ worker: Effect.succeed(config.worker) }).pipe(Layer.orDie)
  return {
    layer: withBrowserSqlitePragmas(
      Layer.mergeAll(clientLayer, Layer.succeed(Dialect, sqliteDialect))
    )
  }
}
