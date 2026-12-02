import type { WorkerScope } from "@gettersethya/mira/browser"
import { startSqliteWorker } from "@gettersethya/mira/browser"

interface SqliteWorkerScope extends WorkerScope {
  readonly location: { readonly search: string }
}

declare const self: SqliteWorkerScope

const DB_NAME_PATTERN = /^[a-z0-9._-]{1,64}$/
const requested = new URLSearchParams(self.location.search).get("db")
// A supplied but invalid name must not fall back to the demo database; the
// request worker may have selected a destructive verification schema.
const dbName =
  requested === null
    ? "example-browser.sqlite3"
    : DB_NAME_PATTERN.test(requested)
      ? requested
      : "verify-invalid"

startSqliteWorker(self, { dbName })
