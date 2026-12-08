import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import type { Browser, Page } from "playwright-core"
import { chromium } from "playwright-core"
import { Schema } from "effect"

import { startStaticServer } from "./serve.ts"

const dist = fileURLToPath(new URL("../dist", import.meta.url))
const runId = Date.now().toString(36)
const password = "correct horse battery staple"

const expectText = async (page: Page, selector: string, expected: string) => {
  await page.waitForFunction(
    (args: { selector: string; expected: string }) => {
      const element = document.querySelector(args.selector)
      return element !== null && (element.textContent ?? "").includes(args.expected)
    },
    { selector, expected },
    { timeout: 60_000 }
  )
}

const click = async (page: Page, name: string) => {
  await page.getByRole("button", { name }).click()
}

const telemetryCount = async (page: Page) => {
  const text = await page.locator("#telemetry").textContent()
  const match = /Telemetry: (\d+) logs/.exec(text ?? "")
  return match === null ? 0 : Number(match[1])
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))

const field = (value: unknown, key: string): unknown => {
  if (typeof value !== "object" || value === null) throw new Error(`expected an object for ${key}`)
  return Reflect.get(value, key)
}

interface ApiReply {
  readonly status: number
  readonly body: string
}

const apiRequest = (page: Page, method: string, path: string, body?: string) =>
  page.evaluate(
    async (args: { readonly method: string; readonly path: string; readonly body: string | undefined }): Promise<ApiReply> => {
      const hook: unknown = Reflect.get(globalThis, "__miraPreset")
      if (typeof hook !== "object" || hook === null) throw new Error("preset hook missing")
      const request: unknown = Reflect.get(hook, "request")
      if (typeof request !== "function") throw new Error("preset request missing")
      const init = {
        method: args.method,
        ...(args.body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: args.body })
      }
      const reply: unknown = Reflect.apply(request, undefined, [args.path, init])
      const resolved: unknown = await reply
      if (typeof resolved !== "object" || resolved === null) throw new Error("preset reply is not an object")
      const status: unknown = Reflect.get(resolved, "status")
      const text: unknown = Reflect.get(resolved, "body")
      if (typeof status !== "number" || typeof text !== "string") {
        throw new Error("preset reply is not an HTTP response")
      }
      return { status, body: text }
    },
    { method, path, body }
  )

