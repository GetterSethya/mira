/**
 * Schema-based error text helpers.
 *
 * Every function here reads `unknown` with `Schema.decodeUnknownOption`, so a
 * hostile value (a string, `null`, an array) yields `None` instead of a thrown
 * TypeError. The one `instanceof Error` lives inside `Schema.declare`, which is
 * the typed brand check for the JavaScript `Error` host object. Each schema is
 * built inside its decoder, so a broken schema is a call-time failure the
 * oracle can see.
 */
import { Option, Schema } from "effect"

const decodeTag = (value: unknown) =>
  Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }))(value)
const decodeCause = (value: unknown) =>
  Schema.decodeUnknownOption(
    Schema.Struct({
      message: Schema.optional(Schema.String),
      cause: Schema.optional(Schema.Unknown)
    })
  )(value)
const decodeError = (value: unknown) =>
  Schema.decodeUnknownOption(
    Schema.declare<Error>((candidate): candidate is Error => candidate instanceof Error)
  )(value)

const MAX_CAUSE_DEPTH = 5

/** The `_tag` of a tagged error, then an `Error` name, then `"Error"`. */
export const errorTag = (error: unknown) => {
  const tagged = decodeTag(error)
  if (Option.isSome(tagged)) return tagged.value._tag
  const named = decodeError(error)
  return Option.isSome(named) ? named.value.name : "Error"
}

/**
 * The deepest non-empty `message` on the `cause` chain, up to five levels.
 * Returns `undefined` when no object on the chain carries a message.
 */
export const deepestMessage = (error: unknown) => {
  let current: unknown = error
  let last: string | undefined
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    const decoded = decodeCause(current)
    if (Option.isNone(decoded)) break
    const { message, cause } = decoded.value
    if (message !== undefined && message.length > 0) last = message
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
