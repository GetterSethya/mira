import type { Browser, Page } from "playwright-core"
import { chromium } from "playwright-core"

import { startStaticServer } from "./serve.ts"

const password = "correct horse battery staple"
const runId = Date.now().toString(36)
const email = `smoke-${runId}@example.com`
const title = `Browser smoke ${runId}`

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

const server = await startStaticServer()
let browser: Browser | undefined

try {
  browser = await chromium.launch({ channel: "chrome", headless: true })
  const page = await browser.newPage()
  page.on("console", (message) => {
    if (message.type() === "error") console.error(`[page console] ${message.text()}`)
  })
  page.on("pageerror", (error) => console.error(`[page error] ${error.message}`))

  await page.goto(`${server.url}?mode=memory`, { waitUntil: "load" })

  const banner = page.locator("#banner")
  await banner.waitFor({ state: "visible", timeout: 20_000 })
  const bannerText = await banner.textContent()
  if (bannerText === null || !bannerText.includes("In-tab demo")) {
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

  console.log(`PASS: browser example persisted "${title}" across reload`)
} catch (error) {
  console.error("FAIL: browser example smoke", error)
  process.exitCode = 1
} finally {
  await browser?.close()
  await server.close()
}
