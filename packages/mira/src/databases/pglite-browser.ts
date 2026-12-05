import * as Pglite from "@effect/sql-pglite"
import { Layer } from "effect"

import type { BrowserMiraDatabase, PgliteBrowserConfig } from "@/browser/database-plan.js"
import { pgliteBrowserMetadata, pgliteDataDir } from "@/browser/database-plan.js"
import { pgliteParsers } from "@/databases/pglite-int8.js"
import { Dialect } from "@/dialect/dialect.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"

/**
 * PGlite database preset for the in-tab browser backend.
 *
 * Browser-only: exported from `@gettersethya/mira/browser/pglite`, never from
 * the Node or Bun entries or the driver-free browser barrel. `mode: "idb"`
 * persists in IndexedDB; `mode: "memory"` is ephemeral.
 *
 * The preset uses `PgliteClient.layer` from `@effect/sql-pglite`, so the app
 * installs the adapter, not the engine. `@electric-sql/pglite` is the adapter's
 * dependency; its WASM/data assets still need to be served next to the emitted
 * preset chunk. A browser bundler must mark `node:module` external; PGlite's
 * import is behind its `ENVIRONMENT_IS_NODE` guard.
 */
export const PgliteBrowserDatabase = (
  config: PgliteBrowserConfig
): BrowserMiraDatabase => {
  const dataDir = pgliteDataDir(config)
  const layer = Pglite.PgliteClient.layer({
    dataDir,
    parsers: pgliteParsers
  }).pipe(
    Layer.merge(Layer.succeed(Dialect, postgresDialect)),
    Layer.orDie
  )

  return {
    layer,
    browser: pgliteBrowserMetadata(config)
  }
}
