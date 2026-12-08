import { Option, Schema } from "effect"
import type { Browser, BrowserContext, Page } from "playwright-core"
import { chromium } from "playwright-core"

import { startStaticServer } from "./serve.ts"

const APP_ID = "example-browser"
const MARKER_KEY = `mira:opfs-initialized:${APP_ID}`
const DATABASE_NAME = "example-browser.sqlite3"
const PGLITE_DATABASE_NAME = `pglite-${Date.now().toString(36)}`
const TWO_TAB_DATABASE_NAME = `two-tab-${Date.now().toString(36)}`
const QUOTA_DATABASE_NAME = `quota-${Date.now().toString(36)}`
const DELETE_DATABASE_NAME = `delete-${Date.now().toString(36)}`
const ADOPT_DATABASE_NAME = `adopt-${Date.now().toString(36)}`
const CLEAR_DATABASE_NAME = `clear-${Date.now().toString(36)}`
const PATCH_DATABASE_NAME = `patch-${Date.now().toString(36)}`
const LIVE_DATABASE_NAME = `live-${Date.now().toString(36)}`
const PASSWORD = "correct horse battery staple"
const runId = Date.now().toString(36)
const email = `eviction-${runId}@example.com`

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
const encodeMarker = Schema.encodeSync(Schema.fromJsonString(MarkerSchema))

const check = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message)
}

const markerOf = (raw: string | null) => {
  if (raw === null) return undefined
  const decoded = decodeMarkerOption(raw)
  if (Option.isNone(decoded)) throw new Error(`not a marker: ${raw}`)
  return decoded.value
}

const requireMarker = (raw: string | null) => {
  const value = markerOf(raw)
  if (value === undefined) throw new Error("marker missing")
  return value
}



const waitText = async (page: Page, selector: string, expected: string): Promise<void> => {
  await page.waitForFunction(
    (args: { selector: string; expected: string }) => {
      const element = document.querySelector(args.selector)
      return element !== null && (element.textContent ?? "").includes(args.expected)
    },
    { selector, expected },
    { timeout: 25_000 }
  )
}

const waitStatus = (page: Page, expected: string): Promise<void> => waitText(page, "#status", expected)

const click = async (page: Page, name: string): Promise<void> => {
  await page.getByRole("button", { name }).click()
}

const markers = (page: Page): Promise<{ local: string | null; session: string | null }> =>
  page.evaluate((key) => ({
    local: localStorage.getItem(key),
    session: sessionStorage.getItem(key)
  }), MARKER_KEY)

const clearMarkers = (page: Page): Promise<void> =>
  page.evaluate((key) => {
    localStorage.removeItem(key)
    sessionStorage.removeItem(key)
  }, MARKER_KEY)

const resetMarkerWrites = (page: Page): Promise<void> =>
  page.evaluate(() => sessionStorage.setItem("__markerWrites", "0"))

const markerWrites = (page: Page): Promise<number> =>
  page.evaluate(() => Number(sessionStorage.getItem("__markerWrites") ?? "0"))

const opfsEntries = (page: Page): Promise<ReadonlyArray<string>> =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const entries: Array<string> = []
    const walk = async (directory: FileSystemDirectoryHandle, prefix: string) => {
      for await (const [name, handle] of directory.entries()) {
        const path = prefix.length === 0 ? name : `${prefix}/${name}`
        entries.push(`${path}:${handle.kind}`)
        if (handle.kind === "directory") await walk(handle, path)
      }
    }
    await walk(root, "")
    return entries
  })

const removeOpfsChildren = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    let opfs: FileSystemDirectoryHandle
    try {
      opfs = await root.getDirectoryHandle("opfs")
    } catch {
      return
    }
    const names: Array<string> = []
    for await (const [name] of opfs.entries()) names.push(name)
    for (const name of names) await opfs.removeEntry(name, { recursive: true })
  })

const idbNames = (page: Page): Promise<ReadonlyArray<string>> =>
  page.evaluate(async () => {
    const databases = await indexedDB.databases()
    return databases.flatMap((database) => (database.name === undefined ? [] : [database.name]))
  })

const deleteIdb = (page: Page, name: string): Promise<void> =>
  page.evaluate(
    async (databaseName) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(databaseName)
        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error)
        request.onblocked = () => reject(new Error("deleteDatabase blocked"))
      }),
    name
  )

const removeAppFiles = (page: Page, appId: string): Promise<void> =>
  page.evaluate(
    async (id) => {
      const root = await navigator.storage.getDirectory()
      try {
        const files = await root.getDirectoryHandle("files")
        await files.removeEntry(id, { recursive: true })
      } catch {
        // The namespace may already be gone.
      }
    },
    appId
  )

const setMarker = async (
  page: Page,
  marker: {
    readonly version: 1
    readonly databaseName: string
    readonly kind: string
    readonly serverVersion?: string | undefined
    readonly instanceId?: string | undefined
    readonly filesWritten?: boolean | undefined
    readonly filesChangedAt?: number | undefined
  }
): Promise<void> => {
  const value = encodeMarker(marker)
  await page.evaluate(
    (args: { readonly key: string; readonly value: string }) => {
      localStorage.setItem(args.key, args.value)
      sessionStorage.setItem(args.key, args.value)
    },
    { key: MARKER_KEY, value }
  )
}

const createKeepMe = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const files = await root.getDirectoryHandle("files", { create: true })
    const keep = await files.getDirectoryHandle("keep-me", { create: true })
    const file = await keep.getFileHandle("keep.txt", { create: true })
    const writable = await file.createWritable()
    await writable.write("keep")
    await writable.close()
  })

const dispose = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await window.__miraDispose?.()
  })
}

const waitNoLock = async (
  page: Page,
  lockName = "mira-browser-db",
  timeout = 5_000
): Promise<void> => {
  await page.waitForFunction(
    async (name: string) => {
      const result = await navigator.locks.query()
      return !(result.held ?? []).some((lock) => lock.name === name)
    },
    lockName,
    { timeout }
  )
}

const lockHeld = (page: Page, lockName = "mira-browser-db"): Promise<boolean> =>
  page.evaluate(async (name: string) => {
    const result = await navigator.locks.query()
    return (result.held ?? []).some((lock) => lock.name === name)
  }, lockName)

