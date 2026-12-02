import { FilterNodeSchema } from "@gettersethya/mira-client"
import { Schema } from "effect"

/**
 * Page-safe telemetry wire schemas.
 *
 * This module has no SQL, migrator, or driver import. The bridge and the page
 * client use it; the worker also uses it to decode private-route JSON.
 */

export const TelemetryLogRowSchema = Schema.Struct({
  seqId: Schema.Finite,
  id: Schema.String,
  level: Schema.String,
  message: Schema.String,
  created: Schema.String,
  updated: Schema.String,
  traceId: Schema.NullOr(Schema.String),
  spanId: Schema.NullOr(Schema.String)
})

export const TelemetrySpanRowSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.NullOr(Schema.String),
  kind: Schema.String,
  durationMs: Schema.Finite,
  status: Schema.Literals(["ok", "error"]),
  error: Schema.NullOr(Schema.String),
  attributes: Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Finite, Schema.Boolean])
  ),
  created: Schema.String
})

export const TelemetryQuerySchema = Schema.Struct({
  limit: Schema.Finite,
  after: Schema.NullOr(Schema.Finite),
  filter: Schema.NullOr(FilterNodeSchema),
  traceId: Schema.NullOr(Schema.String)
})

export const TelemetryLogPageSchema = Schema.Struct({
  items: Schema.Array(TelemetryLogRowSchema),
  total: Schema.Finite,
  nextCursor: Schema.NullOr(Schema.Finite)
})

export const TelemetrySpanPageSchema = Schema.Struct({
  items: Schema.Array(TelemetrySpanRowSchema),
  total: Schema.Finite,
  nextCursor: Schema.NullOr(Schema.Finite)
})

export const TelemetryLogRowsSchema = Schema.Array(TelemetryLogRowSchema)
export const TelemetrySpanRowsSchema = Schema.Array(TelemetrySpanRowSchema)

export const TelemetryDeleteResultSchema = Schema.Struct({
  logs: Schema.Finite,
  spans: Schema.Finite
})

export type TelemetryQuery = Schema.Schema.Type<typeof TelemetryQuerySchema>
