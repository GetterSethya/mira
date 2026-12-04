import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { Effect, Layer } from "effect"
import type { RuleBinding } from "@/app/define-rule.js"

import { applyRulesToCollections, Mira } from "@/app/index.js"
import type { MigrateOptions } from "@/migrator/types.js"
import { BrowserPlatform } from "@/platforms/browser.js"
import {
  assertAppId,
  DEFAULT_BROWSER_MAX_STORE_BYTES,
  DEFAULT_BROWSER_MAX_UPLOAD_BYTES
} from "@/browser/config.js"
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
import type { SqliteWasmDatabaseConfig } from "@/databases/sqlite-wasm.js"
import { SqliteWasmDatabase } from "@/databases/sqlite-wasm.js"
import { emailOptionsOf } from "@/http/auth-email.js"
import { BrowserBootError } from "@/http/bridge.js"
import { MAX_BRIDGE_BODY_BYTES } from "@/http/bridge.js"
import {
  assertBrowserHost,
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
  /** Memory or OPFS SQLite. OPFS needs the transferred SQLite worker port. */
  readonly database: SqliteWasmDatabaseConfig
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
  /** Resolves after the first handler request, which forces the layer build. */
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
      'Persisted telemetry is not enabled. Pass telemetry: { mode: "shared" } to createBrowserApp().'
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
 * caller creates the request worker and, for OPFS, the SQLite worker plus the
 * `MessageChannel`, then passes the port here.
 *
 * @example
 * const app = await createBrowserApp({
 *   appId: "example",
 *   database: { mode: "memory" },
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
  const storageAvailable = config.database.mode === "memory" || hasOpfsCapability()
  assertBrowserFileCollections({
    collections,
    auth,
    hasFileFields,
    maxUploadBytes,
    storageAvailable
  })

  // The OPFS tree opens nothing until the first file operation; the memory
  // tree matches the memory database's lifetime.
  const tree = config.database.mode === "opfs" ? makeOpfsFileTree() : makeMemoryFileTree()
  const { storage, store } = makeBrowserStorage({ appId: config.appId, tree, maxStoreBytes })

  const builder = Mira.builder()
    .platform(BrowserPlatform)
    .database(SqliteWasmDatabase(config.database))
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

  const internalTelemetryToken = telemetryMode === "shared" ? crypto.randomUUID() : undefined
  const webHandler = app.buildWebHandler({
    disableLogger: true,
    routerFeatures: {
      auth: auth === "bearer",
      files: hasFileFields,
      emailAuth: false,
      adminRoutes: false,
      telemetryRoutes: false
    },
    ...(hasFileFields
      ? { routerLimits: { maxUploadBytes, safeFileTypes: true, rejectFileStrings: true } }
      : {}),
    ...(internalTelemetryToken === undefined ? {} : { internalTelemetryToken })
  })

  // The first request forces `toWebHandler` to build the layer and run the
  // migrations. The private ready route is mounted only when the token is set.
  const ready = webHandler
    .handler(new Request(`${TELEMETRY_ORIGIN}/__mira/ready`))
    .then((response) => {
      if (response.status !== 200) {
        throw new BrowserBootError({
          message: `The request worker failed to boot (${response.status}).`
        })
      }
      return undefined
    })
  ready.catch(() => undefined)

  const telemetryToken = internalTelemetryToken
  const readTelemetry = async (
    path: "logs" | "spans",
    query: BrowserTelemetryQuery
  ) => {
    if (telemetryToken === undefined) throw unsupportedTelemetry()
    const response = await webHandler.handler(
      new Request(telemetryUrl(path, query), {
        headers: { "x-mira-telemetry-token": telemetryToken }
      })
    )
    if (!response.ok) throw await telemetryFailure(response)
    return response.text()
  }

  return {
    appId: config.appId,
    ready,
    fetch: (request) => webHandler.handler(request),
    dispose: () => webHandler.dispose(),
    clearFiles: async () => ({ deleted: await Effect.runPromise(store.clear()) }),
    telemetry:
      telemetryMode === "shared" && telemetryToken !== undefined
        ? {
            logs: async (query) => toLogPage(await readTelemetry("logs", resolveTelemetryQuery(query, LOG_QUERY))),
            spans: async (query) => toSpanPage(await readTelemetry("spans", resolveTelemetryQuery(query, SPAN_QUERY))),
            maintain: async (options) => {
              const days = options?.olderThanDays ?? DEFAULT_RETENTION_DAYS
              const response = await webHandler.handler(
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
