import { Effect, Option, Schema } from "effect"
import { OpfsWorker } from "@effect/sql-sqlite-wasm"

import type { BrowserApp } from "./app.js"
import {
  BridgeRequestSchema,
  BridgeTelemetryMaintainSchema,
  BridgeTelemetryRequestSchema,
  decodeRequest,
  encodeResponse,
  toBridgeError
} from "@/http/bridge.js"

/**
 * Minimal worker-global surface. Passing `self` from a dedicated worker is
 * enough; the package does not depend on the `WebWorker` type library.
 */
export interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage(message: unknown, transfer?: ReadonlyArray<unknown>): void
}

export interface RequestWorkerOptions {
  /** Build the app after the page has transferred the SQLite port, if any. */
  createApp(init: {
    appId: string
    port?: MessagePort
    maxUploadBytes?: number
    maxStoreBytes?: number
  }): BrowserApp | Promise<BrowserApp>
}

const readString = (value: unknown, key: string): string | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const field: unknown = Reflect.get(value, key)
  return typeof field === "string" ? field : undefined
}

const readNumber = (value: unknown, key: string): number | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const field: unknown = Reflect.get(value, key)
  return typeof field === "number" ? field : undefined
}

const readPort = (value: unknown): MessagePort | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const port: unknown = Reflect.get(value, "port")
  return port instanceof MessagePort ? port : undefined
}

const errorTag = (error: unknown) => {
  if (typeof error === "object" && error !== null) {
    const tag: unknown = Reflect.get(error, "_tag")
    if (typeof tag === "string") return tag
  }
  return error instanceof Error ? error.name : "Error"
}

/**
 * The driver wraps the useful SQLite message a few levels down, for example
 * `SqlError -> ConstraintError -> { message: "UNIQUE constraint failed: ..." }`.
 * Walk the cause chain so the worker reports the specific failure, not only the
 * generic "Failed to execute statement" wrapper.
 */
const deepestMessage = (error: unknown): string | undefined => {
  let current: unknown = error
  let last: string | undefined
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) break
    const message: unknown = Reflect.get(current, "message")
    if (typeof message === "string" && message.length > 0) last = message
    current = Reflect.get(current, "cause")
  }
  return last
}

const errorText = (error: unknown) =>
  deepestMessage(error) ?? (error instanceof Error ? error.message : String(error))

/**
 * Wire a `BrowserApp` to a dedicated worker's message port.
 *
 * Handles init, request, cancel, and drain. One request per app instance is
 * allowed: requests are serialized through a promise chain so a second write
 * cannot race the first. Cancellation aborts the matching `Request` signal.
 */
