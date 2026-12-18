import { Cause, Deferred, Effect, Exit, Option, Queue, Schema } from "effect"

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
import { runBrowserProgram } from "@/platforms/browser-runtime.js"
import {
  BridgeRequestSchema,
  BridgeTelemetryMaintainSchema,
  BridgeTelemetryRequestSchema,
  decodeRequest,
  encodeResponse,
  toBridgeError,
  type BridgeRequest
} from "@/http/bridge.js"
import { BrowserBootError } from "@/http/bridge.js"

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

interface ScopeWork {
  readonly scope: WorkerScope
  readonly data: unknown
}

interface RequestWork {
  readonly scope: WorkerScope
  readonly data: unknown
  readonly current: BrowserApp
  readonly inflight: Map<number, AbortController>
}

interface PresenceWork {
  readonly current: BrowserApp
  readonly request: Request
  readonly revisionBefore: number | undefined
}

const postWorkerError = (input: ScopeWork & { readonly tag: string; readonly message: string }) => {
  const id = decodeWorkerId(input.data)
  if (Option.isNone(id)) return
  input.scope.postMessage({ type: "error", id: id.value.id, error: { tag: input.tag, message: input.message } })
}

const readFilesPresence = (input: PresenceWork) =>
  Effect.gen(function* () {
    const method = input.request.method.toUpperCase()
    if (method === "GET" || method === "HEAD") return undefined
    const revisionBefore = input.revisionBefore
    if (revisionBefore === undefined) return undefined
    const revision = input.current.filesRevision
    if (revision === undefined) return undefined
    if (revision() === revisionBefore) return undefined
    const present = input.current.filesPresent
    if (present === undefined) return undefined
    return yield* present().pipe(Effect.catchCause(() => Effect.undefined))
  })

const runRequest = (input: {
  readonly scope: WorkerScope
  readonly current: BrowserApp
  readonly message: BridgeRequest
  readonly controller: AbortController
}) =>
  Effect.gen(function* () {
    const request = decodeRequest(input.message, input.controller.signal)
    const revisionBefore = input.current.filesRevision?.()
    const response = yield* input.current.fetch(request)
    const filesPresent = yield* readFilesPresence({
      current: input.current,
      request,
      revisionBefore
    })
    const encoded = yield* encodeResponse(input.message.id, response)
    input.scope.postMessage(filesPresent === undefined ? encoded : { ...encoded, filesPresent })
  })

const runTelemetry = (input: ScopeWork & { readonly current: BrowserApp }) =>
  Effect.gen(function* () {
    const maintain = Schema.decodeUnknownOption(BridgeTelemetryMaintainSchema)(input.data)
    if (Option.isSome(maintain)) {
      yield* input.current.telemetry
        .maintain({ olderThanDays: maintain.value.olderThanDays })
        .pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              input.scope.postMessage({
                type: "telemetry-maintain-result",
                id: maintain.value.id,
                result
              })
            })
          ),
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              input.scope.postMessage(toBridgeError(maintain.value.id, Cause.squash(cause)))
            })
          )
        )
      return
    }

    const decoded = Schema.decodeUnknownOption(BridgeTelemetryRequestSchema)(input.data)
    if (Option.isNone(decoded)) {
      postWorkerError({
        scope: input.scope,
        data: input.data,
        tag: "BridgeMessageError",
        message: "Invalid telemetry message"
      })
      return
    }

    const message = decoded.value
    if (message.target === "logs") {
      yield* input.current.telemetry.logs(message.query).pipe(
        Effect.tap((page) =>
          Effect.sync(() => {
            input.scope.postMessage({ type: "telemetry-logs", id: message.id, page })
          })
        ),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            input.scope.postMessage(toBridgeError(message.id, Cause.squash(cause)))
          })
        )
      )
      return
    }

    yield* input.current.telemetry.spans(message.query).pipe(
      Effect.tap((page) =>
        Effect.sync(() => {
          input.scope.postMessage({ type: "telemetry-spans", id: message.id, page })
        })
      ),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          input.scope.postMessage(toBridgeError(message.id, Cause.squash(cause)))
        })
      )
    )
  })

