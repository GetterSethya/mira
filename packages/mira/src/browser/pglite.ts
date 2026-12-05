/**
 * PGlite browser preset entry: `@gettersethya/mira/browser/pglite`.
 *
 * Importing this subpath does not pull SQLite WASM. The PGlite driver is a
 * static part of this subpath, not the driver-free browser barrel.
 */
export type { PgliteBrowserConfig } from "@/browser/database-plan.js"
export { PgliteBrowserDatabase } from "@/databases/pglite-browser.js"
