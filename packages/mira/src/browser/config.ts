/**
 * Browser backend limits and the app-id rule.
 *
 * This module has no imports: `storage.ts`, `guards.ts`, and `app.ts` read the
 * same numbers without pulling the app, the router, or the worker entry.
 */

/**
 * Request-body ceiling for a browser upload: the server's 8 MiB default file
 * limit plus 1 MiB of multipart framing.
 */
export const DEFAULT_BROWSER_MAX_UPLOAD_BYTES = 9 * 1024 * 1024

/** Coarse per-file preflight value used by the page and the construction guard. */
export const DEFAULT_BROWSER_MAX_FILE_BYTES = 8 * 1024 * 1024

/** Multipart framing allowance; equal to the server's `CONTENT_OVERHEAD_BYTES`. */
export const DEFAULT_BROWSER_FILE_OVERHEAD_BYTES = 1 * 1024 * 1024

/** Per-app file budget, measured by walking `files/<appId>/` before each upload. */
export const DEFAULT_BROWSER_MAX_STORE_BYTES = 32 * 1024 * 1024

export { APP_ID_PATTERN, assertAppId } from "@/storage/paths.js"