const runClearFiles = (input: ScopeWork & { readonly current: BrowserApp }) =>
  Effect.gen(function* () {
    const id = decodeWorkerId(input.data)
    if (Option.isNone(id)) return
    yield* input.current.clearFiles().pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          input.scope.postMessage({ type: "clear-files-result", id: id.value.id, result })
        })
      ),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          input.scope.postMessage(toBridgeError(id.value.id, Cause.squash(cause)))
        })
      )
    )
  })

const makeAbortController = () => new AbortController()

const runRequestWork = (input: RequestWork) =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownOption(BridgeRequestSchema)(input.data)
    if (Option.isNone(decoded)) {
      postWorkerError({
        scope: input.scope,
        data: input.data,
        tag: "BridgeMessageError",
        message: "Invalid request message"
      })
      return
    }
    const message = decoded.value
    const controller = makeAbortController()
    input.inflight.set(message.id, controller)
    yield* runRequest({
      scope: input.scope,
      current: input.current,
      message,
      controller
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          input.scope.postMessage(toBridgeError(message.id, Cause.squash(cause)))
        })
      ),
      Effect.ensuring(
        Effect.sync(() => {
          input.inflight.delete(message.id)
        })
      )
    )
  })

const runDispose = (input: { readonly scope: WorkerScope; readonly current: BrowserApp | undefined }) =>
  Effect.gen(function* () {
    if (input.current !== undefined) yield* input.current.dispose()
    input.scope.postMessage({ type: "closed" })
  })

const postBootError = (scope: WorkerScope, error: unknown) => {
  scope.postMessage({
    type: "error",
    error: {
      tag: errorTag(error),
      message: errorText(error)
    }
  })
}

const boot = (input: {
  readonly scope: WorkerScope
  readonly options: RequestWorkerOptions
  readonly init: BrowserWorkerInit
  readonly state: WorkerState
}) => {
  const state = input.state
  return Effect.gen(function* () {
    if (state.booting !== undefined) return
    const bootCell = yield* Deferred.make<BrowserApp, BrowserBootError>()
    state.booting = bootCell
    const proceedCell = yield* Deferred.make<void>()
    state.proceed = proceedCell
    const created = yield* Effect.promise(() => Promise.resolve(input.options.build(input.init)))
    state.app = created
    input.scope.postMessage({
      type: "database-kind",
      kind: created.databaseKind,
      hasFiles: created.hasFiles === true
    })
    yield* Deferred.await(proceedCell)
    const version = state.draining ? undefined : yield* created.start()
    input.scope.postMessage({
      type: "ready",
      ...(version === undefined ? {} : { databaseVersion: version })
    })
    state.booted = true
    yield* Deferred.succeed(bootCell, created)
  }).pipe(
    Effect.catchCause((cause) => {
      const squashed = Cause.squash(cause)
      postBootError(input.scope, squashed)
      if (state.booting === undefined) return Effect.void
      return Deferred.fail(state.booting, new BrowserBootError({ message: errorText(squashed) }))
    })
  )
}

const toInit = (value: {
  readonly appId: string
  readonly databaseName?: string | undefined
  readonly databaseKind?: string | undefined
  readonly locked?: boolean | undefined
  readonly port?: unknown
  readonly maxUploadBytes?: number | undefined
  readonly maxStoreBytes?: number | undefined
}): BrowserWorkerInit => {
  const port = readPort(value.port)
  return {
    appId: value.appId,
    ...(value.databaseName === undefined ? {} : { databaseName: value.databaseName }),
    ...(value.databaseKind === undefined ? {} : { databaseKind: value.databaseKind }),
    ...(value.locked === undefined ? {} : { locked: value.locked }),
    ...(port === undefined ? {} : { port }),
    ...(value.maxUploadBytes === undefined ? {} : { maxUploadBytes: value.maxUploadBytes }),
    ...(value.maxStoreBytes === undefined ? {} : { maxStoreBytes: value.maxStoreBytes })
  }
}

