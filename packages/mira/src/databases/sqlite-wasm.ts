import { SqliteClient } from "@effect/sql-sqlite-wasm"
import { Effect, Layer } from "effect"

import type { BrowserMiraDatabase, BrowserWorkerInit } from "@/browser/database-plan.js"
import {
  BrowserDatabaseKindMismatchError,
  BrowserDatabaseLockRequiredError
} from "@/browser/host.js"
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
  /** Logical database name. Must match the page's `databaseName`. */
  readonly databaseName?: string
}

export type SqliteWasmDatabaseConfig = SqliteWasmMemoryConfig | SqliteWasmOpfsConfig

/**
 * SQLite WASM database preset for the in-tab browser backend.
 *
 * Browser-only: exported from `@gettersethya/mira/browser/sqlite-wasm`, never
 * from the Node or Bun entries or the driver-free browser barrel. Memory mode
 * needs no worker. OPFS mode needs the page-created SQLite worker and a
 * transferred `MessagePort`.
 *
 * @example
 * // Worker side: the page handshake chooses memory or OPFS.
 * startRequestWorker(self, {
 *   build: (init) => {
 *     const database = SqliteWasmDatabase.fromWorker(init)
 *     return makeBrowserApp(
 *       Mira.builder()
 *         .platform(BrowserPlatform)
 *         .database(database)
 *         .storage(browserStorage({ appId: init.appId, durable: database.browser.durable }))
 *         .collections([Posts])
 *         .build(),
 *       { appId: init.appId }
 *     )
 *   }
 * })
 */
export const SqliteWasmDatabase: ((
  config: SqliteWasmDatabaseConfig
) => BrowserMiraDatabase) & {
  fromWorker(init: BrowserWorkerInit): BrowserMiraDatabase
} = Object.assign(
  (config: SqliteWasmDatabaseConfig): BrowserMiraDatabase => {
    const clientLayer =
      config.mode === "memory"
        ? SqliteClient.layerMemory({}).pipe(Layer.orDie)
        : SqliteClient.layer({ worker: Effect.succeed(config.worker) }).pipe(Layer.orDie)

    return {
      layer: withBrowserSqlitePragmas(
        Layer.mergeAll(clientLayer, Layer.succeed(Dialect, sqliteDialect))
      ),
      browser: {
        durable: config.mode === "opfs",
        kind: config.mode === "opfs" ? "sqlite-wasm-opfs" : "sqlite-wasm-memory",
        ...(config.mode === "opfs" && config.databaseName !== undefined
          ? { name: config.databaseName }
          : {})
      }
    }
  },
  {
    fromWorker: (init: BrowserWorkerInit): BrowserMiraDatabase => {
      const kind = init.databaseKind
      if (
        kind !== undefined &&
        kind !== "sqlite-wasm-opfs" &&
        kind !== "sqlite-wasm-memory"
      ) {
        throw new BrowserDatabaseKindMismatchError({
          expected: "sqlite-wasm-opfs",
          received: kind,
          message: `The page descriptor is "${kind}" but the SQLite preset expects "sqlite-wasm-opfs" or "sqlite-wasm-memory".`
        })
      }
      if (kind === "sqlite-wasm-memory") {
        if (init.locked === true || init.port !== undefined) {
          throw new BrowserDatabaseKindMismatchError({
            expected: "sqlite-wasm-memory",
            received: init.locked === true ? "locked" : "port",
            message: "A memory SQLite preset cannot accept a page lock or a database port."
          })
        }
        return SqliteWasmDatabase({ mode: "memory" })
      }
      if (kind === "sqlite-wasm-opfs" || init.locked === true) {
        if (init.port === undefined) {
          throw new BrowserDatabaseLockRequiredError({
            message:
              "The page declared a durable SQLite database but did not transfer a database port."
          })
        }
        return SqliteWasmDatabase({
          mode: "opfs",
          worker: init.port,
          ...(init.databaseName === undefined ? {} : { databaseName: init.databaseName })
        })
      }
      if (init.port !== undefined) {
        throw new BrowserDatabaseKindMismatchError({
          expected: "sqlite-wasm-opfs",
          received: "port",
          message: "A database port arrived without a page database descriptor."
        })
      }
      return SqliteWasmDatabase({ mode: "memory" })
    }
  }
)
