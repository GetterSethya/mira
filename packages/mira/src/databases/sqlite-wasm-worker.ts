import { OpfsWorker } from "@effect/sql-sqlite-wasm"
import { Effect } from "effect"

import type { WorkerScope } from "@/browser/worker.js"
import { errorTag, errorText, readPort } from "@/browser/worker-messages.js"

export interface SqliteWorkerOptions {
  readonly dbName: string
}

const readString = (value: unknown, key: string): string | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const field: unknown = Reflect.get(value, key)
  return typeof field === "string" ? field : undefined
}

/**
 * Run the OPFS SQLite worker the page created.
 *
 * The page posts `{ databaseName, port }`; the worker opens the page's
 * `databaseName`, so the request worker's preset name and the actual OPFS store
 * cannot diverge. The `dbName` option is only the fallback for a worker started
 * without that field.
 *
 * Exported from `@gettersethya/mira/browser/sqlite-wasm`, not the driver-free
 * browser barrel.
 */
export const startSqliteWorker = (scope: WorkerScope, options: SqliteWorkerOptions): void => {
  scope.onmessage = (event: MessageEvent) => {
    const port = readPort(event.data)
    if (port === undefined) return
    const dbName = readString(event.data, "databaseName") ?? options.dbName
    void Effect.runPromise(OpfsWorker.run({ dbName, port })).catch((error: unknown) => {
      scope.postMessage({
        type: "error",
        error: {
          tag: errorTag(error),
          message: errorText(error)
        }
      })
    })
  }
}
