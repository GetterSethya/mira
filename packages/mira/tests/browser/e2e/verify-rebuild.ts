import type { Browser, Page } from "playwright-core"
import { chromium } from "playwright-core"
import { Schema } from "effect"

import { startStaticServer } from "./serve.ts"

const ListPageSchema = Schema.Struct({
  items: Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
})
const CreatedSchema = Schema.Struct({ id: Schema.String })
const decodeListPage = Schema.decodeUnknownSync(Schema.fromJsonString(ListPageSchema))
const decodeCreated = Schema.decodeUnknownSync(Schema.fromJsonString(CreatedSchema))
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

const runId = Date.now().toString(36)
const db = `verify-rebuild-${runId}`
const brokenDb = `verify-rebuild-broken-${runId}`
const title = `Rebuild ${runId}`
const numericNote = 42

const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message)
}

const render = (value: unknown) => {
  if (value === null) return "null"
  if (value === undefined) return "undefined"
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value)
  if (typeof value === "function") return "function"
  if (Array.isArray(value)) return `array(${value.length})`
  return "object"
}

const waitForStatus = async (page: Page, expected: string) => {
  await page.waitForFunction(
    (args: { expected: string }) => {
      const element = document.querySelector("#status")
      return element !== null && (element.textContent ?? "").includes(args.expected)
    },
    { expected },
    { timeout: 30_000 }
  )
}

const close = async (page: Page) => {
  await page.evaluate(async () => {
    await window.__miraVerify?.dispose()
  })
}

const openSchema = async (page: Page, schema: "v1" | "v2" | "broken", database: string) => {
  await close(page)
  await page.goto(`${server.url}?verify=1&schema=${schema}&db=${database}`, { waitUntil: "load" })
}

const request = (page: Page, path: string, options?: { readonly method: string; readonly body?: string }) =>
  page.evaluate(
    async (args: { readonly path: string; readonly options?: { readonly method: string; readonly body?: string } }) => {
      const api = window.__miraVerify
      if (api === undefined) throw new Error("window.__miraVerify is not available")
      if (args.options === undefined) return api.request(args.path)
      const init =
        args.options.body === undefined
          ? { method: args.options.method }
          : { method: args.options.method, body: args.options.body }
      return api.request(args.path, init)
    },
    options === undefined ? { path } : { path, options }
  )

const readList = async (page: Page, collection: string) => {
  const response = await request(page, `/api/collections/${collection}?limit=50`)
  assert(response.status === 200, `GET ${collection} returned ${response.status}: ${response.body}`)
  return decodeListPage(response.body).items
}

const createItem = async (page: Page, note: string | number | undefined) => {
  const body = encodeJson(note === undefined ? { title } : { title, note })
  const response = await request(page, "/api/collections/rebuild_items", {
    method: "POST",
    body
  })
  assert(response.status === 201, `POST rebuild_items returned ${response.status}: ${response.body}`)
  return decodeCreated(response.body).id
}

const deleteItem = async (page: Page, id: string) => {
  const response = await request(page, `/api/collections/rebuild_items/${id}`, { method: "DELETE" })
  assert(
    response.status === 200 || response.status === 204,
    `DELETE rebuild_items/${id} returned ${response.status}: ${response.body}`
  )
}

const field = (item: Readonly<Record<string, unknown>>, name: string) => item[name]

const numberField = (item: Readonly<Record<string, unknown>>, name: string, label: string) => {
  const value = field(item, name)
  const valid = typeof value === "number" || (typeof value === "string" && value.trim() !== "")
  assert(valid, `${label}.${name} is not numeric: ${render(value)}`)
  const parsed = typeof value === "number" ? value : Number(value)
  assert(Number.isFinite(parsed), `${label}.${name} is not finite: ${render(value)}`)
  return parsed
}

const textField = (item: Readonly<Record<string, unknown>>, name: string, label: string) => {
  const value = field(item, name)
  assert(typeof value === "string", `${label}.${name} is not text: ${render(value)}`)
  return value
}

const nullNoteCount = (items: ReadonlyArray<Readonly<Record<string, unknown>>>) =>
  items.filter((item) => field(item, "note") === null).length

const allTitles = (items: ReadonlyArray<Readonly<Record<string, unknown>>>, expected: string) =>
  items.every((item) => field(item, "title") === expected)

const highWater = async (page: Page) => {
  const rows = await readList(page, "sequence_probe")
  assert(rows.length === 1, `sequence_probe returned ${rows.length} rows`)
  return numberField(rows[0] ?? {}, "high_water", "sequence_probe")
}

const scratchLeftovers = async (page: Page) => {
  const rows = await readList(page, "scratch_probe")
  assert(rows.length === 1, `scratch_probe returned ${rows.length} rows`)
  return numberField(rows[0] ?? {}, "leftovers", "scratch_probe")
}