const waitResult = async (page: Page, expected: string): Promise<void> => {
  await page.waitForFunction(
    (value) => {
      const text = document.querySelector("#result")?.textContent ?? ""
      return text.includes(value) || text.includes("failed") || text.includes("Failed")
    },
    expected,
    { timeout: 20_000 }
  )
  const text = (await page.locator("#result").textContent()) ?? ""
  check(text.includes(expected), `expected "${expected}", got "${text}"`)
}

const login = async (page: Page, account: string): Promise<void> => {
  await page.locator("#email").fill(account)
  await page.locator("#password").fill(PASSWORD)
  await click(page, "Log in")
  await waitText(page, "#session", "Signed in as")
}

const registerAndLogin = async (page: Page, account: string): Promise<void> => {
  await page.locator("#email").fill(account)
  await page.locator("#password").fill(PASSWORD)
  await click(page, "Register")
  await waitResult(page, "Registered")
  await login(page, account)
}

const createPost = async (page: Page, title: string): Promise<void> => {
  await page.locator("#post-title").fill(title)
  await click(page, "Create post with token")
  await waitText(page, "#result", "Created post")
}

const listPosts = async (page: Page): Promise<string> => {
  await click(page, "List posts")
  await waitText(page, "#result", "Listed")
  return (await page.locator("#posts").textContent()) ?? ""
}

const uploadTextFile = async (page: Page, title: string, content: string): Promise<void> => {
  await page.locator("#post-title").fill(title)
  await page.locator("#file-input").setInputFiles({
    name: "eviction.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(content, "utf8")
  })
  await click(page, "Upload attachment to a new post")
  await waitText(page, "#file-status", "201")
}

const goMemoryAndRemoveOpfs = async (page: Page, serverUrl: string): Promise<void> => {
  await dispose(page)
  await page.goto(`${serverUrl}?mode=memory`, { waitUntil: "load" })
  await waitStatus(page, "Ready (memory)")
  await removeOpfsChildren(page)
}

const checkPageErrors = async (page: Page, label: string): Promise<void> => {
  const errors = await page.evaluate(() => ({
    count: Number(sessionStorage.getItem("__pageErrors") ?? "0"),
    last: sessionStorage.getItem("__lastPageError")
  }))
  check(
    errors.count === 0,
    `${label} had ${errors.count} uncaught page error(s): ${errors.last ?? ""}`
  )
}

const addInitScript = async (context: BrowserContext): Promise<void> => {
  await context.addInitScript(() => {
    window.addEventListener("error", (event) => {
      const count = Number(sessionStorage.getItem("__pageErrors") ?? "0") + 1
      sessionStorage.setItem("__pageErrors", String(count))
      sessionStorage.setItem("__lastPageError", String(event.message))
    })
    window.addEventListener("unhandledrejection", (event) => {
      const count = Number(sessionStorage.getItem("__pageErrors") ?? "0") + 1
      sessionStorage.setItem("__pageErrors", String(count))
      sessionStorage.setItem("__lastPageError", String(event.reason))
    })
    // oxlint-disable-next-line typescript/unbound-method -- the wrapper calls the original with the storage receiver
    const getItem = Storage.prototype.getItem
    Storage.prototype.getItem = function (key) {
      if (
        typeof key === "string" &&
        key.startsWith("mira:opfs-initialized:") &&
        (location.search.includes("markerReadFail=1") ||
          location.search.includes("markerReadFailDb=1") ||
          location.search.includes("markerReadFailFiles=1"))
      ) {
        throw new Error("marker read blocked")
      }
      return getItem.call(this, key)
    }

    // oxlint-disable-next-line typescript/unbound-method -- the wrapper calls the original with the storage receiver
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (typeof key === "string" && key.startsWith("mira:opfs-initialized:")) {
        if (location.search.includes("localWriteFail=1") && this === localStorage) {
          throw new Error("local marker write blocked")
        }
        if (location.search.includes("markerWriteFail=1")) {
          throw new Error("marker write blocked")
        }
        const count = Number(sessionStorage.getItem("__markerWrites") ?? "0") + 1
        sessionStorage.setItem("__markerWrites", String(count))
      }
      return setItem.call(this, key, value)
    }

    const originalGetDirectory = navigator.storage.getDirectory.bind(navigator.storage)
    Object.defineProperty(navigator.storage, "getDirectory", {
      configurable: true,
      value: async () => {
        if (location.search.includes("probeFail=1")) throw new Error("probe blocked")
        return originalGetDirectory()
      }
    })
  })
}

const server = await startStaticServer({ port: 0 })
let browser: Browser | undefined

interface Group {
  readonly label: string
  readonly run: (browser: Browser) => Promise<void>
}

/** Each group owns its browser contexts, so the groups can run side by side. */
const runGroups = async (
  active: Browser,
  groups: ReadonlyArray<Group>,
  limit = 4
): Promise<void> => {
  const pending = [...groups]
  const failures: Array<{ readonly label: string; readonly error: unknown }> = []
  const next = () => pending.shift()
  const worker = async () => {
    for (let group = next(); group !== undefined; group = next()) {
      try {
        await group.run(active)
      } catch (error) {
        failures.push({ label: group.label, error })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, groups.length) }, worker))
  if (failures.length === 0) return
  for (const failure of failures) console.error(`FAIL: ${failure.label}`, failure.error)
  throw new Error(`eviction groups failed: ${failures.map((failure) => failure.label).join(", ")}`)
}