const assertProbe = async (page: Page, name: string) => {
  const createdReply = await apiRequest(
    page,
    "POST",
    "/api/collections/preset_probe",
    encodeJson({ title: `probe-${name}`, done: true })
  )
  if (createdReply.status !== 201) throw new Error(`${name}: probe create ${createdReply.status}`)
  const created = decodeJson(createdReply.body)
  const id = String(field(created, "id"))
  const done = field(created, "done")
  if (done !== true && done !== 1) throw new Error(`${name}: probe boolean was ${String(done)}`)

  const updated = await apiRequest(
    page,
    "PATCH",
    `/api/collections/preset_probe/${id}`,
    encodeJson({ done: false })
  )
  if (updated.status !== 200) throw new Error(`${name}: probe update ${updated.status}`)
  const updatedRow = decodeJson(
    (await apiRequest(page, "GET", `/api/collections/preset_probe/${id}`)).body
  )
  const updatedDone = field(updatedRow, "done")
  if (updatedDone !== false && updatedDone !== 0) {
    throw new Error(`${name}: probe update value ${String(updatedDone)}`)
  }

  for (const suffix of ["cursor-a", "cursor-b"]) {
    const reply = await apiRequest(
      page,
      "POST",
      "/api/collections/preset_probe",
      encodeJson({ title: `probe-${name}-${suffix}` })
    )
    if (reply.status !== 201) throw new Error(`${name}: cursor seed ${reply.status}`)
  }

  const all = decodeJson(
    (await apiRequest(page, "GET", "/api/collections/preset_probe?limit=10")).body
  )
  const allItems = field(all, "items")
  if (!Array.isArray(allItems) || allItems.length < 3) {
    throw new Error(
      `${name}: expected at least 3 probe rows, got ${String(
        Array.isArray(allItems) ? allItems.length : "none"
      )} ${encodeJson(all)}`
    )
  }

  const first = decodeJson((await apiRequest(page, "GET", "/api/collections/preset_probe?limit=1")).body)
  const items = field(first, "items")
  if (!Array.isArray(items) || items.length !== 1) {
    throw new Error(`${name}: cursor first page ${encodeJson(first)}`)
  }
  const next = field(first, "nextCursor")
  if (typeof next !== "string" && typeof next !== "number") {
    throw new Error(`${name}: cursor missing ${encodeJson(first)}`)
  }
  const second = decodeJson(
    (
      await apiRequest(
        page,
        "GET",
        `/api/collections/preset_probe?limit=1&cursor=${encodeURIComponent(String(next))}`
      )
    ).body
  )
  const secondItems = field(second, "items")
  if (!Array.isArray(secondItems) || secondItems.length !== 1) {
    throw new Error(`${name}: cursor second page`)
  }

  const bulkReply = await apiRequest(
    page,
    "POST",
    "/api/collections/preset_probe/bulk",
    encodeJson({ records: [{ title: `bulk-${name}-a` }, { title: `bulk-${name}-b` }] })
  )
  if (bulkReply.status !== 201) throw new Error(`${name}: bulk ${bulkReply.status}`)
  const bulkRecords = field(decodeJson(bulkReply.body), "records")
  if (!Array.isArray(bulkRecords) || bulkRecords.length !== 2) {
    throw new Error(`${name}: bulk count`)
  }

  const deletedReply = await apiRequest(page, "DELETE", `/api/collections/preset_probe/${id}`)
  if (deletedReply.status !== 204) throw new Error(`${name}: delete ${deletedReply.status}`)
  const gone = await apiRequest(page, "GET", `/api/collections/preset_probe/${id}`)
  if (gone.status !== 404) throw new Error(`${name}: deleted row is still readable (${gone.status})`)
}

const assertKindMismatch = async (page: Page, serverUrl: string) => {
  await page.goto(serverUrl, { waitUntil: "load" })
  await page.locator("#banner").waitFor({ state: "visible", timeout: 60_000 })
  await expectText(page, "#status", "Ready (OPFS).")
  await page.goto(`${serverUrl}?mode=memory`, { waitUntil: "load" })
  await page.locator("#banner").waitFor({ state: "visible", timeout: 60_000 })
  await expectText(page, "#status", "Ready (memory).")
  await page.evaluate(async () => {
    const dispose: unknown = Reflect.get(globalThis, "__miraDispose")
    if (typeof dispose === "function") {
      await Promise.resolve(Reflect.apply(dispose, undefined, []))
    }
    const root = await navigator.storage.getDirectory()
    try {
      await root.removeEntry("opfs", { recursive: true })
    } catch {
      // The directory may already be gone.
    }
    const files = await root.getDirectoryHandle("files", { create: true })
    const app = await files.getDirectoryHandle("example-browser", { create: true })
    const file = await app.getFileHandle("kind-mismatch-sentinel.txt", { create: true })
    const writer = await file.createWritable()
    await writer.write("keep")
    await writer.close()
  })
  await page.goto(`${serverUrl}?presetTest=1&presetMismatch=pglite`, { waitUntil: "load" })
  await expectText(page, "#status", "Boot failed")
  await expectText(page, "#status", "page descriptor")
  if (await page.locator("#reset-storage").isVisible()) {
    throw new Error("kind mismatch showed Reset after a false eviction")
  }
  const survives = await page.evaluate(async () => {
    try {
      const root = await navigator.storage.getDirectory()
      const files = await root.getDirectoryHandle("files", { create: false })
      const app = await files.getDirectoryHandle("example-browser", { create: false })
      await app.getFileHandle("kind-mismatch-sentinel.txt", { create: false })
      return true
    } catch {
      return false
    }
  })
  if (!survives) throw new Error("kind mismatch deleted the app files")
}

