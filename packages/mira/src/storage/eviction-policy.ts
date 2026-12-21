/**
 * DOM-free browser eviction policy.
 *
 * This module owns the five-row boot decision, the marker value match, the
 * ordered storage read/write rules, and the "write on first-boot or adoption"
 * rule. The OPFS probe and the page adapter live in `src/browser`; nothing
 * here touches the DOM.
 */
import { Option, Schema } from "effect"

import { evictionMarkerKey, markerAppId } from "./paths.js"

/** The narrow storage surface the marker needs. */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  /** Number of stored keys, when the storage can enumerate them. */
  readonly length?: number
  /** Key at an index, when the storage can enumerate them. */
  key?(index: number): string | null | undefined
  /** All stored keys, when the storage can enumerate them. */
  keys?: () => ReadonlyArray<string>
}

const storageKeys = (storage: StorageLike) => {
  if (storage.keys !== undefined) return storage.keys()
  const length = storage.length
  if (storage.key === undefined || length === undefined) return undefined
  const keys: Array<string> = []
  for (let index = 0; index < length; index += 1) {
    const key = storage.key?.(index)
    if (key !== null && key !== undefined) keys.push(key)
  }
  return keys
}

/**
 * The first other app with an eviction marker in these storages, if any.
 *
 * A storage that cannot enumerate its keys reports `"unknown"` instead of no
 * foreign app: failing open on a destructive Reset would be worse than
 * refusing. Browser `localStorage` and `sessionStorage` always enumerate.
 */
export const foreignMarkerAppId = (
  storages: ReadonlyArray<StorageLike>,
  appId: string
): string | undefined => {
  let unenumerable = false
  for (const storage of storages) {
    const keys = storageKeys(storage)
    if (keys === undefined) {
      unenumerable = true
      continue
    }
    for (const key of keys) {
      const found = markerAppId(key)
      if (found !== undefined && found !== appId) return found
    }
  }
  return unenumerable ? "unknown" : undefined
}

/** One boot decision from the marker, database, and file evidence. */
export type OpfsBootDecision = "first-boot" | "adopt" | "existing" | "evicted"

export interface OpfsBootInputs {
  readonly markerPresent: boolean
  readonly databasePresent: boolean
  readonly filesPresent: boolean
}

/**
 * Decide which boot path the page takes.
 *
 * A present marker with a database is existing; without a database it is an
 * eviction. Without a marker, a present database is adoption, no database but
 * surviving files is an eviction, and neither is a first boot.
 */
export const decideOpfsBoot = ({ markerPresent, databasePresent, filesPresent }: OpfsBootInputs): OpfsBootDecision => {
  if (markerPresent) return databasePresent ? "existing" : "evicted"
  if (databasePresent) return "adopt"
  return filesPresent ? "evicted" : "first-boot"
}

/** One durable marker record for an app. */
export type EvictionMarker = {
  readonly version: 1
  readonly databaseName: string
  readonly kind: string
  readonly serverVersion?: string | undefined
  readonly instanceId?: string | undefined
  /**
   * True when the app's file namespace had files at the last observation. The
   * page updates it after a successful mutation and after `clearFiles`, so an
   * intentional delete does not look like an eviction.
   */
  readonly filesWritten?: boolean | undefined
  /** Epoch milliseconds of the last filesWritten observation. */
  readonly filesChangedAt?: number | undefined
}

const EvictionMarkerSchema = Schema.Struct({
  version: Schema.Literal(1),
  databaseName: Schema.String,
  kind: Schema.String,
  serverVersion: Schema.optional(Schema.String),
  instanceId: Schema.optional(Schema.String),
  filesWritten: Schema.optional(Schema.Boolean),
  filesChangedAt: Schema.optional(Schema.Finite)
})

const EvictionMarkerJson = Schema.fromJsonString(EvictionMarkerSchema)
const encodeMarker = Schema.encodeSync(EvictionMarkerJson)
const decodeMarker = Schema.decodeUnknownOption(EvictionMarkerJson)

