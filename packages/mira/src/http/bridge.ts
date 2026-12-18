import { Data, Effect, Option, Schema } from "effect"

import { errorMessage, errorTag } from "@/errors/cause.js"
import {
  TelemetryDeleteResultSchema,
  TelemetryLogPageSchema,
  TelemetryQuerySchema,
  TelemetrySpanPageSchema
} from "@/telemetry/wire.js"

/**
 * Message contract between the page and the request worker.
 *
 * A `Request` object is not structured-cloneable, so the page sends the method,
 * URL, header list, and body separately and the worker rebuilds a `Request`.
 * Headers travel as an array of pairs so duplicate and case-insensitive names
 * survive the hop. Bodies always travel as `Uint8Array` in both directions; a
 * text body that is decoded and re-encoded would lose invalid UTF-8 bytes.
 */

/** Hard body limit enforced on both sides of the bridge. */
export const MAX_BRIDGE_BODY_BYTES = 10 * 1024 * 1024

const HeaderList = Schema.Array(Schema.Tuple([Schema.String, Schema.String]))

export const BridgeRequestSchema = Schema.Struct({
  type: Schema.optional(Schema.Literal("request")),
  id: Schema.Finite,
  method: Schema.String,
  url: Schema.String,
  headers: HeaderList,
  body: Schema.optional(Schema.Unknown)
})

export const BridgeCancelSchema = Schema.Struct({
  type: Schema.Literal("cancel"),
  id: Schema.Finite
})

export const BridgeDrainSchema = Schema.Struct({
  type: Schema.Literal("drain")
})

export const BridgeTelemetryRequestSchema = Schema.Struct({
  type: Schema.Literal("telemetry"),
  id: Schema.Finite,
  target: Schema.Literals(["logs", "spans"]),
  query: TelemetryQuerySchema
})

export const BridgeTelemetryMaintainSchema = Schema.Struct({
  type: Schema.Literal("telemetry-maintain"),
  id: Schema.Finite,
  olderThanDays: Schema.Finite
})

/**
 * Page request to delete every file in the app's file namespace. It runs on the
 * worker's serial queue so it cannot race an upload or the usage walk.
 */
export const BridgeClearFilesSchema = Schema.Struct({
  type: Schema.Literal("clear-files"),
  id: Schema.Finite
})

export const BridgeClearFilesResultSchema = Schema.Struct({
  type: Schema.Literal("clear-files-result"),
  id: Schema.Finite,
  result: Schema.Struct({ deleted: Schema.Finite })
})

export const BridgeTelemetryLogsResultSchema = Schema.Struct({
  type: Schema.Literal("telemetry-logs"),
  id: Schema.Finite,
  page: TelemetryLogPageSchema
})

export const BridgeTelemetrySpansResultSchema = Schema.Struct({
  type: Schema.Literal("telemetry-spans"),
  id: Schema.Finite,
  page: TelemetrySpanPageSchema
})

export const BridgeTelemetryMaintainResultSchema = Schema.Struct({
  type: Schema.Literal("telemetry-maintain-result"),
  id: Schema.Finite,
  result: TelemetryDeleteResultSchema
})

export const BridgeInboundSchema = Schema.Union([
  BridgeRequestSchema,
  BridgeCancelSchema,
  BridgeDrainSchema,
  BridgeTelemetryRequestSchema,
  BridgeTelemetryMaintainSchema,
  BridgeClearFilesSchema
])

export const BridgeResponseSchema = Schema.Struct({
  type: Schema.Literal("response"),
  id: Schema.Finite,
  status: Schema.Finite,
  statusText: Schema.optional(Schema.String),
  headers: HeaderList,
  body: Schema.optional(Schema.Unknown),
  /** The file namespace changed during this request. */
  filesPresent: Schema.optional(Schema.Boolean)
})

export const BridgeErrorSchema = Schema.Struct({
  type: Schema.Literal("error"),
  id: Schema.Finite,
  error: Schema.Struct({
    tag: Schema.String,
    message: Schema.String,
    status: Schema.optional(Schema.Finite)
  })
})

