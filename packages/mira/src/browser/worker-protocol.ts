/**
 * The control-message contract between the page and the request worker.
 *
 * The page and the worker can only send structured-cloneable values, so every
 * control message is decoded from `unknown` with Effect Schema. The inbound
 * decoders are strict: a wrong-typed control field returns `None` instead of
 * being silently dropped. The outbound decoder keeps the enrichment fields raw,
 * so a `ready` with a numeric version or a boot `error` with a string payload
 * still reaches the page and fails with a specific error instead of a timeout.
 *
 * The schemas live in `worker-protocol-schemas.ts` and are built once. The one
 * host brand that Schema cannot express portably, `MessagePort`, stays in
 * `readPort`.
 *
 * `src/browser/worker.ts`, `src/browser/client.ts`, and
 * `src/databases/sqlite-wasm-worker.ts` are the drivers for this module. The
 * oracle owns the pure decoders here.
 */
import { Schema } from "effect"

import { deepestMessage, errorMessage } from "@/errors/cause.js"
import {
  SqliteWorkerInitSchema,
  WorkerAppIdSchema,
  WorkerCancelSchema,
  WorkerDrainSchema,
  WorkerErrorFieldSchema,
  WorkerIdSchema,
  WorkerInitSchema,
  WorkerOutboundSchema,
  WorkerProceedSchema,
  WorkerTypeSchema
} from "./worker-protocol-schemas.js"

export const decodeWorkerInit = Schema.decodeUnknownOption(WorkerInitSchema)
export const decodeWorkerProceed = Schema.decodeUnknownOption(WorkerProceedSchema)
export const decodeWorkerCancel = Schema.decodeUnknownOption(WorkerCancelSchema)
export const decodeWorkerDrain = Schema.decodeUnknownOption(WorkerDrainSchema)
export const decodeWorkerId = Schema.decodeUnknownOption(WorkerIdSchema)
export const decodeWorkerAppId = Schema.decodeUnknownOption(WorkerAppIdSchema)
export const decodeWorkerType = Schema.decodeUnknownOption(WorkerTypeSchema)
export const decodeSqliteWorkerInit = Schema.decodeUnknownOption(SqliteWorkerInitSchema)
export const decodeWorkerOutbound = Schema.decodeUnknownOption(WorkerOutboundSchema)
export const decodeWorkerErrorField = Schema.decodeUnknownOption(WorkerErrorFieldSchema)

/**
 * The narrow host brand. Schema cannot describe a `MessagePort` portably across
 * Node, the page, and a worker scope, so this one `instanceof` stays. A runtime
 * without the global returns `undefined` instead of throwing.
 */
export const readPort = (value: unknown) =>
  typeof MessagePort === "undefined"
    ? undefined
    : value instanceof MessagePort
      ? value
      : undefined

/** The deepest cause message, then the error message, then `String(error)`. */
export const errorText = (error: unknown) => deepestMessage(error) ?? errorMessage(error)
