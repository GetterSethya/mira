/**
 * DOM-free PGlite store presence.
 *
 * The page supplies an IndexedDB port; this module turns the port's listing and
 * key count into the one boolean the eviction decision needs. The raw
 * `indexedDB` implementation lives under `src/browser`, so this file stays
 * testable in Node and owns no DOM type.
 */
import { pgliteIdbName } from "./paths.js"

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
