import { join } from "node:path"
import { fileURLToPath } from "node:url"

/** The e2e fixture is a private test app, not the user-facing example. */
export const fixtureDir = fileURLToPath(new URL("./fixture", import.meta.url))
export const dist = join(fixtureDir, "dist")
export const measurements = fileURLToPath(new URL("./measurements", import.meta.url))
