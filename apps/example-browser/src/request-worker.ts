import type { WorkerScope } from "@gettersethya/mira/browser"
import { createBrowserApp, startRequestWorker } from "@gettersethya/mira/browser"

import { postRules, Posts, userRules, Users } from "@/collections.js"

interface ExampleWorkerScope extends WorkerScope {
  readonly location: { readonly search: string }
}

declare const self: ExampleWorkerScope

// The page omits the SQLite worker in memory mode, so a missing port already
// means memory. The explicit marker also covers a page that starts the SQLite
// worker URL without a transferred port during local debugging.
const forcedMemory = new URLSearchParams(self.location.search).get("mode") === "memory"

startRequestWorker(self, {
  createApp: ({ port }) =>
    createBrowserApp({
      appId: "example-browser",
      auth: "bearer",
      database:
        forcedMemory || port === undefined
          ? { mode: "memory" }
          : { mode: "opfs", worker: port },
      collections: [Users, Posts],
      rules: [userRules, postRules],
      migrations: { allowDestructive: false },
      telemetry: { mode: "shared" }
    })
})