const sqliteJourney = async (browser: Browser): Promise<void> => {
  // Ordered journey: first boot, no rewrite, adoption, healthy-DB read
  // failure, eviction, Reset, row-4 Reset.
  const context = await browser.newContext()
  await addInitScript(context)
  const page = await context.newPage()
  page.on("dialog", (dialog) => {
    void dialog.accept()
  })
  page.on("console", (message) => {
    if (message.type() === "error") console.error(`[page console] ${message.text()}`)
  })
  page.on("pageerror", (error) => console.error(`[page error] ${error.message}`))

  await page.goto(server.url, { waitUntil: "load" })
  await waitStatus(page, "Ready (OPFS)")
  const first = await markers(page)
  const firstLocal = markerOf(first.local)
  const firstSession = markerOf(first.session)
  check(firstLocal?.databaseName === DATABASE_NAME, "first boot did not write localStorage")
  check(firstSession?.databaseName === DATABASE_NAME, "first boot did not write sessionStorage")
  check(firstLocal?.kind === "sqlite-wasm-opfs", "SQLite marker kind is wrong")
  const firstOpfs = await opfsEntries(page)
  check(firstOpfs.some((entry) => entry.startsWith("opfs/")), "first boot did not create opfs entries")
  await registerAndLogin(page, email)
  await createPost(page, `Eviction smoke ${runId}`)

  await resetMarkerWrites(page)
  await page.reload({ waitUntil: "load" })
  await waitStatus(page, "Ready (OPFS)")
  check((await markerWrites(page)) === 0, "existing marker was rewritten on reload")
  check((await listPosts(page)).includes(`Eviction smoke ${runId}`), "existing post was lost")

  await clearMarkers(page)
  const cleared = await markers(page)
  check(cleared.local === null && cleared.session === null, "marker clear did not take effect")
  await resetMarkerWrites(page)
  await page.reload({ waitUntil: "load" })
  await waitStatus(page, "Ready (OPFS)")
  check((await markerWrites(page)) > 0, "adoption did not write the marker")
  check((await listPosts(page)).includes(`Eviction smoke ${runId}`), "adoption lost the existing post")

  await page.goto(`${server.url}?markerReadFailDb=1`, { waitUntil: "load" })
  await waitStatus(page, "Ready (OPFS)")
  check(await page.locator("#storage-warning").isVisible(), "healthy database did not show a storage warning")
  check((await listPosts(page)).includes(`Eviction smoke ${runId}`), "healthy database did not serve rows")
  await page.goto(server.url, { waitUntil: "load" })
  await waitStatus(page, "Ready (OPFS)")
  check(!(await page.locator("#storage-warning").isVisible()), "storage warning persisted after a clean boot")

  await login(page, email)
  await uploadTextFile(page, `Attachment ${runId}`, `attachment ${runId}`)
  await createKeepMe(page)
  await goMemoryAndRemoveOpfs(page, server.url)
  await page.goto(server.url, { waitUntil: "load" })
  await waitStatus(page, "Storage evicted.")
  check(await page.locator("#storage-message").isVisible(), "eviction message is not visible")
  check((await page.locator("#storage-message").textContent())?.includes("No database was found") === true, "eviction message lacks evidence")
  check(await page.locator("#reset-storage").isVisible(), "Reset is not visible")
  check(!(await page.locator("#reload-storage").isVisible()), "Reload is visible on an eviction")
  check(await page.locator("#create-post").isDisabled(), "write control is enabled on an eviction")
  check(await page.locator("#file-input").isDisabled(), "file input is enabled on an eviction")
  check((await page.locator("#telemetry").textContent())?.includes("disabled") === true, "telemetry is not gated")
  check((await opfsEntries(page)).filter((entry) => entry.startsWith("opfs/")).length === 0, "opfs was recreated on the evicted boot")
  // The request worker starts only to report the preset kind and is terminated
  // before boot; the SQLite worker gets no port, so no database opens.
  await waitNoLock(page)
  check(!(await lockHeld(page)), "the Web Lock was not released on the evicted boot")
  const evictedMarkers = await markers(page)
  check(markerOf(evictedMarkers.local)?.databaseName === DATABASE_NAME, "eviction lost the local marker")
  check(markerOf(evictedMarkers.session)?.databaseName === DATABASE_NAME, "eviction lost the session marker")

  await Promise.all([
    page.waitForNavigation({ waitUntil: "load" }),
    page.getByRole("button", { name: "Reset" }).click()
  ])
  await waitStatus(page, "Ready (OPFS)")
  const afterReset = await markers(page)
  check(markerOf(afterReset.local)?.databaseName === DATABASE_NAME, "Reset did not write the local marker")
  check(markerOf(afterReset.session)?.databaseName === DATABASE_NAME, "Reset did not write the session marker")
  const afterResetOpfs = await opfsEntries(page)
  check(afterResetOpfs.some((entry) => entry.startsWith("opfs/")), "Reset did not create opfs entries")
  check(!afterResetOpfs.some((entry) => entry.startsWith("files/example-browser/")), "Reset kept the app files")
  check(afterResetOpfs.includes("files/keep-me/keep.txt:file"), "Reset removed the unrelated file")
  check((await listPosts(page)) === "No posts yet.", "Reset did not create an empty schema")
  await click(page, "Read telemetry")
  await waitText(page, "#telemetry", "Telemetry:")
  await registerAndLogin(page, `reset-${email}`)
  await createPost(page, `After reset ${runId}`)

  // Row 4: no marker, no database, surviving files.
  await uploadTextFile(page, `Row four ${runId}`, `row four ${runId}`)
  await clearMarkers(page)
  await goMemoryAndRemoveOpfs(page, server.url)
  await page.goto(server.url, { waitUntil: "load" })
  await waitStatus(page, "Storage evicted.")
  check((await page.locator("#storage-message").textContent())?.includes("No database was found") === true, "row-4 message lacks evidence")
  check((await opfsEntries(page)).filter((entry) => entry.startsWith("opfs/")).length === 0, "opfs was recreated on the row-4 eviction")
  await Promise.all([
    page.waitForNavigation({ waitUntil: "load" }),
    page.getByRole("button", { name: "Reset" }).click()
  ])
  await waitStatus(page, "Ready (OPFS)")
  const rowFourOpfs = await opfsEntries(page)
  check(!rowFourOpfs.some((entry) => entry.startsWith("files/example-browser/")), "row-4 Reset kept the app files")
  check(rowFourOpfs.includes("files/keep-me/keep.txt:file"), "row-4 Reset removed the unrelated file")
  await checkPageErrors(page, "main")
  await context.close()
}

