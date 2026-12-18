/**
 * DOM-free browser database plan.
 *
 * The page descriptor and the PGlite data directory are pure data rules, so the
 * oracle can own them without a DOM or a worker. The runtime core reads the
 * plan; the SQLite and PGlite presets read the same data rules.
 */
import type { MiraDatabase } from "@/app/types.js"
import type { BrowserEvictionAdapter } from "@/storage/eviction-adapter-types.js"
import { assertDatabaseName } from "@/storage/paths.js"

/**
 * The storage a browser preset actually uses.
 *
 * The four built-ins cover the shipped presets; the `string` arm lets a custom
 * preset name its own store without editing this core type. The page sends its
 * descriptor kind to the request worker, and a mismatch fails boot before the
 * page writes an eviction marker.
 */
export const BROWSER_DATABASE_KINDS = [
  "sqlite-wasm-memory",
  "sqlite-wasm-opfs",
  "pglite-memory",
  "pglite-idb"
] as const

export type BuiltinBrowserDatabaseKind = (typeof BROWSER_DATABASE_KINDS)[number]
export type BrowserDatabaseKind = BuiltinBrowserDatabaseKind | (string & {})

/** Absolute boot and dispose budgets for a page-side database. */
export interface BrowserTimeouts {
  readonly readyTimeoutMs: number
  readonly disposeTimeoutMs: number
}

/** Explicit caller timeouts; an absent value takes the plan's value. */
export interface BrowserTimeoutsOverrides {
  readonly readyTimeoutMs?: number
  readonly disposeTimeoutMs?: number
}

/** The fallback budget for a client that has no page descriptor. */
export const DEFAULT_BROWSER_TIMEOUTS: BrowserTimeouts = {
  readyTimeoutMs: 20_000,
  disposeTimeoutMs: 5_000
}

/** PGlite boots from a 15 MiB engine payload; its first boot outlives the worker default. */
const PGLITE_TIMEOUTS: BrowserTimeouts = {
  readyTimeoutMs: 60_000,
  disposeTimeoutMs: 15_000
}

/** The boot budget a preset kind promises, before any explicit override. */
export const browserBootBudget = (kind: BrowserDatabaseKind): BrowserTimeouts =>
  kind === "pglite-memory" || kind === "pglite-idb" ? PGLITE_TIMEOUTS : DEFAULT_BROWSER_TIMEOUTS

/** `true` when the page-kind names a persistent store. */
export const isDurableBrowserKind = (kind: BrowserDatabaseKind | undefined): boolean =>
  kind === "sqlite-wasm-opfs" || kind === "pglite-idb"

/**
 * A database preset that the browser app can build.
 *
 * `durable` decides whether `Field.file()` storage uses OPFS or the in-memory
 * tree. A durable preset also requires an OPFS-capable host when a collection
 * declares a file field, and the page Web Lock.
 */
export interface BrowserMiraDatabase extends MiraDatabase {
  readonly browser: {
    readonly durable: boolean
    readonly kind: BrowserDatabaseKind
    /** The preset's logical store name, when it has one. */
    readonly name?: string
  }
}

/** Page-side database concerns. The runtime core owns everything else. */
export interface BrowserDatabaseOptions {
  /** The store this descriptor describes. Sent to the request worker. */
  readonly kind: BrowserDatabaseKind
  /** Dedicated worker for a database that needs one. Omit for PGlite. */
  readonly workerUrl?: string | URL
  /** Posted to the database worker after the page creates the channel. */
  readonly init?: Readonly<Record<string, unknown>>
  /** Logical database name used to derive the default lock. The client supplies its own. */
  readonly databaseName?: string
  /**
   * Web Lock name. When omitted, `pglite-idb` derives `mira-browser-db-<databaseName>`
   * (one lock per database) and every other kind uses the origin-wide lock.
   */
  readonly lockName?: string
  /** Eviction adapter. Omit to disable detection. */
  readonly eviction?: BrowserEvictionAdapter
}