export const BridgeOutboundSchema = Schema.Union([
  BridgeResponseSchema,
  BridgeErrorSchema,
  BridgeTelemetryLogsResultSchema,
  BridgeTelemetrySpansResultSchema,
  BridgeTelemetryMaintainResultSchema,
  BridgeClearFilesResultSchema
])

export type BridgeRequest = Schema.Schema.Type<typeof BridgeRequestSchema>
export type BridgeCancel = Schema.Schema.Type<typeof BridgeCancelSchema>
export type BridgeDrain = Schema.Schema.Type<typeof BridgeDrainSchema>
export type BridgeTelemetryRequest = Schema.Schema.Type<typeof BridgeTelemetryRequestSchema>
export type BridgeTelemetryMaintain = Schema.Schema.Type<typeof BridgeTelemetryMaintainSchema>
export type BridgeClearFiles = Schema.Schema.Type<typeof BridgeClearFilesSchema>
export type BridgeInbound = Schema.Schema.Type<typeof BridgeInboundSchema>
export type BridgeResponse = Schema.Schema.Type<typeof BridgeResponseSchema>
export type BridgeError = Schema.Schema.Type<typeof BridgeErrorSchema>
export type BridgeTelemetryLogsResult = Schema.Schema.Type<typeof BridgeTelemetryLogsResultSchema>
export type BridgeTelemetrySpansResult = Schema.Schema.Type<typeof BridgeTelemetrySpansResultSchema>
export type BridgeTelemetryMaintainResult = Schema.Schema.Type<
  typeof BridgeTelemetryMaintainResultSchema
>
export type BridgeClearFilesResult = Schema.Schema.Type<typeof BridgeClearFilesResultSchema>
export type BridgeOutbound = Schema.Schema.Type<typeof BridgeOutboundSchema>

export class BridgeBodyTooLargeError extends Data.TaggedError("BridgeBodyTooLargeError")<{
  readonly size: number
  readonly limit: number
}> {}

export class BridgeMessageError extends Data.TaggedError("BridgeMessageError")<{
  readonly message: string
}> {}

export class BridgeWorkerError extends Data.TaggedError("BridgeWorkerError")<{
  readonly tag: string
  readonly message: string
}> {}

export class BrowserBootError extends Data.TaggedError("BrowserBootError")<{
  readonly message: string
}> {}

export class BrowserLockUnavailableError extends Data.TaggedError("BrowserLockUnavailableError")<{
  readonly message: string
}> {}

export class BrowserOriginError extends Data.TaggedError("BrowserOriginError")<{
  readonly message: string
}> {}

export class BrowserRequestTimeoutError extends Data.TaggedError("BrowserRequestTimeoutError")<{
  readonly message: string
}> {}

export class BrowserRequestAbortedError extends Data.TaggedError("BrowserRequestAbortedError")<{
  readonly message: string
}> {}

export class BrowserDisposedError extends Data.TaggedError("BrowserDisposedError")<{
  readonly message: string
}> {}

export const decodeInbound = Schema.decodeUnknownEffect(BridgeInboundSchema)
export const decodeOutbound = Schema.decodeUnknownEffect(BridgeOutboundSchema)

// The bridge carries bytes as `Uint8Array` in both directions. Schema decodes
// that to a plain array, which loses the byte view, so this brand check stays.
const isBinaryBody = (value: unknown): value is Uint8Array => value instanceof Uint8Array

const toHeadersInit = (headers: ReadonlyArray<readonly [string, string]>) => {
  const init: Array<[string, string]> = []
  for (const entry of headers) init.push([entry[0], entry[1]])
  return init
}

/**
 * The one byte-carrying path shared by the request and response codecs.
 *
 * Returns a fresh array with the same bytes, or rejects a body over the
 * transport cap. `encodeRequest`, `decodeRequest`, `encodeResponse`, and
 * `decodeResponse` all route their body through this helper so a text, JSON,
 * multipart, or binary body crosses the bridge exactly.
 */
export const copyBody = (body: Uint8Array) => {
  if (body.byteLength > MAX_BRIDGE_BODY_BYTES) {
    throw new BridgeBodyTooLargeError({
      size: body.byteLength,
      limit: MAX_BRIDGE_BODY_BYTES
    })
  }
  const copy = new Uint8Array(body.byteLength)
  copy.set(body)
  return copy
}

