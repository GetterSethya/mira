/**
 * The page-side interpretation of one outbound request-worker message.
 *
 * The decoder in `worker-protocol.ts` keeps the enrichment fields raw. This
 * function applies the old page coercions, so a numeric `databaseVersion`, a
 * string boot error, a wrong-typed `hasFiles`, or a malformed error payload
 * still reaches the page and fails fast instead of waiting for the ready timer.
 *
 * It is pure and DOM-free, so the unit tests and the oracle can drive it.
 */
import { Option } from "effect"

import { decodeWorkerErrorField, decodeWorkerOutbound } from "./worker-protocol.js"

export type WorkerEvent =
  | { readonly type: "not-control" }
  | { readonly type: "database-kind"; readonly kind: string; readonly hasFiles: boolean }
  | { readonly type: "ready"; readonly databaseVersion: string | undefined }
  | { readonly type: "closed" }
  | {
      readonly type: "request-error"
      readonly id: number
      readonly tag: string | undefined
      readonly message: string
      readonly status: number | undefined
    }
  | { readonly type: "boot-error"; readonly tag: string | undefined; readonly message: string }

const textOf = (value: unknown) => {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value)
  }
  if (value === undefined) return "undefined"
  if (value === null) return "null"
  return "[object Object]"
}

const bootText = (error: unknown, message: unknown) => {
  if (typeof error !== "object" || error === null) return textOf(error)
  if (message === undefined || message === null) return "The request worker failed to boot."
  return typeof message === "string" ? message : textOf(message)
}

export const coerceWorkerEvent = (data: unknown): WorkerEvent => {
  const control = decodeWorkerOutbound(data)
  if (Option.isNone(control)) return { type: "not-control" }
  const message = control.value
  if (message.type === "database-kind") {
    if (typeof message.kind !== "string") {
      return {
        type: "boot-error",
        tag: undefined,
        message: "The request worker sent an invalid database kind."
      }
    }
    return { type: "database-kind", kind: message.kind, hasFiles: message.hasFiles === true }
  }
  if (message.type === "ready") {
    const version = message.databaseVersion
    return {
      type: "ready",
      databaseVersion: typeof version === "string" && version.length > 0 ? version : undefined
    }
  }
  if (message.type === "closed") return { type: "closed" }
  const field = decodeWorkerErrorField(message.error)
  const tag =
    Option.isSome(field) && typeof field.value.tag === "string" ? field.value.tag : undefined
  const status =
    Option.isSome(field) &&
    typeof field.value.status === "number" &&
    Number.isFinite(field.value.status)
      ? field.value.status
      : undefined
  if (typeof message.id === "number") {
    const text =
      Option.isSome(field) && typeof field.value.message === "string"
        ? field.value.message
        : textOf(message.error)
    return { type: "request-error", id: message.id, tag, message: text, status }
  }
  const rawMessage = Option.isSome(field) ? field.value.message : undefined
  return {
    type: "boot-error",
    tag,
    message:
      Option.isSome(field) && typeof field.value.message === "string"
        ? field.value.message
        : bootText(message.error, rawMessage)
  }
}
