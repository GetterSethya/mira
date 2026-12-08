/**
 * Browser-free check of the example host contract from #110: the revalidated
 * entry document, the immutable versioned assets, compression negotiation, the
 * unknown-id 404, and HEAD. Run after the build:
 *   pnpm --filter @gettersethya/mira test:browser:host
 */
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { startStaticServer } from "./serve.ts"

const server = await startStaticServer({ port: 0 })
const buildId = server.buildId
if (buildId === undefined) {
  await server.close()
  throw new Error("dist/build-id.json is missing; run the build before verifying the host.")
}

const base = server.url
const versioned = `v/${buildId}`
const assetsDir = join(server.root, "v", buildId, "assets")
const fileNames = readdirSync(assetsDir)
const entryName = fileNames.find((name) => /^index-.*\.js$/.test(name))
if (entryName === undefined) {
  await server.close()
  throw new Error("the Vite entry bundle is missing from the versioned assets")
}
const entryPath = `${versioned}/assets/${entryName}`
const assetName = (prefix: string, extension: string) => {
  const name = fileNames.find((file) => file.startsWith(prefix) && file.endsWith(extension))
  if (name === undefined) throw new Error(`the ${prefix}*${extension} asset is missing`)
  return name
}
const wasmName = assetName("pglite-", ".wasm")
const dataName = assetName("pglite-", ".data")
const initdbName = assetName("initdb-", ".wasm")

// Deliberately independent of scripts/build-id.ts: a shared helper would only
// prove that the same code agrees with itself.
const computeServedBuildId = (dir: string) => {
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter(
      (name) =>
        !name.startsWith("index.html") &&
        !name.endsWith(".map") &&
        !name.endsWith(".map.br") &&
        !name.endsWith(".map.gz")
    )
    .sort()
  const hash = createHash("sha256")
  for (const name of files) {
    hash.update(name).update("\0").update(readFileSync(join(dir, name)))
  }
  return hash.digest("hex").slice(0, 16)
}
const get = (path: string, headers?: Readonly<Record<string, string>>) =>
  headers === undefined ? fetch(new URL(path, base)) : fetch(new URL(path, base), { headers })
const head = (path: string, headers?: Readonly<Record<string, string>>) =>
  headers === undefined
    ? fetch(new URL(path, base), { method: "HEAD" })
    : fetch(new URL(path, base), { method: "HEAD", headers })

