/**
 * Schema-based error text helpers.
 *
 * Every function here reads `unknown` with `Schema.decodeUnknownOption`, so a
 * hostile value (a string, `null`, an array) yields `None` instead of a thrown
 * TypeError. The fields are read independently: a wrong-typed `message` or
 * `cause` on one link is skipped, and the walk continues to the next link. The
 * one `instanceof` lives inside `Schema.instanceOf(Error)`, which is the typed
 * brand check for the JavaScript `Error` host object.
 */
import { Option, Schema } from "effect"

import { CauseSchema, ErrorSchema, TagOnlySchema, TagSchema } from "./cause-schemas.js"

const decodeTagOnly = Schema.decodeUnknownOption(TagOnlySchema)
const decodeTag = Schema.decodeUnknownOption(TagSchema)
const decodeCause = Schema.decodeUnknownOption(CauseSchema)
const decodeError = Schema.decodeUnknownOption(ErrorSchema)

const MAX_CAUSE_DEPTH = 5

/** The raw `_tag` / `message` fields, when the value is an object. */
export const tagFields = (value: unknown) => decodeTag(value)

/** The `_tag` of a tagged error, then an `Error` name, then `"Error"`. */
export const errorTag = (error: unknown) => {
  const tagged = decodeTagOnly(error)
  if (Option.isSome(tagged) && typeof tagged.value._tag === "string") return tagged.value._tag
  const named = decodeError(error)
  return Option.isSome(named) ? named.value.name : "Error"
}

/**
 * The deepest non-empty `message` on the `cause` chain, within five cause
 * links. A wrong-typed `message` on one link is skipped; it does not stop the
 * walk. Returns `undefined` when no link carries a string message.
 */
export const deepestMessage = (error: unknown) => {
  let current: unknown = error
  let last: string | undefined
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    const decoded = decodeCause(current)
    if (Option.isNone(decoded)) break
    const { message, cause } = decoded.value
    if (typeof message === "string" && message.length > 0) last = message
    current = cause
  }
  return last
}

/**
 * `String(value)` without its throw. A hostile object can carry a null
 * prototype or a throwing `toString`, so this is the one boundary where a
 * caught conversion is justified.
 */
export const stringOf = (value: unknown) => {
  try {
    return String(value)
  } catch {
    return "[object Object]"
  }
}

/** An `Error` message, otherwise `String(error)`. */
export const errorMessage = (error: unknown) => {
  const decoded = decodeError(error)
  return Option.isSome(decoded) ? decoded.value.message : stringOf(error)
}

/** True when the value is a JavaScript `Error`, through the Schema brand. */
export const isError = (error: unknown): error is Error => Option.isSome(decodeError(error))
