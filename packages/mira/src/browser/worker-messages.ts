/**
 * Message helpers shared by the request worker and the database workers.
 *
 * This module has no SQLite or PGlite import: the request worker stays
 * preset-agnostic, and each database worker supplies its own driver.
 */

/** Read a `MessagePort` from a structured-clone-safe message field. */
export const readPort = (value: unknown, key = "port"): MessagePort | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const port: unknown = Reflect.get(value, key)
  return port instanceof MessagePort ? port : undefined
}

/** The `_tag` of a tagged error, falling back to the JavaScript error name. */
export const errorTag = (error: unknown) => {
  if (typeof error === "object" && error !== null) {
    const tag: unknown = Reflect.get(error, "_tag")
    if (typeof tag === "string") return tag
  }
  return error instanceof Error ? error.name : "Error"
}

/**
 * The driver wraps the useful SQLite message a few levels down, for example
 * `SqlError -> ConstraintError -> { message: "UNIQUE constraint failed: ..." }`.
 * Walk the cause chain so the worker reports the specific failure, not only the
 * generic wrapper.
 */
export const deepestMessage = (error: unknown): string | undefined => {
  let current: unknown = error
  let last: string | undefined
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) break
    const message: unknown = Reflect.get(current, "message")
    if (typeof message === "string" && message.length > 0) last = message
    current = Reflect.get(current, "cause")
  }
  return last
}

export const errorText = (error: unknown) =>
  deepestMessage(error) ?? (error instanceof Error ? error.message : String(error))
