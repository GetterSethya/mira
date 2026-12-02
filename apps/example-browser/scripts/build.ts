import { copyFileSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { build } from "esbuild"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const dist = join(packageRoot, "dist")

rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

await build({
  absWorkingDir: packageRoot,
  tsconfig: join(packageRoot, "tsconfig.json"),
  entryPoints: ["src/page.ts", "src/request-worker.ts", "src/sqlite-worker.ts"],
  outdir: dist,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  sourcemap: true,
  logLevel: "info"
})

copyFileSync(join(packageRoot, "index.html"), join(dist, "index.html"))

// wa-sqlite resolves its asset with `new URL("wa-sqlite.wasm", import.meta.url)`.
// The worker bundle keeps that URL relative to the emitted worker, so the WASM
// file must sit next to page.js and the two worker entries in dist/.
const waSqliteWasm = fileURLToPath(import.meta.resolve("@effect/wa-sqlite/dist/wa-sqlite.wasm"))
copyFileSync(waSqliteWasm, join(dist, "wa-sqlite.wasm"))

console.log(`built ${dist}`)
