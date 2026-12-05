/**
 * DOM-free PGlite store presence.
 *
 * The page supplies an IndexedDB port; this module turns the port's listing and
 * key count into the one boolean the eviction decision needs. The raw
 * `indexedDB` implementation lives under `src/browser`, so this file stays
 * testable in Node and owns no DOM type.
 */
import { PGLITE_IDB_PREFIX, pgliteIdbName } from "./paths.js"

/** The object store PGlite creates inside `/pglite/<name>`. */
export const PGLITE_FILE_DATA_STORE = "FILE_DATA"

/** The narrow IndexedDB surface the PGlite probe and Reset need. */
export interface PgliteIdbPort {
  list(): Promise<ReadonlyArray<string>>
  count(databaseName: string, storeName: string): Promise<number>
  delete(databaseName: string): Promise<void>
}

/** True only when the database is listed and its `FILE_DATA` store has data. */
export const probePgliteStore = async (
  port: PgliteIdbPort,
  databaseName: string
): Promise<boolean> => {
  const name = pgliteIdbName(databaseName)
  const listed = await port.list()
  if (!listed.includes(name)) return false
  return (await port.count(name, PGLITE_FILE_DATA_STORE)) > 0
}

/**
 * True when any PGlite store exists on the origin, regardless of its name.
 *
 * A SQLite app shares the app file namespace and marker key with a PGlite app
 * on the same origin, so a differently named PGlite store is still foreign.
 */
export const probeAnyPgliteStore = async (port: PgliteIdbPort): Promise<boolean> => {
  const listed = await port.list()
  for (const name of listed) {
    if (!name.startsWith(PGLITE_IDB_PREFIX)) continue
    if ((await port.count(name, PGLITE_FILE_DATA_STORE)) > 0) return true
  }
  return false
}
