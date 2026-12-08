import { fileURLToPath } from "node:url"

import { build } from "vite"

/** Build the test fixture, not the user-facing example. */
const configFile = fileURLToPath(new URL("./fixture/vite.config.ts", import.meta.url))

await build({ configFile, logLevel: "warn" })
