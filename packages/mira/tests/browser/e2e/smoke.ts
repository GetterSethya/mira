import type { Browser, Page } from "playwright-core"
import { chromium } from "playwright-core"

import { startStaticServer } from "./serve.ts"

const password = "correct horse battery staple"
const runId = Date.now().toString(36)
const email = `smoke-${runId}@example.com`
const title = `Browser smoke ${runId}`
/** A 1x1 transparent PNG, so the image branch renders a real image. */
const pngBuffer = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
)
const textFileContent = `hello from opfs ${runId}`
const oversizeTitle = `Oversize ${runId}`
const budgetBytes = 2 * 1024 * 1024
const budgetFileSize = 1536 * 1024

const expectText = async (page: Page, selector: string, expected: string) => {
  await page.waitForFunction(
    (args: { selector: string; expected: string }) => {
      const element = document.querySelector(args.selector)
      return element !== null && (element.textContent ?? "").includes(args.expected)
    },
    { selector, expected },
    { timeout: 20_000 }
  )
}

const expectNoText = async (page: Page, selector: string, unexpected: string) => {
  const text = await page.locator(selector).textContent()
  if ((text ?? "").includes(unexpected)) {
    throw new Error(`Unexpected "${unexpected}" in ${selector}.`)
  }
}

const click = async (page: Page, name: string) => {
  await page.getByRole("button", { name }).click()
}

const telemetryCount = async (page: Page) => {
  const text = await page.locator("#telemetry").textContent()
  const match = /Telemetry: (\d+) logs/.exec(text ?? "")
  return match === null ? 0 : Number(match[1])
}

const oldestLogId = async (page: Page) => {
  const text = await page.locator("#telemetry").textContent()
  const match = /Oldest id: (\S+)/.exec(text ?? "")
  return match === null ? "" : match[1]
}

const server = await startStaticServer({ port: 0 })
let browser: Browser | undefined

