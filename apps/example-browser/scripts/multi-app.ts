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

const server = await startStaticServer()
const browser = await chromium.launch({ channel: "chrome", headless: true })

try {
  const context = await browser.newContext()
  const one = await context.newPage()
  await one.goto(
    `${server.url}?preset=pglite&verify=1&appId=multi-one&db=${dbOne}`,
    { waitUntil: "load" }
  )
  await expectText(one, "#status", "Ready (PGlite, IndexedDB)")

  // A second PGlite database on the same origin boots beside the first: its
  // IndexedDB store and Web Lock are its own.
  const two = await context.newPage()
  await two.goto(
    `${server.url}?preset=pglite&verify=1&appId=multi-two&db=${dbTwo}`,
    { waitUntil: "load" }
  )
  await expectText(two, "#status", "Ready (PGlite, IndexedDB)")

  const locks = await heldLocks(two)
  const lockOne = `mira-browser-db-${dbOne}`
  const lockTwo = `mira-browser-db-${dbTwo}`
  if (!locks.includes(lockOne) || !locks.includes(lockTwo)) {
    throw new Error(`Expected per-database locks ${lockOne} and ${lockTwo}; held: ${locks.join(", ")}`)
  }

  // A second tab of the first database cannot boot while the first holds its lock.
  const sameDb = await context.newPage()
  await sameDb.goto(
    `${server.url}?preset=pglite&verify=1&appId=multi-one&db=${dbOne}`,
    { waitUntil: "load" }
  )
  await sameDb.waitForTimeout(5_000)
  const sameStatus = (await sameDb.locator("#status").textContent()) ?? ""
  if (sameStatus.includes("Ready")) {
    throw new Error(`Second tab of ${dbOne} booted beside the first: ${sameStatus}`)
  }

  console.log(
    `PASS: two PGlite databases coexisted on one origin with per-database locks; a second tab of one database was refused`
  )
} finally {
  await browser.close()
  await server.close()
}
