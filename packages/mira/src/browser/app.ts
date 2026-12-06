import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { Context, Layer } from "effect"
import type { RuleBinding } from "@/app/define-rule.js"
import type { WebHandlerOptions } from "@/app/app.js"

import { applyRulesToCollections, Mira } from "@/app/index.js"
import type { MigrateOptions } from "@/migrator/types.js"
import { BrowserPlatform } from "@/platforms/browser.js"
import {
  assertAppId,
  DEFAULT_BROWSER_MAX_STORE_BYTES,
  DEFAULT_BROWSER_MAX_UPLOAD_BYTES
} from "@/browser/config.js"
import type { BrowserMiraDatabase } from "@/browser/database-plan.js"
import { checkDatabaseBinding } from "@/browser/database-plan.js"
import { assertBrowserFileCollections } from "@/browser/guards.js"
import { makeOpfsFileTree } from "@/browser/opfs-tree.js"
import { makeBrowserStorage } from "@/browser/storage.js"
import { makeMemoryFileTree } from "@/storage/memory-tree.js"
import { makeDegradedTelemetryLayerWithWarning } from "@/telemetry/degraded.js"
import { makeTelemetryLayer } from "@/telemetry/layer.js"
import type {
  TelemetryDeleteResult,
  TelemetryLogPage,
  TelemetrySpanPage
} from "@/telemetry/store.js"
import { emailOptionsOf } from "@/http/auth-email.js"
import { BrowserBootError } from "@/http/bridge.js"
import { MAX_BRIDGE_BODY_BYTES } from "@/http/bridge.js"
import {
  assertBrowserHost,
  BrowserDatabaseKindMismatchError,
  BrowserDatabaseLockRequiredError,
  BrowserDatabaseNameMismatchError,
  BrowserTelemetryUnavailableError,
  BrowserUnsupportedFeatureError
} from "@/browser/host.js"
import {
  DEFAULT_RETENTION_DAYS,
  LOG_QUERY,
  SPAN_QUERY,
  TELEMETRY_ORIGIN,
  type BrowserTelemetryQuery,
  resolveTelemetryQuery,
  telemetryFailure,
  telemetryUrl,
  toLogPage,
  toMaintainResult,
  toSpanPage
} from "@/browser/telemetry.js"

const MAX_LOG_ROWS = 10_000
const MAX_SPAN_ROWS = 5_000
const TELEMETRY_BATCH_SIZE = 100

/** Shared telemetry layer for a builder-first browser app. */
export const browserSharedTelemetry = () =>
  makeTelemetryLayer({
    storage: {
      mode: "shared",
      caps: { logs: MAX_LOG_ROWS, spans: MAX_SPAN_ROWS }
    },
    flushBatchSize: TELEMETRY_BATCH_SIZE
  }).pipe(Layer.catchCause(makeDegradedTelemetryLayerWithWarning))

/** Persisted telemetry options for the in-tab backend. */
export interface BrowserTelemetryOptions {
  /**
   * `"console"` (default) prints logs and spans to the console.
   * `"shared"` persists them in the app database and exposes reads.
   */
  readonly mode?: "console" | "shared"
}

/** Page-facing telemetry handle for the in-tab backend. */
export interface BrowserTelemetry {
  logs(query?: Partial<BrowserTelemetryQuery>): Promise<TelemetryLogPage>
  spans(query?: Partial<BrowserTelemetryQuery>): Promise<TelemetrySpanPage>
  /** Delete rows older than `olderThanDays` (default: 30). */
  maintain(options?: { readonly olderThanDays?: number }): Promise<TelemetryDeleteResult>
}

const RESERVED_COLLECTION_NAMES: ReadonlySet<string> = new Set([
  "_config",
  "_collections",
  "_migrations",
  "_revoked_tokens",
  "_auth_generations",
  "_auth_challenges",
  "_rate_limits",
  "logs",
  "spans"
])

