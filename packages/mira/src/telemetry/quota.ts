import { Data } from "effect"

/**
 * A telemetry write failed because the database or the origin is out of space.
 *
 * The shared quota predicate lives in `@/storage/quota.js`; this module keeps
 * the telemetry-specific tagged error and re-exports the predicate for callers
 * that still import it from here.
 */
export class TelemetryQuotaExceededError extends Data.TaggedError(
  "TelemetryQuotaExceededError"
)<{
  readonly operation: string
  readonly cause?: unknown
}> {}

export { isQuotaError } from "@/storage/quota.js"
