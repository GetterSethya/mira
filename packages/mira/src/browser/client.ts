import type { BrowserTelemetry, BrowserPageFailure } from "./app.js"
import {
  DEFAULT_RETENTION_DAYS,
  LOG_QUERY,
  SPAN_QUERY,
  resolveTelemetryQuery,
  type BrowserTelemetryQuery
} from "./telemetry.js"

import { buildFileUrl } from "@gettersethya/mira-client"

import {
  BridgeMessageError,
  BridgeOutboundSchema,
  BridgeWorkerError,
  BrowserBootError,
  BrowserDisposedError,
  BrowserLockUnavailableError,
  BrowserOriginError,
  BrowserRequestAbortedError,
  BrowserRequestTimeoutError,
  decodeResponse,
  encodeRequest
} from "@/http/bridge.js"
import type { BridgeOutbound } from "@/http/bridge.js"
import { Cause, Deferred, Duration, Effect, Exit, Option, Schema, Semaphore } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { HttpClientError, InvalidUrlError, TransportError } from "effect/http/HttpClientError"
import { fromWeb } from "effect/http/HttpClientResponse"
import { errorMessage } from "@/errors/cause.js"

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
  BrowserEvictionDetectedError,
  BrowserStorageLockError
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
  type BrowserDatabasePlan,
  type BrowserTimeouts
} from "./database-plan.js"
import { assertDatabaseName } from "@/storage/paths.js"
import { runBrowserProgram } from "@/platforms/browser-runtime.js"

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
   * Completes after the worker has migrated, is serving, and, on a first boot
   * or adoption, the eviction marker write has been attempted. This is an
   * Effect value, not a promise: run it with `Effect.runPromise(client.ready)`
   * or compose it in an Effect pipeline. `fetch` waits for it internally.
   */
  readonly ready: Effect.Effect<void, BrowserPageFailure>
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
  fetch(request: Request): Effect.Effect<Response, BrowserPageFailure>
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
  ): Effect.Effect<Response, BrowserPageFailure>
  /**
   * Delete every file under the app namespace on the worker's serial queue.
   * Destructive: surviving records that reference a file then return 404.
   */
  clearFiles(): Effect.Effect<ClearFilesResult, BrowserPageFailure>
  dispose(): Effect.Effect<void>
  readonly telemetry: BrowserTelemetry
}

interface PendingRequest {
  readonly deferred: Deferred.Deferred<BridgeOutbound, BrowserPageFailure>
  readonly cleanup: () => void
}

interface ClientWorkers {
  readonly databaseWorker: Worker | undefined
  readonly requestWorker: Worker
  readonly databaseChannel: MessageChannel | undefined
}

interface AwaitOutcomeInput {
  readonly id: number
  readonly timeoutMessage: string
  readonly start: () => void
  readonly signal?: AbortSignal
  readonly abortMessage?: string
  readonly onCancel?: () => void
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

const decodeMessage = Schema.decodeUnknownOption(BridgeOutboundSchema)

/**
 * Acquire a Web Lock and return its release.
 *
 * The browser lock API holds the lock while the callback's Promise is pending,
 * so the release function resolves that Promise. The request Promise settles
 * only after release and is observed by a forked watcher so a failure to grant
 * the lock fails the acquisition instead of leaking an unhandled rejection.
 */
const acquireDatabaseLock = (name: string, unavailableMessage?: string) => {
  let cancelled = false
  let currentRelease: (() => void) | undefined
  return Effect.gen(function* () {
    const locks: LockManager | undefined = navigator.locks
    if (locks === undefined) {
      return yield* new BrowserLockUnavailableError({
        message: "Web Locks are unavailable; the in-tab backend needs a Chromium-based browser."
      })
    }

    const granted = yield* Deferred.make<() => void, BrowserLockUnavailableError>()
    let released = false
    let finishHolding: (() => void) | undefined
    const request = locks.request(name, { ifAvailable: true }, (lock) => {
      if (lock === null) {
        Deferred.doneUnsafe(
          granted,
          Exit.fail(
            new BrowserLockUnavailableError({
              message:
                unavailableMessage ??
                `The browser database "${name}" is already open in another tab. ` +
                  "Close the other tab, then retry."
            })
          )
        )
        return undefined
      }
      const release = () => {
        if (released) return
        released = true
        finishHolding?.()
      }
      currentRelease = release
      // The acquiring fiber was interrupted before the grant arrived. Give the
      // lock straight back instead of leaving it held with no owner.
      if (cancelled) {
        release()
        return Promise.resolve()
      }
      Deferred.doneUnsafe(granted, Exit.succeed(release))
      return new Promise<void>((finish) => {
        finishHolding = finish
      })
    })

    yield* Effect.forkDetach(
      Effect.promise(() => request).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            Deferred.doneUnsafe(
              granted,
              Exit.fail(new BrowserLockUnavailableError({ message: errorMessage(cause) }))
            )
          })
        )
      )
    )

    return yield* Deferred.await(granted)
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        cancelled = true
        currentRelease?.()
      })
    )
  )
}