interface WorkerState {
  app: BrowserApp | undefined
  booting: Deferred.Deferred<BrowserApp, BrowserBootError> | undefined
  proceed: Deferred.Deferred<void> | undefined
  booted: boolean
  draining: boolean
}

const requestWorkerProgram = (scope: WorkerScope, options: RequestWorkerOptions) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Effect.Effect<void>>()
    const inflight = new Map<number, AbortController>()
    const state: WorkerState = {
      app: undefined,
      booting: undefined,
      proceed: undefined,
      booted: false,
      draining: false
    }

    const offer = (work: Effect.Effect<void>) => {
      Queue.offerUnsafe(queue, work)
    }

    const completeProceed = () => {
      const proceed = state.proceed
      if (proceed === undefined) return
      Deferred.doneUnsafe(proceed, Exit.succeed(undefined))
    }

    const dispatch = (data: unknown) => {
      const typeOption = decodeWorkerType(data)
      const type = Option.isSome(typeOption) ? typeOption.value.type : undefined

      const init = decodeWorkerInit(data)
      if (Option.isSome(init)) {
        offer(boot({ scope, options, init: toInit(init.value), state }))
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
        completeProceed()
        return
      }

      const cancel = decodeWorkerCancel(data)
      if (Option.isSome(cancel)) {
        inflight.get(cancel.value.id)?.abort()
        return
      }

      if (Option.isSome(decodeWorkerDrain(data))) {
        state.draining = true
        completeProceed()
        offer(
          Effect.suspend(() =>
            runDispose({ scope, current: state.booted ? state.app : undefined })
          )
        )
        return
      }

      const id = decodeWorkerId(data)

      if (state.draining) {
        if (Option.isNone(id)) return
        scope.postMessage({
          type: "error",
          id: id.value.id,
          error: { tag: "BrowserDisposedError", message: "The browser worker is draining." }
        })
        return
      }

      if (type === "telemetry" || type === "telemetry-maintain") {
        offer(
          Effect.suspend(() =>
            state.app === undefined
              ? Effect.sync(() => {
                  postWorkerError({
                    scope,
                    data,
                    tag: "BrowserBootError",
                    message: "The telemetry worker is not ready."
                  })
                })
              : runTelemetry({ scope, data, current: state.app })
          )
        )
        return
      }

      if (type === "clear-files") {
        offer(
          Effect.suspend(() =>
            state.app === undefined
              ? Effect.sync(() => {
                  postWorkerError({
                    scope,
                    data,
                    tag: "BrowserBootError",
                    message: "The request worker is not ready."
                  })
                })
              : runClearFiles({ scope, data, current: state.app })
          )
        )
        return
      }

      offer(
        Effect.suspend(() =>
          state.app === undefined
            ? Effect.void
            : runRequestWork({ scope, data, current: state.app, inflight })
        )
      )
    }

    scope.onmessage = (event: MessageEvent) => {
      dispatch(event.data)
    }

    return yield* Effect.forever(
      Effect.flatMap(Queue.take(queue), (work) => Effect.ignoreCause(work))
    )
  })

/**
 * Wire a `BrowserApp` to a dedicated worker's message port.
 *
 * Handles init, request, cancel, and drain. One request per app instance is
 * allowed: work is serialized through an Effect queue so a second write cannot
 * race the first. Cancellation aborts the matching `Request` signal.
 */
export const startRequestWorker = (scope: WorkerScope, options: RequestWorkerOptions) => {
  runBrowserProgram(requestWorkerProgram(scope, options))
}
