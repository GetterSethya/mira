import type { WorkerScope } from "@gettersethya/mira/browser"
import { startRequestWorker } from "@gettersethya/mira/browser"
import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"

import { createExampleApp } from "./example-app.js"

interface ExampleWorkerScope extends WorkerScope {
  readonly location: { readonly search: string }
}

declare const self: ExampleWorkerScope

const params = new URLSearchParams(self.location.search)

// The page omits the SQLite worker in memory mode, so a missing port already
// means memory. The explicit marker also covers a page that starts the SQLite
// worker URL without a transferred port during local debugging.
const forcedMemory = params.get("mode") === "memory"

startRequestWorker(self, {
  createApp: ({ appId, databaseName, databaseKind, locked, port, maxUploadBytes, maxStoreBytes }) => {
    const database =
      forcedMemory || port === undefined
        ? SqliteWasmDatabase({ mode: "memory" })
        : SqliteWasmDatabase({
            mode: "opfs",
            worker: port,
            ...(databaseName === undefined ? {} : { databaseName })
          })
    return createExampleApp({
      appId,
      databaseName,
      databaseKind,
      locked,
      database,
      params,
      maxUploadBytes,
      maxStoreBytes
    })
  }
})
