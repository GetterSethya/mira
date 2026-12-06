/**
 * Shared quota classifier for telemetry and file storage.
 *
 * Browser OPFS quota errors reach the backend in two shapes:
 *
 * - Chrome throws a `QuotaExceededError` DOMException. The SQLite worker posts
 *   only its message and numeric code (22), so the name is not preserved.
 * - SQLite itself returns `SQLITE_FULL` (code 13), and some browsers surface a
 *   quota failure as a short write or a generic disk I/O error with a message
 *   such as "database or disk is full".
 *
 * The mapper therefore checks the whole cause chain instead of one class.
 */

const MAX_CAUSE_DEPTH = 6

const QUOTA_MESSAGE = /quota|database or disk is full|sqlite_full|no space/i

const DRIVER_QUOTA_MESSAGE =
  /database or disk is full|sqlite_full|no space left on device|no space available for this operation|the quota has been exceeded/i

const readString = (value: unknown, key: string) => {
  if (typeof value !== "object" || value === null) return undefined
  const field: unknown = Reflect.get(value, key)
  return typeof field === "string" ? field : undefined
}

const readNumber = (value: unknown, key: string) => {
  if (typeof value !== "object" || value === null) return undefined
  const field: unknown = Reflect.get(value, key)
  return typeof field === "number" ? field : undefined
}

const isSqliteFullCode = (value: unknown) => {
  const code = readNumber(value, "code")
  if (code === undefined) return false
  // 22 is DOMException QUOTA_EXCEEDED_ERR, but only when the message says so.
  // A bare numeric code is too weak; the message check below covers it.
  if (code === 22) {
    const message = readString(value, "message")
    return message !== undefined && QUOTA_MESSAGE.test(message)
  }
  // SQLite extended result codes keep the primary code in the low byte, but a
  // DOMException with code 13 is `INVALID_MODIFICATION_ERR`, not a full disk.
  if ((code & 0xff) !== 13) return false
  const message = readString(value, "message")
  return message !== undefined && QUOTA_MESSAGE.test(message)
}

const isSqliteFullString = (value: unknown) => {
  const code = readString(value, "code")
  return code !== undefined && code.startsWith("SQLITE_FULL")
}

/** The same code check with the strict driver message, not the broad quota word. */
const isDriverSqliteFullCode = (value: unknown) => {
  const code = readNumber(value, "code")
  if (code === undefined) return false
  const primary = code & 0xff
  if (code !== 22 && primary !== 13) return false
  const message = readString(value, "message")
  return message !== undefined && DRIVER_QUOTA_MESSAGE.test(message)
}

/**
 * Returns true when an error is a storage-quota failure.
 *
 * The predicate is deliberately duck-typed. The Effect SQL client wraps driver
 * failures in `SqlError` with a `reason`; the SQLite worker sends a plain
 * `{ message, code }` object; a DOMException has `name`. Walking the `cause`
 * and `reason` chain covers all three without a class check.
 *
 * Generic I/O failures are not quota failures. `SQLITE_IOERR` can mean a real
 * corruption or bus error, and treating it as terminal would drop rows that a
 * retry could save. Only `SQLITE_FULL`, an explicit quota name, or a disk-full
 * message counts.
 */
export const isQuotaError = (error: unknown): boolean => {
  const queue: Array<unknown> = [error]

  for (let depth = 0; depth < MAX_CAUSE_DEPTH * 2 && queue.length > 0; depth += 1) {
    const current = queue.shift()
    if (typeof current === "string") {
      if (QUOTA_MESSAGE.test(current)) return true
      continue
    }
    if (typeof current !== "object" || current === null) continue

    if (readString(current, "name") === "QuotaExceededError") return true
    if (isSqliteFullCode(current) || isSqliteFullString(current)) return true

    const message = readString(current, "message")
    if (message !== undefined && QUOTA_MESSAGE.test(message)) return true

    const reason: unknown = Reflect.get(current, "reason")
    const cause: unknown = Reflect.get(current, "cause")
    if (reason !== undefined) queue.push(reason)
    if (cause !== undefined) queue.push(cause)
  }

  return false
}

/**
 * Stricter quota predicate for database and route errors.
 *
 * A SQL constraint message can contain the word "quota" in a column name, and
 * an application message can contain "no space" in a title. Those are not
 * storage quota failures. This predicate keeps the explicit
 * `QuotaExceededError` name, the SQLite full code or string, and the disk-full
 * phrases, and drops the bare "quota" word.
 */
export const isDriverQuotaError = (error: unknown): boolean => {
  const queue: Array<unknown> = [error]

  for (let depth = 0; depth < MAX_CAUSE_DEPTH * 2 && queue.length > 0; depth += 1) {
    const current = queue.shift()
    if (typeof current === "string") {
      if (DRIVER_QUOTA_MESSAGE.test(current)) return true
      continue
    }
    if (typeof current !== "object" || current === null) continue

    if (readString(current, "name") === "QuotaExceededError") return true
    if (isDriverSqliteFullCode(current) || isSqliteFullString(current)) return true

    const message = readString(current, "message")
    if (message !== undefined && DRIVER_QUOTA_MESSAGE.test(message)) return true

    const reason: unknown = Reflect.get(current, "reason")
    const cause: unknown = Reflect.get(current, "cause")
    if (reason !== undefined) queue.push(reason)
    if (cause !== undefined) queue.push(cause)
  }

  return false
}