export type MarkerDecode =
  | { readonly ok: true; readonly value: EvictionMarker }
  | { readonly ok: false; readonly message: string; readonly reason: "corrupt" }

/**
 * Decode one stored marker value.
 *
 * A JSON object that does not match the record is a read failure. A value that
 * does not start with `{` is a #92 plain database name; the name pattern cannot
 * contain `{`, so the two cases cannot collide.
 */
export const decodeEvictionMarker = (raw: string): MarkerDecode => {
  const decoded = decodeMarker(raw)
  if (Option.isSome(decoded)) return { ok: true, value: decoded.value }
  if (raw.startsWith("{")) {
    return {
      ok: false,
      reason: "corrupt",
      message: "The eviction marker is not a valid marker record."
    }
  }
  return { ok: true, value: { version: 1, databaseName: raw, kind: "unknown" } }
}

export const encodeEvictionMarker = (marker: EvictionMarker) => encodeMarker(marker)

/** The marker value must name the configured logical database. */
export const markerMatchesDatabase = (
  value: EvictionMarker | null,
  databaseName: string
) => value !== null && value.databaseName === databaseName

/**
 * Write the marker on a first boot or an adoption, and upgrade an existing
 * marker that lacks the store kind or, for PGlite, the server version.
 *
 * An evicted store never writes a marker: the marker is the retry signal.
 */
export const shouldWriteMarker = (
  decision: OpfsBootDecision,
  marker: EvictionMarker | null,
  kind: string
): boolean => {
  if (decision === "first-boot" || decision === "adopt") return true
  if (decision === "evicted" || marker === null) return false
  if (marker.kind === "unknown") return true
  return kind.startsWith("pglite-") && marker.serverVersion === undefined
}

/** Why the page refuses to proceed before the worker starts the app. */
export type BrowserBootRefusal = "foreign-store" | "kind" | "database" | "marker"

export interface BrowserBootPresence {
  readonly databasePresent: boolean
  readonly filesPresent: boolean
  readonly foreignDatabasePresent: boolean
}

export interface BrowserBootInputs {
  readonly marker: MarkerRead
  readonly presence: BrowserBootPresence
  readonly databaseName: string
  readonly adapterKind: string
  readonly versionRequired: boolean
  /**
   * True only when the app declares file fields and the marker says it wrote
   * files. The client computes the combined condition; passing `hasFiles`
   * alone would warn on a fresh app that has not uploaded yet.
   */
  readonly warnOnMissingFiles: boolean
  /**
   * Another app whose marker names this same database, computed by the client
   * from the storages. The boot gate refuses it: adopting another app's store
   * would run this app's migrations against it.
   */
  readonly foreignDatabaseAppId?: string
}

export type BrowserWarningKind = "split" | "version" | "marker"

export type BrowserBootAction =
  | {
      readonly kind: "proceed"
      readonly decision: OpfsBootDecision
      readonly marker: EvictionMarker | null
      readonly warning?: string
      readonly warningKind?: BrowserWarningKind
    }
  | { readonly kind: "evicted"; readonly marker: EvictionMarker | null }
  | { readonly kind: "check-error"; readonly reason: BrowserBootRefusal }

/**
 * The page's pre-worker boot gate.
 *
 * It refuses a foreign store family, a foreign marker kind, a different
 * database, and an unreadable marker over a PGlite store. A missing marker over
 * a present SQLite store is still an adoption with a warning.
 */
