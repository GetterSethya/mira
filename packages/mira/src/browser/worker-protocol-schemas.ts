/**
 * The control-message schemas, built once at module load.
 *
 * The decoders in `worker-protocol.ts` are hoisted from these schemas, so a
 * page message pays one decode, not one schema construction. The inbound
 * schemas are strict: a wrong-typed control field is rejected. The outbound
 * schemas keep the enrichment fields as `Unknown`, because the page must still
 * read a `ready` with a numeric version, a boot `error` with a string payload,
 * and a `database-kind` with a wrong-typed `hasFiles`. The page applies the old
 * coercions to the raw values.
 */
import { Schema } from "effect"

export const WorkerInitSchema = Schema.Struct({
  type: Schema.Literal("init"),
  appId: Schema.String,
  databaseName: Schema.optional(Schema.String),
  databaseKind: Schema.optional(Schema.String),
  locked: Schema.optional(Schema.Boolean),
  maxUploadBytes: Schema.optional(Schema.Finite),
  maxStoreBytes: Schema.optional(Schema.Finite),
  port: Schema.optional(Schema.Unknown)
})

export const WorkerProceedSchema = Schema.Struct({ type: Schema.Literal("proceed") })

export const WorkerCancelSchema = Schema.Struct({
  type: Schema.Literal("cancel"),
  id: Schema.Finite
})

export const WorkerDrainSchema = Schema.Struct({ type: Schema.Literal("drain") })

export const WorkerIdSchema = Schema.Struct({ id: Schema.Finite })

export const WorkerAppIdSchema = Schema.Struct({ appId: Schema.String })

export const WorkerTypeSchema = Schema.Struct({ type: Schema.optional(Schema.String) })

export const SqliteWorkerInitSchema = Schema.Struct({
  databaseName: Schema.optional(Schema.Unknown),
  port: Schema.optional(Schema.Unknown)
})

export const WorkerDatabaseKindSchema = Schema.Struct({
  type: Schema.Literal("database-kind"),
  kind: Schema.optional(Schema.Unknown),
  hasFiles: Schema.optional(Schema.Unknown)
})

export const WorkerReadySchema = Schema.Struct({
  type: Schema.Literal("ready"),
  databaseVersion: Schema.optional(Schema.Unknown)
})

export const WorkerClosedSchema = Schema.Struct({ type: Schema.Literal("closed") })

export const WorkerErrorSchema = Schema.Struct({
  type: Schema.Literal("error"),
  id: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown)
})

export const WorkerOutboundSchema = Schema.Union([
  WorkerDatabaseKindSchema,
  WorkerReadySchema,
  WorkerClosedSchema,
  WorkerErrorSchema
])

export const WorkerErrorFieldSchema = Schema.Struct({
  tag: Schema.optional(Schema.Unknown),
  message: Schema.optional(Schema.Unknown),
  status: Schema.optional(Schema.Unknown)
})
