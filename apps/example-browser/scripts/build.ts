import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { build } from "esbuild"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const dist = join(packageRoot, "dist")

rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

const result = await build({
  absWorkingDir: packageRoot,
  tsconfig: join(packageRoot, "tsconfig.json"),
  entryPoints: ["src/page.ts", "src/request-worker.ts", "src/sqlite-worker.ts"],
  outdir: dist,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  sourcemap: true,
  metafile: true,
  logLevel: "info"
})

copyFileSync(join(packageRoot, "index.html"), join(dist, "index.html"))

// The page entry must not pull the SQLite driver, the WASM package, or the
// database preset. The worker entries own those.
const pageBundle = readFileSync(join(dist, "page.js"), "utf8")
const bannedInPage = ["wa-sqlite", "SqliteClient", "@effect/sql-sqlite-wasm", "databases/sqlite-wasm"]
const leaked = bannedInPage.filter((token) => pageBundle.includes(token))
if (leaked.length > 0) {
  throw new Error(`page bundle leaked SQLite internals: ${leaked.join(", ")}`)
}

// The request worker owns the Mira service graph. It must never reach the
// Photon WASM thumbnailer, the S3 file SDK, nodemailer, or a Node builtin.
const metafile = result.metafile
if (metafile === undefined) {
  throw new Error("esbuild did not return a metafile for the bundle guard.")
}
const workerOutput = Object.entries(metafile.outputs).find(([path]) =>
  path.endsWith("request-worker.js")
)
if (workerOutput === undefined) {
  throw new Error("request-worker.js is missing from the esbuild metafile.")
}
const workerInputs = Object.keys(workerOutput[1].inputs)
const workerImportPaths = workerOutput[1].imports.map((entry) => entry.path)
const bannedWorkerInputs = ["@cf-wasm/photon", "files-sdk", "nodemailer"]
const leakedWorkerInputs = bannedWorkerInputs.filter((token) =>
  workerInputs.some((input) => input.includes(token))
)
const nodeInputs = [...workerInputs, ...workerImportPaths].filter((path) =>
  path.startsWith("node:")
)
if (leakedWorkerInputs.length > 0 || nodeInputs.length > 0) {
  throw new Error(
    `request-worker input graph leaked Node-only modules: ${[...leakedWorkerInputs, ...nodeInputs].join(", ")}`
  )
}

// A dynamic import emits a separate chunk, so check every output's inputs and
// not only the three entry bundles.
const photonOutputs = Object.entries(metafile.outputs)
  .filter(([, output]) =>
    Object.keys(output.inputs).some((input) => input.includes("@cf-wasm/photon"))
  )
  .map(([path]) => path)
const photonScripts = readdirSync(dist)
  .filter((name) => name.endsWith(".js"))
  .filter((name) => readFileSync(join(dist, name), "utf8").includes("@cf-wasm/photon"))
if (photonOutputs.length > 0 || photonScripts.length > 0) {
  throw new Error(`emitted output references Photon: ${[...photonOutputs, ...photonScripts].join(", ")}`)
}

// wa-sqlite resolves its asset with `new URL("wa-sqlite.wasm", import.meta.url)`.
// The worker bundle keeps that URL relative to the emitted worker, so the WASM
// file must sit next to page.js and the two worker entries in dist/.
const waSqliteWasm = fileURLToPath(import.meta.resolve("@effect/wa-sqlite/dist/wa-sqlite.wasm"))
copyFileSync(waSqliteWasm, join(dist, "wa-sqlite.wasm"))

console.log(`built ${dist}`)