try {
  browser = await chromium.launch({ channel: "chrome", headless: true })
  const page = await browser.newPage()
  page.on("console", (message) => {
    if (message.type() === "error") console.error(`[page console] ${message.text()}`)
  })
  page.on("pageerror", (error) => console.error(`[page error] ${error.message}`))
  // The clear-files action asks for confirmation; accept it in the smoke.
  page.on("dialog", (dialog) => {
    void dialog.accept()
  })

  await page.goto(`${server.url}?mode=memory`, { waitUntil: "load" })

  const banner = page.locator("#banner")
  await banner.waitFor({ state: "visible", timeout: 20_000 })
  const bannerText = await banner.textContent()
  if (bannerText === null || !bannerText.includes("Local-first in-tab runtime")) {
    throw new Error("The in-tab banner is not visible.")
  }

  // Memory mode must boot without starting the SQLite worker.
  await expectText(page, "#status", "Ready (memory)")
  await click(page, "List posts")
  await expectText(page, "#result", "Listed")

  await page.goto(server.url, { waitUntil: "load" })
  await expectText(page, "#status", "Ready (OPFS)")

  await click(page, "List posts")
  await expectText(page, "#result", "Listed")

  await click(page, "Create post anonymously")
  await expectText(page, "#result", "denied")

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

  // CUJ 1: upload a PNG and a text file, then read both back through the bridge.
  await page.locator("#post-title").fill(`PNG ${runId}`)
  await page.locator("#file-input").setInputFiles({
    name: "pixel.png",
    mimeType: "image/png",
    buffer: pngBuffer
  })
  await click(page, "Upload attachment to a new post")
  await expectText(page, "#file-status", "Created post")
  await expectText(page, "#file-status", "201")
  await click(page, "Read attachment with protected token")
  await expectText(page, "#file-status", "Read")
  await page.waitForFunction(
    () => {
      const image = document.querySelector("#file-content img")
      return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0
    },
    undefined,
    { timeout: 10_000 }
  )

  await page.locator("#post-title").fill(`Text ${runId}`)
  await page.locator("#file-input").setInputFiles({
    name: "note.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(textFileContent, "utf8")
  })
  await click(page, "Upload attachment to a new post")
  await expectText(page, "#file-status", "Created post")
  await click(page, "Read attachment with protected token")
  await expectText(page, "#file-content", textFileContent)

  await click(page, "Read telemetry")
  await expectText(page, "#telemetry", "Telemetry:")
  const logsBeforeReload = await telemetryCount(page)
  const oldestBeforeReload = await oldestLogId(page)
  if (logsBeforeReload < 1 || oldestBeforeReload === "" || oldestBeforeReload === "(none)") {
    throw new Error("Telemetry did not record any log rows.")
  }

  await page.reload({ waitUntil: "load" })
  await page.locator("#banner").waitFor({ state: "visible", timeout: 20_000 })
  await expectText(page, "#status", "Ready")

  await page.locator("#email").fill(email)
  await page.locator("#password").fill(password)
  await click(page, "Log in")
  await expectText(page, "#session", "Signed in as")

  await click(page, "List posts")
  await expectText(page, "#posts", title)

  // CUJ 2: the record still points at the same key and the bytes still read
  // after a reload. The page restored the newest attachment post from the list.
  await click(page, "Read attachment with protected token")
  await expectText(page, "#file-content", textFileContent)

  // CUJ 4: a protected file without a token is rejected.
  await click(page, "Read attachment without token")
  await expectText(page, "#file-status", "403")

  // CUJ 5: the page preflight rejects a file over the 8 MiB file limit and
  // never creates a record.
  await page.locator("#post-title").fill(oversizeTitle)
  await page.locator("#file-input").setInputFiles({
    name: "oversize.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(8 * 1024 * 1024 + 1)
  })
  await click(page, "Upload attachment to a new post")
  await expectText(page, "#file-status", "Rejected before upload")
  await click(page, "List posts")
  await expectText(page, "#result", "Listed")
  await expectNoText(page, "#posts", oversizeTitle)

  await click(page, "Read telemetry")
  await expectText(page, "#telemetry", "Telemetry:")
  const logsAfterReload = await telemetryCount(page)
  const oldestAfterReload = await oldestLogId(page)
  if (logsAfterReload < logsBeforeReload) {
    throw new Error(
      `Telemetry did not persist across reload: ${logsBeforeReload} rows before, ${logsAfterReload} after.`
    )
  }
  if (oldestAfterReload !== oldestBeforeReload) {
    throw new Error(
      `Telemetry lost its oldest row across reload: ${oldestBeforeReload} before, ${oldestAfterReload} after.`
    )
  }

  // CUJ 6: a lowered per-app file budget rejects the second upload with 507,
  // clearFiles reclaims the namespace, and the next upload succeeds.
  await page.goto(`${server.url}?maxStore=${budgetBytes}`, { waitUntil: "load" })
  await page.locator("#banner").waitFor({ state: "visible", timeout: 20_000 })
  await expectText(page, "#status", "Ready (OPFS)")

  await page.locator("#email").fill(email)
  await page.locator("#password").fill(password)
  await click(page, "Log in")
  await expectText(page, "#session", "Signed in as")

  await page.locator("#post-title").fill(`Budget one ${runId}`)
  await page.locator("#file-input").setInputFiles({
    name: "budget-one.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(budgetFileSize)
  })
  await click(page, "Upload attachment to a new post")
  await expectText(page, "#file-status", "201")

  await page.locator("#post-title").fill(`Budget two ${runId}`)
  await page.locator("#file-input").setInputFiles({
    name: "budget-two.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(budgetFileSize)
  })
  await click(page, "Upload attachment to a new post")
  await expectText(page, "#file-status", "507")
  await expectText(page, "#file-status", "insufficient_storage")

  await click(page, "Clear all files")
  await expectText(page, "#file-status", "Cleared")

  await page.locator("#post-title").fill(`Budget three ${runId}`)
  await page.locator("#file-input").setInputFiles({
    name: "budget-three.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(256 * 1024)
  })
  await click(page, "Upload attachment to a new post")
  await expectText(page, "#file-status", "201")

  // CUJ 7: deleting the record removes it; a later read returns 404.
  await click(page, "Delete last post and read it")
  await expectText(page, "#file-status", "404")

  console.log(`PASS: browser fixture persisted "${title}" and its files across reload`)
} catch (error) {
  console.error("FAIL: browser example smoke", error)
  process.exitCode = 1
} finally {
  await browser?.close()
  await server.close()
}
