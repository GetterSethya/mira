/**
 * In-tab browser backend entry: `@gettersethya/mira/browser`.
 *
 * This entry is browser-only. It must not import `databases/index.js`, the Node
 * platform, or any Node SQL driver: a bundler that tree-shakes the server entry
 * would still fail on `node:` imports.
 *
 * Worker side: compose with the public builder, then adapt the built app.
 * ```ts
 * import { browserStorage, BrowserPlatform, makeBrowserApp, Mira, startRequestWorker } from "@gettersethya/mira/browser"
 * import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"
 *
 * startRequestWorker(self, {
 *   build: (init) => {
 *     const database = SqliteWasmDatabase.fromWorker(init)
 *     return makeBrowserApp(
 *       Mira.builder()
 *         .platform(BrowserPlatform)
 *         .database(database)
 *         .storage(browserStorage.fromWorker(init))
 *         .collections([Posts])
 *         .rules([postRules])
 *         .build(),
 *       init
 *     )
 *   }
 * })
 * ```
 *
 * Page side: the bridge is the transport; `createMiraClient` is still the client.
 * `createBrowserClient` returns an `Effect`, so the page runs it once at the
 * bootstrap boundary with `Effect.runPromise`. The same applies to `bridge.ready`
 * and the bridge methods.
 * ```ts
 * import { Effect } from "effect"
 * import { createMiraClient } from "@gettersethya/mira-client"
 * import { browserSqliteWasm, createBrowserClient } from "@gettersethya/mira/browser/client"
 *
 * const bridge = await Effect.runPromise(
 *   createBrowserClient({
 *     appId: "example",
 *     databaseName: "example",
 *     database: browserSqliteWasm({ workerUrl: new URL("./sqlite-worker.js", import.meta.url) }),
 *     requestWorkerUrl: new URL("./request-worker.js", import.meta.url)
 *   })
 * )
 * await Effect.runPromise(bridge.ready)
 * const mira = createMiraClient(location.origin, { type: "server", transport: bridge.httpClient })
 *   .withCollections({ posts: Posts })
 * mira.auth.setToken(token)
 * const { items } = await mira.posts.getList({ limit: 20 }).raw()
 * ```
 */

export type {
  BrowserApp,
  BrowserTelemetry,
  BrowserTelemetryOptions
} from "./app.js"
export type { BrowserTelemetryQuery } from "./telemetry.js"
export { Mira } from "@/app/builder.js"
export type { BrowserAppDescriptor } from "@/app/types.js"
export { browserSharedTelemetry, makeBrowserApp } from "./app.js"
export {
  assertBrowserHost,
  BrowserDatabaseKindMismatchError,
  BrowserDatabaseLockRequiredError,
  BrowserDatabaseNameMismatchError,
  BrowserStorageQuotaError,
  BrowserTelemetryQuotaError,
  BrowserTelemetryRequestError,
  BrowserTelemetryUnavailableError,
  BrowserUnsupportedFeatureError,
  isBrowserStorageQuotaError
} from "./host.js"
export type { RuleBinding } from "@/app/define-rule.js"
export { defineRule } from "@/app/define-rule.js"
export type {
  BrowserDatabaseKind,
  BrowserDatabaseOptions,
  BrowserDatabasePlan,
  BrowserMiraDatabase,
  BrowserTimeouts,
  BrowserTimeoutsOverrides,
  BrowserWorkerInit,
  PgliteBrowserConfig
} from "./database-plan.js"
export {
  browserBootBudget,
  DEFAULT_BROWSER_TIMEOUTS,
  planBrowserDatabase,
  pgliteDataDir,
  resolveBrowserBudget
} from "./database-plan.js"
export type {
  BrowserEvictionAdapter,
  BrowserEvictionResetOptions,
  EvictionPresence
} from "@/storage/eviction-adapter-types.js"
export {
  DEFAULT_BROWSER_FILE_OVERHEAD_BYTES,
  DEFAULT_BROWSER_MAX_FILE_BYTES,
  DEFAULT_BROWSER_MAX_STORE_BYTES,
  DEFAULT_BROWSER_MAX_UPLOAD_BYTES
} from "./config.js"
export type { BrowserStorageOptions, BrowserStoragePresetOptions } from "./storage.js"
export { BrowserStorage, browserStorage, makeBrowserStorage } from "./storage.js"
export type { RequestWorkerOptions, WorkerScope } from "./worker.js"
export { startRequestWorker } from "./worker.js"
export {
  BrowserMailUnsupportedError,
  BrowserPlatform,
  BrowserPlatformLayer,
  BrowserServeUnsupportedError
} from "@/platforms/browser.js"
export { TelemetryQuotaExceededError } from "@/telemetry/quota.js"

export {
  BrowserBootError,
  BrowserDisposedError,
  BrowserLockUnavailableError,
  BrowserOriginError,
  BrowserRequestAbortedError,
  BrowserRequestTimeoutError,
  BridgeBodyTooLargeError,
  BridgeMessageError,
  BridgeWorkerError,
  MAX_BRIDGE_BODY_BYTES
} from "@/http/bridge.js"
export type {
  BridgeError,
  BridgeInbound,
  BridgeOutbound,
  BridgeRequest,
  BridgeResponse
} from "@/http/bridge.js"
