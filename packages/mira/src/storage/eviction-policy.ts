/**
 * DOM-free browser eviction policy.
 *
 * This module owns the five-row boot decision, the marker value match, the
 * ordered storage read/write rules, and the "write on first-boot or adoption"
 * rule. The OPFS probe and the page adapter live in `src/browser`; nothing
 * here touches the DOM.
 */
import { Option, Schema } from "effect"

import { evictionMarkerKey } from "./paths.js"

/** The narrow storage surface the marker needs. */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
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
}

const EvictionMarkerSchema = Schema.Struct({
  version: Schema.Literal(1),
  databaseName: Schema.String,
  kind: Schema.String,
  serverVersion: Schema.optional(Schema.String),
  instanceId: Schema.optional(Schema.String)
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

export const encodeEvictionMarker = (marker: EvictionMarker): string => encodeMarker(marker)

/** The marker value must name the configured logical database. */
export const markerMatchesDatabase = (
  value: EvictionMarker | null,
  databaseName: string
): boolean => value !== null && value.databaseName === databaseName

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
}

export type BrowserBootAction =
  | {
      readonly kind: "proceed"
      readonly decision: OpfsBootDecision
      readonly marker: EvictionMarker | null
      readonly warning?: string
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
  if (!input.marker.ok) {
    if (
      input.marker.reason === "disagree" ||
      !input.presence.databasePresent ||
      input.versionRequired
    ) {
      return { kind: "check-error", reason: "marker" }
    }
    return { kind: "proceed", decision: "adopt", marker: null, warning: input.marker.message }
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
  const warning =
    input.versionRequired &&
    (decision === "adopt" || (decision === "existing" && markerVersion === undefined))
  return {
    kind: "proceed",
    decision,
    marker,
    ...(warning
      ? { warning: "The PGlite store had no version marker; the current server version will be recorded." }
      : {})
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

const errorMessage = (error: unknown): string => {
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
 * A non-null value wins and stops the walk. A readable null continues to the
 * next storage. A thrown read is remembered; if no storage produced a marker,
 * the result is `ok: false` so the caller can fail closed instead of treating
 * an unknown state as a first boot.
 */
export const readEvictionMarker = (
  storages: ReadonlyArray<StorageLike>,
  appId: string
): MarkerRead => {
  const key = evictionMarkerKey(appId)
  let found: string | undefined
  let failure: string | undefined
  for (const storage of storages) {
    try {
      const value = storage.getItem(key)
      if (value !== null) {
        if (found !== undefined && found !== value) {
          return {
            ok: false,
            reason: "disagree",
            message: "The eviction markers in localStorage and sessionStorage disagree."
          }
        }
        found = value
      }
    } catch (error) {
      failure = errorMessage(error)
    }
  }
  if (found !== undefined) return decodeEvictionMarker(found)
  return failure === undefined
    ? { ok: true, value: null }
    : { ok: false, reason: "read", message: failure }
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
