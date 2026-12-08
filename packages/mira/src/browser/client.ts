import type { BrowserTelemetry } from "./app.js"
import {
  DEFAULT_RETENTION_DAYS,
  LOG_QUERY,
  SPAN_QUERY,
  resolveTelemetryQuery
} from "./telemetry.js"

import { buildFileUrl } from "@gettersethya/mira-client"

import {
  BrowserBootError,
  BrowserDisposedError,
  BrowserLockUnavailableError,
  BrowserOriginError,
  BrowserRequestAbortedError,
  BrowserRequestTimeoutError,
  BridgeMessageError,
  BridgeWorkerError,
  decodeOutbound,
  decodeResponse,
  encodeRequest
} from "@/http/bridge.js"
import type { BridgeOutbound, BridgeResponse } from "@/http/bridge.js"
import { Effect, Option } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { HttpClientError, InvalidUrlError, TransportError } from "effect/http/HttpClientError"
import { fromWeb } from "effect/http/HttpClientResponse"

export {
  DEFAULT_BROWSER_FILE_OVERHEAD_BYTES,
  DEFAULT_BROWSER_MAX_FILE_BYTES,
  DEFAULT_BROWSER_MAX_STORE_BYTES,
  DEFAULT_BROWSER_MAX_UPLOAD_BYTES
} from "./config.js"

import { assertBrowserHost, BrowserDatabaseKindMismatchError, BrowserStorageQuotaError } from "./host.js"
import { mapWorkerError } from "./worker-error.js"
import { coerceWorkerEvent } from "./worker-events.js"
import { decodeWorkerId } from "./worker-protocol.js"
import { assertAppId } from "./config.js"
import {
  BrowserDatabaseVersionMismatchError,
  BrowserEvictionCheckError,
  BrowserEvictionDetectedError
} from "./eviction-adapter.js"
import type {
  EvictionDecision,
  EvictionMarker,
  MarkerWrite,
  StorageLike
} from "@/storage/eviction-adapter-types.js"
import {
  decideBrowserBoot,
  decideVersion,
  foreignDatabaseAppId,
  type BrowserBootRefusal
} from "@/storage/eviction-policy.js"
import {
  planBrowserDatabase,
  resolveBrowserBudget,
  type BrowserDatabaseOptions,
  type BrowserTimeouts
} from "./database-plan.js"
import { assertDatabaseName } from "@/storage/paths.js"

export {
  BrowserDatabaseVersionMismatchError,
  BrowserEvictionCheckError,
  BrowserEvictionDetectedError,
  BrowserStorageResetError,
  isBrowserDatabaseVersionMismatchError,
  isBrowserEvictionCheckError,
  isBrowserEvictionDetectedError
} from "./eviction-adapter.js"
export { BrowserStorageQuotaError, isBrowserStorageQuotaError } from "./host.js"
export { browserPglite, browserSqliteWasm } from "./database.js"
export type {
  BrowserDatabaseOptions,
  BrowserMiraDatabase,
  BrowserTimeouts,
  BrowserTimeoutsOverrides
} from "./database-plan.js"
export {
  browserBootBudget,
  DEFAULT_BROWSER_TIMEOUTS,
  resolveBrowserBudget
} from "./database-plan.js"

export interface BrowserClientConfig {
  readonly appId: string
  /**
   * Logical database label. Defaults to `appId`. The caller must give the
   * database preset the same name; the marker binds to this value.
   */
  readonly databaseName?: string
  /**
   * Page-side database descriptor: an optional dedicated worker, a Web Lock,
   * and an eviction adapter. Omit for a memory-only app.
   */
  readonly database?: BrowserDatabaseOptions
  /**
   * `"on"` (default) runs the marker and eviction check when the descriptor
   * supplies an adapter. `"off"` is a test-harness escape hatch and is not for
   * production.
   */
  readonly evictionDetection?: "on" | "off"
  /** URL of the request worker entry emitted by the app bundler. */
  readonly requestWorkerUrl: string | URL
  /** Per-request timeout. Defaults to 30 seconds. */
  readonly requestTimeoutMs?: number
  /** Boot timeout. Defaults to 60 seconds when the descriptor names a PGlite kind, otherwise 20 seconds. */
  readonly readyTimeoutMs?: number
  /** Dispose ack timeout. Defaults to 15 seconds for a PGlite kind, otherwise 5 seconds. */
  readonly disposeTimeoutMs?: number
  /** Allow a non-loopback hostname. Accident guard only, not a boundary. */
  readonly allowPublicOrigin?: boolean
  /** Request-body ceiling for multipart uploads; the worker uses the same value. */
  readonly maxUploadBytes?: number
  /** Per-app file budget; the worker uses the same value. */
  readonly maxStoreBytes?: number
}

