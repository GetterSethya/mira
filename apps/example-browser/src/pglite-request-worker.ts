import type { WorkerScope } from "@gettersethya/mira/browser"
import { startRequestWorker } from "@gettersethya/mira/browser"
import { PgliteBrowserDatabase } from "@gettersethya/mira/browser/pglite"

import { createExampleApp } from "./example-app.js"

interface ExampleWorkerScope extends WorkerScope {
  readonly location: { readonly search: string }
}

declare const self: ExampleWorkerScope

const params = new URLSearchParams(self.location.search)
const forcedMemory = params.get("mode") === "memory"

startRequestWorker(self, {
  createApp: ({ appId, databaseName, databaseKind, locked, maxUploadBytes, maxStoreBytes }) => {
    const database = PgliteBrowserDatabase(
      forcedMemory ? { mode: "memory" } : { mode: "idb", name: databaseName ?? appId }
    )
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