const makeWorkers = (input: {
  readonly plan: BrowserDatabasePlan | undefined
  readonly requestWorkerUrl: string | URL
}): ClientWorkers => {
  const databaseWorker =
    input.plan?.workerUrl === undefined
      ? undefined
      : new Worker(input.plan.workerUrl, { type: "module" })
  let requestWorker: Worker | undefined
  try {
    requestWorker = new Worker(input.requestWorkerUrl, { type: "module" })
    const databaseChannel = databaseWorker === undefined ? undefined : new MessageChannel()
    return { databaseWorker, requestWorker, databaseChannel }
  } catch (error) {
    requestWorker?.terminate()
    databaseWorker?.terminate()
    throw error
  }
}

/**
 * Acquire the Web Locks and workers the client owns after creation.
 *
 * The inner finalizer releases whatever was acquired when acquisition fails or
 * is interrupted, including a lock granted after the acquiring fiber was
 * interrupted. The caller installs its own finalizer for the window between
 * acquisition and a successful return.
 */
const acquireClientResources = (input: {
  readonly plan: BrowserDatabasePlan | undefined
  readonly requestWorkerUrl: string | URL
  readonly appLockName: string
  readonly appLockMessage: string
}) => {
  let releaseDatabaseLock: (() => void) | undefined
  let releaseAppLock: (() => void) | undefined
  let workers: ClientWorkers | undefined
  const release = () => {
    workers?.requestWorker.terminate()
    workers?.databaseWorker?.terminate()
    releaseAppLock?.()
    releaseDatabaseLock?.()
  }
  return Effect.gen(function* () {
    const databaseLock =
      input.plan === undefined
        ? () => undefined
        : yield* acquireDatabaseLock(input.plan.lockName)
    releaseDatabaseLock = databaseLock
    const appLock =
      input.plan === undefined
        ? () => undefined
        : yield* acquireDatabaseLock(input.appLockName, input.appLockMessage)
    releaseAppLock = appLock
    const created = yield* Effect.sync(() => {
      const value = makeWorkers({
        plan: input.plan,
        requestWorkerUrl: input.requestWorkerUrl
      })
      // Record before the fiber can observe an interruption: a grant or a
      // constructed worker must be released even when the continuation never
      // resumes.
      workers = value
      return value
    })
    return {
      databaseWorker: created.databaseWorker,
      requestWorker: created.requestWorker,
      databaseChannel: created.databaseChannel,
      releaseDatabaseLock: databaseLock,
      releaseAppLock: appLock
    }
  }).pipe(
    Effect.onError(() => Effect.sync(() => release()))
  )
}

/**
 * Create the page-side bridge to a request worker.
 *
 * The page owns both workers, the `MessageChannel`, and the OPFS Web Lock. The
 * request worker rebuilds a `Request` from each message; a `Request` itself is
 * not structured-cloneable. `fetch` waits for the worker's `ready` message.
 */