const markerFailures = async (browser: Browser): Promise<void> => {
  // Fresh context: unreadable marker with no database.
  const readContext = await browser.newContext()
  await addInitScript(readContext)
  const readPage = await readContext.newPage()
  await readPage.goto(`${server.url}?markerReadFail=1`, { waitUntil: "load" })
  await waitStatus(readPage, "Storage check failed.")
  check(await readPage.locator("#reload-storage").isVisible(), "Reload is not visible on a check failure")
  check(!(await readPage.locator("#reset-storage").isVisible()), "Reset is visible on a check failure")
  check((await opfsEntries(readPage)).filter((entry) => entry.startsWith("opfs/")).length === 0, "opfs was recreated on the check failure")
  await waitNoLock(readPage)
  check(!(await lockHeld(readPage)), "the Web Lock was not released on the check failure")
  await readPage.goto(server.url, { waitUntil: "load" })
  await waitStatus(readPage, "Ready (OPFS)")
  await checkPageErrors(readPage, "marker read failure")
  await readContext.close()

  // Fresh context: localStorage write fails, sessionStorage protects.
  const fallbackContext = await browser.newContext()
  await addInitScript(fallbackContext)
  const fallbackPage = await fallbackContext.newPage()
  await fallbackPage.goto(`${server.url}?localWriteFail=1`, { waitUntil: "load" })
  await waitStatus(fallbackPage, "Ready (OPFS)")
  check(!(await fallbackPage.locator("#storage-warning").isVisible()), "fallback produced a warning")
  const fallbackMarkers = await markers(fallbackPage)
  check(fallbackMarkers.local === null, "localStorage unexpectedly wrote the marker")
  check(markerOf(fallbackMarkers.session)?.databaseName === DATABASE_NAME, "sessionStorage did not write the marker")
  await goMemoryAndRemoveOpfs(fallbackPage, server.url)
  await fallbackPage.goto(server.url, { waitUntil: "load" })
  await waitStatus(fallbackPage, "Storage evicted.")
  await checkPageErrors(fallbackPage, "fallback")
  await fallbackContext.close()

  // Fresh context: every marker write fails.
  const writeContext = await browser.newContext()
  await addInitScript(writeContext)
  const writePage = await writeContext.newPage()
  await writePage.goto(`${server.url}?markerWriteFail=1`, { waitUntil: "load" })
  await waitStatus(writePage, "Ready (OPFS)")
  check(await writePage.locator("#storage-warning").isVisible(), "marker write failure did not warn")
  const writeMarkers = await markers(writePage)
  check(writeMarkers.local === null && writeMarkers.session === null, "marker write failure left a marker")
  await checkPageErrors(writePage, "marker write failure")
  await writeContext.close()

  // Fresh context: probe failure, then a normal boot.
  const probeContext = await browser.newContext()
  await addInitScript(probeContext)
  const probePage = await probeContext.newPage()
  await probePage.goto(`${server.url}?probeFail=1`, { waitUntil: "load" })
  await waitStatus(probePage, "Storage check failed.")
  check(await probePage.locator("#reload-storage").isVisible(), "Reload is not visible on a probe failure")
  await waitNoLock(probePage)
  check(!(await lockHeld(probePage)), "the Web Lock was not released on a probe failure")
  await probePage.goto(server.url, { waitUntil: "load" })
  await waitStatus(probePage, "Ready (OPFS)")
  await checkPageErrors(probePage, "probe failure")
  await probeContext.close()

  // Fresh context: failed boot does not write a marker.
  const failedContext = await browser.newContext()
  await addInitScript(failedContext)
  const failedPage = await failedContext.newPage()
  await failedPage.goto(`${server.url}?failBoot=1`, { waitUntil: "load" })
  await waitText(failedPage, "#status", "Boot failed")
  const failedMarkers = await markers(failedPage)
  check(failedMarkers.local === null && failedMarkers.session === null, "failed boot wrote a marker")
  await checkPageErrors(failedPage, "boot failure")
  await failedContext.close()

  // Fresh context: unreadable marker with surviving files fails closed.
  const filesContext = await browser.newContext()
  await addInitScript(filesContext)
  const filesPage = await filesContext.newPage()
  await filesPage.goto(server.url, { waitUntil: "load" })
  await waitStatus(filesPage, "Ready (OPFS)")
  await registerAndLogin(filesPage, `files-${email}`)
  await uploadTextFile(filesPage, `Files ${runId}`, `files ${runId}`)
  await goMemoryAndRemoveOpfs(filesPage, server.url)
  await filesPage.goto(`${server.url}?markerReadFailFiles=1`, { waitUntil: "load" })
  await waitStatus(filesPage, "Storage check failed.")
  check(await filesPage.locator("#reload-storage").isVisible(), "Reload is not visible for surviving files")
  check(!(await filesPage.locator("#reset-storage").isVisible()), "Reset is visible for surviving files")
  check((await opfsEntries(filesPage)).filter((entry) => entry.startsWith("opfs/")).length === 0, "opfs was recreated for surviving files")
  await checkPageErrors(filesPage, "surviving files")
  await filesContext.close()

  // SQLite must see a PGlite IndexedDB store as a foreign store, not an
  // eviction. Create one before the SQLite page boots again.
  const reverseContext = await browser.newContext()
  await addInitScript(reverseContext)
  const reversePage = await reverseContext.newPage()
  await reversePage.goto(server.url, { waitUntil: "load" })
  await waitStatus(reversePage, "Ready (OPFS).")
  await reversePage.evaluate(async (name) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name)
      request.onupgradeneeded = () => {
        request.result.createObjectStore("FILE_DATA")
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const transaction = database.transaction("FILE_DATA", "readwrite")
    transaction.objectStore("FILE_DATA").put("foreign", "a")
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
    })
    database.close()
  }, "/pglite/other-name")
  await reversePage.reload({ waitUntil: "load" })
  await waitStatus(reversePage, "Storage check failed.")
  check(
    (await reversePage.locator("#storage-message").textContent())?.includes(
      "PGlite IndexedDB store"
    ) === true,
    "reverse foreign message names the wrong store"
  )
  check(
    await reversePage.locator("#reload-storage").isVisible(),
    "reverse foreign store has no Reload"
  )
  check(
    !(await reversePage.locator("#reset-storage").isVisible()),
    "reverse foreign store offered Reset"
  )
  await checkPageErrors(reversePage, "reverse foreign")
  await reverseContext.close()
}