export const startRequestWorker = (scope: WorkerScope, options: RequestWorkerOptions): void => {
  let app: BrowserApp | undefined
  let booting: Promise<BrowserApp> | undefined
  const inflight = new Map<number, AbortController>()
  let queue: Promise<void> = Promise.resolve()
  let draining = false

  const boot = (
    appId: string,
    port: MessagePort | undefined,
    maxUploadBytes: number | undefined,
    maxStoreBytes: number | undefined
  ): Promise<BrowserApp> => {
    if (booting !== undefined) return booting
    booting = Promise.resolve()
      .then(() =>
        options.createApp({
          appId,
          ...(port === undefined ? {} : { port }),
          ...(maxUploadBytes === undefined ? {} : { maxUploadBytes }),
          ...(maxStoreBytes === undefined ? {} : { maxStoreBytes })
        })
      )
      .then((created) => created.ready.then(() => created))
      .then((created) => {
        app = created
        scope.postMessage({ type: "ready" })
        return created
      })
      .catch((error: unknown) => {
        scope.postMessage({
          type: "error",
          error: {
            tag: errorTag(error),
            message: errorText(error)
          }
        })
        throw error
      })
    return booting
  }

  const handleRequest = async (data: unknown): Promise<void> => {
    const current = app ?? (await booting)
    if (current === undefined) return
    const decoded = Schema.decodeUnknownOption(BridgeRequestSchema)(data)
    if (Option.isNone(decoded)) {
      const id = readNumber(data, "id")
      if (id !== undefined) {
        scope.postMessage({ type: "error", id, error: { tag: "BridgeMessageError", message: "Invalid request message" } })
      }
      return
    }
    const message = decoded.value
    const controller = new AbortController()
    inflight.set(message.id, controller)
    try {
      const response = await current.fetch(decodeRequest(message, controller.signal))
      const encoded = await encodeResponse(message.id, response)
      scope.postMessage(encoded)
    } catch (error) {
      scope.postMessage(toBridgeError(message.id, error))
    } finally {
      inflight.delete(message.id)
    }
  }

  const handleTelemetry = async (data: unknown): Promise<void> => {
    const current = app ?? (await booting)
    if (current === undefined) {
      const id = readNumber(data, "id")
      if (id !== undefined) {
        scope.postMessage({
          type: "error",
          id,
          error: { tag: "BrowserBootError", message: "The telemetry worker is not ready." }
        })
      }
      return
    }

    const maintain = Schema.decodeUnknownOption(BridgeTelemetryMaintainSchema)(data)
    if (Option.isSome(maintain)) {
      try {
        const result = await current.telemetry.maintain({
          olderThanDays: maintain.value.olderThanDays
        })
        scope.postMessage({ type: "telemetry-maintain-result", id: maintain.value.id, result })
      } catch (error) {
        scope.postMessage(toBridgeError(maintain.value.id, error))
      }
      return
    }

    const decoded = Schema.decodeUnknownOption(BridgeTelemetryRequestSchema)(data)
    if (Option.isNone(decoded)) {
      const id = readNumber(data, "id")
      if (id !== undefined) {
        scope.postMessage({ type: "error", id, error: { tag: "BridgeMessageError", message: "Invalid telemetry message" } })
      }
      return
    }

    const message = decoded.value
    try {
      if (message.target === "logs") {
        const page = await current.telemetry.logs(message.query)
        scope.postMessage({ type: "telemetry-logs", id: message.id, page })
      } else {
        const page = await current.telemetry.spans(message.query)
        scope.postMessage({ type: "telemetry-spans", id: message.id, page })
      }
    } catch (error) {
      scope.postMessage(toBridgeError(message.id, error))
    }
  }

  scope.onmessage = (event: MessageEvent) => {
    const data: unknown = event.data
    const type = readString(data, "type")

    if (type === "init") {
      const appId = readString(data, "appId")
      if (appId === undefined) {
        scope.postMessage({ type: "error", error: { tag: "BrowserBootError", message: "Missing appId" } })
        return
      }
      void boot(appId, readPort(data), readNumber(data, "maxUploadBytes"), readNumber(data, "maxStoreBytes")).catch(
        () => undefined
      )
      return
    }

    if (type === "cancel") {
      const id = readNumber(data, "id")
      if (id !== undefined) inflight.get(id)?.abort()
      return
    }

    if (type === "drain") {
      draining = true
      queue = queue.then(async () => {
        const current = booting === undefined ? app : await booting.catch(() => undefined)
        await current?.dispose()
        scope.postMessage({ type: "closed" })
      })
      return
    }

    if (draining) {
      const id = readNumber(data, "id")
      if (id !== undefined) {
        scope.postMessage({
          type: "error",
          id,
          error: { tag: "BrowserDisposedError", message: "The browser worker is draining." }
        })
      }
      return
    }

    if (type === "telemetry" || type === "telemetry-maintain") {
      queue = queue
        .then(() => handleTelemetry(data))
        .catch((error: unknown) => {
          const id = readNumber(data, "id")
          if (id !== undefined) scope.postMessage(toBridgeError(id, error))
        })
      return
    }

    if (type === "clear-files") {
      const id = readNumber(data, "id")
      queue = queue
        .then(async () => {
          if (id === undefined) return
          const current = app ?? (await booting)
          if (current === undefined) {
            scope.postMessage({
              type: "error",
              id,
              error: { tag: "BrowserBootError", message: "The request worker is not ready." }
            })
            return
          }
          try {
            const result = await current.clearFiles()
            scope.postMessage({ type: "clear-files-result", id, result })
          } catch (error) {
            scope.postMessage(toBridgeError(id, error))
          }
        })
        .catch((error: unknown) => {
          if (id !== undefined) scope.postMessage(toBridgeError(id, error))
        })
      return
    }

    queue = queue
      .then(() => handleRequest(data))
      .catch((error: unknown) => {
        const id = readNumber(data, "id")
        if (id !== undefined) scope.postMessage(toBridgeError(id, error))
      })
  }
}

export interface SqliteWorkerOptions {
  readonly dbName: string
}

/**
 * Run the OPFS SQLite worker the page created.
 *
 * The page posts `{ port }` and the worker hands the port to the driver's
 * access-handle pool. The database name is origin-local.
 */
export const startSqliteWorker = (scope: WorkerScope, options: SqliteWorkerOptions): void => {
  scope.onmessage = (event: MessageEvent) => {
    const port = readPort(event.data)
    if (port === undefined) return
    void Effect.runPromise(OpfsWorker.run({ dbName: options.dbName, port })).catch((error: unknown) => {
      scope.postMessage({
        type: "error",
        error: {
          tag: errorTag(error),
          message: errorText(error)
        }
      })
    })
  }
}
