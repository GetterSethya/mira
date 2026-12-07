#!/usr/bin/env node

import { forceUnlockPglite } from "@/databases/pglite-lock.js"
import { isError } from "@/errors/cause.js"

const usage = [
  "Usage: mira-pglite-unlock <dataDir> [--force]",
  "",
  "  <dataDir>   Path to the PGlite data directory",
  "  --force     Move the lock aside even if the holder is live or unfamiliar",
  "  --help      Show this help",
  "",
  "Without --force, the command refuses a live or unfamiliar holder.",
  "With --force, it moves the lock aside. Do not use it on a live writer."
].join("\n")

const args = process.argv.slice(2)
if (args.includes("--help") || args.includes("-h")) {
  console.log(usage)
  process.exit(0)
}

const force = args.includes("--force")
const positional = args.filter((arg) => arg !== "--force" && arg !== "--help" && arg !== "-h")
const unknownFlag = args.find(
  (arg) => arg.startsWith("-") && arg !== "--force" && arg !== "--help" && arg !== "-h"
)

if (unknownFlag !== undefined) {
  console.error(`unknown argument: ${unknownFlag}`)
  console.error(usage)
  process.exit(2)
}

if (positional.length !== 1 || positional[0] === undefined || positional[0].length === 0) {
  console.error(usage)
  process.exit(2)
}

const dataDir = positional[0]

try {
  const result = forceUnlockPglite(dataDir, { force })
  if (result.holder === null) {
    console.log(`Moved unreadable lock: ${result.lockPath} -> ${result.movedTo}`)
  } else {
    console.log(
      `Moved lock: ${result.lockPath} -> ${result.movedTo} (pid=${result.holder.pid} host=${result.holder.host} instance=${result.holder.instanceId})`
    )
  }
  process.exit(0)
} catch (error) {
  const message = isError(error) ? error.message : String(error)
  console.error(message)
  process.exit(1)
}