/** Init payload the page sends to the request worker. */
export interface BrowserWorkerInit {
  readonly appId: string
  readonly databaseName?: string
  readonly databaseKind?: BrowserDatabaseKind
  readonly locked?: boolean
  readonly port?: MessagePort
  readonly maxUploadBytes?: number
  readonly maxStoreBytes?: number
}

/** The runtime's decisions about a page descriptor. */
export interface BrowserDatabasePlan {
  readonly kind: BrowserDatabaseKind
  readonly workerUrl: string | URL | undefined
  readonly init: Readonly<Record<string, unknown>> | undefined
  readonly lockName: string
  /** Preset boot budget. An explicit client override still wins. */
  readonly readyTimeoutMs: number
  readonly disposeTimeoutMs: number
  readonly eviction?: BrowserEvictionAdapter
}

const databaseLockName = (options: BrowserDatabaseOptions): string => {
  if (options.lockName !== undefined) return options.lockName
  if (options.kind === "pglite-idb" && options.databaseName !== undefined) {
    assertDatabaseName(options.databaseName)
    return `mira-browser-db-${options.databaseName}`
  }
  return "mira-browser-db"
}

export const planBrowserDatabase = (options: BrowserDatabaseOptions): BrowserDatabasePlan => ({
  kind: options.kind,
  workerUrl: options.workerUrl,
  init: options.init,
  lockName: databaseLockName(options),
  ...browserBootBudget(options.kind),
  ...(options.eviction === undefined ? {} : { eviction: options.eviction })
})

/** Resolve the effective budget: caller override, then the plan, then the fallback. */
export const resolveBrowserBudget = (
  plan: BrowserTimeouts | undefined,
  overrides: BrowserTimeoutsOverrides
): BrowserTimeouts => ({
  readyTimeoutMs:
    overrides.readyTimeoutMs ?? plan?.readyTimeoutMs ?? DEFAULT_BROWSER_TIMEOUTS.readyTimeoutMs,
  disposeTimeoutMs:
    overrides.disposeTimeoutMs ?? plan?.disposeTimeoutMs ?? DEFAULT_BROWSER_TIMEOUTS.disposeTimeoutMs
})

/** PGlite browser configuration. `idb` persists in IndexedDB. */
export type PgliteBrowserConfig =
  | { readonly mode: "memory" }
  | { readonly mode: "idb"; readonly name: string }

/** The PGlite `dataDir` for a browser config. */
export const pgliteDataDir = (config: PgliteBrowserConfig): string => {
  if (config.mode === "memory") return "memory://"
  assertDatabaseName(config.name)
  return `idb://${config.name}`
}

/** The browser metadata for a PGlite config. */
export const pgliteBrowserMetadata = (
  config: PgliteBrowserConfig
): BrowserMiraDatabase["browser"] => ({
  durable: config.mode === "idb",
  kind: config.mode === "idb" ? "pglite-idb" : "pglite-memory",
  ...(config.mode === "idb" ? { name: config.name } : {})
})

/**
 * One mismatch between the page descriptor and the preset it boots.
 */
export type DatabaseBindingError =
  | { readonly _tag: "kind"; readonly expected: string; readonly received: string }
  | { readonly _tag: "name"; readonly expected: string; readonly received: string }

/**
 * Compare the page init with the preset's own store identity.
 *
 * The kind is checked first. A named preset (PGlite `idb`, SQLite OPFS) also
 * checks the database name. The return value is pure, so the oracle owns the
 * handshake and the request worker only turns the result into a tagged error.
 */
export const checkDatabaseBinding = (
  preset: { readonly kind: string; readonly name?: string },
  init: { readonly kind?: string; readonly name?: string }
): DatabaseBindingError | undefined => {
  if (init.kind !== undefined && init.kind !== preset.kind) {
    return { _tag: "kind", expected: preset.kind, received: init.kind }
  }
  if (preset.name !== undefined && init.name !== undefined && preset.name !== init.name) {
    return { _tag: "name", expected: preset.name, received: init.name }
  }
  return undefined
}