const boot = async (page: Page, url: string, status: string) => {
  await page.goto(url, { waitUntil: "load" })
  await page.locator("#banner").waitFor({ state: "visible", timeout: 60_000 })
  await expectText(page, "#status", status)
}

const signInAndCreate = async (page: Page, email: string, title: string) => {
  await page.locator("#email").fill(email)
  await page.locator("#password").fill(password)
  await click(page, "Register")
  await expectText(page, "#result", "Registered")
  await click(page, "Log in")
  await expectText(page, "#session", "Signed in as")
  await page.locator("#post-title").fill(title)
  await page.locator("#post-body").fill("Written through the bearer token.")
  await click(page, "Create post with token")
  await expectText(page, "#result", "Created post")
  await click(page, "List posts")
  await expectText(page, "#posts", title)
}

const assertPersisted = async (page: Page, status: string, email: string, title: string) => {
  await page.reload({ waitUntil: "load" })
  await page.locator("#banner").waitFor({ state: "visible", timeout: 60_000 })
  await expectText(page, "#status", status)
  await page.locator("#email").fill(email)
  await page.locator("#password").fill(password)
  await click(page, "Log in")
  await expectText(page, "#session", "Signed in as")
  await click(page, "List posts")
  await expectText(page, "#posts", title)
}

const assertBundles = () => {
  const buildIdMatch = /"buildId"\s*:\s*"([A-Za-z0-9_-]+)"/.exec(
    readFileSync(join(dist, "build-id.json"), "utf8")
  )
  const buildId = buildIdMatch?.[1]
  if (buildId === undefined) {
    throw new Error("dist/build-id.json is missing; run the build first")
  }
  const assetsDir = join(dist, "v", buildId, "assets")
  const fileNames = readdirSync(assetsDir)
  const entryName = fileNames.find((name) => /^index-.*\.js$/.test(name))
  if (entryName === undefined) {
    throw new Error("the Vite entry bundle is missing from dist")
  }
  const pageBundle = readFileSync(join(assetsDir, entryName), "utf8")
  for (const banned of [
    "@electric-sql/pglite",
    "@effect/sql-pglite",
    "PgliteBrowserDatabase",
    "@effect/sql-sqlite-wasm",
    "SqliteWasmDatabase"
  ]) {
    if (pageBundle.includes(banned)) {
      throw new Error(`page bundle leaked ${banned}`)
    }
  }
  if (/pglite-[A-Za-z0-9_-]+\.(wasm|data)/.test(pageBundle) || pageBundle.includes("wa-sqlite-")) {
    throw new Error("page bundle referenced a database asset")
  }

  const jsFiles = fileNames.filter((name) => name.endsWith(".js"))
  for (const name of jsFiles) {
    const content = readFileSync(join(assetsDir, name), "utf8")
    for (const banned of ["node:fs", "node:path", "node:os"]) {
      if (content.includes(banned) && !content.includes("ENVIRONMENT_IS_NODE")) {
        throw new Error(`${name} leaked ${banned} without the browser guard`)
      }
    }
  }
  const all = jsFiles.map((name) => readFileSync(join(assetsDir, name), "utf8")).join("\n")
  if (!jsFiles.some((name) => name.startsWith("pglite-request-worker-"))) {
    throw new Error("the PGlite request worker was expected as its own Vite chunk")
  }
  if (!jsFiles.some((name) => name.startsWith("sqlite-worker-"))) {
    throw new Error("the SQLite worker was expected as its own Vite chunk")
  }
  if (!all.includes("ENVIRONMENT_IS_NODE")) {
    throw new Error("PGlite's node:module import lost its browser guard")
  }
  if (!fileNames.some((name) => /^pglite-.*\.wasm$/.test(name))) {
    throw new Error("the PGlite WASM asset is missing")
  }
  if (!fileNames.some((name) => /^pglite-.*\.data$/.test(name))) {
    throw new Error("the PGlite data asset is missing")
  }
  if (!fileNames.some((name) => /^initdb-.*\.wasm$/.test(name))) {
    throw new Error("the PGlite initdb asset is missing")
  }
}

