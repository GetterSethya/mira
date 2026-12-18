/**
 * Eviction adapter types.
 *
 * This module is DOM-free and import-free at runtime: the page client, the
 * database plan, and the oracle can depend on the interface without pulling the
 * OPFS implementation or the driver graph. It lives under `src/storage` so the
 * Node and browser type projects both resolve it.
 */
import type { Effect } from "effect"

import type {
  BrowserEvictionCheckError,
  BrowserStorageLockError,
  BrowserStorageResetError
} from "@/browser/eviction-adapter.js"
import type {
  EvictionMarker,
  MarkerRead,
  MarkerWrite,
  OpfsBootDecision,
  OpfsBootInputs,
  StorageLike
} from "./eviction-policy.js"

export type { EvictionMarker, MarkerRead, MarkerWrite, StorageLike }

/** The generic name for the five-row boot decision. */
export type EvictionDecision = OpfsBootDecision
/** The generic name for the marker/database/files inputs. */
export type EvictionInputs = OpfsBootInputs

export interface EvictionPresence {
  readonly databasePresent: boolean
  readonly filesPresent: boolean
  /**
   * A store of another family exists on the origin. PGlite sets this when the
   * SQLite `opfs/` directory is present, so a preset switch is not mistaken for
   * an eviction.
   */
  readonly foreignDatabasePresent: boolean
  /** Another app with an eviction marker exists on this origin, when known. */
  readonly foreignAppId?: string
}

/** Why a caller is allowed to delete the store. */
export type BrowserStorageResetAuthorization =
  | { readonly kind: "evicted"; readonly instanceId?: string | undefined }
  | {
      readonly kind: "version-mismatch"
      readonly serverVersion: string
      readonly instanceId?: string | undefined
    }

export interface BrowserEvictionResetOptions {
  readonly appId: string
  readonly databaseName: string
  readonly storages: ReadonlyArray<StorageLike>
  readonly lock: () => Effect.Effect<() => void, BrowserStorageLockError>
  readonly authorization: BrowserStorageResetAuthorization
}

export interface BrowserEvictionAdapter {
  /** The store kind this adapter writes into a new marker. */
  readonly kind: string
  readMarker(storages: ReadonlyArray<StorageLike>, appId: string): MarkerRead
  writeMarker(
    storages: ReadonlyArray<StorageLike>,
    appId: string,
    marker: EvictionMarker
  ): MarkerWrite
  probe(appId: string, databaseName: string): Effect.Effect<EvictionPresence, BrowserEvictionCheckError>
  /**
   * True when `files/<appId>/` has at least one entry; never opens the database.
   * Optional on a custom adapter; the client falls back to `probe` when absent.
   */
  probeFiles?(appId: string, databaseName: string): Effect.Effect<boolean, BrowserEvictionCheckError>
  decide(input: EvictionInputs): EvictionDecision
  shouldWrite(decision: EvictionDecision, marker: EvictionMarker | null): boolean
  matchesDatabase(value: EvictionMarker | null, databaseName: string): boolean
  reset(options: BrowserEvictionResetOptions): Effect.Effect<void, BrowserStorageResetError>
}