/** Options for `BrowserClient.fetchFile`. */
export interface BrowserFileFetchOptions {
  readonly token?: string
  readonly thumb?: string
}

/** Result of `BrowserClient.clearFiles`. */
export interface ClearFilesResult {
  readonly deleted: number
}

/** Page-side handle for the in-tab backend. */
export interface BrowserClient {
  /**
   * Resolves after the worker has migrated, is serving, and, on a first boot
   * or adoption, the eviction marker write has been attempted.
   */
  readonly ready: Promise<void>
  /** Logical database label. Defaults to the app id. */
  readonly databaseName: string
  /** The effective boot and dispose timeouts, after the plan and any override. */
  readonly timeouts: BrowserTimeouts
  /** The runtime PostgreSQL version reported by the worker, when it has one. */
  readonly databaseVersion: string | undefined
  /**
   * The marker write warning, or a marker read warning when the database is
   * present. `undefined` when detection is healthy or disabled.
   */
  readonly storageWarning: string | undefined
  fetch(request: Request): Promise<Response>
  /**
   * Effect `HttpClient` over the same bridge. Pass it to
   * `createMiraClient(baseUrl, { type: "server", transport })` to get typed
   * collection accessors; the base URL must be absolute.
   */
  readonly httpClient: HttpClient.HttpClient
  /**
   * Resolve a record-addressed file route against the page origin and fetch it
   * through the bridge. Stateless: it neither mints nor caches tokens.
   */
  fetchFile(
    collection: string,
    id: string,
    filename: string,
    opts?: BrowserFileFetchOptions
  ): Promise<Response>
  /**
   * Delete every file under the app namespace on the worker's serial queue.
   * Destructive: surviving records that reference a file then return 404.
   */
  clearFiles(): Promise<ClearFilesResult>
  dispose(): Promise<void>
  readonly telemetry: BrowserTelemetry
}

interface PendingRequest {
  readonly resolve: (message: BridgeOutbound) => void
  readonly reject: (error: unknown) => void
  readonly cleanup: () => void
}

const bootMessage = (
  reason: BrowserBootRefusal,
  markerMessage: string | undefined,
  adapterKind: string,
  foreignDatabaseAppId?: string
) => {
  if (reason === "foreign-store") {
    return adapterKind.startsWith("pglite-")
      ? "A SQLite OPFS store is present on this origin, but the page descriptor is PGlite. " +
          "Use the matching preset or clear site data; Reset is not offered."
      : "A PGlite IndexedDB store is present on this origin, but the page descriptor is SQLite. " +
          "Use the matching preset or clear site data; Reset is not offered."
  }
  if (reason === "kind") {
    return (
      "The origin is initialized for a different store family. " +
      "Use the matching preset or clear site data; Reset is not offered."
    )
  }
  if (reason === "database") {
    if (foreignDatabaseAppId !== undefined) {
      return foreignDatabaseAppId === "unknown"
        ? "Another app may already name this database on this origin, or its marker could not be read. " +
            "Use your own database name or clear site data; Reset is not offered."
        : `Another app ("${foreignDatabaseAppId}") already names this database on this origin. ` +
            "Use your own database name or clear site data; Reset is not offered."
    }
    return (
      "The origin is initialized for a different database; one logical database per app is supported. " +
      "Reload or clear site data."
    )
  }
  const detail = markerMessage === undefined ? "" : `: ${markerMessage}`
  return `The eviction marker could not be read or is not trustworthy${detail}. Reload or clear site data.`
}

const DEFAULT_TIMEOUT_MS = 30_000

/** The eviction probe reads local storage and store presence; it does not load PGlite. */
const PROBE_TIMEOUT_MS = 20_000

const decodeMessage = (data: unknown) => Effect.runPromise(decodeOutbound(data))