export interface CreateBrowserAppConfig {
  /** Label used in diagnostics. Matches `[a-z0-9-]{1,32}`. */
  readonly appId: string
  /** Allow a non-loopback hostname. This is an accident guard, not a boundary. */
  readonly allowPublicOrigin?: boolean
  /** A browser-capable database preset. Memory, SQLite WASM, PGlite, or custom. */
  readonly database: BrowserMiraDatabase
  /**
   * Set by the request worker from the page init message. A durable preset
   * requires the page Web Lock; the page descriptors set it.
   */
  readonly lockHeld?: boolean
  /**
   * Set by the request worker from the page init message. Must match the
   * preset's `browser.kind` and named store; a mismatch fails boot before a
   * marker is written.
   */
  readonly databaseKind?: string
  /** Set by the request worker from the page init message. */
  readonly databaseName?: string
  readonly collections: ReadonlyArray<AnyCollectionDef>
  readonly rules?: ReadonlyArray<RuleBinding>
  readonly migrations?: MigrateOptions
  /** `"off"` by default. `"bearer"` mounts password login and session routes. */
  readonly auth?: "off" | "bearer"
  /** Console by default. `"shared"` persists telemetry in the app database. */
  readonly telemetry?: BrowserTelemetryOptions
  /**
   * Request-body ceiling for multipart uploads. Defaults to 9 MiB; must be
   * greater than 0 and no larger than the 10 MiB bridge cap.
   */
  readonly maxUploadBytes?: number
  /**
   * Per-app file budget, measured by walking `files/<appId>/` before each
   * upload. Defaults to 32 MiB.
   */
  readonly maxStoreBytes?: number
}

/**
 * The in-tab backend facade.
 *
 * There is deliberately no `serve()` and no `extend()`: the browser host has no
 * listener, and the facade must not let a plugin replace the browser platform
 * or add an admin collection after construction.
 */
export interface BrowserApp {
  readonly appId: string
  /** The preset's store kind, reported to the page before `ready`. */
  readonly databaseKind: string
  /** True when at least one collection declares a file field. */
  readonly hasFiles?: boolean
  /** True when `files/<appId>/` has at least one entry. */
  readonly filesPresent?: () => Promise<boolean>
  /** Monotonic counter incremented by a file change. */
  readonly filesRevision?: () => number
  /**
   * Start the handler layer and resolve the runtime database version, when the
   * preset has one. The request worker calls this only after `proceed`.
   */
  start(): Promise<string | undefined>
  /** Lazy compatibility getter over `start()`. */
  readonly ready: Promise<void>
  fetch(request: Request): Promise<Response>
  dispose(): Promise<void>
  readonly telemetry: BrowserTelemetry
  /**
   * Delete every file under `files/<appId>/`, including files referenced by
   * surviving records, and return the deleted count. Recovery action for a
   * full file budget; it does not clear the database.
   */
  clearFiles(): Promise<{ readonly deleted: number }>
}

/** Minimal structural view of a built app, so the adapter is not generic. */
export interface BrowserAppSource {
  readonly browser:
    | {
        readonly appId: string
        readonly databaseKind: string
        readonly durable: boolean
        readonly hasAuth: boolean
        readonly hasFiles: boolean
        readonly clearFiles?: () => Promise<{ readonly deleted: number }>
        readonly filesPresent?: () => Promise<boolean>
        readonly filesRevision?: () => number
      }
    | undefined
  buildWebHandler(options?: WebHandlerOptions): BrowserWebHandler
}

export interface BrowserWebHandler {
  handler(request: Request, context: Context.Context<never>): Promise<Response>
  dispose(): Promise<void>
}

/**
 * Adapt a builder result to the worker-facing facade. The builder is the
 * composition; this call only adds the web handler and lifecycle.
 */
