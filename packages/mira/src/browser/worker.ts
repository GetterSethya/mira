import { Option, Schema } from "effect"

import type { BrowserApp } from "./app.js"
import type { BrowserWorkerInit } from "./database-plan.js"
import { errorTag } from "@/errors/cause.js"
import {
  decodeWorkerAppId,
  decodeWorkerCancel,
  decodeWorkerDrain,
  decodeWorkerId,
  decodeWorkerInit,
  decodeWorkerProceed,
  decodeWorkerType,
  errorText,
  readPort
} from "./worker-protocol.js"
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

/**
 * Wire a `BrowserApp` to a dedicated worker's message port.
 *
 * Handles init, request, cancel, and drain. One request per app instance is
 * allowed: requests are serialized through a promise chain so a second write
 * cannot race the first. Cancellation aborts the matching `Request` signal.
 */
export const startRequestWorker = (scope: WorkerScope, options: RequestWorkerOptions) => {
  let app: BrowserApp | undefined
  let booting: Promise<BrowserApp> | undefined
  const inflight = new Map<number, AbortController>()
  let queue: Promise<void> = Promise.resolve()
  let draining = false
  let proceedResolve: (() => void) | undefined

  const boot = (init: BrowserWorkerInit) => {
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

  const handleRequest = async (data: unknown) => {
    const current = app ?? (await booting)
    if (current === undefined) return
    const decoded = Schema.decodeUnknownOption(BridgeRequestSchema)(data)
    if (Option.isNone(decoded)) {
      const id = decodeWorkerId(data)
      if (Option.isSome(id)) {
        scope.postMessage({
          type: "error",
          id: id.value.id,
          error: { tag: "BridgeMessageError", message: "Invalid request message" }
        })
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

  const handleTelemetry = async (data: unknown) => {
    const current = app ?? (await booting)
    if (current === undefined) {
      const id = decodeWorkerId(data)
      if (Option.isSome(id)) {
        scope.postMessage({
          type: "error",
          id: id.value.id,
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
      const id = decodeWorkerId(data)
      if (Option.isSome(id)) {
        scope.postMessage({
          type: "error",
          id: id.value.id,
          error: { tag: "BridgeMessageError", message: "Invalid telemetry message" }
        })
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
    const typeOption = decodeWorkerType(data)
    const type = Option.isSome(typeOption) ? typeOption.value.type : undefined

    const init = decodeWorkerInit(data)
    if (Option.isSome(init)) {
      const port = readPort(init.value.port)
      void boot({
        appId: init.value.appId,
        ...(init.value.databaseName === undefined ? {} : { databaseName: init.value.databaseName }),
        ...(init.value.databaseKind === undefined ? {} : { databaseKind: init.value.databaseKind }),
        ...(init.value.locked === undefined ? {} : { locked: init.value.locked }),
        ...(port === undefined ? {} : { port }),
        ...(init.value.maxUploadBytes === undefined
          ? {}
          : { maxUploadBytes: init.value.maxUploadBytes }),
        ...(init.value.maxStoreBytes === undefined ? {} : { maxStoreBytes: init.value.maxStoreBytes })
      }).catch(() => undefined)
      return
    }

    if (type === "init") {
      const appId = decodeWorkerAppId(data)
      scope.postMessage({
        type: "error",
        error: {
          tag: "BrowserBootError",
          message: Option.isSome(appId) ? "Malformed init message" : "Missing appId"
        }
      })
      return
    }

    if (Option.isSome(decodeWorkerProceed(data))) {
      proceedResolve?.()
      return
    }

    const cancel = decodeWorkerCancel(data)
    if (Option.isSome(cancel)) {
      inflight.get(cancel.value.id)?.abort()
      return
    }

    if (Option.isSome(decodeWorkerDrain(data))) {
      draining = true
      proceedResolve?.()
      queue = queue.then(async () => {
        const current = booting === undefined ? app : await booting.catch(() => undefined)
        await current?.dispose()
        scope.postMessage({ type: "closed" })
      })
      return
    }

    const id = decodeWorkerId(data)

    if (draining) {
      if (Option.isSome(id)) {
        scope.postMessage({
          type: "error",
          id: id.value.id,
          error: { tag: "BrowserDisposedError", message: "The browser worker is draining." }
        })
      }
      return
    }

    if (type === "telemetry" || type === "telemetry-maintain") {
      queue = queue
        .then(() => handleTelemetry(data))
        .catch((error: unknown) => {
          if (Option.isSome(id)) scope.postMessage(toBridgeError(id.value.id, error))
        })
      return
    }

    if (type === "clear-files") {
      queue = queue
        .then(async () => {
          if (Option.isNone(id)) return
          const current = app ?? (await booting)
          if (current === undefined) {
            scope.postMessage({
              type: "error",
              id: id.value.id,
              error: { tag: "BrowserBootError", message: "The request worker is not ready." }
            })
            return
          }
          try {
            const result = await current.clearFiles()
            scope.postMessage({ type: "clear-files-result", id: id.value.id, result })
          } catch (error) {
            scope.postMessage(toBridgeError(id.value.id, error))
          }
        })
        .catch((error: unknown) => {
          if (Option.isSome(id)) scope.postMessage(toBridgeError(id.value.id, error))
        })
      return
    }

    queue = queue
      .then(() => handleRequest(data))
      .catch((error: unknown) => {
        if (Option.isSome(id)) scope.postMessage(toBridgeError(id.value.id, error))
      })
  }
}
