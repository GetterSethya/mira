/**
 * The example's database-name rule.
 *
 * The page client and the SQLite worker must agree on the logical database
 * name. One module owns the default and the sanitization so the marker value
 * and the worker's `dbName` cannot drift.
 */

export const DEMO_DATABASE_NAME = "example-browser.sqlite3"

export const DATABASE_NAME_PATTERN = /^[a-z0-9._-]{1,64}$/

/** Resolve a `?db=` value. A malformed value gets the verification-invalid name. */
export const resolveDatabaseName = (raw: string | null): string => {
  if (raw === null) return DEMO_DATABASE_NAME
  return DATABASE_NAME_PATTERN.test(raw) ? raw : "verify-invalid"
}