export const createBrowserClient = (config: BrowserClientConfig) => {
  let cleanup: (() => void) | undefined
  const program = Effect.gen(function* () {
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

    // One app id, one tab: the app lock serializes marker reads and writes even
    // when two tabs name different databases under the same app id.
    const appLockName = `mira-browser-app-${config.appId}`
    const appLockMessage = `The app "${config.appId}" is already open in another tab. Close the other tab, then retry.`
    const resources = yield* acquireClientResources({
      plan,
      requestWorkerUrl: config.requestWorkerUrl,
      appLockName,
      appLockMessage
    })
    const databaseWorker = resources.databaseWorker
    const requestWorker = resources.requestWorker
    const databaseChannel = resources.databaseChannel
    let cancelBootTimeout: (() => void) | undefined
    // Reset re-acquires both locks: releasing the app lock at boot failure must
    // not reopen the same-app marker race while a Reset is pending.
    const acquireResetLocks = () =>
      Effect.gen(function* () {
        if (plan === undefined) {
          return yield* new BrowserLockUnavailableError({
            message:
              "Web Locks are unavailable; the in-tab backend needs a Chromium-based browser."
          })
        }
        const releaseDbLock = yield* acquireDatabaseLock(plan.lockName)
        return yield* acquireDatabaseLock(appLockName, appLockMessage).pipe(
          Effect.map((releaseResetAppLock) => () => {
            releaseResetAppLock()
            releaseDbLock()
          }),
          Effect.catchCause((cause) =>
            Effect.flatMap(
              Effect.sync(() => releaseDbLock()),
              () => Effect.failCause(cause)
            )
          )
        )
      })

    const resetLock = () =>
      acquireResetLocks().pipe(
        Effect.mapError((cause) => new BrowserStorageLockError({ cause }))
      )

    const stopWorkers = () => {
      requestWorker.terminate()
      databaseWorker?.terminate()
      resources.releaseAppLock()
      resources.releaseDatabaseLock()
    }
    cleanup = () => {
      stopWorkers()
      cancelBootTimeout?.()
    }

    if (plan !== undefined) {
      // `StorageManager.persist()` is available on the page, not in the worker.
      // A denial is not fatal; it only makes eviction more likely.
      const storage = typeof navigator === "undefined" ? undefined : navigator.storage
      if (storage !== undefined && typeof storage.persist === "function") {
        yield* Effect.forkDetach(
          Effect.promise(() => storage.persist()).pipe(Effect.ignoreCause)
        )
      }
    }

    let storageWarning: string | undefined
    let databaseVersion: string | undefined
    let decision: EvictionDecision = "existing"
    let evictionMarker: EvictionMarker | null = null
    let storages: ReadonlyArray<StorageLike> = []
    let storageFilesPresent = false

    const updateFilesWritten = (written: boolean) => {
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
    const refreshFilesPresence = () =>
      Effect.gen(function* () {
        if (adapter === undefined || detection !== "on") return
        const filesPresent =
          adapter.probeFiles === undefined
            ? (yield* adapter.probe(config.appId, databaseName)).filesPresent
            : yield* adapter.probeFiles(config.appId, databaseName)
        updateFilesWritten(filesPresent)
      }).pipe(Effect.ignoreCause)

    const pending = new Map<number, PendingRequest>()
    let nextId = 0
    let disposed = false
    let readySettled = false
    let kindSettled = false
    const workerReady = yield* Deferred.make<string | undefined, BrowserPageFailure>()
    const workerDescriptor = yield* Deferred.make<
      { readonly kind: string; readonly hasFiles: boolean },
      BrowserPageFailure
    >()
    const closed = yield* Deferred.make<void>()

    let readyTimeoutCancelled = false
    const cancelReadyTimeout = () => {
      readyTimeoutCancelled = true
    }
    cancelBootTimeout = cancelReadyTimeout

    const failBoot = (error: BrowserPageFailure) => {
      if (disposed) return
      disposed = true
      cancelReadyTimeout()
      if (!kindSettled) {
        kindSettled = true
        Deferred.doneUnsafe(workerDescriptor, Exit.fail(error))
      }
      if (!readySettled) {
        readySettled = true
        Deferred.doneUnsafe(workerReady, Exit.fail(error))
      }
      for (const entry of pending.values()) {
        entry.cleanup()
        Deferred.doneUnsafe(entry.deferred, Exit.fail(error))
      }
      pending.clear()
      stopWorkers()
    }

    yield* Effect.forkDetach(
      Effect.sleep(Duration.millis(readyTimeoutMs)).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (readyTimeoutCancelled) return
            failBoot(
              new BrowserBootError({
                message: `The request worker did not become ready within ${readyTimeoutMs} ms.`
              })
            )
          })
        )
      )
    )

    const settlePending = (id: number, message: BridgeOutbound) => {
      const entry = pending.get(id)
      if (entry === undefined) return
      pending.delete(id)
      entry.cleanup()
      if (message.type === "error") {
        Deferred.doneUnsafe(
          entry.deferred,
          Exit.fail(new BridgeWorkerError(message.error))
        )
        return
      }
      Deferred.doneUnsafe(entry.deferred, Exit.succeed(message))
    }

    const settlePendingFailure = (id: number, error: BrowserPageFailure) => {
      const entry = pending.get(id)
      if (entry === undefined) return
      pending.delete(id)
      entry.cleanup()
      Deferred.doneUnsafe(entry.deferred, Exit.fail(error))
    }

    const failDecodedMessage = (data: unknown) => {
      const id = decodeWorkerId(data)
      if (Option.isNone(id)) return
      settlePendingFailure(
        id.value.id,
        new BridgeMessageError({ message: "The request worker sent an unreadable message." })
      )
    }

    const requestFailureOf = (event: {
      readonly tag: string | undefined
      readonly message: string
      readonly status: number | undefined
    }) =>
      mapWorkerError(event.tag, event.message, event.status ?? 500) ??
      new BridgeWorkerError({ tag: event.tag ?? "Error", message: event.message })

    const handleMessage = (data: unknown) => {
      const event = coerceWorkerEvent(data)
      if (event.type === "not-control") {
        const decoded = decodeMessage(data)
        if (Option.isNone(decoded)) {
          failDecodedMessage(data)
          return
        }
        settlePending(decoded.value.id, decoded.value)
        return
      }
      if (event.type === "database-kind") {
        if (!kindSettled) {
          kindSettled = true
          Deferred.doneUnsafe(
            workerDescriptor,
            Exit.succeed({ kind: event.kind, hasFiles: event.hasFiles })
          )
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
        cancelReadyTimeout()
        if (!readySettled) {
          readySettled = true
          Deferred.doneUnsafe(workerReady, Exit.succeed(event.databaseVersion))
        }
        return
      }
      if (event.type === "closed") {
        Deferred.doneUnsafe(closed, Exit.succeed(undefined))
        return
      }
      if (event.type === "request-error") {
        settlePendingFailure(event.id, requestFailureOf(event))
        return
      }
      cancelReadyTimeout()
      failBoot(
        mapWorkerError(event.tag, event.message) ?? new BrowserBootError({ message: event.message })
      )
    }

    requestWorker.onmessage = (event: MessageEvent) => handleMessage(event.data)
    requestWorker.onerror = (event) => {
      failBoot(new BridgeWorkerError({ tag: "WorkerError", message: event.message }))
    }
    requestWorker.onmessageerror = () => {
      failBoot(
        new BridgeWorkerError({
          tag: "MessageError",
          message: "The request worker sent an unreadable message."
        })
      )
    }
    databaseWorker?.addEventListener("error", (event) => {
      failBoot(new BridgeWorkerError({ tag: "WorkerError", message: event.message }))
    })

    const workerLimits = {
      ...(config.maxUploadBytes === undefined ? {} : { maxUploadBytes: config.maxUploadBytes }),
      ...(config.maxStoreBytes === undefined ? {} : { maxStoreBytes: config.maxStoreBytes })
    }

    yield* Effect.try({
      try: () => {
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
          return
        }
        requestWorker.postMessage({
          type: "init",
          appId: config.appId,
          databaseName,
          locked: plan !== undefined,
          ...(plan === undefined ? {} : { databaseKind: plan.kind }),
          ...workerLimits
        })
      },
      catch: (cause) => new BrowserBootError({ message: errorMessage(cause) })
    })

    const workerDescriptorValue = yield* Deferred.await(workerDescriptor)
    const workerDatabaseKind = workerDescriptorValue.kind
    if (plan !== undefined && workerDatabaseKind !== plan.kind) {
      stopWorkers()
      return yield* new BrowserDatabaseKindMismatchError({
        expected: plan.kind,
        received: workerDatabaseKind,
        message:
          `The page descriptor is "${plan.kind}" but the request worker built "${workerDatabaseKind}".`
      })
    }

    if (plan !== undefined && adapter !== undefined && detection === "on") {
      const readStorages = yield* Effect.try({
        try: () => [localStorage, sessionStorage],
        catch: (cause) =>
          new BrowserEvictionCheckError({
            appId: config.appId,
            databaseName,
            message: `The eviction marker storage is unavailable: ${errorMessage(cause)}`
          })
      })
      storages = readStorages

      const marker = adapter.readMarker(storages, config.appId)
      const presence = yield* adapter.probe(config.appId, databaseName).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(PROBE_TIMEOUT_MS),
          orElse: () =>
            Effect.fail(
              new BrowserEvictionCheckError({
                appId: config.appId,
                databaseName,
                message: `The storage probe did not settle within ${PROBE_TIMEOUT_MS} ms. Reload to retry.`
              })
            )
        })
      )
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
        return yield* new BrowserEvictionCheckError({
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
        const markerInstanceId = boot.marker?.instanceId
        return yield* new BrowserEvictionDetectedError({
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

    const readyCell = yield* Deferred.make<void, BrowserPageFailure>()
    let readyFailure: BrowserPageFailure | undefined
    const readyGate = yield* Semaphore.make(1)

    const readyProgram = () =>
      Effect.gen(function* () {
        const runtimeVersion = yield* Deferred.await(workerReady)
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
          return yield* error
        }
        if (versionDecision === "mismatch") {
          const storedVersion = evictionMarker?.serverVersion ?? ""
          const instanceId = evictionMarker?.instanceId
          const runtime = runtimeVersion ?? "unknown"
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
          return yield* error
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
        if (!result.wrote && result.warning !== undefined && storageWarning === undefined) {
          storageWarning = result.warning
        }
      })

    const ready = readyGate.withPermit(
      Effect.gen(function* () {
        if (readyFailure !== undefined) return yield* readyFailure
        if (yield* Deferred.isDone(readyCell)) return yield* Deferred.await(readyCell)
        return yield* readyProgram().pipe(
          Effect.tap(() => Deferred.succeed(readyCell, undefined)),
          Effect.catchCause((cause) => {
            const failure = Cause.findErrorOption(cause)
            if (Option.isNone(failure)) return Effect.failCause(cause)
            readyFailure = failure.value
            return Effect.fail(failure.value)
          })
        )
      })
    )

    yield* Effect.try({
      try: () => {
        requestWorker.postMessage({ type: "proceed" })
        if (databaseWorker === undefined || databaseChannel === undefined) return
        const initDatabase = plan?.init ?? {}
        databaseWorker.postMessage(
          { ...initDatabase, type: "init", databaseName, port: databaseChannel.port2 },
          [databaseChannel.port2]
        )
      },
      catch: (cause) => new BrowserBootError({ message: errorMessage(cause) })
    })

    const timeoutMs = config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS

    const awaitOutcome = (input: AwaitOutcomeInput) =>
      Effect.gen(function* () {
        const deferred = yield* Deferred.make<BridgeOutbound, BrowserPageFailure>()
        const aborted = yield* Deferred.make<never, BrowserRequestAbortedError>()
        const onAbort = () => {
          input.onCancel?.()
          pending.delete(input.id)
          Deferred.doneUnsafe(
            aborted,
            Exit.fail(
              new BrowserRequestAbortedError({
                message: input.abortMessage ?? `Request ${input.id} was aborted.`
              })
            )
          )
        }
        const signal = input.signal
        signal?.addEventListener("abort", onAbort, { once: true })
        pending.set(input.id, {
          deferred,
          cleanup: () => signal?.removeEventListener("abort", onAbort)
        })
        if (signal?.aborted === true) onAbort()
        input.start()
        const waiting =
          signal === undefined
            ? Deferred.await(deferred)
            : Effect.race(Deferred.await(deferred), Deferred.await(aborted))
        return yield* waiting.pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(timeoutMs),
            orElse: () =>
              Effect.gen(function* () {
                pending.delete(input.id)
                input.onCancel?.()
                return yield* new BrowserRequestTimeoutError({ message: input.timeoutMessage })
              })
          }),
          Effect.ensuring(
            Effect.sync(() => {
              pending.delete(input.id)
              signal?.removeEventListener("abort", onAbort)
            })
          )
        )
      })

    const fetchThroughBridge = (request: Request) =>
      Effect.gen(function* () {
        if (disposed) {
          return yield* new BrowserDisposedError({ message: "The browser client has been disposed." })
        }
        yield* ready
        if (disposed) {
          return yield* new BrowserDisposedError({ message: "The browser client has been disposed." })
        }

        const id = nextId
        nextId += 1
        const message = yield* encodeRequest(id, request)
        if (disposed) {
          return yield* new BrowserDisposedError({ message: "The browser client was disposed." })
        }

        const response = yield* awaitOutcome({
          id,
          timeoutMessage: `Request ${request.method} ${request.url} exceeded ${timeoutMs} ms.`,
          start: () => requestWorker.postMessage({ ...message, type: "request" }, []),
          signal: request.signal,
          abortMessage: `Request ${request.method} ${request.url} was aborted.`,
          onCancel: () => requestWorker.postMessage({ type: "cancel", id })
        })
        if (response.type !== "response") {
          return yield* new BridgeMessageError({
            message: `Expected an HTTP response, got ${response.type}.`
          })
        }
        const filesPresent = response.filesPresent
        if (filesPresent !== undefined) {
          yield* Effect.sync(() => updateFilesWritten(filesPresent))
        }
        if (response.status === 507) {
          return yield* new BrowserStorageQuotaError({
            message: "The browser storage quota was exceeded."
          })
        }
        return decodeResponse(response)
      })

    const sendTelemetry = <A>(
      message: Readonly<Record<string, unknown>>,
      expected: "telemetry-logs" | "telemetry-spans" | "telemetry-maintain-result",
      select: (reply: BridgeOutbound) => A | undefined
    ) =>
      Effect.gen(function* () {
        if (disposed) {
          return yield* new BrowserDisposedError({ message: "The browser client has been disposed." })
        }
        yield* ready
        if (disposed) {
          return yield* new BrowserDisposedError({ message: "The browser client has been disposed." })
        }

        const id = nextId
        nextId += 1
        const reply = yield* awaitOutcome({
          id,
          timeoutMessage: `Telemetry request ${expected} exceeded ${timeoutMs} ms.`,
          start: () => requestWorker.postMessage({ ...message, id })
        })
        if (reply.type !== expected) {
          return yield* new BridgeMessageError({ message: `Expected ${expected}, got ${reply.type}.` })
        }
        const value = select(reply)
        if (value === undefined) {
          return yield* new BridgeMessageError({ message: `Unreadable ${expected} payload.` })
        }
        return value
      })

    const sendClearFiles = () =>
      Effect.gen(function* () {
        if (disposed) {
          return yield* new BrowserDisposedError({ message: "The browser client has been disposed." })
        }
        yield* ready
        if (disposed) {
          return yield* new BrowserDisposedError({ message: "The browser client has been disposed." })
        }

        const id = nextId
        nextId += 1
        const reply = yield* awaitOutcome({
          id,
          timeoutMessage: `clearFiles exceeded ${timeoutMs} ms.`,
          start: () => requestWorker.postMessage({ type: "clear-files", id })
        })
        if (reply.type !== "clear-files-result") {
          return yield* new BridgeMessageError({
            message: `Expected clear-files-result, got ${reply.type}.`
          })
        }
        return reply.result
      }).pipe(Effect.ensuring(refreshFilesPresence()))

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

    const fetchFile = (
      collection: string,
      id: string,
      filename: string,
      opts?: BrowserFileFetchOptions
    ) =>
      Effect.gen(function* () {
        const route = buildFileUrl("", collection, id, filename, opts)
        return yield* fetchThroughBridge(new Request(`${pageOrigin()}${route}`))
      })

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
        const response = yield* fetchThroughBridge(web).pipe(
          Effect.mapError(
            (cause) =>
              new HttpClientError({
                reason: new TransportError({ request: absolute, cause })
              })
          )
        )
        return fromWeb(absolute, response)
      })
    )

    const dispose = () =>
      Effect.gen(function* () {
        if (disposed) return
        disposed = true
        if (!readySettled) {
          readySettled = true
          Deferred.doneUnsafe(
            workerReady,
            Exit.fail(
              new BrowserDisposedError({
                message: "The browser client was disposed before it became ready."
              })
            )
          )
        }
        cancelReadyTimeout()
        for (const entry of pending.values()) {
          entry.cleanup()
          Deferred.doneUnsafe(
            entry.deferred,
            Exit.fail(
              new BrowserDisposedError({ message: "The browser client was disposed mid-request." })
            )
          )
        }
        pending.clear()

        requestWorker.postMessage({ type: "drain" })
        yield* Effect.race(
          Deferred.await(closed),
          Effect.sleep(Duration.millis(disposeTimeoutMs))
        )

        stopWorkers()
      })

    const onPageHide = () => {
      runBrowserProgram(dispose())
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
        logs: (query?: Partial<BrowserTelemetryQuery>) =>
          sendTelemetry(
            { type: "telemetry", target: "logs", query: resolveTelemetryQuery(query, LOG_QUERY) },
            "telemetry-logs",
            (reply) => (reply.type === "telemetry-logs" ? reply.page : undefined)
          ),
        spans: (query?: Partial<BrowserTelemetryQuery>) =>
          sendTelemetry(
            { type: "telemetry", target: "spans", query: resolveTelemetryQuery(query, SPAN_QUERY) },
            "telemetry-spans",
            (reply) => (reply.type === "telemetry-spans" ? reply.page : undefined)
          ),
        maintain: (options?: { readonly olderThanDays?: number }) =>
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
  })
  return program.pipe(Effect.onError(() => Effect.sync(() => cleanup?.())))
}
