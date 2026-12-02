import type { AnyCollectionDef } from "@gettersethya/mira-client"

import { applyRulesToCollections, Mira } from "@/app/index.js"
import type { RuleBinding } from "@/app/define-rule.js"
import type { MigrateOptions } from "@/migrator/types.js"
import type { SqliteWasmDatabaseConfig } from "@/databases/sqlite-wasm.js"
import { SqliteWasmDatabase } from "@/databases/sqlite-wasm.js"
import { emailOptionsOf } from "@/http/auth-email.js"
import { BrowserBootError } from "@/http/bridge.js"
import {
  assertBrowserHost,
  BrowserTelemetryUnavailableError,
  BrowserUnsupportedFeatureError
} from "@/browser/host.js"
import { BrowserPlatform } from "@/platforms/browser.js"
import { BrowserStorage } from "@/storage/browser.js"
import type { TelemetryListQuery, TelemetryLogPage, TelemetrySpanPage } from "@/telemetry/store.js"

const APP_ID_PATTERN = /^[a-z0-9-]{1,32}$/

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
  fetch(request: Request): Promise<Response>
  dispose(): Promise<void>
  readonly telemetry: {
    logs(query?: TelemetryListQuery): Promise<TelemetryLogPage>
    spans(query?: TelemetryListQuery): Promise<TelemetrySpanPage>
  }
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
    if (RESERVED_COLLECTION_NAMES.has(collection.name) || collection.name.startsWith("_telemetry_")) {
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
      "Persisted telemetry is not available in the browser slice yet (tracked in #88). " +
      "Use console telemetry until OPFS persistence lands."
  })

/**
 * Build a Mira app for the in-tab browser backend.
 *
 * The app serves the same collection routes as the server, minus files, email
 * auth, admin routes, and telemetry reads. Booting this function does not start
 * a worker: the caller creates the request worker and, for OPFS, the SQLite
 * worker plus the `MessageChannel`, then passes the port here.
 *
 * @example
 * const app = await createBrowserApp({
 *   appId: "example",
 *   database: { mode: "memory" },
 *   collections: [Posts],
 *   rules: [postRules]
 * })
 * const response = await app.fetch(new Request("https://app.local/api/collections/posts"))
 */
export const createBrowserApp = (config: CreateBrowserAppConfig): BrowserApp => {
  assertAppId(config.appId)
  assertBrowserHost(config.allowPublicOrigin === true)
  const auth = config.auth ?? "off"
  assertSupportedCollections(config.collections, auth)

  const rules = config.rules ?? []
  const collections = applyRulesToCollections(config.collections, rules)

  const app = Mira.builder()
    .platform(BrowserPlatform)
    .database(SqliteWasmDatabase(config.database))
    .storage(BrowserStorage)
    .collections(collections)
    .rules(rules)
    .migrations(config.migrations ?? {})
    .build()

  const webHandler = app.buildWebHandler({
    routerFeatures: {
      auth: auth === "bearer",
      files: false,
      emailAuth: false,
      adminRoutes: false,
      telemetryRoutes: false
    }
  })

  return {
    appId: config.appId,
    fetch: (request) => webHandler.handler(request),
    dispose: () => webHandler.dispose(),
    telemetry: {
      logs: () => Promise.reject(unsupportedTelemetry()),
      spans: () => Promise.reject(unsupportedTelemetry())
    }
  }
}
