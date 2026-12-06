/**
 * Pure worker-error classification for the page client.
 *
 * Telemetry tags keep their own types. A storage quota envelope becomes a
 * `BrowserStorageQuotaError`. Everything else returns `undefined`, so the
 * client can raise a generic `BridgeWorkerError`.
 */
import { BrowserStorageQuotaError, quotaMessageOf } from "./host.js"
import { telemetryClientError } from "./telemetry.js"

export const mapWorkerError = (
  tag: string | undefined,
  message: string,
  status = 500
) => {
  const telemetry = telemetryClientError(tag, message, status)
  if (telemetry !== undefined) return telemetry
  const quota = quotaMessageOf(tag, message)
  return quota === undefined ? undefined : new BrowserStorageQuotaError({ message: quota })
}
