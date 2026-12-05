import { Effect } from "effect"
import { HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"

/**
 * Private runtime version probe for the browser PGlite worker.
 *
 * It runs through the app's existing SQL service after `ready`, so it opens no
 * second connection and runs no migrations of its own. The route exists only
 * when `buildWebHandler` mounts it for a PGlite preset.
 */
export const databaseVersionRoute = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly version: string }>`
    SELECT current_setting('server_version') AS version
  `
  const version = rows[0]?.version ?? ""
  return HttpServerResponse.text(version)
})
