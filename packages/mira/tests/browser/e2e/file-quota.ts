import type { Browser, CDPSession, Page } from "playwright-core"
import { chromium } from "playwright-core"

import { startStaticServer } from "./serve.ts"

const password = "correct horse battery staple"
const runId = Date.now().toString(36)
const email = `quota-${runId}@example.com`
const largeFileSize = 2 * 1024 * 1024
const smallFileSize = 16 * 1024
const quotaHeadroomBytes = 1024 * 1024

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

const click = async (page: Page, name: string) => {
  await page.getByRole("button", { name }).click()
}

const readNumberField = (value: unknown, key: string): number | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const field: unknown = Reflect.get(value, key)
  return typeof field === "number" ? field : undefined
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
  page.on("dialog", (dialog) => {
    void dialog.accept()
  })

  await page.goto(server.url, { waitUntil: "load" })
  await page.locator("#banner").waitFor({ state: "visible", timeout: 20_000 })
  await expectText(page, "#status", "Ready (OPFS)")

  const origin = new URL(server.url).origin
  // The override must follow the boot, never precede it: setting a quota below
  // the SQLite footprint would break the database this test needs.
  const session: CDPSession = await page.context().newCDPSession(page)
  const usage: unknown = await session.send("Storage.getUsageAndQuota", { origin })
  const usedBytes = readNumberField(usage, "usage")
  if (usedBytes === undefined) {
    throw new Error("Storage.getUsageAndQuota did not report a usage value.")
  }
  const overrideBytes = usedBytes + quotaHeadroomBytes
  await session.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: overrideBytes })
  console.log(`Overrode ${origin} quota to ${overrideBytes} bytes (boot usage ${usedBytes}).`)

  await page.locator("#email").fill(email)
  await page.locator("#password").fill(password)
  await click(page, "Register")
  await expectText(page, "#result", "Registered")
  await click(page, "Log in")
  await expectText(page, "#session", "Signed in as")

  // CUJ 6: a write over the real quota returns 507 and leaves no partial key,
  // then a small write still succeeds without clearing the database.
  await page.locator("#post-title").fill(`Quota ${runId}`)
  await page.locator("#file-input").setInputFiles({
    name: "quota.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(largeFileSize)
  })
  await click(page, "Upload attachment to a new post")
  await expectText(page, "#file-status", "507")
  await expectText(page, "#file-status", "insufficient_storage")

  await page.locator("#post-title").fill(`Quota small ${runId}`)
  await page.locator("#file-input").setInputFiles({
    name: "small.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(smallFileSize)
  })
  await click(page, "Upload attachment to a new post")
  await expectText(page, "#file-status", "201")

  console.log(`PASS: browser file quota smoke on ${origin}`)
} catch (error) {
  console.error("FAIL: browser file quota smoke", error)
  process.exitCode = 1
} finally {
  await browser?.close()
  await server.close()
}
