import type { WorkerScope } from "@gettersethya/mira/browser"
import { startRequestWorker } from "@gettersethya/mira/browser"
import { PgliteBrowserDatabase } from "@gettersethya/mira/browser/pglite"

import { createExampleApp } from "./example-app.js"

declare const self: WorkerScope

startRequestWorker(self, {
  build: (init) => {
    const database = PgliteBrowserDatabase.fromWorker(init)
    return createExampleApp({ workerInit: init, database })
  }
})