const pgliteJourney = async (browser: Browser): Promise<void> => {
  // PGlite: first boot, version tamper, IndexedDB eviction, OPFS split,
  // marker disagreement, and a cross-kind marker.
  const pgliteContext = await browser.newContext()
  await addInitScript(pgliteContext)
  const pglitePage = await pgliteContext.newPage()
  pglitePage.on("dialog", (dialog) => {
    void dialog.accept()
  })
  pglitePage.on("console", (message) => {
    if (message.type() === "error") console.error(`[pglite console] ${message.text()}`)
  })
  pglitePage.on("pageerror", (error) => console.error(`[pglite error] ${error.message}`))
  const pgliteUrl = `${server.url}?preset=pglite&db=${PGLITE_DATABASE_NAME}`
  const pgliteIdb = `/pglite/${PGLITE_DATABASE_NAME}`

  await pglitePage.goto(pgliteUrl, { waitUntil: "load" })
  await waitStatus(pglitePage, "Ready (PGlite, IndexedDB).")
  check(
    !(await pglitePage.locator("#storage-warning").isVisible()),
    "a fresh PGlite app with file fields warned before any upload"
  )
  const runtimeVersion = await pglitePage.evaluate(() => {
    const value: unknown = Reflect.get(globalThis, "__miraDatabaseVersion")
    return typeof value === "string" ? value : undefined
  })
  check(
    typeof runtimeVersion === "string" && /^\d+\.\d+/.test(runtimeVersion),
    "PGlite runtime version is missing"
  )
  const firstPglite = markerOf((await markers(pglitePage)).local)
  const firstPgliteSession = markerOf((await markers(pglitePage)).session)
  check(firstPglite?.databaseName === PGLITE_DATABASE_NAME, "PGlite marker lost the database name")
  check(firstPglite?.kind === "pglite-idb", "PGlite marker kind is wrong")
  check(
    firstPglite?.serverVersion === runtimeVersion,
    "PGlite marker serverVersion is not the runtime version"
  )
  check(
    firstPgliteSession?.serverVersion === runtimeVersion,
    "PGlite session marker serverVersion is not the runtime version"
  )
  check(typeof firstPglite?.instanceId === "string", "PGlite marker has no instance id")
  check((await idbNames(pglitePage)).includes(pgliteIdb), "PGlite IndexedDB store was not created")
  await registerAndLogin(pglitePage, `pglite-${email}`)
  await createPost(pglitePage, `PGlite ${runId}`)
  await uploadTextFile(pglitePage, `Version attachment ${runId}`, `version ${runId}`)

  await resetMarkerWrites(pglitePage)
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Ready (PGlite, IndexedDB).")
  check((await markerWrites(pglitePage)) === 0, "PGlite existing marker was rewritten")
  check((await listPosts(pglitePage)).includes(`PGlite ${runId}`), "PGlite reload lost the row")

  const stored = requireMarker((await markers(pglitePage)).local)
  await setMarker(pglitePage, { ...stored, serverVersion: "0.0.0" })
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Storage version mismatch.")
  check(
    (await pglitePage.locator("#storage-message").textContent())?.includes("0.0.0") === true,
    "version mismatch did not name the stored version"
  )
  check(await pglitePage.locator("#reset-storage").isVisible(), "version mismatch has no Reset")
  await Promise.all([
    pglitePage.waitForNavigation({ waitUntil: "load" }),
    pglitePage.getByRole("button", { name: "Reset" }).click()
  ])
  await waitStatus(pglitePage, "Ready (PGlite, IndexedDB).")
  check((await listPosts(pglitePage)) === "No posts yet.", "version Reset did not start empty")
  const afterVersionReset = requireMarker((await markers(pglitePage)).local)
  check(afterVersionReset.serverVersion === runtimeVersion, "version Reset wrote the wrong server version")
  check(afterVersionReset.kind === "pglite-idb", "version Reset wrote the wrong marker kind")
  check(afterVersionReset.instanceId !== stored.instanceId, "version Reset kept the boot generation")
  check(
    !(await opfsEntries(pglitePage)).some((entry) => entry.startsWith("files/example-browser/")),
    "PGlite Reset kept the app files"
  )

  await setMarker(pglitePage, {
    version: 1,
    databaseName: afterVersionReset.databaseName,
    kind: afterVersionReset.kind,
    ...(afterVersionReset.instanceId === undefined
      ? {}
      : { instanceId: afterVersionReset.instanceId })
  })
  await resetMarkerWrites(pglitePage)
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Ready (PGlite, IndexedDB).")
  const adopted = requireMarker((await markers(pglitePage)).local)
  check(
    adopted.serverVersion === runtimeVersion,
    "PGlite adoption did not write the runtime server version"
  )
  check(adopted.kind === "pglite-idb", "PGlite adoption wrote the wrong kind")
  check(
    adopted.instanceId === afterVersionReset.instanceId,
    "PGlite adoption changed the instance id"
  )
  check(
    (await markerWrites(pglitePage)) > 0,
    "PGlite adoption did not write the marker"
  )
  check(
    await pglitePage.locator("#storage-warning").isVisible(),
    "PGlite adoption did not warn"
  )

  await setMarker(pglitePage, { ...adopted, serverVersion: "0.0.0" })
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Storage version mismatch.")
  await pglitePage.evaluate(async (name) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    Reflect.set(globalThis, "__blockPglite", database)
  }, pgliteIdb)
  await pglitePage.getByRole("button", { name: "Reset" }).click()
  await pglitePage.waitForFunction(
    () => (document.querySelector("#storage-message")?.textContent ?? "").includes("Reset failed"),
    undefined,
    { timeout: 20_000 }
  )
  check(
    await pglitePage.locator("#reload-storage").isVisible(),
    "a blocked Reset has no Reload"
  )
  await pglitePage.evaluate(() => {
    const value: unknown = Reflect.get(globalThis, "__blockPglite")
    if (typeof value === "object" && value !== null) {
      const close: unknown = Reflect.get(value, "close")
      if (typeof close === "function") Reflect.apply(close, value, [])
    }
  })
  await pglitePage.reload({ waitUntil: "load" })
  await pglitePage.waitForFunction(
    () => {
      const text = document.querySelector("#status")?.textContent ?? ""
      return text.includes("Storage version mismatch.") || text.includes("Storage evicted.")
    },
    undefined,
    { timeout: 25_000 }
  )
  await Promise.all([
    pglitePage.waitForNavigation({ waitUntil: "load" }),
    pglitePage.getByRole("button", { name: "Reset" }).click()
  ])
  await waitStatus(pglitePage, "Ready (PGlite, IndexedDB).")

  await registerAndLogin(pglitePage, `pglite-evicted-${email}`)
  await createPost(pglitePage, `Before eviction ${runId}`)
  await uploadTextFile(pglitePage, `PGlite attachment ${runId}`, `attachment ${runId}`)
  check(
    (await opfsEntries(pglitePage)).some((entry) => entry.startsWith("files/example-browser/")),
    "PGlite attachment did not create an app file"
  )
  await dispose(pglitePage)
  await waitNoLock(pglitePage, `mira-browser-db-${PGLITE_DATABASE_NAME}`)
  await deleteIdb(pglitePage, pgliteIdb)
  check(
    !(await idbNames(pglitePage)).includes(pgliteIdb),
    "PGlite IndexedDB delete did not take effect"
  )
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Storage evicted.")
  check(await pglitePage.locator("#reset-storage").isVisible(), "PGlite eviction has no Reset")
  check(
    (await pglitePage.locator("#storage-message").textContent())?.includes("No database was found") === true,
    "PGlite eviction message lacks evidence"
  )
  check(
    !(await idbNames(pglitePage)).includes(pgliteIdb),
    "the PGlite probe recreated the evicted IndexedDB store"
  )
  check(
    (await opfsEntries(pglitePage)).some((entry) => entry.startsWith("files/example-browser/")),
    "the evicted boot removed the OPFS files"
  )
  await Promise.all([
    pglitePage.waitForNavigation({ waitUntil: "load" }),
    pglitePage.getByRole("button", { name: "Reset" }).click()
  ])
  await waitStatus(pglitePage, "Ready (PGlite, IndexedDB).")
  check((await listPosts(pglitePage)) === "No posts yet.", "PGlite Reset did not start empty")
  check((await idbNames(pglitePage)).includes(pgliteIdb), "PGlite Reset did not recreate the store")
  const afterEvictionReset = requireMarker((await markers(pglitePage)).local)
  check(
    afterEvictionReset.kind === "pglite-idb" &&
      afterEvictionReset.serverVersion === runtimeVersion,
    "PGlite Reset did not write the runtime version"
  )

  await registerAndLogin(pglitePage, `pglite-split-${email}`)
  await createPost(pglitePage, `Split ${runId}`)
  await uploadTextFile(pglitePage, `Split attachment ${runId}`, `split ${runId}`)
  await dispose(pglitePage)
  await waitNoLock(pglitePage, `mira-browser-db-${PGLITE_DATABASE_NAME}`)
  await removeAppFiles(pglitePage, APP_ID)
  check(
    !(await opfsEntries(pglitePage)).some((entry) =>
      entry.startsWith("files/example-browser/")
    ),
    "OPFS split kept the app files"
  )
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Ready (PGlite, IndexedDB).")
  check(
    (await listPosts(pglitePage)).includes(`Split ${runId}`),
    "OPFS clear lost the PGlite rows"
  )
  check(
    await pglitePage.locator("#storage-warning").isVisible(),
    "OPFS split over PGlite rows did not show a storage warning"
  )
  check(
    (await pglitePage.locator("#storage-warning").textContent())?.includes(
      "Restore the files, or use Clear files"
    ) === true,
    "OPFS split warning does not name the recovery text"
  )

  // A JSON login and text post must not hide the split. Only a file mutation
  // reconciles the marker.
  await login(pglitePage, `pglite-split-${email}`)
  await createPost(pglitePage, `Split text ${runId}`)
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Ready (PGlite, IndexedDB).")
  check(
    await pglitePage.locator("#storage-warning").isVisible(),
    "a non-file mutation hid the split warning"
  )

  // Clear files keeps the rows and records filesWritten false, so the next boot
  // does not warn again. This is the non-destructive acknowledgement path.
  await click(pglitePage, "Clear all files")
  await waitText(pglitePage, "#file-status", "Cleared")
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Ready (PGlite, IndexedDB).")
  check(
    !(await pglitePage.locator("#storage-warning").isVisible()),
    "Clear files left the split warning armed"
  )

  const split = requireMarker((await markers(pglitePage)).local)
  await setMarker(pglitePage, split)
  await pglitePage.evaluate(
    (args: { readonly key: string; readonly value: string }) => {
      sessionStorage.setItem(args.key, args.value)
    },
    { key: MARKER_KEY, value: encodeMarker({ ...split, instanceId: "different" }) }
  )
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Storage check failed.")
  check(await pglitePage.locator("#reload-storage").isVisible(), "marker disagreement has no Reload")
  check(
    !(await pglitePage.locator("#reset-storage").isVisible()),
    "marker disagreement offered Reset"
  )

  await setMarker(pglitePage, {
    version: 1,
    databaseName: PGLITE_DATABASE_NAME,
    kind: "sqlite-wasm-opfs",
    instanceId: "foreign"
  })
  await pglitePage.reload({ waitUntil: "load" })
  await waitStatus(pglitePage, "Storage check failed.")
  check(await pglitePage.locator("#reload-storage").isVisible(), "cross-kind marker has no Reload")
  check(
    !(await pglitePage.locator("#reset-storage").isVisible()),
    "cross-kind marker offered Reset"
  )
  await checkPageErrors(pglitePage, "pglite")
  await pgliteContext.close()
}