const isBodyTooLarge = (value: unknown): value is BridgeBodyTooLargeError =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  value._tag === "BridgeBodyTooLargeError"

/** Keep the cap as a typed failure; any other throw is a bridge message error. */
const copyBodyEffect = (body: Uint8Array) =>
  Effect.try({
    try: () => copyBody(body),
    catch: (cause) =>
      isBodyTooLarge(cause)
        ? cause
        : new BridgeMessageError({ message: errorMessage(cause) })
  })

/**
 * Split a `Request` into a cloneable message. Every body is carried as bytes so
 * text and JSON survive the hop exactly, including invalid UTF-8.
 */
export const encodeRequest = (id: number, request: Request) =>
  Effect.gen(function* () {
    const headers: Array<readonly [string, string]> = []
    request.headers.forEach((value, key) => {
      headers.push([key, value])
    })

    if (request.body === null || request.method === "GET" || request.method === "HEAD") {
      return { id, method: request.method, url: request.url, headers }
    }

    const buffer = yield* Effect.promise(() => request.arrayBuffer())
    return {
      id,
      method: request.method,
      url: request.url,
      headers,
      body: yield* copyBodyEffect(new Uint8Array(buffer))
    }
  })

/** Rebuild a `Request` inside the worker. */
export const decodeRequest = (message: BridgeRequest, signal?: AbortSignal) => {
  const body = message.body
  const headers = toHeadersInit(message.headers)
  if (body === undefined) {
    return new Request(message.url, {
      method: message.method,
      headers,
      ...(signal === undefined ? {} : { signal })
    })
  }
  if (!isBinaryBody(body)) {
    throw new BridgeMessageError({ message: "Bridge request body must be a Uint8Array" })
  }
  return new Request(message.url, {
    method: message.method,
    headers,
    body: copyBody(body),
    ...(signal === undefined ? {} : { signal })
  })
}

/** Serialize a `Response` for the page. Bodies are always bytes. */
export const encodeResponse = (
  id: number,
  response: Response
): Effect.Effect<BridgeResponse, BridgeBodyTooLargeError | BridgeMessageError> =>
  Effect.gen(function* () {
    const headers: Array<readonly [string, string]> = []
    response.headers.forEach((value, key) => {
      headers.push([key, value])
    })

    const status = response.status
    if (status === 204 || status === 304 || response.body === null) {
      return { type: "response", id, status, statusText: response.statusText, headers }
    }

    const buffer = yield* Effect.promise(() => response.arrayBuffer())
    return {
      type: "response",
      id,
      status,
      statusText: response.statusText,
      headers,
      body: yield* copyBodyEffect(new Uint8Array(buffer))
    }
  })

/** Rebuild the page-side `Response`. */
export const decodeResponse = (message: BridgeResponse) => {
  const body = message.body
  if (body !== undefined && !isBinaryBody(body)) {
    throw new BridgeMessageError({ message: "Bridge response body must be a Uint8Array" })
  }
  const init = isBinaryBody(body) ? copyBody(body) : undefined
  return new Response(init, {
    status: message.status,
    statusText: message.statusText ?? "",
    headers: toHeadersInit(message.headers)
  })
}

const TaggedErrorEnvelopeSchema = Schema.Struct({
  _tag: Schema.String,
  message: Schema.String,
  status: Schema.optional(Schema.Unknown)
})

const decodeTaggedErrorEnvelope = Schema.decodeUnknownOption(TaggedErrorEnvelopeSchema)

/** Convert a thrown value into the bridge error envelope. */
export const toBridgeError = (id: number, error: unknown): BridgeError => {
  const tagged = decodeTaggedErrorEnvelope(error)
  if (Option.isSome(tagged)) {
    const status = tagged.value.status
    return {
      type: "error",
      id,
      error: {
        tag: tagged.value._tag,
        message: tagged.value.message,
        ...(typeof status === "number" ? { status } : {})
      }
    }
  }
  return { type: "error", id, error: { tag: errorTag(error), message: errorMessage(error) } }
}