export const decideBrowserBoot = (input: BrowserBootInputs): BrowserBootAction => {
  if (input.presence.foreignDatabasePresent) {
    return { kind: "check-error", reason: "foreign-store" }
  }
  if (input.foreignDatabaseAppId !== undefined && input.presence.databasePresent) {
    return { kind: "check-error", reason: "database" }
  }
  if (!input.marker.ok) {
    if (
      input.marker.reason === "disagree" ||
      !input.presence.databasePresent ||
      input.versionRequired
    ) {
      return { kind: "check-error", reason: "marker" }
    }
    return {
      kind: "proceed",
      decision: "adopt",
      marker: null,
      warning: input.marker.message,
      warningKind: "marker"
    }
  }
  const marker = input.marker.value
  if (marker !== null && marker.kind !== "unknown" && marker.kind !== input.adapterKind) {
    return { kind: "check-error", reason: "kind" }
  }
  if (marker !== null && !markerMatchesDatabase(marker, input.databaseName)) {
    return { kind: "check-error", reason: "database" }
  }
  const decision = decideOpfsBoot({
    markerPresent: marker !== null,
    databasePresent: input.presence.databasePresent,
    filesPresent: input.presence.filesPresent
  })
  if (decision === "evicted") return { kind: "evicted", marker }
  const markerVersion = marker?.serverVersion
  const versionWarning =
    input.versionRequired &&
    (decision === "adopt" || (decision === "existing" && markerVersion === undefined))
  const splitWarning =
    decision === "existing" && input.warnOnMissingFiles && !input.presence.filesPresent
  const warningKind: BrowserWarningKind | undefined = splitWarning
    ? "split"
    : versionWarning
      ? "version"
      : undefined
  const warning =
    warningKind === "split"
      ? "The database rows are present but the app's OPFS files are missing. " +
        "Restore the files, or use Clear files to keep the rows and accept the missing attachments."
      : warningKind === "version"
        ? "The PGlite store had no version marker; the current server version will be recorded."
        : undefined
  return {
    kind: "proceed",
    decision,
    marker,
    ...(warning === undefined ? {} : { warning }),
    ...(warningKind === undefined ? {} : { warningKind })
  }
}

export type VersionDecision = "adopt" | "match" | "mismatch" | "unknown"

/**
 * Compare the stored engine version with the runtime version.
 *
 * A preset that requires a version fails closed when the runtime cannot report
 * one. A marker without a version is an adoption, not a mismatch.
 */
export const decideVersion = (
  marker: EvictionMarker | null,
  runtimeVersion: string | undefined,
  versionRequired: boolean
): VersionDecision => {
  const runtime =
    runtimeVersion !== undefined && runtimeVersion.length > 0 ? runtimeVersion : undefined
  if (versionRequired && runtime === undefined) return "unknown"
  if (marker === null || marker.serverVersion === undefined) return "adopt"
  if (runtime === undefined) return "unknown"
  return marker.serverVersion === runtime ? "match" : "mismatch"
}

export type MarkerRead =
  | { readonly ok: true; readonly value: EvictionMarker | null }
  | {
      readonly ok: false
      readonly message: string
      readonly reason: "read" | "disagree" | "corrupt"
    }

const errorMessage = (error: unknown) => {
  if (typeof error === "object" && error !== null) {
    const message: unknown = Reflect.get(error, "message")
    if (typeof message === "string" && message.length > 0) return message
    const name: unknown = Reflect.get(error, "name")
    if (typeof name === "string" && name.length > 0) return name
  }
  return String(error)
}

/**
 * Read the marker from each storage in order.
 *
 * A readable null continues to the next storage. Non-null values are collected;
 * when the storages disagree, the result is a merge only if every value is a
 * valid marker for the same database, kind, server version, and instance and
 * the only difference is `filesWritten`/`filesChangedAt`. The latest
 * `filesChangedAt` wins; a tie ORs the flag to true, so a partial write cannot
 * re-arm a warning that a newer Clear files already cleared. Any other
 * difference is `ok: false` with `reason: "disagree"`. A thrown read is
 * remembered; if no storage produced a marker, the result is `ok: false` so the
 * caller can fail closed instead of treating an unknown state as a first boot.
 */
const sameIdentity = (left: EvictionMarker, right: EvictionMarker) =>
  left.version === right.version &&
  left.databaseName === right.databaseName &&
  left.kind === right.kind &&
  (left.serverVersion ?? null) === (right.serverVersion ?? null) &&
  (left.instanceId ?? null) === (right.instanceId ?? null)

