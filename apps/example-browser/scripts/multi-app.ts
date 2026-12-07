import type { Page } from "playwright-core"
import { chromium } from "playwright-core"

import { startStaticServer } from "./serve.ts"

const runId = Date.now().toString(36)
const dbOne = `multi-one-${runId}`
const dbTwo = `multi-two-${runId}`

const expectText = async (page: Page, selector: string, expected: string) => {
  await page.waitForFunction(
    (args: { readonly selector: string; readonly expected: string }) => {
      const element = document.querySelector(args.selector)
      return element !== null && (element.textContent ?? "").includes(args.expected)
    },
    { selector, expected },
    { timeout: 60_000 }
  )
}

const heldLocks = async (page: Page): Promise<ReadonlyArray<string>> =>
  page.evaluate(async () => {
    const snapshot = await navigator.locks.query()
    return (snapshot.held ?? []).flatMap((held) => (held.name === undefined ? [] : [held.name]))
  })

const markerKeys = async (page: Page): Promise<ReadonlyArray<string>> =>
  page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith("mira:opfs-initialized:"))
      .sort()
  )

const check = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message)
}

const server = await startStaticServer()
const browser = await chromium.launch({ channel: "chrome", headless: true })

try {
  const context = await browser.newContext()
  const one = await context.newPage()
  await one.goto(`${server.url}?preset=pglite&appId=multi-one&db=${dbOne}`, {
    waitUntil: "load"
  })
  await expectText(one, "#status", "Ready (PGlite, IndexedDB)")

  // A second PGlite database on the same origin boots beside the first: its
  // IndexedDB store, marker key, and Web Lock are its own.
  const two = await context.newPage()
  await two.goto(`${server.url}?preset=pglite&appId=multi-two&db=${dbTwo}`, {
    waitUntil: "load"
  })
  await expectText(two, "#status", "Ready (PGlite, IndexedDB)")

  const locks = await heldLocks(two)
  const lockOne = `mira-browser-db-${dbOne}`
  const lockTwo = `mira-browser-db-${dbTwo}`
  check(
    locks.includes(lockOne) && locks.includes(lockTwo),
    `Expected per-database locks ${lockOne} and ${lockTwo}; held: ${locks.join(", ")}`
  )
  const markers = await markerKeys(two)
  check(
    markers.includes("mira:opfs-initialized:multi-one") &&
      markers.includes("mira:opfs-initialized:multi-two"),
    `Expected both app markers; found: ${markers.join(", ")}`
  )

  // A second tab of the first database is refused by its lock, with the exact
  // lock error, a Reload control, and writes disabled.
  const sameDb = await context.newPage()
  await sameDb.goto(`${server.url}?preset=pglite&appId=multi-one&db=${dbOne}`, {
    waitUntil: "load"
  })
  await expectText(sameDb, "#status", "Boot failed")
  const message = (await sameDb.locator("#storage-message").textContent()) ?? ""
  check(message.includes("already open in another tab"), `Unexpected refusal: ${message}`)
  check(await sameDb.locator("#reload-storage").isVisible(), "No Reload on the lock refusal")
  check(await sameDb.locator("#create-post").isDisabled(), "Writes stayed enabled on the lock refusal")

  console.log(
    "PASS: two PGlite databases coexisted on one origin with per-database locks and markers; a second tab of one database was refused"
  )
} finally {
  await browser.close()
  await server.close()
}
