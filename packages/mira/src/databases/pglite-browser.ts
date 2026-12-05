import { PGlite } from "@electric-sql/pglite"
import * as Pglite from "@effect/sql-pglite"
import { Effect, Layer } from "effect"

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
 * The app must serve `pglite.wasm`, `pglite.data`, and `initdb.wasm` next to the
 * emitted preset chunk. A browser bundler must mark `node:module` external;
 * PGlite's import is behind its `ENVIRONMENT_IS_NODE` guard.
 */
export const PgliteBrowserDatabase = (
  config: PgliteBrowserConfig
): BrowserMiraDatabase => {
  const dataDir = pgliteDataDir(config)
  const acquire = Effect.gen(function* () {
    const pg = yield* Effect.acquireRelease(
      Effect.promise(() => PGlite.create({ dataDir, parsers: pgliteParsers })),
      (instance) => Effect.promise(() => instance.close())
    )
    return yield* Pglite.PgliteClient.fromClient({ liveClient: pg })
  })

  const layer = Pglite.PgliteClient.layerFrom(acquire).pipe(
    Layer.merge(Layer.succeed(Dialect, postgresDialect)),
    Layer.orDie
  )

  return {
    layer,
    browser: pgliteBrowserMetadata(config)
  }
}
