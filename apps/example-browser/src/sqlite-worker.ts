import type { WorkerScope } from "@gettersethya/mira/browser"
import { startSqliteWorker } from "@gettersethya/mira/browser"

declare const self: WorkerScope

startSqliteWorker(self, { dbName: "example-browser.sqlite3" })