const noteColumn = async (page: Page) => {
  const rows = await readList(page, "column_probe")
  const note = rows.find((item) => textField(item, "name", "column_probe") === "note")
  assert(note !== undefined, "note column is missing")
  return note
}

const storedNoteType = async (page: Page) => {
  const rows = await readList(page, "stored_schema_probe")
  assert(rows.length === 1, `stored_schema_probe returned ${rows.length} rows`)
  return textField(rows[0] ?? {}, "note_type", "stored_schema_probe")
}

const titleIndex = async (page: Page) => {
  const rows = await readList(page, "index_probe")
  const index = rows.find((item) => textField(item, "name", "index_probe") === "idx_rebuild_items_title")
  assert(index !== undefined, "title index is missing")
  return index
}

const assertTitleIndexNonUnique = async (page: Page, label: string) => {
  const index = await titleIndex(page)
  const unique = numberField(index, "is_unique", `${label} title index`)
  assert(unique === 0, `${label} title index is_unique is ${unique}, expected 0`)
}

const server = await startStaticServer({ port: 0 })
let browser: Browser | undefined

try {
  browser = await chromium.launch({ channel: "chrome", headless: true })
  console.log(`Chrome ${browser.version()}`)
  const page = await browser.newPage()
  let expectingBootFailure = false
  page.on("console", (message) => {
    if (message.type() !== "error") return
    if (expectingBootFailure) return
    console.error(`[page console] ${message.text()}`)
  })
  page.on("pageerror", (error) => console.error(`[page error] ${error.message}`))

  // S1/S2: create rows in v1, then reboot v2 and prove the rebuild kept them.
  // Insert three rows, delete the highest, and keep the gap. A copy alone would
  // set sqlite_sequence to the surviving max (2); only the move preserves 3.
  await openSchema(page, "v1", db)
  await waitForStatus(page, "Ready (OPFS)")
  await createItem(page, String(numericNote))
  await createItem(page, undefined)
  const highestId = await createItem(page, String(7))
  await deleteItem(page, highestId)

  const v1Items = await readList(page, "rebuild_items")
  assert(v1Items.length === 2, `v1 expected 2 rows, got ${v1Items.length}`)
  assert(
    v1Items.filter((item) => field(item, "note") === String(numericNote)).length === 1,
    `v1 expected one text note, got ${v1Items.map((item) => render(field(item, "note"))).join("|")}`
  )
  assert(nullNoteCount(v1Items) === 1, `v1 expected one null note, got ${nullNoteCount(v1Items)}`)
  const v1Journal = await readList(page, "journal_probe")
  assert(v1Journal.length === 1, `v1 journal_probe returned ${v1Journal.length} rows`)
  const v1JournalMode = textField(v1Journal[0] ?? {}, "journal_mode", "v1 journal_probe")
  assert(v1JournalMode === "delete", `v1 journal mode is ${v1JournalMode}, expected delete`)
  await assertTitleIndexNonUnique(page, "v1")
  const v1Note = await noteColumn(page)
  assert(textField(v1Note, "type", "v1 note") === "TEXT", "v1 note is not TEXT")
  assert(numberField(v1Note, "not_null", "v1 note") === 0, "v1 note is unexpectedly NOT NULL")
  assert((await storedNoteType(page)) === "string", "v1 stored schema note type is not string")
  const v1ViewRows = await readList(page, "published_items")
  assert(v1ViewRows.length === 2, `v1 published_items expected 2 rows, got ${v1ViewRows.length}`)
  assert(allTitles(v1ViewRows, title), "v1 published_items returned an unexpected title")
  assert(await highWater(page) === 3, "v1 sequence high-water is not 3 after deleting the highest row")
  assert(await scratchLeftovers(page) === 0, "v1 left a rebuild scratch table")

  await openSchema(page, "v2", db)
  await waitForStatus(page, "Ready (OPFS)")

  const v2Items = await readList(page, "rebuild_items")
  assert(v2Items.length === 2, `v2 expected 2 rows, got ${v2Items.length}`)
  assert(
    v2Items.filter((item) => field(item, "note") === numericNote).length === 1,
    `v2 expected one numeric note, got ${v2Items.map((item) => render(field(item, "note"))).join("|")}`
  )
  assert(nullNoteCount(v2Items) === 1, `v2 expected one null note, got ${nullNoteCount(v2Items)}`)
  const v2Journal = await readList(page, "journal_probe")
  assert(v2Journal.length === 1, `v2 journal_probe returned ${v2Journal.length} rows`)
  const v2JournalMode = textField(v2Journal[0] ?? {}, "journal_mode", "v2 journal_probe")
  assert(v2JournalMode === "delete", `v2 journal mode is ${v2JournalMode}, expected delete`)
  await assertTitleIndexNonUnique(page, "v2")
  const v2Note = await noteColumn(page)
  assert(textField(v2Note, "type", "v2 note") === "INTEGER", "v2 note is not INTEGER")
  assert(numberField(v2Note, "not_null", "v2 note") === 0, "v2 note changed nullability unexpectedly")
  assert((await storedNoteType(page)) === "integer", "v2 stored schema note type is not integer")
  const v2ViewRows = await readList(page, "published_items")
  assert(v2ViewRows.length === 2, `v2 published_items expected 2 rows, got ${v2ViewRows.length}`)
  assert(allTitles(v2ViewRows, title), "v2 published_items returned an unexpected title")
  assert(await highWater(page) === 3, "v2 rebuild did not preserve the sequence high-water")
  assert(await scratchLeftovers(page) === 0, "v2 left a rebuild scratch table")

  // A new row after the rebuild must not reuse the deleted id 3. Reload so the
  // probe view reads fresh data: a write nukes the written collection's lists,
  // not a view's list cache.
  const beforeInsert = await highWater(page)
  await createItem(page, 7)
  await openSchema(page, "v2", db)
  await waitForStatus(page, "Ready (OPFS)")
  const afterInsert = await highWater(page)
  console.log(`sequence high-water: after rebuild ${beforeInsert}, after insert ${afterInsert}`)
  assert(afterInsert === beforeInsert + 1, "v2 did not advance the sequence by one after the rebuild")
  assert(afterInsert >= 4, "v2 reused the deleted sequence id 3 after the rebuild")
  const v2AfterInsert = await readList(page, "published_items")
  assert(v2AfterInsert.length === 3, `v2 published_items expected 3 rows after insert, got ${v2AfterInsert.length}`)
  assert(await scratchLeftovers(page) === 0, "v2 left a rebuild scratch table after the second boot")

  // S3: start a second database at v1 so the broken boot must rebuild, not
  // merely create an index. The unique index on duplicate titles fails inside
  // the rebuild, and the transaction must roll back to the v1 table.
  await openSchema(page, "v1", brokenDb)
  await waitForStatus(page, "Ready (OPFS)")
  await createItem(page, String(numericNote))
  await createItem(page, undefined)
  const brokenSeed = await readList(page, "rebuild_items")
  assert(brokenSeed.length === 2, `broken seed expected 2 rows, got ${brokenSeed.length}`)
  assert(await highWater(page) === 2, "broken seed sequence high-water is not 2")

  expectingBootFailure = true
  const brokenStart = Date.now()
  await openSchema(page, "broken", brokenDb)
  await waitForStatus(page, "Boot failed")
  const brokenMs = Date.now() - brokenStart
  const brokenStatus = await page.locator("#status").textContent()
  assert(
    (brokenStatus ?? "").includes("UNIQUE constraint failed") &&
      (brokenStatus ?? "").includes("rebuild_items.title"),
    `broken boot failed for an unexpected reason: ${brokenStatus ?? "(no status)"}`
  )
  assert(brokenMs < 15_000, `broken boot took ${brokenMs}ms; a ready timeout could look like a rebuild failure`)
  console.log(`broken boot reported after ${brokenMs}ms: ${brokenStatus ?? "(no status)"}`)

  await openSchema(page, "v1", brokenDb)
  await waitForStatus(page, "Ready (OPFS)")
  expectingBootFailure = false

  const recoveredItems = await readList(page, "rebuild_items")
  assert(recoveredItems.length === 2, `rollback expected 2 rows, got ${recoveredItems.length}`)
  assert(
    recoveredItems.filter((item) => field(item, "note") === String(numericNote)).length === 1,
    "rollback lost the original text note value"
  )
  assert(nullNoteCount(recoveredItems) === 1, `rollback lost the null note, got ${nullNoteCount(recoveredItems)}`)
  await assertTitleIndexNonUnique(page, "rollback")
  const recoveredViewRows = await readList(page, "published_items")
  assert(recoveredViewRows.length === 2, `rollback published_items expected 2 rows, got ${recoveredViewRows.length}`)
  const recoveredNote = await noteColumn(page)
  assert(textField(recoveredNote, "type", "rollback note") === "TEXT", "rollback left the note as INTEGER")
  assert((await storedNoteType(page)) === "string", "rollback committed the broken stored schema")
  assert(await highWater(page) === 2, "rollback did not preserve the sequence high-water")
  assert(await scratchLeftovers(page) === 0, "rollback left a rebuild scratch table")

  console.log(`PASS: OPFS rebuild kept rows, indexes, views, journal mode, and sequence for ${db}`)
} catch (error) {
  console.error("FAIL: OPFS table rebuild verification", error)
  process.exitCode = 1
} finally {
  await browser?.close()
  await server.close()
}
