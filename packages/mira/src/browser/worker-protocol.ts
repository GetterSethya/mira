/**
 * The control-message contract between the page and the request worker.
 *
 * The page and the worker can only send structured-cloneable values, so every
 * control message is decoded from `unknown` with Effect Schema. A wrong-typed
 * field returns `None` instead of being silently dropped. The one host brand
 * that Schema cannot express portably, `MessagePort`, stays in `readPort`.
 *
 * Each schema is built inside its decoder, so a broken schema is a call-time
 * failure the oracle can see, not a module-load failure.
 *
 * `src/browser/worker.ts`, `src/browser/client.ts`, and
 * `src/databases/sqlite-wasm-worker.ts` are the drivers for this module. The
 * oracle owns the pure decoders here.
 */
import { Schema } from "effect"

import { deepestMessage, errorMessage } from "@/errors/cause.js"

export { errorTag } from "@/errors/cause.js"

export const decodeWorkerInit = (value: unknown) =>
  Schema.decodeUnknownOption(
    Schema.Struct({
      type: Schema.Literal("init"),
      appId: Schema.String,
      databaseName: Schema.optional(Schema.String),
      databaseKind: Schema.optional(Schema.String),
      locked: Schema.optional(Schema.Boolean),
      maxUploadBytes: Schema.optional(Schema.Finite),
      maxStoreBytes: Schema.optional(Schema.Finite),
      port: Schema.optional(Schema.Unknown)
    })
  )(value)

export const decodeWorkerProceed = (value: unknown) =>
  Schema.decodeUnknownOption(Schema.Struct({ type: Schema.Literal("proceed") }))(value)

export const decodeWorkerCancel = (value: unknown) =>
  Schema.decodeUnknownOption(
    Schema.Struct({ type: Schema.Literal("cancel"), id: Schema.Finite })
  )(value)

export const decodeWorkerDrain = (value: unknown) =>
  Schema.decodeUnknownOption(Schema.Struct({ type: Schema.Literal("drain") }))(value)

/** The page message a database worker receives alongside its port. */
export const decodeSqliteWorkerInit = (value: unknown) =>
  Schema.decodeUnknownOption(
    Schema.Struct({
      databaseName: Schema.optional(Schema.String),
      port: Schema.optional(Schema.Unknown)
    })
  )(value)

/** The id-only view used by the error and cancel paths. */
export const decodeWorkerId = (value: unknown) =>
  Schema.decodeUnknownOption(Schema.Struct({ id: Schema.Finite }))(value)

/** The `type` view used to route a message that is not a control message. */
export const decodeWorkerType = (value: unknown) =>
  Schema.decodeUnknownOption(Schema.Struct({ type: Schema.optional(Schema.String) }))(value)

export const decodeWorkerOutbound = (value: unknown) =>
  Schema.decodeUnknownOption(
    Schema.Union([
      Schema.Struct({
        type: Schema.Literal("database-kind"),
        kind: Schema.String,
        hasFiles: Schema.optional(Schema.Boolean)
      }),
      Schema.Struct({
        type: Schema.Literal("ready"),
        databaseVersion: Schema.optional(Schema.String)
      }),
      Schema.Struct({ type: Schema.Literal("closed") }),
      Schema.Struct({
        type: Schema.Literal("error"),
        id: Schema.optional(Schema.Finite),
        error: Schema.Struct({
          tag: Schema.String,
          message: Schema.String,
          status: Schema.optional(Schema.Finite)
        })
      })
    ])
  )(value)

/**
 * The narrow host brand. Schema cannot describe a `MessagePort` portably across
 * Node, the page, and a worker scope, so this one `instanceof` stays.
 */
export const readPort = (value: unknown) =>
  value instanceof MessagePort ? value : undefined

/** The deepest cause message, then the error message, then `String(error)`. */
export const errorText = (error: unknown) => deepestMessage(error) ?? errorMessage(error)
