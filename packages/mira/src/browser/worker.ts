import { Option, Schema } from "effect"

import type { BrowserApp } from "./app.js"
import type { BrowserWorkerInit } from "./database-plan.js"
import { errorTag, errorText, readPort } from "./worker-messages.js"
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
  /**
   * Build and adapt the app. Compose it with `Mira.builder()` and pass the
   * result through `browserApp(...)`; the adapter owns the kind handshake, the
   * request queue, and the lifecycle.
   */
  build(init: BrowserWorkerInit): BrowserApp | Promise<BrowserApp>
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

const readBoolean = (value: unknown, key: string): boolean | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const field: unknown = Reflect.get(value, key)
  return typeof field === "boolean" ? field : undefined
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
  let proceedResolve: (() => void) | undefined

  const boot = (init: BrowserWorkerInit): Promise<BrowserApp> => {
    if (booting !== undefined) return booting
    const proceed = new Promise<void>((resolve) => {
      proceedResolve = resolve
    })
    booting = Promise.resolve()
      .then(() => options.build(init))
      .then((created) => {
        app = created
        scope.postMessage({
          type: "database-kind",
          kind: created.databaseKind,
          hasFiles: created.hasFiles === true
        })
        return proceed.then(() => created)
      })
      .then((created) =>
        draining
          ? { created, version: undefined }
          : created.start().then((version) => ({ created, version }))
      )
      .then(({ created, version }) => {
        scope.postMessage({
          type: "ready",
          ...(version === undefined ? {} : { databaseVersion: version })
        })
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
      const request = decodeRequest(message, controller.signal)
      const revisionBefore = current.filesRevision?.()
      const response = await current.fetch(request)
      const method = request.method.toUpperCase()
      let filesPresent: boolean | undefined
      if (
        method !== "GET" &&
        method !== "HEAD" &&
        revisionBefore !== undefined &&
        current.filesRevision !== undefined &&
        current.filesRevision() !== revisionBefore
      ) {
        try {
          filesPresent = await current.filesPresent?.()
        } catch {
          // Presence is a warning aid; the request already succeeded.
        }
      }
      const encoded = await encodeResponse(message.id, response)
      scope.postMessage(filesPresent === undefined ? encoded : { ...encoded, filesPresent })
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
      const databaseName = readString(data, "databaseName")
      const databaseKind = readString(data, "databaseKind")
      const locked = readBoolean(data, "locked")
      const port = readPort(data)
      const maxUploadBytes = readNumber(data, "maxUploadBytes")
      const maxStoreBytes = readNumber(data, "maxStoreBytes")
      void boot({
        appId,
        ...(databaseName === undefined ? {} : { databaseName }),
        ...(databaseKind === undefined ? {} : { databaseKind }),
        ...(locked === undefined ? {} : { locked }),
        ...(port === undefined ? {} : { port }),
        ...(maxUploadBytes === undefined ? {} : { maxUploadBytes }),
        ...(maxStoreBytes === undefined ? {} : { maxStoreBytes })
      }).catch(() => undefined)
      return
    }

    if (type === "proceed") {
      proceedResolve?.()
      return
    }

    if (type === "cancel") {
      const id = readNumber(data, "id")
      if (id !== undefined) inflight.get(id)?.abort()
      return
    }

    if (type === "drain") {
      draining = true
      proceedResolve?.()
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
