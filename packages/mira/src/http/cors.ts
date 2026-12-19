import { HttpMiddleware } from "effect/http"

import type { StartupCheck } from "@/errors/startup.js"
import { CorsConfigError, runStartupCheck } from "@/errors/startup.js"

/**
 * CORS configuration for the Mira HTTP server.
 *
 * Applied as `HttpMiddleware.cors(...)` in `MiraApp.buildLayer()`, alongside
 * the IP annotation middleware. Covers all routes (including error responses —
 * the middleware stamps headers via a pre-response handler, which also runs on
 * the failure path) and answers `OPTIONS` preflights with a `204`.
 *
 * When `cors()` is never called on the builder, the server uses
 * `defaultCorsConfig`, which reflects every requesting origin and allows
 * credentials — so a separately-hosted frontend with cookie sessions works
 * with zero configuration in development.
 *
 * @see defaultCorsConfig — the permissive default
 * @see makeCorsMiddleware — maps this config onto `HttpMiddleware.cors`
 * @see MiraBuilder.cors — where this config is set
 */
export interface CorsConfig {
  /**
   * Origins allowed to access the API.
   *
   * - Omitted or `[]` → `Access-Control-Allow-Origin: *` (all origins).
   * - One origin → that origin is always echoed with `Vary: Origin`.
   * - Several origins → the request origin is echoed only when listed,
   *   otherwise no `Access-Control-Allow-Origin` header is sent.
   * - Predicate → the request origin is echoed only when it returns true.
   *
   * A literal `"*"` entry combined with `credentials: true` is rejected by
   * `assertValidCorsConfig` — browsers forbid wildcard + credentials.
   */
  readonly allowedOrigins?: ReadonlyArray<string> | ((origin: string) => boolean)
  /**
   * Value of the `Access-Control-Allow-Methods` preflight header.
   * Defaults to `["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"]`.
   */
  readonly allowedMethods?: ReadonlyArray<string>
  /**
   * Value of the `Access-Control-Allow-Headers` preflight header.
   * Defaults to reflecting the request's `Access-Control-Request-Headers`,
   * which always covers every header the client SDK sends.
   */
  readonly allowedHeaders?: ReadonlyArray<string>
  /**
   * Value of the `Access-Control-Expose-Headers` header.
   * Unset by default (no headers exposed).
   */
  readonly exposedHeaders?: ReadonlyArray<string>
  /**
   * Value of the `Access-Control-Max-Age` preflight header, in seconds.
   * Unset by default (preflights are not cached).
   */
  readonly maxAge?: number
  /**
   * Whether to send `Access-Control-Allow-Credentials: true`.
   * Requires explicit `allowedOrigins` — wildcard + credentials throws.
   * Defaults to false.
   */
  readonly credentials?: boolean
}

/**
 * The default CORS configuration: reflects every requesting origin and sends
 * `Access-Control-Allow-Credentials: true`, so a frontend on another origin
 * works with zero configuration **including cookie-based auth**.
 *
 * A literal `Access-Control-Allow-Origin: *` cannot be combined with
 * credentials (browsers reject it), so the default uses a predicate that
 * accepts any present origin and lets the middleware echo the request's
 * `Origin` back instead. Requests without an `Origin` header (same-origin,
 * non-browser clients) simply receive no CORS header.
 *
 * This is a development-first default: any website can issue credentialed
 * requests with the user's cookie. Lock it down with `Mira.builder().cors()`
 * for production.
 *
 * @see CorsConfig
 */
export const defaultCorsConfig: CorsConfig = {
  allowedOrigins: (origin) => typeof origin === "string" && origin.length > 0,
  credentials: true,
  exposedHeaders: ["Retry-After"]
}

const CORS_CREDENTIALS_MESSAGE =
  "Invalid CORS config: credentials: true requires explicit allowedOrigins. " +
  'Browsers reject Access-Control-Allow-Origin: "*" with credentials; ' +
  "list the allowed origins explicitly or use a predicate."

/**
 * Pure CORS validation. Rejects `credentials: true` combined with a wildcard
 * origin (omitted, empty, or containing `"*"`). A predicate origin cannot be
 * inspected statically and is always allowed because it echoes only origins it
 * accepts.
 */
export function corsConfigError(
  config: CorsConfig
): StartupCheck<undefined, CorsConfigError> {
  if (config.credentials !== true) return { ok: true, value: undefined }
  const origins = config.allowedOrigins
  if (typeof origins === "function") return { ok: true, value: undefined }
  if (origins === undefined) {
    return {
      ok: false,
      error: new CorsConfigError({ message: CORS_CREDENTIALS_MESSAGE, origin: "omitted" })
    }
  }
  if (origins.length === 0) {
    return {
      ok: false,
      error: new CorsConfigError({ message: CORS_CREDENTIALS_MESSAGE, origin: "empty" })
    }
  }
  if (origins.includes("*")) {
    return {
      ok: false,
      error: new CorsConfigError({ message: CORS_CREDENTIALS_MESSAGE, origin: "wildcard" })
    }
  }
  return { ok: true, value: undefined }
}

/**
 * Rejects CORS configurations that browsers refuse to honor: `credentials`
 * combined with a wildcard origin (omitted, empty, or containing `"*"`).
 * A predicate origin check cannot be inspected statically and is always
 * allowed, it echoes only origins it accepts, which is safe.
 *
 * @throws {CorsConfigError} If the config combines `credentials: true` with a wildcard origin.
 */
export function assertValidCorsConfig(config: CorsConfig) {
  runStartupCheck(corsConfigError(config))
}

/**
 * Maps a `CorsConfig` onto Effect's `HttpMiddleware.cors` middleware.
 * Validates first, so misconfiguration fails at boot, not per request.
 *
 * @see CorsConfig
 */
export const makeCorsMiddleware = (config: CorsConfig) => {
  assertValidCorsConfig(config)
  return HttpMiddleware.cors({
    allowedOrigins: config.allowedOrigins,
    allowedMethods: config.allowedMethods,
    allowedHeaders: config.allowedHeaders,
    exposedHeaders: config.exposedHeaders,
    maxAge: config.maxAge,
    credentials: config.credentials
  })
}
