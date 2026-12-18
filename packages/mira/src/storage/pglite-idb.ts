/**
 * DOM-free PGlite store presence.
 *
 * The page supplies an IndexedDB port; this module turns the port's listing and
 * key count into the one boolean the eviction decision needs. The raw
 * `indexedDB` implementation lives under `src/browser`, so this file stays
 * testable in Node and owns no DOM type.
 */
import { Data, Effect } from "effect"

import { PGLITE_IDB_PREFIX, pgliteIdbName } from "./paths.js"

/** The object store PGlite creates inside `/pglite/<name>`. */
export const PGLITE_FILE_DATA_STORE = "FILE_DATA"

/** A failure from the page's raw IndexedDB surface. */
export class PgliteIdbError extends Data.TaggedError("PgliteIdbError")<{
  readonly operation: "open" | "list" | "count" | "delete"
  readonly cause: unknown
}> {}

/** The narrow IndexedDB surface the PGlite probe and Reset need. */
export interface PgliteIdbPort {
  list(): Effect.Effect<ReadonlyArray<string>, PgliteIdbError>
  count(databaseName: string, storeName: string): Effect.Effect<number, PgliteIdbError>
  delete(databaseName: string): Effect.Effect<void, PgliteIdbError>
}

/** True only when the database is listed and its `FILE_DATA` store has data. */
export const probePgliteStore = (
  port: PgliteIdbPort,
  databaseName: string
): Effect.Effect<boolean, PgliteIdbError> =>
  Effect.gen(function* () {
    const name = pgliteIdbName(databaseName)
    const listed = yield* port.list()
    if (!listed.includes(name)) return false
    const count = yield* port.count(name, PGLITE_FILE_DATA_STORE)
    return count > 0
  })

/**
 * True when any PGlite store exists on the origin, regardless of its name.
 *
 * A SQLite app shares the app file namespace and marker key with a PGlite app
 * on the same origin, so a differently named PGlite store is still foreign.
 */
export const probeAnyPgliteStore = (port: PgliteIdbPort): Effect.Effect<boolean, PgliteIdbError> =>
  Effect.gen(function* () {
    const listed = yield* port.list()
    for (const name of listed) {
      if (!name.startsWith(PGLITE_IDB_PREFIX)) continue
      const count = yield* port.count(name, PGLITE_FILE_DATA_STORE)
      if (count > 0) return true
    }
    return false
  })