const fileMutations = async (browser: Browser): Promise<void> => {
  // Deleting the last file-bearing record removes the file. The client records
  // filesWritten false after the successful DELETE, so the next boot does not
  // falsely warn that the files were evicted.
  const deleteContext = await browser.newContext()
  await addInitScript(deleteContext)
  const deletePage = await deleteContext.newPage()
  deletePage.on("dialog", (dialog) => {
    void dialog.accept()
  })
  const deleteUrl = `${server.url}?preset=pglite&db=${DELETE_DATABASE_NAME}`
  await deletePage.goto(deleteUrl, { waitUntil: "load" })
  await waitStatus(deletePage, "Ready (PGlite, IndexedDB).")
  await registerAndLogin(deletePage, `delete-${email}`)
  await uploadTextFile(deletePage, `Delete ${runId}`, `delete ${runId}`)
  check(
    (await opfsEntries(deletePage)).some((entry) =>
      entry.startsWith("files/example-browser/")
    ),
    "the delete case did not write an app file"
  )
  await click(deletePage, "Delete last post and read it")
  await waitText(deletePage, "#file-status", "Deleted post")
  check(
    !(await opfsEntries(deletePage)).some((entry) =>
      entry.startsWith("files/example-browser/")
    ),
    "the delete did not remove the app file"
  )
  const afterDelete = requireMarker((await markers(deletePage)).local)
  check(afterDelete.filesWritten === false, "the delete did not clear filesWritten")
  await deletePage.reload({ waitUntil: "load" })
  await waitStatus(deletePage, "Ready (PGlite, IndexedDB).")
  check(
    !(await deletePage.locator("#storage-warning").isVisible()),
    "deleting the last file-bearing post left a split warning"
  )
  await checkPageErrors(deletePage, "delete")
  await deleteContext.close()

  // Clear all files removes a real file and records filesWritten false, so the
  // next boot does not warn.
  const clearContext = await browser.newContext()
  await addInitScript(clearContext)
  const clearPage = await clearContext.newPage()
  clearPage.on("dialog", (dialog) => {
    void dialog.accept()
  })
  const clearUrl = `${server.url}?preset=pglite&db=${CLEAR_DATABASE_NAME}`
  await clearPage.goto(clearUrl, { waitUntil: "load" })
  await waitStatus(clearPage, "Ready (PGlite, IndexedDB).")
  await registerAndLogin(clearPage, `clear-${email}`)
  await uploadTextFile(clearPage, `Clear ${runId}`, `clear ${runId}`)
  check(
    (await opfsEntries(clearPage)).some((entry) =>
      entry.startsWith("files/example-browser/")
    ),
    "the clear case did not write an app file"
  )
  const beforeClear = requireMarker((await markers(clearPage)).local)
  check(beforeClear.filesWritten === true, "the upload did not set filesWritten")
  await click(clearPage, "Clear all files")
  await waitText(clearPage, "#file-status", "Cleared")
  check(
    !(await opfsEntries(clearPage)).some((entry) =>
      entry.startsWith("files/example-browser/")
    ),
    "Clear all files left the app file"
  )
  const afterClear = requireMarker((await markers(clearPage)).local)
  check(afterClear.filesWritten === false, "Clear all files did not clear filesWritten")
  await clearPage.reload({ waitUntil: "load" })
  await waitStatus(clearPage, "Ready (PGlite, IndexedDB).")
  check(
    !(await clearPage.locator("#storage-warning").isVisible()),
    "Clear all files left a split warning"
  )
  await checkPageErrors(clearPage, "clear")
  await clearContext.close()

  // A JSON PATCH that clears the last attachment deletes the file server-side.
  // The worker reports the presence change, so the next boot does not warn.
  const patchContext = await browser.newContext()
  await addInitScript(patchContext)
  const patchPage = await patchContext.newPage()
  patchPage.on("dialog", (dialog) => {
    void dialog.accept()
  })
  const patchUrl = `${server.url}?preset=pglite&db=${PATCH_DATABASE_NAME}&patchTest=1`
  await patchPage.goto(patchUrl, { waitUntil: "load" })
  await waitStatus(patchPage, "Ready (PGlite, IndexedDB).")
  await registerAndLogin(patchPage, `patch-${email}`)
  await uploadTextFile(patchPage, `Patch ${runId}`, `patch ${runId}`)
  check(
    (await opfsEntries(patchPage)).some((entry) =>
      entry.startsWith("files/example-browser/")
    ),
    "the patch case did not write an app file"
  )
  const beforePatch = requireMarker((await markers(patchPage)).local)
  check(beforePatch.filesWritten === true, "the upload did not set filesWritten")
  const patchStatus = await patchPage.evaluate(async () => {
    const fn: unknown = Reflect.get(window, "__miraClearAttachment")
    if (typeof fn !== "function") throw new Error("patch hook missing")
    const result: unknown = await Reflect.apply(fn, window, [])
    return typeof result === "number" ? result : -1
  })
  check(patchStatus === 200, `the attachment PATCH returned ${String(patchStatus)}`)
  check(
    !(await opfsEntries(patchPage)).some((entry) =>
      entry.startsWith("files/example-browser/")
    ),
    "the attachment PATCH did not remove the app file"
  )
  await patchPage.reload({ waitUntil: "load" })
  await waitStatus(patchPage, "Ready (PGlite, IndexedDB).")
  check(
    !(await patchPage.locator("#storage-warning").isVisible()),
    "a JSON attachment clear left a split warning"
  )
  await checkPageErrors(patchPage, "patch")
  await patchContext.close()
}