export const makeBrowserApp = (
  app: BrowserAppSource,
  options: {
    readonly appId: string
    readonly maxUploadBytes?: number
    readonly telemetry?: "console" | "shared"
  }
): BrowserApp => {
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_BROWSER_MAX_UPLOAD_BYTES
  const descriptor = app.browser
  if (descriptor === undefined) {
    throw new BrowserUnsupportedFeatureError({
      feature: "not-a-browser-app",
      message:
        "The built app has no browser database/storage descriptor. Use BrowserPlatform, " +
        "a browser database preset, and browserStorage()."
    })
  }
  if (
    !Number.isFinite(maxUploadBytes) ||
    maxUploadBytes <= 0 ||
    maxUploadBytes > MAX_BRIDGE_BODY_BYTES
  ) {
    throw new BrowserUnsupportedFeatureError({
      feature: "upload-ceiling",
      message:
        `maxUploadBytes must be greater than 0 and no larger than the ${MAX_BRIDGE_BODY_BYTES}-byte bridge cap ` +
        `(received ${maxUploadBytes}).`
    })
  }

  const telemetryMode = options.telemetry ?? "shared"
  const internalTelemetryToken = telemetryMode === "shared" ? crypto.randomUUID() : undefined
  const pglite = descriptor.databaseKind.startsWith("pglite-")
  const webHandler: BrowserWebHandler = app.buildWebHandler({
    disableLogger: true,
    routerFeatures: {
      auth: descriptor.hasAuth,
      files: descriptor.hasFiles,
      emailAuth: false,
      adminRoutes: false,
      telemetryRoutes: false
    },
    ...(descriptor.hasFiles
      ? { routerLimits: { maxUploadBytes, safeFileTypes: true, rejectFileStrings: true } }
      : {}),
    ...(internalTelemetryToken === undefined ? {} : { internalTelemetryToken }),
    ...(pglite ? { databaseVersion: true } : {})
  })

  const invoke = (request: Request) => webHandler.handler(request, Context.empty())
  let started: Promise<string | undefined> | undefined
  const start = (): Promise<string | undefined> => {
    if (started !== undefined) return started
    started = invoke(new Request(`${TELEMETRY_ORIGIN}/__mira/ready`))
      .then((response) => {
        if (response.status !== 200) {
          throw new BrowserBootError({
            message: `The request worker failed to boot (${response.status}).`
          })
        }
        if (!pglite) return undefined
        return invoke(new Request(`${TELEMETRY_ORIGIN}/__mira/database-version`))
          .then(async (versionResponse) => {
            if (!versionResponse.ok) return undefined
            const version = await versionResponse.text()
            return version.length > 0 ? version : undefined
          })
          .catch(() => undefined)
      })
    started.catch(() => undefined)
    return started
  }

  const telemetryToken = internalTelemetryToken
  const readTelemetry = async (path: "logs" | "spans", query: BrowserTelemetryQuery) => {
    if (telemetryToken === undefined) throw unsupportedTelemetry()
    const response = await invoke(
      new Request(telemetryUrl(path, query), {
        headers: { "x-mira-telemetry-token": telemetryToken }
      })
    )
    if (!response.ok) throw await telemetryFailure(response)
    return response.text()
  }

  const clearFiles = descriptor.clearFiles
  return {
    appId: descriptor.appId,
    databaseKind: descriptor.databaseKind,
    hasFiles: descriptor.hasFiles,
    ...(descriptor.filesPresent === undefined
      ? {}
      : { filesPresent: descriptor.filesPresent }),
    ...(descriptor.filesRevision === undefined
      ? {}
      : { filesRevision: descriptor.filesRevision }),
    start,
    get ready() {
      return start().then(() => undefined)
    },
    fetch: async (request) => {
      await start()
      return invoke(request)
    },
    dispose: () => webHandler.dispose(),
    clearFiles:
      clearFiles ??
      (() =>
        Promise.reject(
          new BrowserUnsupportedFeatureError({
            feature: "clear-files",
            message: "The app has no browser file storage to clear."
          })
        )),
    telemetry:
      telemetryMode === "shared" && telemetryToken !== undefined
        ? {
            logs: async (query) =>
              toLogPage(await readTelemetry("logs", resolveTelemetryQuery(query, LOG_QUERY))),
            spans: async (query) =>
              toSpanPage(await readTelemetry("spans", resolveTelemetryQuery(query, SPAN_QUERY))),
            maintain: async (options) => {
              const days = options?.olderThanDays ?? DEFAULT_RETENTION_DAYS
              const response = await invoke(
                new Request(telemetryUrl("maintain", undefined, days), {
                  method: "POST",
                  headers: { "x-mira-telemetry-token": telemetryToken }
                })
              )
              if (!response.ok) throw await telemetryFailure(response)
              return toMaintainResult(await response.text())
            }
          }
        : {
            logs: () => Promise.reject(unsupportedTelemetry()),
            spans: () => Promise.reject(unsupportedTelemetry()),
            maintain: () => Promise.reject(unsupportedTelemetry())
          }
  }
}

