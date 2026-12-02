import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { Layer } from "effect"
import type { RuleBinding } from "@/app/define-rule.js"

import { applyRulesToCollections, Mira } from "@/app/index.js"
import type { MigrateOptions } from "@/migrator/types.js"
import { BrowserPlatform } from "@/platforms/browser.js"
import { BrowserStorage } from "@/storage/browser.js"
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

const APP_ID_PATTERN = /^[a-z0-9-]{1,32}$/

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
}

const assertAppId = (appId: string): void => {
  if (!APP_ID_PATTERN.test(appId)) {
    throw new BrowserBootError({
      message: `appId "${appId}" must match [a-z0-9-]{1,32}`
    })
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
    for (const [field, property] of Object.entries(collection.schema.properties)) {
      if (property["x-kind"] === "file") {
        throw new BrowserUnsupportedFeatureError({
          feature: "file-field",
          message: `Field "${collection.name}.${field}" is a file field. File uploads are not supported in the browser slice.`
        })
      }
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

  const builder = Mira.builder()
    .platform(BrowserPlatform)
    .database(SqliteWasmDatabase(config.database))
    .storage(BrowserStorage)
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
      files: false,
      emailAuth: false,
      adminRoutes: false,
      telemetryRoutes: false
    },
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