const assertBootTimeouts = async (
  page: Page,
  name: string,
  expected: { readonly readyTimeoutMs: number; readonly disposeTimeoutMs: number }
) => {
  const actual: unknown = await page.evaluate(() => Reflect.get(globalThis, "__miraBootTimeouts"))
  const isTimeouts = (
    value: unknown
  ): value is { readonly readyTimeoutMs: number; readonly disposeTimeoutMs: number } =>
    typeof value === "object" &&
    value !== null &&
    "readyTimeoutMs" in value &&
    "disposeTimeoutMs" in value &&
    typeof value.readyTimeoutMs === "number" &&
    typeof value.disposeTimeoutMs === "number"
  if (!isTimeouts(actual)) {
    throw new Error(`${name}: the page did not report an effective boot timeouts object`)
  }
  if (
    actual.readyTimeoutMs !== expected.readyTimeoutMs ||
    actual.disposeTimeoutMs !== expected.disposeTimeoutMs
  ) {
    throw new Error(
      `${name}: expected ${expected.readyTimeoutMs}/${expected.disposeTimeoutMs} ms, ` +
        `got ${actual.readyTimeoutMs}/${actual.disposeTimeoutMs} ms`
    )
  }
}

const cases = [
  {
    name: "sqlite-opfs",
    url: "/?presetTest=1",
    status: "Ready (OPFS).",
    timeouts: { readyTimeoutMs: 20_000, disposeTimeoutMs: 5_000 },
    persisted: true
  },
  {
    name: "sqlite-memory",
    url: "/?mode=memory&presetTest=1",
    status: "Ready (memory).",
    timeouts: { readyTimeoutMs: 20_000, disposeTimeoutMs: 5_000 },
    persisted: false
  },
  {
    name: "pglite-idb",
    url: `/?preset=pglite&db=preset-pg-${runId}&presetTest=1`,
    status: "Ready (PGlite, IndexedDB).",
    timeouts: { readyTimeoutMs: 60_000, disposeTimeoutMs: 15_000 },
    persisted: true
  },
  {
    name: "pglite-memory",
    url: "/?preset=pglite&mode=memory&presetTest=1",
    status: "Ready (PGlite, memory).",
    timeouts: { readyTimeoutMs: 60_000, disposeTimeoutMs: 15_000 },
    persisted: false
  }
] as const

assertBundles()

const server = await startStaticServer()
let browser: Browser | undefined

try {
  browser = await chromium.launch({ channel: "chrome", headless: true })

  for (const item of cases) {
    const page = await browser.newPage()
    page.on("console", (message) => {
      if (message.type() === "error") console.error(`[${item.name}] ${message.text()}`)
    })
    page.on("pageerror", (error) => console.error(`[${item.name}] ${error.message}`))
    page.on("dialog", (dialog) => {
      void dialog.accept()
    })

    const url = new URL(item.url, server.url).href
    await boot(page, url, item.status)
    await assertBootTimeouts(page, item.name, item.timeouts)
    const email = `preset-${item.name}-${runId}@example.com`
    const title = `Preset ${item.name} ${runId}`
    await signInAndCreate(page, email, title)
    await assertProbe(page, item.name)

    await click(page, "Read telemetry")
    await expectText(page, "#telemetry", "Telemetry:")
    const logs = await telemetryCount(page)
    if (logs < 1) throw new Error(`${item.name}: no telemetry rows`)
    if (item.persisted) await assertPersisted(page, item.status, email, title)
    await page.close()
    console.log(`PASS: ${item.name}`)
  }

  const mismatchPage = await browser.newPage()
  await assertKindMismatch(mismatchPage, server.url)
  await mismatchPage.close()
  console.log("PASS: kind mismatch fails before the eviction probe")

  console.log(`PASS: browser database presets (${cases.length}) on ${server.url}`)
} catch (error) {
  console.error("FAIL: browser database presets", error)
  process.exitCode = 1
} finally {
  await browser?.close()
  await server.close()
}
