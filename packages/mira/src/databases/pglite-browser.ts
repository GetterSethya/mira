import * as Pglite from "@effect/sql-pglite"
import { Layer } from "effect"

import type { BrowserMiraDatabase, BrowserWorkerInit, PgliteBrowserConfig } from "@/browser/database-plan.js"
import { pgliteBrowserMetadata, pgliteDataDir } from "@/browser/database-plan.js"
import {
  BrowserDatabaseKindMismatchError,
  BrowserDatabaseLockRequiredError
} from "@/browser/host.js"
import { pgliteParsers } from "@/databases/pglite-int8.js"
import { Dialect } from "@/dialect/dialect.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"

const makePgliteBrowserDatabase = (config: PgliteBrowserConfig): BrowserMiraDatabase => {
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
export const PgliteBrowserDatabase: ((
  config: PgliteBrowserConfig
) => BrowserMiraDatabase) & {
  fromWorker(init: BrowserWorkerInit): BrowserMiraDatabase
} = Object.assign(makePgliteBrowserDatabase, {
  fromWorker: (init: BrowserWorkerInit): BrowserMiraDatabase => {
    const kind = init.databaseKind
    if (kind === undefined) {
      if (init.locked === true) {
        throw new BrowserDatabaseLockRequiredError({
          message:
            "The page locked a PGlite database but did not declare whether it is memory or IndexedDB."
        })
      }
      return makePgliteBrowserDatabase({ mode: "memory" })
    }
    if (kind === "pglite-memory") {
      return makePgliteBrowserDatabase({ mode: "memory" })
    }
    if (kind === "pglite-idb") {
      return makePgliteBrowserDatabase({
        mode: "idb",
        name: init.databaseName ?? "mira"
      })
    }
    throw new BrowserDatabaseKindMismatchError({
      expected: "pglite-idb",
      received: kind,
      message: `The page descriptor is "${kind}" but the PGlite preset expects "pglite-idb" or "pglite-memory".`
    })
  }
})
