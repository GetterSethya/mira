import type { TelemetryListQuery, TelemetryLogPage, TelemetrySpanPage } from "@/telemetry/store.js"

import {
  BrowserBootError,
  BrowserDisposedError,
  BrowserLockUnavailableError,
  BrowserRequestAbortedError,
  BrowserRequestTimeoutError,
  BridgeWorkerError,
  decodeOutbound,
  decodeResponse,
  encodeRequest
} from "@/http/bridge.js"
import type { BridgeOutbound, BridgeResponse } from "@/http/bridge.js"
import { Effect } from "effect"

import { assertBrowserHost, BrowserTelemetryUnavailableError } from "./host.js"

export interface BrowserClientConfig {
  readonly appId: string
  /** URL of the request worker entry emitted by the app bundler. */
  readonly requestWorkerUrl: string | URL
  /** URL of the SQLite worker entry. Omit for memory mode. */
  readonly sqliteWorkerUrl?: string | URL
  /** Web Lock name. Defaults to `mira-browser-db`. */
  readonly lockName?: string
  /** Per-request timeout. Defaults to 30 seconds. */
  readonly requestTimeoutMs?: number
  /** Allow a non-loopback hostname. Accident guard only, not a boundary. */
  readonly allowPublicOrigin?: boolean
}

/** Page-side handle for the in-tab backend. */
export interface BrowserClient {
  /** Resolves after the worker has migrated and is serving. */
  readonly ready: Promise<void>
  fetch(request: Request): Promise<Response>
  dispose(): Promise<void>
  readonly telemetry: {
    logs(query?: TelemetryListQuery): Promise<TelemetryLogPage>
    spans(query?: TelemetryListQuery): Promise<TelemetrySpanPage>
  }
}

interface PendingRequest {
  readonly resolve: (message: BridgeResponse) => void
  readonly reject: (error: unknown) => void
  readonly cleanup: () => void
}

const DEFAULT_TIMEOUT_MS = 30_000
const READY_TIMEOUT_MS = 20_000
const DISPOSE_TIMEOUT_MS = 5_000

const decodeMessage = (data: unknown): Promise<BridgeOutbound> =>
  Effect.runPromise(decodeOutbound(data))

const acquireDatabaseLock = async (name: string): Promise<() => void> => {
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
                `The OPFS database "${name}" is already open in another tab. ` +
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

  const lockName = config.lockName ?? "mira-browser-db"
  const releaseLock =
    config.sqliteWorkerUrl === undefined ? () => undefined : await acquireDatabaseLock(lockName)

  const sqliteWorker =
    config.sqliteWorkerUrl === undefined ? undefined : new Worker(config.sqliteWorkerUrl, { type: "module" })
  const requestWorker = new Worker(config.requestWorkerUrl, { type: "module" })

  const pending = new Map<number, PendingRequest>()
  let nextId = 0
  let disposed = false
  let readyResolve: (() => void) | undefined
  let readyReject: ((error: unknown) => void) | undefined
  let closedResolve: (() => void) | undefined

  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve
    readyReject = reject
  })
  // Avoid an unhandled rejection when the caller only awaits `fetch`.
  ready.catch(() => undefined)

  const failBoot = (error: unknown) => {
    disposed = true
    readyReject?.(error)
    for (const entry of pending.values()) entry.reject(error)
    pending.clear()
    requestWorker.terminate()
    sqliteWorker?.terminate()
    releaseLock()
  }

  const readyTimer = setTimeout(() => {
    failBoot(
      new BrowserBootError({
        message: `The request worker did not become ready within ${READY_TIMEOUT_MS} ms.`
      })
    )
  }, READY_TIMEOUT_MS)

  const handleMessage = (data: unknown) => {
    if (typeof data !== "object" || data === null) return
    const type: unknown = Reflect.get(data, "type")
    if (type === "ready") {
      clearTimeout(readyTimer)
      readyResolve?.()
      return
    }
    if (type === "error") {
      clearTimeout(readyTimer)
      const error: unknown = Reflect.get(data, "error")
      if (typeof error === "object" && error !== null) {
        failBoot(
          new BrowserBootError({
            message: String(Reflect.get(error, "message") ?? "The request worker failed to boot.")
          })
        )
      } else {
        failBoot(new BrowserBootError({ message: String(error) }))
      }
      return
    }
    if (type === "closed") {
      closedResolve?.()
      return
    }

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
        const id: unknown = Reflect.get(data, "id")
        if (typeof id !== "number") return
        const entry = pending.get(id)
        if (entry === undefined) return
        pending.delete(id)
        entry.cleanup()
        entry.reject(error)
      })
  }

  requestWorker.onmessage = (event: MessageEvent) => handleMessage(event.data)
  requestWorker.onerror = (event) => {
    failBoot(new BridgeWorkerError({ tag: "WorkerError", message: event.message }))
  }
  requestWorker.onmessageerror = () => {
    failBoot(new BridgeWorkerError({ tag: "MessageError", message: "The request worker sent an unreadable message." }))
  }

  if (sqliteWorker !== undefined) {
    const channel = new MessageChannel()
    sqliteWorker.postMessage({ type: "init", port: channel.port2 }, [channel.port2])
    requestWorker.postMessage({ type: "init", appId: config.appId, port: channel.port1 }, [channel.port1])
  } else {
    requestWorker.postMessage({ type: "init", appId: config.appId })
  }

  const timeoutMs = config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS

  const fetchThroughBridge = async (request: Request): Promise<Response> => {
    if (disposed) throw new BrowserDisposedError({ message: "The browser client has been disposed." })
    await ready
    if (disposed) throw new BrowserDisposedError({ message: "The browser client has been disposed." })

    const id = nextId
    nextId += 1
    const message = await encodeRequest(id, request)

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
        resolve,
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
    return decodeResponse(response)
  }

  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    clearTimeout(readyTimer)
    for (const entry of pending.values()) {
      entry.cleanup()
      entry.reject(new BrowserDisposedError({ message: "The browser client was disposed mid-request." }))
    }
    pending.clear()

    const closed = new Promise<void>((resolve) => {
      closedResolve = resolve
      setTimeout(resolve, DISPOSE_TIMEOUT_MS)
    })
    requestWorker.postMessage({ type: "drain" })
    await closed

    requestWorker.terminate()
    sqliteWorker?.terminate()
    releaseLock()
  }

  const unsupportedTelemetry = () =>
    new BrowserTelemetryUnavailableError({
      message: "Persisted telemetry is not available in the browser slice yet (tracked in #88)."
    })

  const onPageHide = () => {
    void dispose()
  }
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("pagehide", onPageHide, { once: true })
  }

  return {
    ready,
    fetch: fetchThroughBridge,
    dispose,
    telemetry: {
      logs: () => Promise.reject(unsupportedTelemetry()),
      spans: () => Promise.reject(unsupportedTelemetry())
    }
  }
}
