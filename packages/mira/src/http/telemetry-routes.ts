import type { FilterNode } from "@gettersethya/mira-client"
import { FilterNodeSchema } from "@gettersethya/mira-client"
import { Data, Effect, Option, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"

import { TelemetryFlush } from "@/telemetry/core.js"
import { type TelemetryListQuery, TelemetryStore } from "@/telemetry/store.js"

class FilterParseError extends Data.TaggedError("FilterParseError")<{ message: string }> {}

const FilterNodeFromJson = Schema.fromJsonString(FilterNodeSchema)

function parseFilterParam(url: URL): Effect.Effect<Option.Option<FilterNode>, FilterParseError> {
  const raw = url.searchParams.get("filter")
  if (raw === null) return Effect.succeedNone

  return Schema.decodeEffect(FilterNodeFromJson)(raw).pipe(
    Effect.mapError((error) => new FilterParseError({ message: `filter: ${error.message}` })),
    Effect.asSome
  )
}

function notConfiguredResponse() {
  return HttpServerResponse.jsonUnsafe({
    logs: [],
    total: 0,
    limit: 0,
    nextCursor: null,
    error: "Telemetry storage is not configured. Use makeTelemetryLayer() and restart the app."
  })
}

const spanDisabledResponse = () => HttpServerResponse.jsonUnsafe({ spans: [], total: 0, limit: 0, nextCursor: null })

const MAX_SPAN_ROWS_PER_PAGE = 2_000

const readUnavailableResponse = () =>
  HttpServerResponse.jsonUnsafe(
    {
      error: "telemetry_read_unavailable",
      message: "The configured telemetry store does not expose reads."
    },
    { status: 503 }
  )

/**
 * Wait for the telemetry core to persist buffered rows.
 *
 * The core owns the queues, so the route asks its flush service instead of
 * guessing a delay. A console-only layer has no flush service and no store.
 */
const flushTelemetry = Effect.gen(function* () {
  const flushOpt = yield* Effect.serviceOption(TelemetryFlush)
  if (Option.isSome(flushOpt)) yield* flushOpt.value.flush
})

const listQuery = (
  limit: number,
  after: number | null,
  filter: FilterNode | null,
  traceId: string | null
): TelemetryListQuery => ({ limit, after, filter, traceId })

export const telemetryLogsRoute = Effect.gen(function* () {
  const storeOpt = yield* Effect.serviceOption(TelemetryStore)
  if (Option.isNone(storeOpt)) return notConfiguredResponse()
  const read = storeOpt.value.read
  if (read === null) return readUnavailableResponse()

  const req = yield* HttpServerRequest.HttpServerRequest
  const url = new URL(req.url, "http://localhost")

  const rawLimit = Number(url.searchParams.get("limit") ?? "100")
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(Math.trunc(rawLimit), 1000)) : 100
  const afterParam = url.searchParams.get("after")
  const rawAfter = afterParam !== null && afterParam !== "" ? Number(afterParam) : null
  const after = rawAfter !== null && Number.isSafeInteger(rawAfter) && rawAfter >= 0 ? rawAfter : null

  const filterOpt = yield* parseFilterParam(url)
  yield* flushTelemetry
  const page = yield* read.listLogs(listQuery(limit, after, Option.getOrNull(filterOpt), null))

  return HttpServerResponse.jsonUnsafe({
    logs: page.items,
    total: page.total,
    limit,
    nextCursor: page.nextCursor
  })
}).pipe(
  Effect.catchTags({
    TelemetryFlushTimeoutError: (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: "telemetry_flush_timeout", logs: error.logs, spans: error.spans },
          { status: 504 }
        )
      ),
    FilterParseError: (error) =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error.message }, { status: 400 })),
    ValidationError: (error) =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error.issues.join(", ") }, { status: 400 }))
  })
)

