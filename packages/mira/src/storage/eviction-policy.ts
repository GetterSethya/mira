/**
 * DOM-free browser eviction policy.
 *
 * This module owns the five-row boot decision, the marker value match, the
 * ordered storage read/write rules, and the "write on first-boot or adoption"
 * rule. The OPFS probe and the page adapter live in `src/browser`; nothing
 * here touches the DOM.
 */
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

/** The marker value must name the configured logical database. */
export const markerMatchesDatabase = (value: string | null, databaseName: string): boolean =>
  value === databaseName

/** Only a first boot or an adoption writes the marker. */
export const shouldWriteMarker = (decision: OpfsBootDecision): boolean =>
  decision === "first-boot" || decision === "adopt"

export type MarkerRead =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly message: string }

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
  let failure: string | undefined
  for (const storage of storages) {
    try {
      const value = storage.getItem(key)
      if (value !== null) return { ok: true, value }
    } catch (error) {
      failure = errorMessage(error)
    }
  }
  return failure === undefined ? { ok: true, value: null } : { ok: false, message: failure }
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
  databaseName: string
): MarkerWrite => {
  const key = evictionMarkerKey(appId)
  let wrote = false
  let failure: string | undefined
  for (const storage of storages) {
    try {
      storage.setItem(key, databaseName)
      wrote = true
    } catch (error) {
      failure = errorMessage(error)
    }
  }
  if (wrote) return { wrote: true }
  return failure === undefined ? { wrote: false } : { wrote: false, warning: failure }
}
