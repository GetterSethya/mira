import type { WorkerScope } from "@gettersethya/mira/browser"
import { startRequestWorker } from "@gettersethya/mira/browser"
import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"

import { createExampleApp } from "./example-app.js"

interface ExampleWorkerScope extends WorkerScope {
  readonly location: { readonly search: string }
}

declare const self: ExampleWorkerScope

const params = new URLSearchParams(self.location.search)

startRequestWorker(self, {
  build: (init) => {
    const database = SqliteWasmDatabase.fromWorker(init)
    return createExampleApp({
      appId: init.appId,
      database,
      params,
      maxStoreBytes: init.maxStoreBytes
    })
  }
})
