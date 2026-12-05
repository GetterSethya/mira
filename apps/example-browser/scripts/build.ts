import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { build } from "esbuild"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const dist = join(packageRoot, "dist")

rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

const result = await build({
  absWorkingDir: packageRoot,
  tsconfig: join(packageRoot, "tsconfig.json"),
  entryPoints: ["src/page.ts", "src/request-worker.ts", "src/pglite-request-worker.ts", "src/sqlite-worker.ts"],
  outdir: dist,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  sourcemap: true,
  metafile: true,
  // Keep the PGlite driver in a lazy chunk: a SQLite-only app never loads it.
  splitting: true,
  // PGlite imports `node:module` behind `ENVIRONMENT_IS_NODE`, so a browser
  // bundle keeps it external and never executes it.
  external: ["node:module"],
  logLevel: "info"
})

copyFileSync(join(packageRoot, "index.html"), join(dist, "index.html"))

// The page entry must not pull the SQLite driver, the WASM package, or the
// database preset. The worker entries own those.
const pageBundle = readFileSync(join(dist, "page.js"), "utf8")
const bannedInPage = [
  "wa-sqlite",
  "SqliteClient",
  "@effect/sql-sqlite-wasm",
  "databases/sqlite-wasm",
  "@electric-sql/pglite",
  "@effect/sql-pglite",
  "PgliteBrowserDatabase",
  "pglite.wasm"
]
const leaked = bannedInPage.filter((token) => pageBundle.includes(token))
if (leaked.length > 0) {
  throw new Error(`page bundle leaked database internals: ${leaked.join(", ")}`)
}

// The request worker owns the Mira service graph. It must never reach the
// Photon WASM thumbnailer, the S3 file SDK, nodemailer, or a Node builtin.
const metafile = result.metafile
if (metafile === undefined) {
  throw new Error("esbuild did not return a metafile for the bundle guard.")
}
const findOutput = (name: string) =>
  Object.entries(metafile.outputs).find(([path]) => basename(path) === name)
const workerOutput = findOutput("request-worker.js")
if (workerOutput === undefined) {
  throw new Error("request-worker.js is missing from the esbuild metafile.")
}
const workerInputs = Object.keys(workerOutput[1].inputs)
const pgliteWorkerOutput = findOutput("pglite-request-worker.js")
if (pgliteWorkerOutput === undefined) {
  throw new Error("pglite-request-worker.js is missing from the esbuild metafile.")
}
const pageOutput = findOutput("page.js")
if (pageOutput === undefined) {
  throw new Error("page.js is missing from the esbuild metafile.")
}
const sqliteWorkerOutput = findOutput("sqlite-worker.js")
if (sqliteWorkerOutput === undefined) {
  throw new Error("sqlite-worker.js is missing from the esbuild metafile.")
}

// Both request workers share chunks with code splitting.
const normalizePath = (path: string) => path.replaceAll("\\", "/")
const resolveImport = (from: string, imported: string) =>
  normalizePath(join(dirname(from), imported))
/**
 * Walk the chunks reachable from an entry, not only its direct inputs. Code
 * splitting can place the other database driver in a shared chunk.
 */
const collectGraph = (entry: string): ReadonlySet<string> => {
  const seen = new Set<string>()
  const visit = (path: string) => {
    const key = normalizePath(path)
    const output = metafile.outputs[key]
    if (output === undefined || seen.has(key)) return
    seen.add(key)
    for (const input of Object.keys(output.inputs)) seen.add(input)
    for (const imported of output.imports) visit(resolveImport(key, imported.path))
  }
  visit(entry)
  return seen
}
const pgliteDriverTokens = ["pglite-browser", "@electric-sql/pglite", "@effect/sql-pglite"]
const sqliteDriverTokens = ["sqlite-wasm", "@effect/sql-sqlite-wasm", "@effect/wa-sqlite"]
const pageLeaks = [...collectGraph(pageOutput[0])].filter((input) =>
  [...pgliteDriverTokens, ...sqliteDriverTokens].some((token) => input.includes(token))
)
const sqliteWorkerLeaks = [...collectGraph(sqliteWorkerOutput[0])].filter((input) =>
  pgliteDriverTokens.some((token) => input.includes(token))
)
const sqliteLeaks = [...collectGraph(workerOutput[0])].filter((input) =>
  pgliteDriverTokens.some((token) => input.includes(token))
)
const pgliteLeaks = [...collectGraph(pgliteWorkerOutput[0])].filter((input) =>
  sqliteDriverTokens.some((token) => input.includes(token))
)
const pglitePageLeaks = [...collectGraph(pgliteWorkerOutput[0])].filter((input) =>
  input.includes("browser/client")
)
if (
  pageLeaks.length > 0 ||
  sqliteWorkerLeaks.length > 0 ||
  sqliteLeaks.length > 0 ||
  pgliteLeaks.length > 0 ||
  pglitePageLeaks.length > 0
) {
  throw new Error(
    `browser bundles leaked a database driver or page client: ${[
      ...pageLeaks,
      ...sqliteWorkerLeaks,
      ...sqliteLeaks,
      ...pgliteLeaks,
      ...pglitePageLeaks
    ].join(", ")}`
  )
}
const bannedWorkerInputs = ["@cf-wasm/photon", "files-sdk", "nodemailer"]
const leakedWorkerInputs = bannedWorkerInputs.filter((token) =>
  workerInputs.some((input) => input.includes(token))
)
const allOutputInputs = Object.values(metafile.outputs).flatMap((output) =>
  Object.keys(output.inputs)
)
const allOutputImports = Object.values(metafile.outputs).flatMap((output) =>
  output.imports.map((entry) => entry.path)
)
const nodeInputs = [...allOutputInputs, ...allOutputImports].filter(
  (path) => path.startsWith("node:") && path !== "node:module"
)
const guardedNodeModule = allOutputImports.includes("node:module")
const emitsNodeGuard = Object.keys(metafile.outputs)
  .filter((path) => path.endsWith(".js"))
  .some((path) => readFileSync(join(packageRoot, path), "utf8").includes("ENVIRONMENT_IS_NODE"))
if (
  leakedWorkerInputs.length > 0 ||
  nodeInputs.length > 0 ||
  (guardedNodeModule && !emitsNodeGuard)
) {
  throw new Error(
    `request-worker input graph leaked Node-only modules: ${[
      ...leakedWorkerInputs,
      ...nodeInputs,
      ...(guardedNodeModule && !emitsNodeGuard ? ["unguarded node:module"] : [])
    ].join(", ")}`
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

// PGlite resolves its WASM and data assets relative to its emitted chunk. The
// page only fetches them when the PGlite preset is actually constructed, but
// they must be served from the same directory.
const requireFromApp = createRequire(join(packageRoot, "package.json"))
const pgliteDist = dirname(requireFromApp.resolve("@electric-sql/pglite"))
for (const asset of ["pglite.wasm", "pglite.data", "initdb.wasm"]) {
  copyFileSync(join(pgliteDist, asset), join(dist, asset))
}
for (const asset of ["wa-sqlite.wasm", "pglite.wasm", "pglite.data", "initdb.wasm"]) {
  if (!existsSync(join(dist, asset))) {
    throw new Error(`browser asset ${asset} was not emitted`)
  }
}

console.log(`built ${dist}`)