export const telemetrySpansRoute = Effect.gen(function* () {
  const storeOpt = yield* Effect.serviceOption(TelemetryStore)
  if (Option.isNone(storeOpt)) return spanDisabledResponse()
  const read = storeOpt.value.read
  if (read === null) return readUnavailableResponse()

  const req = yield* HttpServerRequest.HttpServerRequest
  const url = new URL(req.url, "http://localhost")

  const rawLimit = Number(url.searchParams.get("limit") ?? "50")
  const limit = Math.max(1, Math.min(Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 50, 200))
  const afterParam = url.searchParams.get("after")
  const rawAfter = afterParam !== null && afterParam !== "" ? Number(afterParam) : null
  const after = rawAfter !== null && Number.isSafeInteger(rawAfter) && rawAfter >= 0 ? rawAfter : null
  const traceId = url.searchParams.get("traceId")

  if (traceId !== null) {
    yield* flushTelemetry
    const page = yield* read.listSpans(listQuery(limit, null, null, traceId))
    return HttpServerResponse.jsonUnsafe({
      spans: page.items.slice(0, Math.min(limit, MAX_SPAN_ROWS_PER_PAGE)),
      total: page.total,
      limit,
      nextCursor: page.nextCursor
    })
  }

  const filterOpt = yield* parseFilterParam(url)
  yield* flushTelemetry
  const page = yield* read.listSpans(listQuery(limit, after, Option.getOrNull(filterOpt), null))

  return HttpServerResponse.jsonUnsafe({
    spans: page.items.slice(0, Math.min(limit, MAX_SPAN_ROWS_PER_PAGE)),
    total: page.total,
    limit,
    nextCursor: page.nextCursor
  })
}).pipe(
  Effect.catchTags({
    TelemetryFlushTimeoutError: (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: "telemetry_flush_timeout", logs: error.logs, spans: error.spans },
          { status: 504 }
        )
      ),
    FilterParseError: (error) =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error.message }, { status: 400 })),
    ValidationError: (error) =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error.issues.join(", ") }, { status: 400 }))
  })
)

/**
 * Manual retention for hosts without the daily cleanup cron.
 *
 * One call performs a single bounded retention batch. It runs on the shared
 * SQL connection, so a caller should not hammer it.
 */
export const telemetryMaintainRoute = Effect.gen(function* () {
  const storeOpt = yield* Effect.serviceOption(TelemetryStore)
  if (Option.isNone(storeOpt)) {
    return HttpServerResponse.jsonUnsafe({ error: "not_configured" }, { status: 503 })
  }
  if (storeOpt.value.read === null) {
    return HttpServerResponse.jsonUnsafe({ error: "telemetry_read_unavailable" }, { status: 503 })
  }

  const req = yield* HttpServerRequest.HttpServerRequest
  const url = new URL(req.url, "http://localhost")
  const rawDays = url.searchParams.get("olderThanDays")
  const parsedDays = rawDays === null || rawDays === "" ? 30 : Number(rawDays)
  if (!Number.isFinite(parsedDays) || parsedDays < 0 || parsedDays > 36_500) {
    return HttpServerResponse.jsonUnsafe(
      { error: "olderThanDays must be a finite number between 0 and 36500" },
      { status: 400 }
    )
  }
  const olderThanDays = parsedDays

  yield* flushTelemetry
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000).toISOString()
  const deleted = yield* storeOpt.value.deleteOlderThan(cutoff, { maxBatches: 1 })

  return HttpServerResponse.jsonUnsafe({
    logs: deleted.logs,
    spans: deleted.spans,
    olderThanDays
  })
}).pipe(
  Effect.catchTags({
    TelemetryFlushTimeoutError: (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: "telemetry_flush_timeout", logs: error.logs, spans: error.spans },
          { status: 504 }
        )
      ),
    TelemetryQuotaExceededError: (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: "quota_exceeded", tag: error._tag, operation: error.operation },
          { status: 507 }
        )
      ),
    TelemetryStoreError: (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: "telemetry_store", tag: error._tag, operation: error.operation },
          { status: 500 }
        )
      )
  })
)