const ambientFiles = async (browser: Browser): Promise<void> => {
  // An ambient eviction while the page is open is not a request-caused file
  // change. A JSON text post must not lower filesWritten and hide the split.
  const liveContext = await browser.newContext()
  await addInitScript(liveContext)
  const livePage = await liveContext.newPage()
  livePage.on("dialog", (dialog) => {
    void dialog.accept()
  })
  const liveUrl = `${server.url}?preset=pglite&db=${LIVE_DATABASE_NAME}`
  await livePage.goto(liveUrl, { waitUntil: "load" })
  await waitStatus(livePage, "Ready (PGlite, IndexedDB).")
  await registerAndLogin(livePage, `live-${email}`)
  await uploadTextFile(livePage, `Live ${runId}`, `live ${runId}`)
  const beforeLive = requireMarker((await markers(livePage)).local)
  check(beforeLive.filesWritten === true, "the live case did not record files")
  await removeAppFiles(livePage, APP_ID)
  await createPost(livePage, `Live text ${runId}`)
  await livePage.reload({ waitUntil: "load" })
  await waitStatus(livePage, "Ready (PGlite, IndexedDB).")
  check(
    await livePage.locator("#storage-warning").isVisible(),
    "an ambient eviction was hidden by a non-file mutation"
  )
  check(
    (await livePage.locator("#storage-warning").textContent())?.includes(
      "Restore the files, or use Clear files"
    ) === true,
    "the live split warning is not the split text"
  )
  await checkPageErrors(livePage, "live split")
  await liveContext.close()

  // Adoption with existing files records filesWritten true, so a later file
  // loss is still a split.
  const adoptContext = await browser.newContext()
  await addInitScript(adoptContext)
  const adoptPage = await adoptContext.newPage()
  adoptPage.on("dialog", (dialog) => {
    void dialog.accept()
  })
  const adoptUrl = `${server.url}?preset=pglite&db=${ADOPT_DATABASE_NAME}`
  await adoptPage.goto(adoptUrl, { waitUntil: "load" })
  await waitStatus(adoptPage, "Ready (PGlite, IndexedDB).")
  await registerAndLogin(adoptPage, `adopt-${email}`)
  await uploadTextFile(adoptPage, `Adopt ${runId}`, `adopt ${runId}`)
  await dispose(adoptPage)
  await waitNoLock(adoptPage)
  await clearMarkers(adoptPage)
  await adoptPage.reload({ waitUntil: "load" })
  await waitStatus(adoptPage, "Ready (PGlite, IndexedDB).")
  const adoptedFiles = requireMarker((await markers(adoptPage)).local)
  check(adoptedFiles.filesWritten === true, "adoption did not record the existing files")
  await dispose(adoptPage)
  await waitNoLock(adoptPage)
  await removeAppFiles(adoptPage, APP_ID)
  await adoptPage.reload({ waitUntil: "load" })
  await waitStatus(adoptPage, "Ready (PGlite, IndexedDB).")
  check(
    await adoptPage.locator("#storage-warning").isVisible(),
    "adoption with files did not warn after the files were removed"
  )
  check(
    (await adoptPage.locator("#storage-warning").textContent())?.includes(
      "Restore the files, or use Clear files"
    ) === true,
    "the adoption split warning is not the split text"
  )
  await checkPageErrors(adoptPage, "adoption")
  await adoptContext.close()
}

