import { Option, Schema } from "effect"
import type { Page } from "playwright-core"
import { chromium } from "playwright-core"

import { startStaticServer } from "./serve.ts"

const runId = Date.now().toString(36)
const dbOne = `multi-one-${runId}`
const dbTwo = `multi-two-${runId}`

const MarkerSchema = Schema.Struct({
  version: Schema.Literal(1),
  databaseName: Schema.String,
  kind: Schema.String,
  serverVersion: Schema.optional(Schema.String),
  instanceId: Schema.optional(Schema.String),
  filesWritten: Schema.optional(Schema.Boolean),
  filesChangedAt: Schema.optional(Schema.Finite)
})
const decodeMarkerOption = Schema.decodeUnknownOption(Schema.fromJsonString(MarkerSchema))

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

const markerDatabaseNames = async (page: Page): Promise<Readonly<Record<string, string>>> => {
  const raw = await page.evaluate(() =>
    Object.fromEntries(
      Object.keys(localStorage)
        .filter((key) => key.startsWith("mira:opfs-initialized:"))
        .map((key) => [key, localStorage.getItem(key) ?? ""])
    )
  )
  const decoded: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    const marker = decodeMarkerOption(value)
    if (Option.isNone(marker)) throw new Error(`marker ${key} does not decode: ${value}`)
    decoded[key] = marker.value.databaseName
  }
  return decoded
}

const idbNames = async (page: Page): Promise<ReadonlyArray<string>> =>
  page.evaluate(async () => {
    const databases = await indexedDB.databases()
    return databases.flatMap((entry) => (entry.name === undefined ? [] : [entry.name]))
  })

const check = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message)
}

const server = await startStaticServer({ port: 0 })
const browser = await chromium.launch({ channel: "chrome", headless: true })

try {
  const context = await browser.newContext()
  const one = await context.newPage()
  await one.goto(`${server.url}?preset=pglite&appId=multi-one&db=${dbOne}`, {
    waitUntil: "load"
  })
  await expectText(one, "#status", "Ready (PGlite, IndexedDB)")

  // A second PGlite database on the same origin boots beside the first: its
  // IndexedDB store, marker, and Web Locks are its own.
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
  check(
    locks.includes("mira-browser-app-multi-one") && locks.includes("mira-browser-app-multi-two"),
    `Expected per-app locks; held: ${locks.join(", ")}`
  )
  const markers = await markerDatabaseNames(two)
  check(
    markers["mira:opfs-initialized:multi-one"] === dbOne &&
      markers["mira:opfs-initialized:multi-two"] === dbTwo,
    `Expected both markers naming their own databases; found: ${Object.entries(markers)
      .map(([key, value]) => `${key}=${value}`)
      .join(", ")}`
  )
  const stores = await idbNames(two)
  check(
    stores.includes(`/pglite/${dbOne}`) && stores.includes(`/pglite/${dbTwo}`),
    `Expected both IndexedDB stores; found: ${stores.join(", ")}`
  )

  // A second tab of the first database is refused by its lock, with the exact
  // lock error, a Reload control, and writes disabled.
  const sameDb = await context.newPage()
  await sameDb.goto(`${server.url}?preset=pglite&appId=multi-one&db=${dbOne}`, {
    waitUntil: "load"
  })
  await expectText(sameDb, "#status", "Boot failed")
  const message = (await sameDb.locator("#storage-message").textContent()) ?? ""
  check(
    message.includes(
      `The browser database "${lockOne}" is already open in another tab. Close the other tab, then retry.`
    ),
    `Unexpected refusal: ${message}`
  )
  check(await sameDb.locator("#reload-storage").isVisible(), "No Reload on the lock refusal")
  check(await sameDb.locator("#create-post").isDisabled(), "Writes stayed enabled on the lock refusal")

  // A second tab of the same app id under a different database name is refused
  // by the app lock.
  const sameApp = await context.newPage()
  await sameApp.goto(
    `${server.url}?preset=pglite&appId=multi-one&db=multi-three-${runId}`,
    { waitUntil: "load" }
  )
  await expectText(sameApp, "#status", "Boot failed")
  const appMessage = (await sameApp.locator("#storage-message").textContent()) ?? ""
  check(
    appMessage.includes(`The app "multi-one" is already open in another tab`),
    `Unexpected app-lock refusal: ${appMessage}`
  )

  // Once the first app closes, a different app id naming its database is
  // refused at boot as a foreign database: Reload only, no Reset.
  await one.close()
  await two.waitForFunction(
    async (name: string) => {
      const snapshot = await navigator.locks.query()
      return !(snapshot.held ?? []).some((held) => held.name === name)
    },
    lockOne,
    { timeout: 20_000 }
  )
  const thief = await context.newPage()
  await thief.goto(`${server.url}?preset=pglite&appId=multi-other&db=${dbOne}`, {
    waitUntil: "load"
  })
  await expectText(thief, "#status", "Storage check failed.")
  const thiefMessage = (await thief.locator("#storage-message").textContent()) ?? ""
  check(
    thiefMessage.includes(`Another app ("multi-one") already names this database`),
    `Unexpected ownership refusal: ${thiefMessage}`
  )
  check(await thief.locator("#reload-storage").isVisible(), "No Reload on the ownership refusal")
  check(
    !(await thief.locator("#reset-storage").isVisible()),
    "Ownership refusal offered Reset"
  )

  console.log(
    "PASS: two PGlite databases coexisted on one origin with per-database locks and markers; a second tab of one database was refused"
  )
} finally {
  await browser.close()
  await server.close()
}
