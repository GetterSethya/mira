/**
 * Browser storage path and identifier rules.
 *
 * This module has no imports and no DOM access. It owns the app-id and
 * database-name grammar, the eviction marker key, the `opfs` and `files`
 * names, and the ordered reset plan. The boot policy and the page adapter
 * both read from here so the strings cannot drift.
 */

/** Stable app-scope identifier: lowercase ASCII letters, digits, and hyphens. */
export const APP_ID_PATTERN = /^[a-z0-9-]{1,32}$/

/** Logical database label: lowercase letters, digits, dot, underscore, hyphen. */
export const DATABASE_NAME_PATTERN = /^[a-z0-9._-]{1,64}$/

/** Prefix of the localStorage/sessionStorage eviction marker. */
export const EVICTION_MARKER_PREFIX = "mira:opfs-initialized:"

/** The SQLite driver's top-level OPFS directory. */
export const OPFS_DATABASE_DIRECTORY = "opfs"

/** The root of the browser file namespace. */
export const FILE_NAMESPACE_ROOT = "files"

/** PGlite prefixes its IndexedDB database name with this path. */
export const PGLITE_IDB_PREFIX = "/pglite/"

/** The IndexedDB database name PGlite uses for one logical database. */
export const pgliteIdbName = (databaseName: string): string =>
  `${PGLITE_IDB_PREFIX}${databaseName}`

/**
 * Validate an app id before it becomes a marker key or a file namespace.
 *
 * Synchronous construction validation, so a plain `Error` is correct here: it
 * is thrown before any layer, worker, or tree exists.
 */
export const assertAppId = (appId: string): void => {
  if (!APP_ID_PATTERN.test(appId)) {
    throw new Error(`appId "${appId}" must match [a-z0-9-]{1,32}`)
  }
}

/** Validate a logical database label used in the marker value. */
export const assertDatabaseName = (databaseName: string): void => {
  if (!DATABASE_NAME_PATTERN.test(databaseName)) {
    throw new Error(`databaseName "${databaseName}" must match [a-z0-9._-]{1,64}`)
  }
}

/**
 * The marker key for one app.
 *
 * The caller validates the app id with `assertAppId`; the path helpers assume
 * a validated id so the oracle's domain is the contract's valid-id domain.
 */
export const evictionMarkerKey = (appId: string): string =>
  `${EVICTION_MARKER_PREFIX}${appId}`

/** The app id encoded in a marker key, when the key is a valid marker key. */
export const markerAppId = (key: string): string | undefined => {
  if (!key.startsWith(EVICTION_MARKER_PREFIX)) return undefined
  const appId = key.slice(EVICTION_MARKER_PREFIX.length)
  return APP_ID_PATTERN.test(appId) ? appId : undefined
}

/** The app's durable file namespace, relative to the OPFS root. */
export const fileNamespace = (appId: string): string =>
  `${FILE_NAMESPACE_ROOT}/${appId}`

/** One ordered Reset step. The marker is always last. */
export type ResetStep =
  | { readonly kind: "database"; readonly path: string }
  | { readonly kind: "indexeddb"; readonly name: string }
  | { readonly kind: "files"; readonly path: string }
  | { readonly kind: "marker"; readonly key: string }

/**
 * The ordered destructive plan for an eviction recovery.
 *
 * The order is the safety property: data first, marker last. If an earlier
 * step fails, the marker stays and the next boot still reports an eviction.
 */
export const resetPlan = (appId: string): ReadonlyArray<ResetStep> => [
  { kind: "database", path: OPFS_DATABASE_DIRECTORY },
  { kind: "files", path: fileNamespace(appId) },
  { kind: "marker", key: evictionMarkerKey(appId) }
]

/**
 * The ordered destructive plan for an evicted PGlite store.
 *
 * PGlite rows live in IndexedDB, not the `opfs/` directory. The marker is still
 * last, so a partial failure leaves the retry signal in place.
 */
export const pgliteResetPlan = (
  appId: string,
  databaseName: string
): ReadonlyArray<ResetStep> => [
  { kind: "indexeddb", name: pgliteIdbName(databaseName) },
  { kind: "files", path: fileNamespace(appId) },
  { kind: "marker", key: evictionMarkerKey(appId) }
]
