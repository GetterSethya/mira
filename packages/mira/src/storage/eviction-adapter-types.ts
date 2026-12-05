/**
 * Eviction adapter types.
 *
 * This module is DOM-free and import-free at runtime: the page client, the
 * database plan, and the oracle can depend on the interface without pulling the
 * OPFS implementation or the driver graph. It lives under `src/storage` so the
 * Node and browser type projects both resolve it.
 */
import type {
  MarkerRead,
  MarkerWrite,
  OpfsBootDecision,
  OpfsBootInputs,
  StorageLike
} from "./eviction-policy.js"

export type { MarkerRead, MarkerWrite, StorageLike }

/** The generic name for the five-row boot decision. */
export type EvictionDecision = OpfsBootDecision
/** The generic name for the marker/database/files inputs. */
export type EvictionInputs = OpfsBootInputs

export interface EvictionPresence {
  readonly databasePresent: boolean
  readonly filesPresent: boolean
}

export interface BrowserEvictionResetOptions {
  readonly appId: string
  readonly databaseName: string
  readonly storages: ReadonlyArray<StorageLike>
  readonly lock: () => Promise<() => void>
}

export interface BrowserEvictionAdapter {
  readMarker(storages: ReadonlyArray<StorageLike>, appId: string): MarkerRead
  writeMarker(storages: ReadonlyArray<StorageLike>, appId: string, databaseName: string): MarkerWrite
  probe(appId: string, databaseName: string): Promise<EvictionPresence>
  decide(input: EvictionInputs): EvictionDecision
  shouldWrite(decision: EvictionDecision): boolean
  matchesDatabase(value: string | null, databaseName: string): boolean
  reset(options: BrowserEvictionResetOptions): Promise<void>
}