const tabsAndQuota = async (browser: Browser): Promise<void> => {
  // Two tabs with the same idb:// name: the second cannot boot while the first
  // holds the Web Lock. After the first is disposed, the second boots and both
  // distinct writes survive.
  const twoTabContext = await browser.newContext()
  await addInitScript(twoTabContext)
  const tabA = await twoTabContext.newPage()
  const tabB = await twoTabContext.newPage()
  tabA.on("dialog", (dialog) => {
    void dialog.accept()
  })
  tabB.on("dialog", (dialog) => {
    void dialog.accept()
  })
  const twoTabUrl = `${server.url}?preset=pglite&db=${TWO_TAB_DATABASE_NAME}`
  const twoTabEmail = `two-tab-${email}`

  await tabA.goto(twoTabUrl, { waitUntil: "load" })
  await waitStatus(tabA, "Ready (PGlite, IndexedDB).")
  check(await lockHeld(tabA, `mira-browser-db-${TWO_TAB_DATABASE_NAME}`), "tab A did not hold the Web Lock")
  await registerAndLogin(tabA, twoTabEmail)
  await createPost(tabA, `Tab A ${runId}`)
  const tabABefore = await listPosts(tabA)

  await tabB.goto(twoTabUrl, { waitUntil: "load" })
  await waitText(tabB, "#status", "Boot failed")
  check(
    (await tabB.locator("#storage-message").textContent())?.includes(
      "already open in another tab"
    ) === true,
    "tab B did not report the lock conflict"
  )
  check(
    await tabB.locator("#reload-storage").isVisible(),
    "tab B has no Reload on the lock conflict"
  )
  check(
    await tabB.locator("#create-post").isDisabled(),
    "tab B left writes enabled while the lock was held"
  )
  check(
    (await listPosts(tabA)) === tabABefore,
    "tab B wrote while the lock was held"
  )

  await checkPageErrors(tabA, "two-tab A")
  await dispose(tabA)
  await waitNoLock(tabB, `mira-browser-db-${TWO_TAB_DATABASE_NAME}`)
  await tabB.reload({ waitUntil: "load" })
  await waitStatus(tabB, "Ready (PGlite, IndexedDB).")
  await login(tabB, twoTabEmail)
  check(
    (await listPosts(tabB)).includes(`Tab A ${runId}`),
    "tab B did not see tab A's row after the lock was released"
  )
  await createPost(tabB, `Tab B ${runId}`)
  const twoTabPosts = await listPosts(tabB)
  check(twoTabPosts.includes(`Tab A ${runId}`), "the distinct tab A row was lost")
  check(twoTabPosts.includes(`Tab B ${runId}`), "the distinct tab B row was lost")
  const twoTabMarker = markerOf((await markers(tabB)).local)
  check(
    twoTabMarker?.databaseName === TWO_TAB_DATABASE_NAME,
    "the two-tab marker names the wrong database"
  )
  await checkPageErrors(tabB, "two-tab B")
  await twoTabContext.close()

  // A quota failure from a database write reaches the page as a typed error
  // with a Reload path and no Reset.
  const quotaContext = await browser.newContext()
  await addInitScript(quotaContext)
  const quotaPage = await quotaContext.newPage()
  quotaPage.on("dialog", (dialog) => {
    void dialog.accept()
  })
  const quotaUrl = `${server.url}?preset=pglite&db=${QUOTA_DATABASE_NAME}&quotaFail=1`
  await quotaPage.goto(quotaUrl, { waitUntil: "load" })
  await waitStatus(quotaPage, "Ready (PGlite, IndexedDB).")
  await registerAndLogin(quotaPage, `quota-${email}`)
  await quotaPage.locator("#post-title").fill(`Quota ${runId}`)
  await click(quotaPage, "Create post with token")
  await waitText(quotaPage, "#status", "Storage quota exceeded.")
  check(
    (await quotaPage.locator("#storage-message").textContent())?.includes(
      "quota was exceeded"
    ) === true,
    "the quota state does not name the quota failure"
  )
  check(
    await quotaPage.locator("#reload-storage").isVisible(),
    "the quota state has no Reload"
  )
  check(
    !(await quotaPage.locator("#reset-storage").isVisible()),
    "the quota state offered Reset"
  )
  check(
    await quotaPage.locator("#create-post").isDisabled(),
    "the quota state left writes enabled"
  )
  await waitNoLock(quotaPage, `mira-browser-db-${QUOTA_DATABASE_NAME}`, 20_000)
  await checkPageErrors(quotaPage, "quota")
  await quotaContext.close()
}

try {
  const active = await chromium.launch({ channel: "chrome", headless: true })
  browser = active
  await runGroups(active, [
    { label: "SQLite journey", run: sqliteJourney },
    { label: "marker failures", run: markerFailures },
    { label: "PGlite journey", run: pgliteJourney },
    { label: "file mutations", run: fileMutations },
    { label: "ambient files", run: ambientFiles },
    { label: "tabs and quota", run: tabsAndQuota }
  ])
  console.log(`PASS: browser OPFS and PGlite eviction smoke on ${server.url}`)
} catch (error) {
  console.error("FAIL: browser OPFS eviction smoke", error)
  process.exitCode = 1
} finally {
  await browser?.close()
  await server.close()
}
