import { Data, Schema } from "effect"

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
 * survive the hop. Bodies are a string for text/JSON or a `Uint8Array` for
 * binary payloads; streaming is not supported.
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
  BridgeTelemetryMaintainSchema
])

export const BridgeResponseSchema = Schema.Struct({
  type: Schema.Literal("response"),
  id: Schema.Finite,
  status: Schema.Finite,
  statusText: Schema.optional(Schema.String),
  headers: HeaderList,
  body: Schema.optional(Schema.Unknown)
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
  BridgeTelemetryMaintainResultSchema
])

export type BridgeRequest = Schema.Schema.Type<typeof BridgeRequestSchema>
export type BridgeCancel = Schema.Schema.Type<typeof BridgeCancelSchema>
export type BridgeDrain = Schema.Schema.Type<typeof BridgeDrainSchema>
export type BridgeTelemetryRequest = Schema.Schema.Type<typeof BridgeTelemetryRequestSchema>
export type BridgeTelemetryMaintain = Schema.Schema.Type<typeof BridgeTelemetryMaintainSchema>
export type BridgeInbound = Schema.Schema.Type<typeof BridgeInboundSchema>
export type BridgeResponse = Schema.Schema.Type<typeof BridgeResponseSchema>
export type BridgeError = Schema.Schema.Type<typeof BridgeErrorSchema>
export type BridgeTelemetryLogsResult = Schema.Schema.Type<typeof BridgeTelemetryLogsResultSchema>
export type BridgeTelemetrySpansResult = Schema.Schema.Type<typeof BridgeTelemetrySpansResultSchema>
export type BridgeTelemetryMaintainResult = Schema.Schema.Type<
  typeof BridgeTelemetryMaintainResultSchema
>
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

const isBinaryBody = (value: unknown): value is Uint8Array => value instanceof Uint8Array

const toHeadersInit = (headers: ReadonlyArray<readonly [string, string]>) => {
  const init: Array<[string, string]> = []
  for (const entry of headers) init.push([entry[0], entry[1]])
  return init
}

const toBodyInit = (body: string | Uint8Array) => {
  if (typeof body === "string") return body
  const copy = new Uint8Array(body.byteLength)
  copy.set(body)
  return copy
}

const contentLength = (body: string | Uint8Array) =>
  typeof body === "string" ? new TextEncoder().encode(body).byteLength : body.byteLength

/**
 * Split a `Request` into a cloneable message. Text bodies stay strings so JSON
 * does not take a binary round trip; everything else is sent as bytes.
 */
export const encodeRequest = async (id: number, request: Request) => {
  const headers: Array<readonly [string, string]> = []
  request.headers.forEach((value, key) => {
    headers.push([key, value])
  })

  if (request.body === null || request.method === "GET" || request.method === "HEAD") {
    return { id, method: request.method, url: request.url, headers }
  }

  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.byteLength > MAX_BRIDGE_BODY_BYTES) {
    throw new BridgeBodyTooLargeError({ size: bytes.byteLength, limit: MAX_BRIDGE_BODY_BYTES })
  }
  const contentType = request.headers.get("content-type") ?? ""
  const body = contentType.includes("json") || contentType.startsWith("text/")
    ? new TextDecoder().decode(bytes)
    : bytes
  return { id, method: request.method, url: request.url, headers, body }
}

/** Rebuild a `Request` inside the worker. */
export const decodeRequest = (message: BridgeRequest, signal?: AbortSignal): Request => {
  const body = message.body
  const headers = toHeadersInit(message.headers)
  if (body === undefined) {
    return new Request(message.url, {
      method: message.method,
      headers,
      ...(signal === undefined ? {} : { signal })
    })
  }
  if (typeof body !== "string" && !isBinaryBody(body)) {
    throw new BridgeMessageError({ message: "Bridge request body must be a string or Uint8Array" })
  }
  if (contentLength(body) > MAX_BRIDGE_BODY_BYTES) {
    throw new BridgeBodyTooLargeError({ size: contentLength(body), limit: MAX_BRIDGE_BODY_BYTES })
  }
  return new Request(message.url, {
    method: message.method,
    headers,
    body: toBodyInit(body),
    ...(signal === undefined ? {} : { signal })
  })
}

/** Serialize a `Response` for the page. Binary bodies stay binary. */
export const encodeResponse = async (id: number, response: Response): Promise<BridgeResponse> => {
  const headers: Array<readonly [string, string]> = []
  response.headers.forEach((value, key) => {
    headers.push([key, value])
  })

  const status = response.status
  if (status === 204 || status === 304 || response.body === null) {
    return { type: "response", id, status, statusText: response.statusText, headers }
  }

  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > MAX_BRIDGE_BODY_BYTES) {
    throw new BridgeBodyTooLargeError({ size: bytes.byteLength, limit: MAX_BRIDGE_BODY_BYTES })
  }
  const contentType = response.headers.get("content-type") ?? ""
  const body = contentType.includes("json") || contentType.startsWith("text/")
    ? new TextDecoder().decode(bytes)
    : bytes
  return { type: "response", id, status, statusText: response.statusText, headers, body }
}

/** Rebuild the page-side `Response`. */
export const decodeResponse = (message: BridgeResponse): Response => {
  const body = message.body
  if (body !== undefined && typeof body !== "string" && !isBinaryBody(body)) {
    throw new BridgeMessageError({ message: "Bridge response body must be a string or Uint8Array" })
  }
  const init =
    typeof body === "string" ? body : isBinaryBody(body) ? toBodyInit(body) : undefined
  return new Response(init, {
    status: message.status,
    statusText: message.statusText ?? "",
    headers: toHeadersInit(message.headers)
  })
}

/** Convert a thrown value into the bridge error envelope. */
export const toBridgeError = (id: number, error: unknown): BridgeError => {
  if (typeof error === "object" && error !== null) {
    const tag = Reflect.get(error, "_tag")
    const message = Reflect.get(error, "message")
    const status = Reflect.get(error, "status")
    if (typeof tag === "string" && typeof message === "string") {
      return {
        type: "error",
        id,
        error: {
          tag,
          message,
          ...(typeof status === "number" ? { status } : {})
        }
      }
    }
  }
  if (error instanceof Error) {
    return { type: "error", id, error: { tag: error.name, message: error.message } }
  }
  return { type: "error", id, error: { tag: "Error", message: String(error) } }
}
