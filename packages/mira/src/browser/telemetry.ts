import type { FilterNode } from "@gettersethya/mira-client"
import { FilterNodeSchema } from "@gettersethya/mira-client"
import { Effect, Option, Schema } from "effect"

import type { TelemetryDeleteResult, TelemetryLogPage, TelemetrySpanPage } from "@/telemetry/store.js"
import { TelemetryLogRowsSchema, TelemetrySpanRowsSchema } from "@/telemetry/wire.js"

import {
  BrowserTelemetryQuotaError,
  BrowserTelemetryRequestError,
  BrowserTelemetryUnavailableError
} from "./host.js"

/** Page-safe telemetry query, structurally compatible with the store type. */
export interface BrowserTelemetryQuery {
  readonly limit: number
  readonly after: number | null
  readonly filter: FilterNode | null
  readonly traceId: string | null
}

/** Synthetic origin for requests that never leave the tab. */
export const TELEMETRY_ORIGIN = "https://mira.local"

export const DEFAULT_LOG_LIMIT = 100
export const DEFAULT_SPAN_LIMIT = 50
export const DEFAULT_RETENTION_DAYS = 30

export const LOG_QUERY: BrowserTelemetryQuery = {
  limit: DEFAULT_LOG_LIMIT,
  after: null,
  filter: null,
  traceId: null
}

export const SPAN_QUERY: BrowserTelemetryQuery = {
  limit: DEFAULT_SPAN_LIMIT,
  after: null,
  filter: null,
  traceId: null
}

export const resolveTelemetryQuery = (
  query: Partial<BrowserTelemetryQuery> | undefined,
  base: BrowserTelemetryQuery
): BrowserTelemetryQuery => ({
  limit: query?.limit ?? base.limit,
  after: query?.after ?? base.after,
  filter: query?.filter ?? base.filter,
  traceId: query?.traceId ?? base.traceId
})

const LogsResponseSchema = Schema.Struct({
  logs: TelemetryLogRowsSchema,
  total: Schema.Finite,
  limit: Schema.Finite,
  nextCursor: Schema.NullOr(Schema.Finite)
})

const SpansResponseSchema = Schema.Struct({
  spans: TelemetrySpanRowsSchema,
  total: Schema.Finite,
  limit: Schema.Finite,
  nextCursor: Schema.NullOr(Schema.Finite)
})

const decodeLogsBody = Schema.decodeUnknownSync(Schema.fromJsonString(LogsResponseSchema))
const decodeSpansBody = Schema.decodeUnknownSync(Schema.fromJsonString(SpansResponseSchema))
const decodeMaintainBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      logs: Schema.Finite,
      spans: Schema.Finite,
      olderThanDays: Schema.optional(Schema.Finite)
    })
  )
)
const decodeErrorBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.String,
      tag: Schema.optional(Schema.String),
      operation: Schema.optional(Schema.String)
    })
  )
)
const encodeFilter = Schema.encodeSync(Schema.fromJsonString(FilterNodeSchema))

export const toLogPage = (body: string): TelemetryLogPage => {
  const decoded = decodeLogsBody(body)
  return { items: decoded.logs, total: decoded.total, nextCursor: decoded.nextCursor }
}

export const toSpanPage = (body: string): TelemetrySpanPage => {
  const decoded = decodeSpansBody(body)
  return { items: decoded.spans, total: decoded.total, nextCursor: decoded.nextCursor }
}

export const toMaintainResult = (body: string): TelemetryDeleteResult => {
  const decoded = decodeMaintainBody(body)
  return { logs: decoded.logs, spans: decoded.spans }
}

/** Build the private telemetry URL. `query` is already resolved by the caller. */
export const telemetryUrl = (
  path: "logs" | "spans" | "maintain",
  query?: BrowserTelemetryQuery,
  olderThanDays?: number
) => {
  const url = new URL(`/__mira/telemetry/${path}`, TELEMETRY_ORIGIN)
  if (query !== undefined) {
    url.searchParams.set("limit", String(query.limit))
    if (query.after !== null) url.searchParams.set("after", String(query.after))
    if (query.filter !== null) url.searchParams.set("filter", encodeFilter(query.filter))
    if (query.traceId !== null) url.searchParams.set("traceId", query.traceId)
  }
  if (olderThanDays !== undefined) {
    url.searchParams.set("olderThanDays", String(olderThanDays))
  }
  return url.toString()
}

/** Convert a failed internal telemetry response into a tagged browser error. */
export const telemetryFailure = (response: Response) =>
  Effect.gen(function* () {
    const text = yield* Effect.promise(() => response.text())
    const decoded = decodeErrorBody(text)
    const detail = Option.isSome(decoded) ? decoded.value.error : "telemetry request failed"
    const tag = Option.isSome(decoded) ? decoded.value.tag : undefined
    const message = `${detail} (${response.status})`

    if (tag === "TelemetryQuotaExceededError" || response.status === 507) {
      return new BrowserTelemetryQuotaError({ message })
    }
    if (response.status === 503) {
      return new BrowserTelemetryUnavailableError({ message })
    }
    return new BrowserTelemetryRequestError({ message, status: response.status })
  })


/** Rehydrate a bridge error tag for a page-side telemetry caller. */
export const telemetryClientError = (tag: string | undefined, message: string, status = 500) => {
  if (tag === "BrowserTelemetryQuotaError" || tag === "TelemetryQuotaExceededError") {
    return new BrowserTelemetryQuotaError({ message })
  }
  if (tag === "BrowserTelemetryUnavailableError") {
    return new BrowserTelemetryUnavailableError({ message })
  }
  if (tag === "BrowserTelemetryRequestError") {
    return new BrowserTelemetryRequestError({ message, status })
  }
  return undefined
}