try {
  assert.equal(
    computeServedBuildId(assetsDir),
    buildId,
    "the build id does not match the served bytes"
  )

  const entry = await get("/")
  assert.equal(entry.status, 200, "root status")
  assert.equal(entry.headers.get("cache-control"), "no-cache", "root cache policy")
  assert.equal(entry.headers.get("x-content-type-options"), "nosniff", "root nosniff")
  assert.match(entry.headers.get("content-type") ?? "", /text\/html/, "root content type")
  const etag = entry.headers.get("etag")
  assert.ok(etag !== null, "root ETag is missing")
  const html = await entry.text()
  assert.ok(
    html.includes(`<base href="./${versioned}/">`),
    "entry document does not point at the versioned build"
  )
  assert.ok(html.includes("./assets/"), "entry document does not load the Vite assets")

  const revalidated = await get("/", { "if-none-match": etag })
  assert.equal(revalidated.status, 304, "If-None-Match must revalidate the entry document")
  assert.equal(revalidated.headers.get("content-length"), null, "304 must not carry content-length")
  assert.equal(revalidated.headers.get("content-encoding"), null, "304 must not carry content-encoding")

  const brotli = await get(entryPath, { "accept-encoding": "br" })
  assert.equal(brotli.status, 200, "brotli asset status")
  assert.equal(
    brotli.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
    "asset cache policy"
  )
  assert.equal(brotli.headers.get("content-encoding"), "br", "brotli encoding")
  assert.match(brotli.headers.get("vary") ?? "", /accept-encoding/, "Vary is missing")

  const gzip = await get(entryPath, { "accept-encoding": "gzip" })
  assert.equal(gzip.headers.get("content-encoding"), "gzip", "gzip encoding")

  const qValues = await get(entryPath, { "accept-encoding": "br;q=0, gzip" })
  assert.equal(qValues.headers.get("content-encoding"), "gzip", "br;q=0 must not select brotli")

  const qOrdered = await get(entryPath, { "accept-encoding": "br;q=0.4, gzip;q=0.9" })
  assert.equal(qOrdered.headers.get("content-encoding"), "gzip", "a lower-q brotli must lose to gzip")

  const wildcard = await get(entryPath, { "accept-encoding": "*" })
  assert.equal(wildcard.headers.get("content-encoding"), "br", "* must select a supported encoding")

  const identity = await get(entryPath, { "accept-encoding": "identity" })
  assert.equal(identity.headers.get("content-encoding"), null, "Accept-Encoding: identity must serve identity")

  const wasmHead = await head(`${versioned}/assets/${wasmName}`, { "accept-encoding": "br" })
  assert.equal(wasmHead.status, 200, "HEAD asset status")
  assert.equal(wasmHead.headers.get("content-type"), "application/wasm", "wasm content type")
  assert.equal(wasmHead.headers.get("content-encoding"), "br", "wasm encoding")
  assert.equal(
    wasmHead.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
    "wasm cache policy"
  )
  assert.equal((await wasmHead.text()).length, 0, "HEAD must not return a body")

  const dataHead = await head(`${versioned}/assets/${dataName}`, { "accept-encoding": "br" })
  assert.equal(
    dataHead.headers.get("content-type"),
    "application/octet-stream",
    "PGlite data content type"
  )
  assert.equal(dataHead.headers.get("content-encoding"), "br", "PGlite data encoding")
  assert.equal(
    dataHead.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
    "PGlite data cache policy"
  )

  const initdbHead = await head(`${versioned}/assets/${initdbName}`, { "accept-encoding": "br" })
  assert.equal(initdbHead.headers.get("content-encoding"), "br", "initdb encoding")
  const compressedAssetBytes =
    Number(wasmHead.headers.get("content-length") ?? "0") +
    Number(dataHead.headers.get("content-length") ?? "0") +
    Number(initdbHead.headers.get("content-length") ?? "0")
  assert.ok(
    compressedAssetBytes > 0 && compressedAssetBytes < 5 * 1024 * 1024,
    `compressed PGlite assets must stay under 5 MiB, got ${compressedAssetBytes}`
  )

  const manifest = await get("build-id.json")
  assert.equal(manifest.status, 200, "manifest status")
  assert.equal(manifest.headers.get("cache-control"), "no-cache", "manifest cache policy")

  const stale = await get(`v/not-the-build/assets/${entryName}`)
  assert.equal(stale.status, 404, "unknown build id status")
  assert.equal(stale.headers.get("cache-control"), "no-store", "unknown build id cache policy")

  for (const path of [`v/${buildId}`, `v/${buildId}/`]) {
    const redirect = await fetch(new URL(path, base), { redirect: "manual" })
    assert.equal(redirect.status, 308, `${path} must redirect to the entry document`)
    assert.equal(redirect.headers.get("location"), "/", `${path} redirect target`)
  }

  assert.equal((await get(`${versioned}/build-id.json`)).status, 404, "the manifest is not an asset")
  assert.equal(
    (await get(`assets/${entryName}`)).status,
    404,
    "assets must not be served from the root"
  )

  // A build directory stays servable after the manifest moves on, so in-flight
  // pages survive a deploy that retains the previous directory.
  const retainedId = "verify-retained-build"
  const retainedDir = join(server.root, "v", retainedId)
  mkdirSync(retainedDir, { recursive: true })
  writeFileSync(join(retainedDir, "probe.txt"), "retained\n")
  try {
    const retained = await get(`v/${retainedId}/probe.txt`)
    assert.equal(retained.status, 200, "retained build status")
    assert.equal(
      retained.headers.get("cache-control"),
      "public, max-age=31536000, immutable",
      "retained build cache policy"
    )
    assert.equal(await retained.text(), "retained\n", "retained build body")
  } finally {
    rmSync(retainedDir, { recursive: true, force: true })
  }

  console.log(`PASS: host contract (build ${buildId})`)
} finally {
  await server.close()
}
