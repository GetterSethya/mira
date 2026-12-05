import { Data } from "effect"

import { BrowserOriginError } from "@/http/bridge.js"

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"])

/** Raised when app construction sees a feature the browser slice cannot serve. */
export class BrowserUnsupportedFeatureError extends Data.TaggedError("BrowserUnsupportedFeatureError")<{
  readonly feature: string
  readonly message: string
}> {}

/** Raised when a durable browser preset boots without the page Web Lock. */
export class BrowserDatabaseLockRequiredError extends Data.TaggedError(
  "BrowserDatabaseLockRequiredError"
)<{
  readonly message: string
}> {}

/** Raised when the page descriptor and the request worker disagree about the store. */
export class BrowserDatabaseKindMismatchError extends Data.TaggedError(
  "BrowserDatabaseKindMismatchError"
)<{
  readonly expected: string
  readonly received: string
  readonly message: string
}> {}

/** Raised when the page database name and the preset's named store disagree. */
export class BrowserDatabaseNameMismatchError extends Data.TaggedError(
  "BrowserDatabaseNameMismatchError"
)<{
  readonly expected: string
  readonly received: string
  readonly message: string
}> {}

/** Raised when persisted telemetry is requested but not configured. */
export class BrowserTelemetryUnavailableError extends Data.TaggedError(
  "BrowserTelemetryUnavailableError"
)<{
  readonly message: string
}> {}

/** Raised when a telemetry read or retention call hits the storage quota. */
export class BrowserTelemetryQuotaError extends Data.TaggedError("BrowserTelemetryQuotaError")<{
  readonly message: string
}> {}

/** Raised when a telemetry route fails for a reason other than quota or absence. */
export class BrowserTelemetryRequestError extends Data.TaggedError(
  "BrowserTelemetryRequestError"
)<{
  readonly message: string
  readonly status: number
}> {}

/**
 * Secure-context and loopback guard. Runs before any worker is spawned.
 *
 * `allowPublicOrigin` only suppresses the hostname check. A non-secure context
 * still fails because Web Crypto and OPFS are unavailable there.
 */
export const assertBrowserHost = (allowPublicOrigin: boolean): void => {
  const location = Reflect.get(globalThis, "location")
  if (typeof location !== "object" || location === null) {
    throw new BrowserOriginError({ message: "This API must run in a browser or worker with a location" })
  }
  const protocol: unknown = Reflect.get(location, "protocol")
  const hostname: unknown = Reflect.get(location, "hostname")
  if (typeof protocol !== "string" || typeof hostname !== "string") {
    throw new BrowserOriginError({ message: "Unable to read location.protocol and location.hostname" })
  }
  const secureContext: unknown = Reflect.get(globalThis, "isSecureContext")
  if (secureContext !== true) {
    throw new BrowserOriginError({
      message: "The in-tab backend requires a secure context (https or http://localhost)."
    })
  }
  if (!allowPublicOrigin && !LOOPBACK_HOSTS.has(hostname)) {
    throw new BrowserOriginError({
      message:
        `Refusing to boot on "${hostname}". Use localhost, 127.0.0.1, or [::1], ` +
        "or set allowPublicOrigin: true to override this accident guard."
    })
  }
}
