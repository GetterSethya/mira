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

const decodeTag = (value: unknown) =>
  Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))(value)
const decodeCause = (value: unknown) =>
  Schema.decodeUnknownOption(
    Schema.Struct({
      message: Schema.optional(Schema.Unknown),
      cause: Schema.optional(Schema.Unknown)
    })
  )(value)
const decodeError = (value: unknown) =>
  Schema.decodeUnknownOption(Schema.instanceOf(Error))(value)

const MAX_CAUSE_DEPTH = 5

/** The `_tag` of a tagged error, then an `Error` name, then `"Error"`. */
export const errorTag = (error: unknown) => {
  const tagged = decodeTag(error)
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

/** An `Error` message, otherwise `String(error)`. */
export const errorMessage = (error: unknown) => {
  const decoded = decodeError(error)
  return Option.isSome(decoded) ? decoded.value.message : String(error)
}

/** True when the value is a JavaScript `Error`, through the Schema brand. */
export const isError = (error: unknown): error is Error => Option.isSome(decodeError(error))
