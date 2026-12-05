/**
 * In-tab browser backend entry: `@gettersethya/mira/browser`.
 *
 * This entry is browser-only. It must not import `databases/index.js`, the Node
 * platform, or any Node SQL driver: a bundler that tree-shakes the server entry
 * would still fail on `node:` imports.
 *
 * Worker side:
 * ```ts
 * import { createBrowserApp, startRequestWorker } from "@gettersethya/mira/browser"
 * import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"
 *
 * startRequestWorker(self, {
 *   createApp: ({ appId, databaseName, databaseKind, locked, port }) => createBrowserApp({
 *     appId,
 *     databaseName,
 *     databaseKind,
 *     lockHeld: locked === true,
 *     database: port === undefined
 *       ? SqliteWasmDatabase({ mode: "memory" })
 *       : SqliteWasmDatabase({ mode: "opfs", worker: port, databaseName }),
 *     collections: [Posts],
 *     rules: [postRules]
 *   })
 * })
 * ```
 *
 * Page side:
 * ```ts
 * import { browserSqliteWasm, createBrowserClient } from "@gettersethya/mira/browser/client"
 *
 * const client = await createBrowserClient({
 *   appId: "example",
 *   databaseName: "example",
 *   database: browserSqliteWasm({ workerUrl: new URL("./sqlite-worker.js", import.meta.url) }),
 *   requestWorkerUrl: new URL("./request-worker.js", import.meta.url)
 * })
 * ```
 */

export type {
  BrowserApp,
  BrowserTelemetry,
  BrowserTelemetryOptions,
  CreateBrowserAppConfig
} from "./app.js"
export type { BrowserTelemetryQuery } from "./telemetry.js"
export { createBrowserApp } from "./app.js"
export {
  assertBrowserHost,
  BrowserDatabaseKindMismatchError,
  BrowserDatabaseLockRequiredError,
  BrowserDatabaseNameMismatchError,
  BrowserTelemetryQuotaError,
  BrowserTelemetryRequestError,
  BrowserTelemetryUnavailableError,
  BrowserUnsupportedFeatureError
} from "./host.js"
export type { RuleBinding } from "@/app/define-rule.js"
export { defineRule } from "@/app/define-rule.js"
export type {
  BrowserDatabaseKind,
  BrowserDatabaseOptions,
  BrowserDatabasePlan,
  BrowserMiraDatabase,
  PgliteBrowserConfig
} from "./database-plan.js"
export { planBrowserDatabase, pgliteDataDir } from "./database-plan.js"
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
export type { BrowserStorageOptions } from "./storage.js"
export { BrowserStorage, makeBrowserStorage } from "./storage.js"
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
