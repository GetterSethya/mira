/**
 * Measure the PGlite payload on the example host: cold and warm boot over the
 * precompressed, versioned asset route. Asset bytes are counted at the server
 * because PGlite fetches its WASM and data files inside the request worker, and
 * worker requests do not appear in the page's PerformanceResourceTiming
 * timeline.
 *
 * Run after the build:
 *   pnpm --filter mira-example-browser measure:host
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import type { BrowserContext, CDPSession, Page } from "playwright-core"
import { chromium } from "playwright-core"

import { startStaticServer, type StaticRequestRecord } from "./serve.ts"

const appRoot = fileURLToPath(new URL("..", import.meta.url))
const measurements = join(appRoot, "measurements")
const READY_TIMEOUT_MS = 120_000
const ASSETS = ["pglite.wasm", "pglite.data", "initdb.wasm"] as const

const matchesAsset = (path: string, name: (typeof ASSETS)[number]) =>
  name === "pglite.wasm"
    ? /\/pglite-[^/]+\.wasm$/.test(path)
    : name === "pglite.data"
      ? /\/pglite-[^/]+\.data$/.test(path)
      : /\/initdb-[^/]+\.wasm$/.test(path)
const MAX_COLD_BYTES = 6 * 1024 * 1024

const mbpsValue = Number(process.env.MIRA_MEASURE_MBPS ?? "2")
const mbps = Number.isFinite(mbpsValue) && mbpsValue > 0 ? mbpsValue : 2

interface Session {
  readonly context: BrowserContext
  readonly page: Page
  readonly cdp: CDPSession
  readonly profile: string
}

interface Pass {
  readonly readyMs: number
  readonly served: ReadonlyArray<StaticRequestRecord>
}

const open = async (profile: string) => {
  try {
    const context = await chromium.launchPersistentContext(profile, {
      channel: "chrome",
      headless: true
    })
    const page = context.pages()[0] ?? (await context.newPage())
    const cdp = await context.newCDPSession(page)
    await cdp.send("Network.enable")
    return { context, page, cdp, profile }
  } catch (error) {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
    throw error
  }
}

const close = async (session: Session, removeProfile = true) => {
  await session.context.close()
  if (removeProfile) rmSync(session.profile, { recursive: true, force: true, maxRetries: 5 })
}

const newProfile = () => mkdtempSync(join(tmpdir(), "mira-pglite-host-"))

const server = await startStaticServer({ port: 0, recordRequests: true })
if (server.versionedUrl === undefined || server.buildId === undefined) {
  await server.close()
  throw new Error("dist/build-id.json is missing; run the build before measuring.")
}
const buildId = server.buildId

const runPass = async (
  session: Session,
  options: { readonly cacheDisabled: boolean; readonly throttle: boolean }
): Promise<Pass> => {
  await session.cdp.send("Network.setCacheDisabled", { cacheDisabled: options.cacheDisabled })
  await session.cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: options.throttle ? 40 : 0,
    downloadThroughput: options.throttle ? (mbps * 1024 * 1024) / 8 : -1,
    uploadThroughput: options.throttle ? 64 * 1024 : -1,
    connectionType: options.throttle ? "cellular3g" : "wifi"
  })
  const start = server.requests.length
  const started = Date.now()
  // The root is the revalidated entry document; its base points at
  // ./v/<id>/assets, where Vite's hashed entry and workers live.
  await session.page.goto(`${server.url}?preset=pglite`, { waitUntil: "load" })
  try {
    await session.page.waitForFunction(
      () => (document.querySelector("#status")?.textContent ?? "").includes("Ready (PGlite"),
      undefined,
      { timeout: READY_TIMEOUT_MS }
    )
  } catch (error) {
    const status = await session.page.locator("#status").textContent()
    throw new Error(`boot did not reach Ready (PGlite): ${status ?? "no status"}`, { cause: error })
  }
  return { readyMs: Date.now() - started, served: server.requests.slice(start) }
}

let cold: Pass | undefined
let warm: Pass | undefined
let coldFast: Pass | undefined
let chromeVersion = "unknown"

try {
  // Cold and warm use the same profile but separate browser processes, so the
  // warm pass proves the disk cache, not just an in-process memory cache.
  const coldProfile = newProfile()
  const coldSession = await open(coldProfile)
  try {
    cold = await runPass(coldSession, { cacheDisabled: true, throttle: true })
  } finally {
    await close(coldSession, false)
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 500))
  const warmSession = await open(coldProfile)
  try {
    chromeVersion = warmSession.context.browser()?.version() ?? "unknown"
    warm = await runPass(warmSession, { cacheDisabled: false, throttle: true })
  } finally {
    await close(warmSession)
  }
  const fast = await open(newProfile())
  try {
    coldFast = await runPass(fast, { cacheDisabled: true, throttle: false })
  } finally {
    await close(fast)
  }
} finally {
  await server.close()
}

const isAsset = (record: StaticRequestRecord) =>
  ASSETS.some((name) => matchesAsset(record.path, name))
const isVersionedAsset = (record: StaticRequestRecord) =>
  record.path.startsWith("/v/") && !record.path.endsWith(".map")

const summarize = (pass: Pass) => {
  const bytes = pass.served.reduce((sum, record) => sum + record.bytes, 0)
  const asset = Object.fromEntries(
    ASSETS.map(
      (name) =>
        [
          name,
          pass.served
            .filter((record) => matchesAsset(record.path, name))
            .reduce((sum, record) => sum + record.bytes, 0)
        ] as const
    )
  )
  return {
    readyMs: pass.readyMs,
    bytes,
    requests: pass.served.length,
    asset,
    assetRequests: pass.served.filter(isAsset).length,
    versionedRequests: pass.served.filter(isVersionedAsset).length
  }
}

const summary = {
  cold: summarize(cold),
  warm: summarize(warm),
  coldFast: summarize(coldFast)
}

// A warm load must reuse every versioned subresource; a 304 for the entry
// document is expected and does not transfer an asset.
if (summary.warm.versionedRequests !== 0) {
  throw new Error(
    `warm boot requested ${summary.warm.versionedRequests} versioned files; immutable caching failed`
  )
}
const coldAssets = cold.served.filter(isAsset)
if (coldAssets.length !== ASSETS.length || coldAssets.some((record) => record.encoding !== "br")) {
  throw new Error(
    `cold boot did not serve the three PGlite assets as brotli: ` +
      coldAssets.map((record) => `${record.path}:${record.encoding}`).join(", ")
  )
}
if (coldAssets.some((record) => record.status !== 200 || !record.immutable)) {
  throw new Error("cold PGlite assets were not 200 from the immutable route")
}
if (summary.cold.bytes > MAX_COLD_BYTES) {
  throw new Error(`cold boot transferred ${summary.cold.bytes} bytes, above the ${MAX_COLD_BYTES} budget`)
}

const mib = (bytes: number) => (bytes / (1024 * 1024)).toFixed(2)

const table = [
  "| Run | Cache | Network | Ready | Total transfer | Requests | Asset requests |",
  "|---|---|---|---:|---:|---:|---:|",
  `| Cold | disabled | ${mbps} Mbps, 40 ms | ${summary.cold.readyMs} ms | ${mib(summary.cold.bytes)} MiB | ${summary.cold.requests} | ${summary.cold.assetRequests} |`,
  `| Warm | enabled | ${mbps} Mbps, 40 ms | ${summary.warm.readyMs} ms | ${mib(summary.warm.bytes)} MiB | ${summary.warm.requests} | ${summary.warm.assetRequests} |`,
  `| Cold | disabled | unthrottled | ${summary.coldFast.readyMs} ms | ${mib(summary.coldFast.bytes)} MiB | ${summary.coldFast.requests} | ${summary.coldFast.assetRequests} |`
].join("\n")

const report = [
  "# PGlite host measurement",
  "",
  `- Date: ${new Date().toISOString()}`,
  `- Build: ${buildId}`,
  `- Chrome: ${chromeVersion}`,
  "",
  table,
  "",
  "| Asset | Cold bytes | Warm bytes |",
  "|---|---:|---:|",
  ...ASSETS.map((name) => `| \`${name}\` | ${summary.cold.asset[name]} | ${summary.warm.asset[name]} |`),
  "",
  "The warm pass revalidates the entry document; it transfers no versioned asset.",
  ""
].join("\n")

mkdirSync(measurements, { recursive: true })
writeFileSync(join(measurements, "pglite-boot.md"), report)
console.log(table)
console.log("")
console.log(`wrote ${join(measurements, "pglite-boot.md")}`)
