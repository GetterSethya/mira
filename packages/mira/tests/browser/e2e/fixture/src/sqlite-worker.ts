import type { WorkerScope } from "@gettersethya/mira/browser"
import { startSqliteWorker } from "@gettersethya/mira/browser/sqlite-wasm"

import { resolveDatabaseName } from "./database-name.js"

interface SqliteWorkerScope extends WorkerScope {
  readonly location: { readonly search: string }
}

declare const self: SqliteWorkerScope

const requested = new URLSearchParams(self.location.search).get("db")

startSqliteWorker(self, { dbName: resolveDatabaseName(requested) })
