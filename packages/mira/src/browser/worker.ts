import { Effect, Option, Schema } from "effect"
import { OpfsWorker } from "@effect/sql-sqlite-wasm"

import type { BrowserApp } from "./app.js"
import {
  BridgeRequestSchema,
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
  postMessage(message: unknown, transfer?: Array<Transferable>): void
}

export interface RequestWorkerOptions {
  /** Build the app after the page has transferred the SQLite port, if any. */
  createApp(init: { appId: string; port?: MessagePort }): BrowserApp | Promise<BrowserApp>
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

  const boot = (appId: string, port: MessagePort | undefined): Promise<BrowserApp> => {
    if (booting !== undefined) return booting
    booting = Promise.resolve()
      .then(() =>
        port === undefined
          ? options.createApp({ appId })
          : options.createApp({ appId, port })
      )
      .then((created) => {
        app = created
        scope.postMessage({ type: "ready" })
        return created
      })
      .catch((error: unknown) => {
        scope.postMessage({
          type: "error",
          error: {
            tag: error instanceof Error ? error.name : "Error",
            message: error instanceof Error ? error.message : String(error)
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

  scope.onmessage = (event: MessageEvent) => {
    const data: unknown = event.data
    const type = readString(data, "type")

    if (type === "init") {
      const appId = readString(data, "appId")
      if (appId === undefined) {
        scope.postMessage({ type: "error", error: { tag: "BrowserBootError", message: "Missing appId" } })
        return
      }
      void boot(appId, readPort(data)).catch(() => undefined)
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
        await app?.dispose()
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
          tag: error instanceof Error ? error.name : "Error",
          message: error instanceof Error ? error.message : String(error)
        }
      })
    })
  }
}