// @explicit-return -- preserves the MarkerRead union for callers
const mergeFilesWritten = (values: ReadonlyArray<string>): MarkerRead | undefined => {
  const markers: Array<EvictionMarker> = []
  for (const value of values) {
    const decoded = decodeEvictionMarker(value)
    if (!decoded.ok) return undefined
    markers.push(decoded.value)
  }
  const [first] = markers
  if (first === undefined) return undefined
  if (!markers.every((marker) => sameIdentity(first, marker))) return undefined
  const latestAt = Math.max(...markers.map((marker) => marker.filesChangedAt ?? 0))
  const latest = markers.filter((marker) => (marker.filesChangedAt ?? 0) === latestAt)
  const [latestMarker] = latest
  if (latestMarker === undefined) return undefined
  const filesWritten = latest.some((marker) => marker.filesWritten === true)
    ? true
    : latest.some((marker) => marker.filesWritten === false)
      ? false
      : undefined
  return {
    ok: true,
    value: {
      ...latestMarker,
      ...(filesWritten === undefined ? {} : { filesWritten })
    }
  }
}

export const readEvictionMarker = (
  storages: ReadonlyArray<StorageLike>,
  appId: string
): MarkerRead => {
  const key = evictionMarkerKey(appId)
  const readings: Array<string> = []
  let failure: string | undefined
  for (const storage of storages) {
    try {
      const value = storage.getItem(key)
      if (value !== null) readings.push(value)
    } catch (error) {
      failure = errorMessage(error)
    }
  }
  if (readings.length === 0) {
    return failure === undefined
      ? { ok: true, value: null }
      : { ok: false, reason: "read", message: failure }
  }
  const unique = [...new Set(readings)]
  const [first] = unique
  if (unique.length === 1 && first !== undefined) return decodeEvictionMarker(first)
  const merged = mergeFilesWritten(unique)
  return (
    merged ?? {
      ok: false,
      reason: "disagree",
      message: "The eviction markers in localStorage and sessionStorage disagree."
    }
  )
}

/**
 * The first other app whose marker names this database, if any.
 *
 * PGlite stores are keyed by database name alone, so two app ids can name one
 * store. A Reset from either app must not delete the shared store while the
 * other's marker still names it. A storage that cannot enumerate its keys
 * reports `"unknown"`, failing closed like `foreignMarkerAppId`.
 */
export const foreignDatabaseAppId = (
  storages: ReadonlyArray<StorageLike>,
  appId: string,
  databaseName: string,
  storeKind: string
): string | undefined => {
  let unenumerable = false
  for (const storage of storages) {
    const keys = storageKeys(storage)
    if (keys === undefined) {
      unenumerable = true
      continue
    }
    for (const key of keys) {
      const found = markerAppId(key)
      if (found === undefined || found === appId) continue
      const read = readEvictionMarker([storage], found)
      if (!read.ok || read.value === null) return "unknown"
      if (
        read.value.databaseName === databaseName &&
        (read.value.kind === storeKind || read.value.kind === "unknown")
      ) {
        return found
      }
    }
  }
  return unenumerable ? "unknown" : undefined
}

export interface MarkerWrite {
  readonly wrote: boolean
  readonly warning?: string
}

/**
 * Write the marker to every storage, best effort.
 *
 * One successful write keeps detection available and produces no warning. Only
 * every write failing produces a warning; the caller keeps serving.
 */
export const writeEvictionMarker = (
  storages: ReadonlyArray<StorageLike>,
  appId: string,
  marker: EvictionMarker
): MarkerWrite => {
  const key = evictionMarkerKey(appId)
  let wrote = false
  let failure: string | undefined
  const encoded = encodeEvictionMarker(marker)
  for (const storage of storages) {
    try {
      storage.setItem(key, encoded)
      wrote = true
    } catch (error) {
      failure = errorMessage(error)
    }
  }
  if (wrote) return { wrote: true }
  return failure === undefined ? { wrote: false } : { wrote: false, warning: failure }
}
