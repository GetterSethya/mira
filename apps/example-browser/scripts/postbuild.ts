/**
 * Post-build for the Vite example host (#110).
 *
 * Vite emits `dist/assets/*` and an entry document that loads `./assets/...`.
 * This step compresses the assets, computes the content id over the bytes that
 * will be served, moves `assets` under `v/<id>/`, and adds a `<base>` so the
 * entry document and every module-relative worker/asset URL resolves under the
 * versioned prefix. Source maps stay at the unversioned root and are excluded
 * from the id.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { extname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib"

import { computeBuildId } from "./build-id.ts"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const dist = join(packageRoot, "dist")
const assets = join(dist, "assets")

const compressionExtensions = new Set([".css", ".html", ".js", ".mjs", ".svg", ".wasm", ".data"])

const compress = (filePath: string) => {
  const bytes = readFileSync(filePath)
  if (bytes.byteLength <= 1024) return
  writeFileSync(
    `${filePath}.br`,
    brotliCompressSync(bytes, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 }
    })
  )
  writeFileSync(`${filePath}.gz`, gzipSync(bytes, { level: 9 }))
}

const filesIn = (dir: string) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()

const read = (name: string) => readFileSync(join(assets, name), "utf8")

if (!existsSync(assets)) {
  throw new Error("dist/assets is missing; run vite build before the postbuild.")
}

const indexHtml = readFileSync(join(dist, "index.html"), "utf8")
const entryMatch = /<script[^>]+src="\.\/assets\/([^"]+\.js)"/.exec(indexHtml)
const entryName = entryMatch?.[1]
if (entryName === undefined) {
  throw new Error("index.html does not reference ./assets/<entry>.js")
}

// The page entry must not pull a database driver; each worker owns its own.
const pageBundle = read(entryName)
for (const banned of [
  "@electric-sql/pglite",
  "@effect/sql-pglite",
  "PgliteBrowserDatabase",
  "@effect/sql-sqlite-wasm",
  "SqliteWasmDatabase",
  "pglite.wasm",
  "pglite.data"
]) {
  if (pageBundle.includes(banned)) {
    throw new Error(`page bundle leaked ${banned}`)
  }
}
if (/pglite-[A-Za-z0-9_-]+\.(wasm|data)/.test(pageBundle)) {
  throw new Error("page bundle references a PGlite asset")
}

const jsFiles = filesIn(assets).filter((name) => name.endsWith(".js"))
const pgliteWorker = jsFiles.find((name) => name.startsWith("pglite-request-worker-"))
const requestWorker = jsFiles.find(
  (name) => name.startsWith("request-worker-") && !name.startsWith("pglite-request-worker-")
)
const sqliteWorker = jsFiles.find((name) => name.startsWith("sqlite-worker-"))
if (pgliteWorker === undefined || requestWorker === undefined || sqliteWorker === undefined) {
  throw new Error("the three Vite worker bundles are missing from dist/assets")
}

const sqliteDriverTokens = ["@effect/sql-sqlite-wasm", "@effect/wa-sqlite", "SqliteWasmDatabase"]
const pgliteDriverTokens = ["@electric-sql/pglite", "@effect/sql-pglite", "PgliteBrowserDatabase"]
const pgliteBundle = read(pgliteWorker)
const sqliteRequestBundle = read(requestWorker)
const sqliteWorkerBundle = read(sqliteWorker)
for (const token of sqliteDriverTokens) {
  if (pgliteBundle.includes(token)) throw new Error(`PGlite worker leaked ${token}`)
}
for (const token of pgliteDriverTokens) {
  if (sqliteRequestBundle.includes(token)) throw new Error(`SQLite request worker leaked ${token}`)
  if (sqliteWorkerBundle.includes(token)) throw new Error(`SQLite worker leaked ${token}`)
}

const allJs = jsFiles.map(read).join("\n")
if (allJs.includes("@cf-wasm/photon")) {
  throw new Error("a Vite output references Photon")
}
for (const name of jsFiles) {
  const content = read(name)
  for (const token of ["node:fs", "node:path", "node:os"]) {
    if (content.includes(token) && !content.includes("ENVIRONMENT_IS_NODE")) {
      throw new Error(`${name} leaked ${token} without the browser guard`)
    }
  }
}
if (!pgliteBundle.includes("ENVIRONMENT_IS_NODE")) {
  throw new Error("PGlite lost its ENVIRONMENT_IS_NODE guard")
}

for (const pattern of ["pglite-", "initdb-", "wa-sqlite-"]) {
  const names = filesIn(assets).filter((name) => name.startsWith(pattern))
  if (names.length === 0) throw new Error(`no ${pattern} asset was emitted`)
}

for (const name of filesIn(assets)) {
  if (!compressionExtensions.has(extname(name))) continue
  compress(join(assets, name))
}

const buildId = computeBuildId(assets)

const versionedDir = join(dist, "v", buildId)
mkdirSync(versionedDir, { recursive: true })
renameSync(assets, join(versionedDir, "assets"))
rmSync(join(dist, ".vite"), { recursive: true, force: true })

const withBase = indexHtml.replace("<head>", `<head>\n    <base href="./v/${buildId}/">`)
if (withBase === indexHtml) {
  throw new Error("index.html has no <head> for the versioned base")
}
writeFileSync(join(dist, "index.html"), withBase)
compress(join(dist, "index.html"))
writeFileSync(join(dist, "build-id.json"), `{"buildId":"${buildId}","entry":"assets/${entryName}"}\n`)

console.log(`built ${dist} (build ${buildId}, entry ${entryName})`)
