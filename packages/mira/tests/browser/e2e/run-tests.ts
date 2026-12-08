/**
 * Run the browser e2e scripts concurrently.
 *
 * Every script starts its own static server on an ephemeral port and launches
 * its own browser, so they share no origin and no storage. Running them in a
 * small pool keeps the wall clock close to the slowest script instead of the
 * sum, without saturating the runner with PGlite boots.
 *
 * `build.ts`, `postbuild.ts`, and `verify-host.ts` run before this: the first
 * two write the fixture dist, and the host check guards it.
 */
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

/** Slowest first so the pool starts the long job immediately. */
const SCRIPTS = [
  "eviction.ts",
  "verify-presets.ts",
  "multi-app.ts",
  "verify-rebuild.ts",
  "smoke.ts",
  "file-quota.ts"
] as const

const CONCURRENCY = 3

const run = (script: string) =>
  new Promise<{ readonly script: string; readonly code: number }>((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(script, import.meta.url))], {
      stdio: "inherit"
    })
    child.on("error", () => resolve({ script, code: 1 }))
    child.on("exit", (code, signal) => {
      resolve({ script, code: signal === null ? (code ?? 1) : 1 })
    })
  })

const pending = [...SCRIPTS]
const failures: Array<string> = []
const worker = async () => {
  for (let script = pending.shift(); script !== undefined; script = pending.shift()) {
    const result = await run(script)
    if (result.code !== 0) failures.push(script)
  }
}

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker))

if (failures.length > 0) {
  console.error(`FAIL: browser e2e scripts failed: ${failures.join(", ")}`)
  process.exitCode = 1
}
