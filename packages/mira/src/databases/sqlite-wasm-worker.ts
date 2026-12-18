import { OpfsWorker } from "@effect/sql-sqlite-wasm"
import { Cause, Effect, Option } from "effect"

import type { WorkerScope } from "@/browser/worker.js"
import { decodeSqliteWorkerInit, errorText, readPort } from "@/browser/worker-protocol.js"
import { errorTag } from "@/errors/cause.js"
import { runBrowserProgram } from "@/platforms/browser-runtime.js"

export interface SqliteWorkerOptions {
  readonly dbName: string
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
export const startSqliteWorker = (scope: WorkerScope, options: SqliteWorkerOptions) => {
  scope.onmessage = (event: MessageEvent) => {
    const init = decodeSqliteWorkerInit(event.data)
    if (Option.isNone(init)) return
    const port = readPort(init.value.port)
    if (port === undefined) return
    const dbName =
      typeof init.value.databaseName === "string" ? init.value.databaseName : options.dbName
    runBrowserProgram(
      OpfsWorker.run({ dbName, port }).pipe(
        Effect.catchCause((cause) => {
          const squashed = Cause.squash(cause)
          scope.postMessage({
            type: "error",
            error: {
              tag: errorTag(squashed),
              message: errorText(squashed)
            }
          })
          return Effect.void
        })
      )
    )
  }
}
