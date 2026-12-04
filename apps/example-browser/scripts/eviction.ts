import type { Browser, BrowserContext, Page, Worker } from "playwright-core"
import { chromium } from "playwright-core"

import { startStaticServer } from "./serve.ts"

const APP_ID = "example-browser"
const MARKER_KEY = `mira:opfs-initialized:${APP_ID}`
const DATABASE_NAME = "example-browser.sqlite3"
const PASSWORD = "correct horse battery staple"
const runId = Date.now().toString(36)
const email = `eviction-${runId}@example.com`

const check = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message)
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
const workers: Array<Worker> = []

try {
  browser = await chromium.launch({ channel: "chrome", headless: true })

  // Ordered journey: first boot, no rewrite, adoption, healthy-DB read
  // failure, eviction, Reset, row-4 Reset.
  const context = await browser.newContext()
  await addInitScript(context)
  const page = await context.newPage()
  page.on("console", (message) => {
    if (message.type() === "error") console.error(`[page console] ${message.text()}`)
  })
  page.on("pageerror", (error) => console.error(`[page error] ${error.message}`))
  page.on("worker", (worker) => {
    workers.push(worker)
  })

  await page.goto(server.url, { waitUntil: "load" })
  await waitStatus(page, "Ready (OPFS)")
  const first = await markers(page)
  check(first.local === DATABASE_NAME, "first boot did not write localStorage")
  check(first.session === DATABASE_NAME, "first boot did not write sessionStorage")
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
  workers.length = 0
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
  check(workers.length === 0, "a worker started on the evicted boot")
  await waitNoLock(page)
  check(!(await lockHeld(page)), "the Web Lock was not released on the evicted boot")
  const evictedMarkers = await markers(page)
  check(evictedMarkers.local === DATABASE_NAME, "eviction lost the local marker")
  check(evictedMarkers.session === DATABASE_NAME, "eviction lost the session marker")

  await Promise.all([
    page.waitForNavigation({ waitUntil: "load" }),
    page.getByRole("button", { name: "Reset" }).click()
  ])
  await waitStatus(page, "Ready (OPFS)")
  const afterReset = await markers(page)
  check(afterReset.local === DATABASE_NAME, "Reset did not write the local marker")
  check(afterReset.session === DATABASE_NAME, "Reset did not write the session marker")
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
  workers.length = 0
  await page.goto(server.url, { waitUntil: "load" })
  await waitStatus(page, "Storage evicted.")
  check((await page.locator("#storage-message").textContent())?.includes("No database was found") === true, "row-4 message lacks evidence")
  check(workers.length === 0, "a worker started on the row-4 eviction")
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
  readPage.on("worker", (worker) => workers.push(worker))
  workers.length = 0
  await readPage.goto(`${server.url}?markerReadFail=1`, { waitUntil: "load" })
  await waitStatus(readPage, "Storage check failed.")
  check(await readPage.locator("#reload-storage").isVisible(), "Reload is not visible on a check failure")
  check(!(await readPage.locator("#reset-storage").isVisible()), "Reset is visible on a check failure")
  check(workers.length === 0, "a worker started on the check failure")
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
  check(fallbackMarkers.session === DATABASE_NAME, "sessionStorage did not write the marker")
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
  probePage.on("worker", (worker) => workers.push(worker))
  workers.length = 0
  await probePage.goto(`${server.url}?probeFail=1`, { waitUntil: "load" })
  await waitStatus(probePage, "Storage check failed.")
  check(await probePage.locator("#reload-storage").isVisible(), "Reload is not visible on a probe failure")
  check(workers.length === 0, "a worker started on a probe failure")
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
  filesPage.on("worker", (worker) => workers.push(worker))
  await filesPage.goto(server.url, { waitUntil: "load" })
  await waitStatus(filesPage, "Ready (OPFS)")
  await registerAndLogin(filesPage, `files-${email}`)
  await uploadTextFile(filesPage, `Files ${runId}`, `files ${runId}`)
  await goMemoryAndRemoveOpfs(filesPage, server.url)
  workers.length = 0
  await filesPage.goto(`${server.url}?markerReadFailFiles=1`, { waitUntil: "load" })
  await waitStatus(filesPage, "Storage check failed.")
  check(await filesPage.locator("#reload-storage").isVisible(), "Reload is not visible for surviving files")
  check(!(await filesPage.locator("#reset-storage").isVisible()), "Reset is visible for surviving files")
  check(workers.length === 0, "a worker started for surviving files")
  await filesContext.close()

  console.log(`PASS: browser OPFS eviction smoke on ${server.url}`)
} catch (error) {
  console.error("FAIL: browser OPFS eviction smoke", error)
  process.exitCode = 1
} finally {
  await browser?.close()
  await server.close()
}