const assertSupportedCollections = (
  collections: ReadonlyArray<AnyCollectionDef>,
  auth: "off" | "bearer"
): void => {
  for (const collection of collections) {
    const name = collection.name.toLowerCase()
    if (RESERVED_COLLECTION_NAMES.has(name) || name.startsWith("_telemetry_")) {
      throw new BrowserUnsupportedFeatureError({
        feature: "reserved-collection",
        message: `Collection name "${collection.name}" is reserved by Mira internals.`
      })
    }
    const kind = collection.schema["x-collection-kind"]
    if (kind === "auth" && auth === "off") {
      throw new BrowserUnsupportedFeatureError({
        feature: "auth-collection",
        message:
          `Collection "${collection.name}" is an auth collection but auth is "off". ` +
          'Pass auth: "bearer" to mount password login.'
      })
    }
    if (kind === "auth") {
      const options = emailOptionsOf(collection)
      if (
        options.verification ||
        options.loginAlerts ||
        options.loginOtp !== "off" ||
        options.passwordless ||
        options.emailChange
      ) {
        throw new BrowserUnsupportedFeatureError({
          feature: "email-auth",
          message:
            `Collection "${collection.name}" enables an email auth flow. ` +
            "Email-driven auth is not supported by the in-tab browser backend."
        })
      }
    }
  }
}

const unsupportedTelemetry = () =>
  new BrowserTelemetryUnavailableError({
    message:
      'Persisted telemetry is not enabled. Add .telemetry(browserSharedTelemetry()) to the builder.'
  })

const collectionsHaveFileFields = (collections: ReadonlyArray<AnyCollectionDef>): boolean => {
  for (const collection of collections) {
    for (const property of Object.values(collection.schema.properties)) {
      if (property["x-kind"] === "file") return true
    }
  }
  return false
}

/** The host exposes OPFS: a worker navigator with a `storage.getDirectory`. */
const hasOpfsCapability = (): boolean => {
  const navigatorValue: unknown = Reflect.get(globalThis, "navigator")
  if (typeof navigatorValue !== "object" || navigatorValue === null) return false
  const storage: unknown = Reflect.get(navigatorValue, "storage")
  if (typeof storage !== "object" || storage === null) return false
  return typeof Reflect.get(storage, "getDirectory") === "function"
}

/**
 * Build a Mira app for the in-tab browser backend.
 *
 * The app serves the same collection routes as the server, minus files, email
 * auth, and admin routes. Booting this function does not start a worker: the
 * caller creates the request worker and, for a database that needs one, the
 * database worker plus the `MessageChannel`, then passes the port here.
 *
 * @example
 * const app = await createBrowserApp({
 *   appId: "example",
 *   database: SqliteWasmDatabase({ mode: "memory" }),
 *   collections: [Posts],
 *   rules: [postRules],
 *   telemetry: { mode: "shared" }
 * })
 * const response = await app.fetch(new Request("https://app.local/api/collections/posts"))
 */
