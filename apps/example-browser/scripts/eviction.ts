import { Option, Schema } from "effect"
import type { Browser, BrowserContext, Page } from "playwright-core"
import { chromium } from "playwright-core"

import { startStaticServer } from "./serve.ts"

const APP_ID = "example-browser"
const MARKER_KEY = `mira:opfs-initialized:${APP_ID}`
const DATABASE_NAME = "example-browser.sqlite3"
const PGLITE_DATABASE_NAME = `pglite-${Date.now().toString(36)}`
const PASSWORD = "correct horse battery staple"
const runId = Date.now().toString(36)
const email = `eviction-${runId}@example.com`

const MarkerSchema = Schema.Struct({
  version: Schema.Literal(1),
  databaseName: Schema.String,
  kind: Schema.String,
  serverVersion: Schema.optional(Schema.String),
  instanceId: Schema.optional(Schema.String)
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

const waitNoLock = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    async () => {
      const result = await navigator.locks.query()
      return !(result.held ?? []).some((lock) => lock.name === "mira-browser-db")
    },
    undefined,
    { timeout: 5_000 }
  )
}

const lockHeld = (page: Page): Promise<boolean> =>
  page.evaluate(async () => {
    const result = await navigator.locks.query()
    return (result.held ?? []).some((lock) => lock.name === "mira-browser-db")
  })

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

const addInitScript = async (context: BrowserContext): Promise<void> => {
  await context.addInitScript(() => {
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

const server = await startStaticServer()
let browser: Browser | undefined

try {
  browser = await chromium.launch({ channel: "chrome", headless: true })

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
  await context.close()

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
  await probeContext.close()

  // Fresh context: failed boot does not write a marker.
  const failedContext = await browser.newContext()
  await addInitScript(failedContext)
  const failedPage = await failedContext.newPage()
  await failedPage.goto(`${server.url}?failBoot=1`, { waitUntil: "load" })
  await waitText(failedPage, "#status", "Boot failed")
  const failedMarkers = await markers(failedPage)
  check(failedMarkers.local === null && failedMarkers.session === null, "failed boot wrote a marker")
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
  await reverseContext.close()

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
  await waitNoLock(pglitePage)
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
  await waitNoLock(pglitePage)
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
  await pgliteContext.close()

  console.log(`PASS: browser OPFS and PGlite eviction smoke on ${server.url}`)
} catch (error) {
  console.error("FAIL: browser OPFS eviction smoke", error)
  process.exitCode = 1
} finally {
  await browser?.close()
  await server.close()
}






