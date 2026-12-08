import type { WorkerScope } from "@gettersethya/mira/browser"
import { startRequestWorker } from "@gettersethya/mira/browser"
import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"

import { createExampleApp } from "./example-app.js"

declare const self: WorkerScope

startRequestWorker(self, {
  build: (init) => {
    const database = SqliteWasmDatabase.fromWorker(init)
    return createExampleApp({ workerInit: init, database })
  }
})