export const createBrowserApp = (config: CreateBrowserAppConfig): BrowserApp => {
  assertAppId(config.appId)
  assertBrowserHost(config.allowPublicOrigin === true)
  const auth = config.auth ?? "off"
  assertSupportedCollections(config.collections, auth)

  const telemetryMode = config.telemetry?.mode ?? "console"
  const rules = config.rules ?? []
  const collections = applyRulesToCollections(config.collections, rules)

  const maxUploadBytes = config.maxUploadBytes ?? DEFAULT_BROWSER_MAX_UPLOAD_BYTES
  if (
    !Number.isFinite(maxUploadBytes) ||
    maxUploadBytes <= 0 ||
    maxUploadBytes > MAX_BRIDGE_BODY_BYTES
  ) {
    throw new BrowserUnsupportedFeatureError({
      feature: "upload-ceiling",
      message:
        `maxUploadBytes must be greater than 0 and no larger than the ${MAX_BRIDGE_BODY_BYTES}-byte bridge cap ` +
        `(received ${maxUploadBytes}).`
    })
  }
  const maxStoreBytes = config.maxStoreBytes ?? DEFAULT_BROWSER_MAX_STORE_BYTES
  const hasFileFields = collectionsHaveFileFields(collections)
  const durable = config.database.browser.durable
  const binding = checkDatabaseBinding(config.database.browser, {
    ...(config.databaseKind === undefined ? {} : { kind: config.databaseKind }),
    ...(config.databaseName === undefined ? {} : { name: config.databaseName })
  })
  if (binding?.tag === "kind") {
    throw new BrowserDatabaseKindMismatchError({
      expected: binding.expected,
      received: binding.received,
      message:
        `The page descriptor is "${binding.received}" but the request worker built "${binding.expected}". ` +
        "Use the matching page helper."
    })
  }
  if (binding?.tag === "name") {
    throw new BrowserDatabaseNameMismatchError({
      expected: binding.expected,
      received: binding.received,
      message:
        `The preset opens "${binding.expected}" but the page describes "${binding.received}". ` +
        "Use the same databaseName in the preset, the page, and the SQLite worker."
    })
  }
  if (durable && config.lockHeld !== true) {
    throw new BrowserDatabaseLockRequiredError({
      message:
        "A durable browser database requires the page Web Lock. " +
        "Use browserSqliteWasm() or browserPglite() for the page descriptor."
    })
  }
  const storageAvailable = !durable || hasOpfsCapability()
  assertBrowserFileCollections({
    collections,
    auth,
    hasFileFields,
    maxUploadBytes,
    storageAvailable
  })

  // A durable preset keeps files in OPFS; an ephemeral preset matches the
  // memory database's lifetime. The tree opens nothing until the first file
  // operation.
  const tree = durable ? makeOpfsFileTree() : makeMemoryFileTree()
  const { storage } = makeBrowserStorage({
    appId: config.appId,
    tree,
    durable,
    maxStoreBytes
  })

  const builder = Mira.builder()
    .platform(BrowserPlatform)
    .database(config.database)
    .storage(storage)
    .collections(collections)
    .rules(rules)

  const app =
    telemetryMode === "shared"
      ? builder
          .telemetry(
            makeTelemetryLayer({
              storage: {
                mode: "shared",
                caps: { logs: MAX_LOG_ROWS, spans: MAX_SPAN_ROWS }
              },
              flushBatchSize: TELEMETRY_BATCH_SIZE
            }).pipe(Layer.catchCause(makeDegradedTelemetryLayerWithWarning))
          )
          .migrations(config.migrations ?? {})
          .build()
      : builder.migrations(config.migrations ?? {}).build()

  return makeBrowserApp(app, {
    appId: config.appId,
    maxUploadBytes,
    telemetry: telemetryMode
  })
}