const acquireDatabaseLock = async (name: string, unavailableMessage?: string) => {
  const locks: LockManager | undefined = navigator.locks
  if (locks === undefined) {
    throw new BrowserLockUnavailableError({
      message: "Web Locks are unavailable; the in-tab backend needs a Chromium-based browser."
    })
  }

  let release: (() => void) | undefined
  let released = false
  const acquired = new Promise<void>((resolve, reject) => {
    locks
      .request(name, { ifAvailable: true }, async (lock) => {
        if (lock === null) {
          reject(
            new BrowserLockUnavailableError({
              message:
                unavailableMessage ??
                `The browser database "${name}" is already open in another tab. ` +
                  "Close the other tab, then retry."
            })
          )
          return
        }
        resolve()
        await new Promise<void>((finish) => {
          release = () => {
            if (released) return
            released = true
            finish()
          }
        })
      })
      .catch(reject)
  })

  await acquired
  return () => {
    release?.()
  }
}

/**
 * Create the page-side bridge to a request worker.
 *
 * The page owns both workers, the `MessageChannel`, and the OPFS Web Lock. The
 * request worker rebuilds a `Request` from each message; a `Request` itself is
 * not structured-cloneable. `fetch` waits for the worker's `ready` message.
 */
export const createBrowserClient = async (config: BrowserClientConfig): Promise<BrowserClient> => {
  assertBrowserHost(config.allowPublicOrigin === true)
  assertAppId(config.appId)
  const databaseName = config.databaseName ?? config.appId
  assertDatabaseName(databaseName)
  const detection = config.evictionDetection ?? "on"
  const plan =
    config.database === undefined
      ? undefined
      : planBrowserDatabase({ ...config.database, databaseName })
  const { readyTimeoutMs, disposeTimeoutMs } = resolveBrowserBudget(plan, {
    ...(config.readyTimeoutMs === undefined ? {} : { readyTimeoutMs: config.readyTimeoutMs }),
    ...(config.disposeTimeoutMs === undefined ? {} : { disposeTimeoutMs: config.disposeTimeoutMs })
  })
  const adapter = plan?.eviction

  const lock = plan === undefined ? undefined : () => acquireDatabaseLock(plan.lockName)
  const releaseLock = lock === undefined ? () => undefined : await lock()
  // One app id, one tab: the app lock serializes marker reads and writes even
  // when two tabs name different databases under the same app id.
  const appLockName = `mira-browser-app-${config.appId}`
  const appLockMessage = `The app "${config.appId}" is already open in another tab. Close the other tab, then retry.`
  let releaseAppLock: () => void = () => undefined
  if (plan !== undefined) {
    try {
      releaseAppLock = await acquireDatabaseLock(appLockName, appLockMessage)
    } catch (error) {
      releaseLock()
      throw error
    }
  }
  // Reset re-acquires both locks: releasing the app lock at boot failure must
  // not reopen the same-app marker race while a Reset is pending.
  const acquireResetLocks = async () => {
    if (plan === undefined) {
      throw new BrowserLockUnavailableError({
        message: "Web Locks are unavailable; the in-tab backend needs a Chromium-based browser."
      })
    }
    const releaseDbLock = await acquireDatabaseLock(plan.lockName)
    try {
      const releaseResetAppLock = await acquireDatabaseLock(appLockName, appLockMessage)
      return () => {
        releaseResetAppLock()
        releaseDbLock()
      }
    } catch (error) {
      releaseDbLock()
      throw error
    }
  }

  let databaseWorker: Worker | undefined
  let requestWorker: Worker
  let databaseChannel: MessageChannel | undefined
  try {
    databaseWorker =
      plan?.workerUrl === undefined ? undefined : new Worker(plan.workerUrl, { type: "module" })
    requestWorker = new Worker(config.requestWorkerUrl, { type: "module" })
    if (databaseWorker !== undefined) databaseChannel = new MessageChannel()
  } catch (error) {
    releaseAppLock()
    releaseLock()
    throw error
  }

  if (plan !== undefined) {
    // `StorageManager.persist()` is available on the page, not in the worker.
    // A denial is not fatal; it only makes eviction more likely.
    const storage = typeof navigator === "undefined" ? undefined : navigator.storage
    if (storage !== undefined && typeof storage.persist === "function") {
      void storage.persist().catch(() => undefined)
    }
  }

  let storageWarning: string | undefined
  let databaseVersion: string | undefined
  let decision: EvictionDecision = "existing"
  // oxlint-disable-next-line typescript/no-redundant-type-constituents -- oxlint's type program does not resolve the `@/*` alias for the excluded `src/browser` file; `tsc` resolves `EvictionMarker`
  let evictionMarker: EvictionMarker | null = null
  let storages: ReadonlyArray<StorageLike> = []
  let storageFilesPresent = false

  const updateFilesWritten = async (written: boolean) => {
    if (adapter === undefined || detection !== "on") return
    const read = adapter.readMarker(storages, config.appId)
    if (!read.ok || read.value === null) return
    if (read.value.filesWritten === written) return
    const next: EvictionMarker = {
      ...read.value,
      filesWritten: written,
      filesChangedAt: Date.now()
    }
    const result = adapter.writeMarker(storages, config.appId, next)
    if (!result.wrote && result.warning !== undefined && storageWarning === undefined) {
      storageWarning = result.warning
    }
    evictionMarker = next
  }

  /**
   * Reconcile the marker's `filesWritten` flag with the current file namespace.
   * Called after a successful mutation and after `clearFiles`. Best effort: the
   * mutation already succeeded, so a probe failure only loses the warning aid.
   */
  const refreshFilesPresence = async () => {
    if (adapter === undefined || detection !== "on") return
    try {
      const filesPresent =
        adapter.probeFiles === undefined
          ? (await adapter.probe(config.appId, databaseName)).filesPresent
          : await adapter.probeFiles(config.appId, databaseName)
      await updateFilesWritten(filesPresent)
    } catch {
      // Keep the successful response; the marker refresh is a warning aid.
    }
  }

  const pending = new Map<number, PendingRequest>()
  let nextId = 0
  let disposed = false
  let readySettled = false
  let kindSettled = false
  let readyResolve: ((version: string | undefined) => void) | undefined
  let readyReject: ((error: unknown) => void) | undefined
  let kindResolve: ((descriptor: { readonly kind: string; readonly hasFiles: boolean }) => void) | undefined
  let kindReject: ((error: unknown) => void) | undefined
  let closedResolve: (() => void) | undefined

  const workerReady = new Promise<string | undefined>((resolve, reject) => {
    readyResolve = resolve
    readyReject = reject
  })
  // Avoid an unhandled rejection when the caller only awaits `fetch`.
  workerReady.catch(() => undefined)

  const workerDescriptor = new Promise<{ readonly kind: string; readonly hasFiles: boolean }>((resolve, reject) => {
    kindResolve = resolve
    kindReject = reject
  })
  workerDescriptor.catch(() => undefined)

  const stopWorkers = () => {
    requestWorker.terminate()
    databaseWorker?.terminate()
    releaseAppLock()
    releaseLock()
  }

  const failBoot = (error: unknown) => {
    if (disposed) return
    disposed = true
    clearTimeout(readyTimer)
    if (!kindSettled) {
      kindSettled = true
      kindReject?.(error)
    }
    if (!readySettled) {
      readySettled = true
      readyReject?.(error)
    }
    for (const entry of pending.values()) {
      entry.cleanup()
      entry.reject(error)
    }
    pending.clear()
    stopWorkers()
  }

  const readyTimer = setTimeout(() => {
    failBoot(
      new BrowserBootError({
        message: `The request worker did not become ready within ${readyTimeoutMs} ms.`
      })
    )
  }, readyTimeoutMs)

  const handleMessage = (data: unknown) => {
    const event = coerceWorkerEvent(data)
    if (event.type === "not-control") {
      decodeMessage(data)
        .then((message) => {
          const entry = pending.get(message.id)
          if (entry === undefined) return
          pending.delete(message.id)
          entry.cleanup()
          if (message.type === "error") {
            entry.reject(new BridgeWorkerError(message.error))
          } else {
            entry.resolve(message)
          }
        })
        .catch((error: unknown) => {
          const id = decodeWorkerId(data)
          if (Option.isNone(id)) return
          const entry = pending.get(id.value.id)
          if (entry === undefined) return
          pending.delete(id.value.id)
          entry.cleanup()
          entry.reject(error)
        })
      return
    }
    if (event.type === "database-kind") {
      if (!kindSettled) {
        kindSettled = true
        kindResolve?.({ kind: event.kind, hasFiles: event.hasFiles })
      }
      return
    }
    if (event.type === "invalid-kind") {
      if (!kindSettled) {
        failBoot(
          new BrowserBootError({ message: "The request worker sent an invalid database kind." })
        )
      }
      return
    }
    if (event.type === "ready") {
      clearTimeout(readyTimer)
      if (!readySettled) {
        readySettled = true
        readyResolve?.(event.databaseVersion)
      }
      return
    }
    if (event.type === "closed") {
      closedResolve?.()
      return
    }
    if (event.type === "request-error") {
      const entry = pending.get(event.id)
      if (entry !== undefined) {
        pending.delete(event.id)
        entry.cleanup()
        const mapped = mapWorkerError(event.tag, event.message, event.status ?? 500)
        if (mapped !== undefined) {
          entry.reject(mapped)
        } else {
          entry.reject(new BridgeWorkerError({ tag: event.tag ?? "Error", message: event.message }))
        }
      }
      return
    }
    clearTimeout(readyTimer)
    const mapped = mapWorkerError(event.tag, event.message)
    if (mapped !== undefined) {
      failBoot(mapped)
    } else {
      failBoot(new BrowserBootError({ message: event.message }))
    }
  }

  requestWorker.onmessage = (event: MessageEvent) => handleMessage(event.data)
  requestWorker.onerror = (event) => {
    failBoot(new BridgeWorkerError({ tag: "WorkerError", message: event.message }))
  }
  requestWorker.onmessageerror = () => {
    failBoot(new BridgeWorkerError({ tag: "MessageError", message: "The request worker sent an unreadable message." }))
  }
  databaseWorker?.addEventListener("error", (event) => {
    failBoot(new BridgeWorkerError({ tag: "WorkerError", message: event.message }))
  })

  const workerLimits = {
    ...(config.maxUploadBytes === undefined ? {} : { maxUploadBytes: config.maxUploadBytes }),
    ...(config.maxStoreBytes === undefined ? {} : { maxStoreBytes: config.maxStoreBytes })
  }

  try {
    if (databaseChannel !== undefined) {
      requestWorker.postMessage(
        {
          type: "init",
          appId: config.appId,
          databaseName,
          locked: plan !== undefined,
          ...(plan === undefined ? {} : { databaseKind: plan.kind }),
          ...workerLimits,
          port: databaseChannel.port1
        },
        [databaseChannel.port1]
      )
    } else {
      requestWorker.postMessage({
        type: "init",
        appId: config.appId,
        databaseName,
        locked: plan !== undefined,
        ...(plan === undefined ? {} : { databaseKind: plan.kind }),
        ...workerLimits
      })
    }
  } catch (error) {
    stopWorkers()
    throw error
  }

  const workerDescriptorValue = await workerDescriptor
  const workerDatabaseKind = workerDescriptorValue.kind
  if (plan !== undefined && workerDatabaseKind !== plan.kind) {
    stopWorkers()
    throw new BrowserDatabaseKindMismatchError({
      expected: plan.kind,
      received: workerDatabaseKind,
      message:
        `The page descriptor is "${plan.kind}" but the request worker built "${workerDatabaseKind}".`
    })
  }

  if (plan !== undefined && adapter !== undefined && detection === "on") {
    try {
      storages = [localStorage, sessionStorage]
    } catch (error) {
      stopWorkers()
      throw new BrowserEvictionCheckError({
        appId: config.appId,
        databaseName,
        message: `The eviction marker storage is unavailable: ${String(error)}`
      })
    }

    const marker = adapter.readMarker(storages, config.appId)
    let presence
    let probeTimer: ReturnType<typeof setTimeout> | undefined
    const probeTimeout = new Promise<never>((_resolve, reject) => {
      probeTimer = setTimeout(() => {
        reject(
          new BrowserEvictionCheckError({
            appId: config.appId,
            databaseName,
            message: `The storage probe did not settle within ${PROBE_TIMEOUT_MS} ms. Reload to retry.`
          })
        )
      }, PROBE_TIMEOUT_MS)
    })
    try {
      presence = await Promise.race([
        adapter.probe(config.appId, databaseName),
        probeTimeout
      ])
    } catch (error) {
      stopWorkers()
      throw error
    } finally {
      if (probeTimer !== undefined) clearTimeout(probeTimer)
    }
    storageFilesPresent = presence.filesPresent
    const foreignDatabaseApp = foreignDatabaseAppId(
      storages,
      config.appId,
      databaseName,
      adapter.kind
    )

    const boot = decideBrowserBoot({
      marker,
      presence,
      databaseName,
      adapterKind: adapter.kind,
      versionRequired: plan?.kind.startsWith("pglite-") === true,
      warnOnMissingFiles:
        workerDescriptorValue.hasFiles &&
        marker.ok &&
        marker.value !== null &&
        marker.value.filesWritten === true,
      ...(foreignDatabaseApp === undefined ? {} : { foreignDatabaseAppId: foreignDatabaseApp })
    })

    if (boot.kind === "check-error") {
      stopWorkers()
      throw new BrowserEvictionCheckError({
        appId: config.appId,
        databaseName,
        message: bootMessage(
          boot.reason,
          marker.ok ? undefined : marker.message,
          adapter.kind,
          foreignDatabaseApp
        )
      })
    }

    if (boot.kind === "evicted") {
      stopWorkers()
      const resetLock = acquireResetLocks
      const markerInstanceId = boot.marker?.instanceId
      throw new BrowserEvictionDetectedError({
        appId: config.appId,
        databaseName,
        message:
          `No database was found for app "${config.appId}" (database "${databaseName}"). ` +
          `Reset deletes the database store, files under files/${config.appId}, and the marker.`,
        reset: () =>
          adapter.reset({
            appId: config.appId,
            databaseName,
            storages,
            lock: resetLock,
            authorization: {
              kind: "evicted",
              ...(markerInstanceId === undefined ? {} : { instanceId: markerInstanceId })
            }
          })
      })
    }

    decision = boot.decision
    evictionMarker = boot.marker
    if (boot.warning !== undefined && storageWarning === undefined) {
      storageWarning = boot.warning
    }
  }

  const ready = (async () => {
    const runtimeVersion = await workerReady
    databaseVersion = runtimeVersion
    if (disposed) return
    if (plan === undefined || adapter === undefined || detection !== "on") return

    const versionRequired = plan.kind.startsWith("pglite-") === true
    const versionDecision = decideVersion(evictionMarker, runtimeVersion, versionRequired)
    if (versionDecision === "unknown") {
      const error = new BrowserEvictionCheckError({
        appId: config.appId,
        databaseName,
        message:
          "The PGlite store could not report its server version, so the version check cannot run. " +
          "Reload to retry."
      })
      failBoot(error)
      throw error
    }
    if (versionDecision === "mismatch") {
      const storedVersion = evictionMarker?.serverVersion ?? ""
      const instanceId = evictionMarker?.instanceId
      const runtime = runtimeVersion ?? "unknown"
      const resetLock = acquireResetLocks
      const error = new BrowserDatabaseVersionMismatchError({
        appId: config.appId,
        databaseName,
        storedVersion,
        runtimeVersion: runtime,
        message:
          `The PGlite store was written by PostgreSQL ${storedVersion} but this build runs ${runtime}. ` +
          "Reset deletes the store, files, and marker, then starts an empty database.",
        reset: () =>
          adapter.reset({
            appId: config.appId,
            databaseName,
            storages,
            lock: resetLock,
            authorization: {
              kind: "version-mismatch",
              serverVersion: storedVersion,
              ...(instanceId === undefined ? {} : { instanceId })
            }
          })
      })
      failBoot(error)
      throw error
    }

    if (!adapter.shouldWrite(decision, evictionMarker)) return
    const marker: EvictionMarker = {
      version: 1,
      databaseName,
      kind: adapter.kind,
      instanceId: evictionMarker?.instanceId ?? crypto.randomUUID(),
      filesWritten: evictionMarker?.filesWritten ?? storageFilesPresent,
      filesChangedAt: evictionMarker?.filesChangedAt ?? Date.now(),
      ...(runtimeVersion === undefined ? {} : { serverVersion: runtimeVersion })
    }
    const result: MarkerWrite = adapter.writeMarker(storages, config.appId, marker)
    if (
      !result.wrote &&
      result.warning !== undefined &&
      storageWarning === undefined
    ) {
      storageWarning = result.warning
    }
  })()
  ready.catch(() => undefined)

  try {
    requestWorker.postMessage({ type: "proceed" })
    if (databaseWorker !== undefined && databaseChannel !== undefined) {
      const initDatabase = plan?.init ?? {}
      databaseWorker.postMessage(
        { ...initDatabase, type: "init", databaseName, port: databaseChannel.port2 },
        [databaseChannel.port2]
      )
    }
  } catch (error) {
    stopWorkers()
    throw error
  }

  const timeoutMs = config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS

  const fetchThroughBridge = async (request: Request) => {
    if (disposed) throw new BrowserDisposedError({ message: "The browser client has been disposed." })
    await ready
    if (disposed) throw new BrowserDisposedError({ message: "The browser client has been disposed." })

    const id = nextId
    nextId += 1
    const message = await encodeRequest(id, request)
    if (disposed) throw new BrowserDisposedError({ message: "The browser client was disposed." })

    const outcome = new Promise<BridgeResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        requestWorker.postMessage({ type: "cancel", id })
        reject(
          new BrowserRequestTimeoutError({
            message: `Request ${request.method} ${request.url} exceeded ${timeoutMs} ms.`
          })
        )
      }, timeoutMs)
      const onAbort = () => {
        const entry = pending.get(id)
        if (entry === undefined) return
        pending.delete(id)
        entry.cleanup()
        requestWorker.postMessage({ type: "cancel", id })
        entry.reject(
          new BrowserRequestAbortedError({
            message: `Request ${request.method} ${request.url} was aborted.`
          })
        )
      }
      request.signal.addEventListener("abort", onAbort, { once: true })
      pending.set(id, {
        resolve: (message) => {
          if (message.type !== "response") {
            reject(new BridgeMessageError({ message: `Expected an HTTP response, got ${message.type}.` }))
            return
          }
          resolve(message)
        },
        reject,
        cleanup: () => {
          clearTimeout(timer)
          request.signal.removeEventListener("abort", onAbort)
        }
      })
      if (request.signal.aborted) onAbort()
    })

    requestWorker.postMessage({ ...message, type: "request" }, [])
    const response = await outcome
    if (response.filesPresent !== undefined) {
      await updateFilesWritten(response.filesPresent)
    }
    if (response.status === 507) {
      throw new BrowserStorageQuotaError({
        message: "The browser storage quota was exceeded."
      })
    }
    return decodeResponse(response)
  }

  const sendTelemetry = async <A>(
    message: Readonly<Record<string, unknown>>,
    expected: "telemetry-logs" | "telemetry-spans" | "telemetry-maintain-result",
    select: (reply: BridgeOutbound) => A | undefined
  ) => {
    if (disposed) throw new BrowserDisposedError({ message: "The browser client has been disposed." })
    await ready
    if (disposed) throw new BrowserDisposedError({ message: "The browser client has been disposed." })

    const id = nextId
    nextId += 1

    const outcome = new Promise<A>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(
          new BrowserRequestTimeoutError({
            message: `Telemetry request ${expected} exceeded ${timeoutMs} ms.`
          })
        )
      }, timeoutMs)
      pending.set(id, {
        resolve: (reply) => {
          if (reply.type !== expected) {
            reject(
              new BridgeMessageError({
                message: `Expected ${expected}, got ${reply.type}.`
              })
            )
            return
          }
          const value = select(reply)
          if (value === undefined) {
            reject(new BridgeMessageError({ message: `Unreadable ${expected} payload.` }))
            return
          }
          resolve(value)
        },
        reject,
        cleanup: () => clearTimeout(timer)
      })
    })

    requestWorker.postMessage({ ...message, id })
    return outcome
  }

  const sendClearFiles = async () => {
    if (disposed) throw new BrowserDisposedError({ message: "The browser client has been disposed." })
    await ready
    if (disposed) throw new BrowserDisposedError({ message: "The browser client has been disposed." })

    const id = nextId
    nextId += 1

    const outcome = new Promise<ClearFilesResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(
          new BrowserRequestTimeoutError({
            message: `clearFiles exceeded ${timeoutMs} ms.`
          })
        )
      }, timeoutMs)
      pending.set(id, {
        resolve: (message) => {
          if (message.type !== "clear-files-result") {
            reject(new BridgeMessageError({ message: `Expected clear-files-result, got ${message.type}.` }))
            return
          }
          resolve(message.result)
        },
        reject,
        cleanup: () => clearTimeout(timer)
      })
    })

    requestWorker.postMessage({ type: "clear-files", id })
    try {
      const result = await outcome
      return result
    } finally {
      await refreshFilesPresence()
    }
  }

  const pageOrigin = () => {
    const locationValue: unknown = Reflect.get(globalThis, "location")
    if (typeof locationValue !== "object" || locationValue === null) {
      throw new BrowserOriginError({ message: "fetchFile needs a page origin" })
    }
    const origin: unknown = Reflect.get(locationValue, "origin")
    if (typeof origin !== "string" || origin.length === 0) {
      throw new BrowserOriginError({ message: "fetchFile needs a page origin" })
    }
    return origin
  }

  const fetchFile = async (
    collection: string,
    id: string,
    filename: string,
    opts?: BrowserFileFetchOptions
  ) => {
    const route = buildFileUrl("", collection, id, filename, opts)
    return fetchThroughBridge(new Request(`${pageOrigin()}${route}`))
  }

  const httpClient: HttpClient.HttpClient = HttpClient.make((request, _url, signal) =>
    Effect.gen(function* () {
      const absolute = HttpClientRequest.setUrl(
        request,
        new URL(request.url, pageOrigin())
      )
      const web = yield* HttpClientRequest.toWeb(absolute, { signal }).pipe(
        Effect.mapError(
          (cause) =>
            new HttpClientError({
              reason: new InvalidUrlError({ request: absolute, cause })
            })
        )
      )
      const response = yield* Effect.tryPromise({
        try: () => fetchThroughBridge(web),
        catch: (cause) =>
          new HttpClientError({
            reason: new TransportError({ request: absolute, cause })
          })
      })
      return fromWeb(absolute, response)
    })
  )

  const dispose = async () => {
    if (disposed) return
    disposed = true
    let closedTimer: ReturnType<typeof setTimeout> | undefined
    if (!readySettled) {
      readySettled = true
      readyReject?.(new BrowserDisposedError({ message: "The browser client was disposed before it became ready." }))
    }
    clearTimeout(readyTimer)
    for (const entry of pending.values()) {
      entry.cleanup()
      entry.reject(new BrowserDisposedError({ message: "The browser client was disposed mid-request." }))
    }
    pending.clear()

    const closed = new Promise<void>((resolve) => {
      closedResolve = resolve
      closedTimer = setTimeout(resolve, disposeTimeoutMs)
    })
    requestWorker.postMessage({ type: "drain" })
    await closed
    if (closedTimer !== undefined) clearTimeout(closedTimer)

    requestWorker.terminate()
    databaseWorker?.terminate()
    releaseAppLock()
    releaseLock()
  }

  const onPageHide = () => {
    void dispose()
  }
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("pagehide", onPageHide, { once: true })
  }

  return {
    ready,
    databaseName,
    timeouts: { readyTimeoutMs, disposeTimeoutMs },
    get databaseVersion() {
      return databaseVersion
    },
    get storageWarning() {
      return storageWarning
    },
    fetch: fetchThroughBridge,
    httpClient,
    fetchFile,
    clearFiles: sendClearFiles,
    dispose,
    telemetry: {
      logs: (query) =>
        sendTelemetry(
          { type: "telemetry", target: "logs", query: resolveTelemetryQuery(query, LOG_QUERY) },
          "telemetry-logs",
          (reply) => (reply.type === "telemetry-logs" ? reply.page : undefined)
        ),
      spans: (query) =>
        sendTelemetry(
          { type: "telemetry", target: "spans", query: resolveTelemetryQuery(query, SPAN_QUERY) },
          "telemetry-spans",
          (reply) => (reply.type === "telemetry-spans" ? reply.page : undefined)
        ),
      maintain: (options) =>
        sendTelemetry(
          {
            type: "telemetry-maintain",
            olderThanDays: options?.olderThanDays ?? DEFAULT_RETENTION_DAYS
          },
          "telemetry-maintain-result",
          (reply) => (reply.type === "telemetry-maintain-result" ? reply.result : undefined)
        )
    }
  }
}
