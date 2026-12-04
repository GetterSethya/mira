import type { BrowserClient } from "@gettersethya/mira/browser/client"
import {
  DEFAULT_BROWSER_FILE_OVERHEAD_BYTES,
  DEFAULT_BROWSER_MAX_FILE_BYTES,
  createBrowserClient
} from "@gettersethya/mira/browser/client"
import { Option, Schema } from "effect"

const PostSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(Schema.NullOr(Schema.String)),
  attachment: Schema.optional(Schema.NullOr(Schema.String))
})

const PostListSchema = Schema.Struct({
  items: Schema.Array(PostSchema),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String))
})

const CreatedPostSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  attachment: Schema.optional(Schema.NullOr(Schema.String))
})

const FileTokenSchema = Schema.Struct({
  token: Schema.String
})

const SessionSchema = Schema.Struct({
  token: Schema.String,
  record: Schema.Record(Schema.String, Schema.Unknown)
})

const ErrorSchema = Schema.Struct({
  error: Schema.String,
  issues: Schema.optional(Schema.Array(Schema.String)),
  message: Schema.optional(Schema.String)
})

const decodePostList = Schema.decodeUnknownSync(Schema.fromJsonString(PostListSchema))
const decodeCreatedPost = Schema.decodeUnknownSync(Schema.fromJsonString(CreatedPostSchema))
const decodeFileToken = Schema.decodeUnknownSync(Schema.fromJsonString(FileTokenSchema))
const decodeSession = Schema.decodeUnknownSync(Schema.fromJsonString(SessionSchema))
const decodeErrorOption = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorSchema))
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

type Post = Schema.Schema.Type<typeof PostSchema>

const byId = (id: string) => {
  const element = document.getElementById(id)
  if (element === null) throw new Error(`Missing element #${id}`)
  return element
}

const byTextControl = (id: string) => {
  const element = document.getElementById(id)
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return element
  throw new Error(`Missing text control #${id}`)
}

const byFileInput = (id: string) => {
  const element = document.getElementById(id)
  if (element instanceof HTMLInputElement && element.type === "file") return element
  throw new Error(`Missing file input #${id}`)
}

const banner = byId("banner")
const modeElement = byId("mode")
const statusElement = byId("status")
const resultElement = byId("result")
const sessionElement = byId("session")
const postsElement = byId("posts")
const telemetryElement = byId("telemetry")
const fileStatusElement = byId("file-status")
const fileContentElement = byId("file-content")
const emailInput = byTextControl("email")
const passwordInput = byTextControl("password")
const titleInput = byTextControl("post-title")
const bodyInput = byTextControl("post-body")
const fileInput = byFileInput("file-input")

const search = new URL(window.location.href).searchParams
const dataMode = search.get("mode") === "memory" ? "memory" : "opfs"
const verifyMode = search.get("verify") === "1"
const schemaParam = search.get("schema")
const dbParam = search.get("db")
const DB_NAME_PATTERN = /^[a-z0-9._-]{1,64}$/
const safeDbParam = dbParam !== null && DB_NAME_PATTERN.test(dbParam) ? dbParam : null
const safeSchema =
  schemaParam === "v1" || schemaParam === "v2" || schemaParam === "broken" ? schemaParam : "manual"

const positiveInteger = (raw: string | null): number | undefined => {
  if (raw === null) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}
const maxUploadBytes = positiveInteger(search.get("maxUpload"))
const maxStoreBytes = positiveInteger(search.get("maxStore"))
const filePreflightLimit =
  maxUploadBytes === undefined
    ? DEFAULT_BROWSER_MAX_FILE_BYTES
    : maxUploadBytes - DEFAULT_BROWSER_FILE_OVERHEAD_BYTES

interface VerifyResponse {
  readonly status: number
  readonly body: string
}

interface VerifyHandle {
  readonly ready: Promise<void>
  request(path: string, init?: RequestInit): Promise<VerifyResponse>
  dispose(): Promise<void>
}

declare global {
  interface Window {
    __miraVerify?: VerifyHandle
  }
}

/** The bearer token lives in memory only; the page never persists it. */
let token: string | undefined
let accountId: string | undefined
let client: BrowserClient | undefined
/** The newest post with an attachment, used by read and delete. */
let lastPostId: string | undefined
let lastAttachmentKey: string | undefined

const setResult = (message: string) => {
  resultElement.textContent = message
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

const readError = (text: string) => {
  const decoded = decodeErrorOption(text)
  if (Option.isNone(decoded)) return "request failed"
  const { error, issues, message } = decoded.value
  const detail = issues !== undefined && issues.length > 0 ? issues.join("; ") : message
  return detail === undefined ? error : `${error}: ${detail}`
}

const apiFetch = async (path: string, init: RequestInit = {}, authenticated = true) => {
  const active = client
  if (active === undefined) throw new Error("The browser client is not ready yet.")

  const headers = new Headers(init.headers)
  if (typeof init.body === "string") headers.set("content-type", "application/json")
  if (authenticated && token !== undefined) headers.set("authorization", `Bearer ${token}`)

  return active.fetch(
    new Request(new URL(path, window.location.origin), { ...init, headers })
  )
}

const renderPosts = (items: ReadonlyArray<Post>) => {
  postsElement.replaceChildren()
  if (items.length === 0) {
    const empty = document.createElement("li")
    empty.textContent = "No posts yet."
    postsElement.append(empty)
    return
  }
  for (const item of items) {
    const entry = document.createElement("li")
    const author = typeof item.author === "string" && item.author.length > 0 ? item.author : "unknown author"
    entry.textContent = `${item.title} - ${author} (${item.id})`
    postsElement.append(entry)
  }
}

const listPosts = async (quiet: boolean): Promise<ReadonlyArray<Post> | undefined> => {
  const response = await apiFetch("/api/collections/posts?limit=50")
  const text = await response.text()
  if (response.status !== 200) {
    setResult(`List failed (${response.status} ${readError(text)}).`)
    return undefined
  }
  const page = decodePostList(text)
  renderPosts(page.items)
  if (!quiet) {
    const count = page.items.length
    setResult(`Listed ${count} post${count === 1 ? "" : "s"}.`)
  }
  return page.items
}

/**
 * After a reload the page no longer knows the last created post. The list is
 * ordered by `seqId` ascending, so the newest post with an attachment is the
 * one a subsequent read should show.
 */
const restoreAttachment = (items: ReadonlyArray<Post>) => {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item !== undefined && typeof item.attachment === "string") {
      lastPostId = item.id
      lastAttachmentKey = item.attachment
      return
    }
  }
}

const readTelemetry = async () => {
  const active = client
  if (active === undefined) {
    telemetryElement.textContent = "The browser client is not ready yet."
    return
  }
  try {
    const [logs, spans] = await Promise.all([
      active.telemetry.logs({ limit: 1000 }),
      active.telemetry.spans({ limit: 5 })
    ])
    const newest = logs.items[0]?.message ?? "(none)"
    const oldestId = logs.items.at(-1)?.id ?? "(none)"
    telemetryElement.textContent =
      `Telemetry: ${logs.total} logs, ${spans.total} span traces. ` +
      `Newest log: ${newest}. Oldest id: ${oldestId}`
  } catch (error) {
    telemetryElement.textContent = `Telemetry read failed: ${errorMessage(error)}`
  }
}

const runRetention = async () => {
  const active = client
  if (active === undefined) {
    telemetryElement.textContent = "The browser client is not ready yet."
    return
  }
  const deleted = await active.telemetry.maintain({ olderThanDays: 0 })
  telemetryElement.textContent =
    `Retention deleted ${deleted.logs} logs and ${deleted.spans} spans.`
}

const register = async () => {
  const email = emailInput.value.trim()
  const password = passwordInput.value
  if (email === "" || password === "") {
    setResult("Enter an email and a password before registering.")
    return
  }

  const response = await apiFetch("/api/collections/users", {
    method: "POST",
    body: encodeJson({ email, password, passwordConfirm: password })
  })
  const text = await response.text()
  if (response.status !== 201) {
    setResult(`Register failed (${response.status} ${readError(text)}).`)
    return
  }
  setResult(`Registered ${email}. Now log in.`)
}

const login = async () => {
  const email = emailInput.value.trim()
  const password = passwordInput.value
  if (email === "" || password === "") {
    setResult("Enter an email and a password before logging in.")
    return
  }

  const response = await apiFetch("/api/collections/users/auth-with-password", {
    method: "POST",
    body: encodeJson({ email, password })
  })
  const text = await response.text()
  if (response.status !== 200) {
    setResult(`Login failed (${response.status} ${readError(text)}).`)
    return
  }

  const session = decodeSession(text)
  const id = session.record["id"]
  if (typeof id !== "string") {
    setResult("The login response did not include a record id.")
    return
  }

  token = session.token
  accountId = id
  sessionElement.textContent = `Signed in as ${email}`
  setResult("Logged in. The token is held in memory only.")
}

const createAnonymously = async () => {
  const response = await apiFetch(
    "/api/collections/posts",
    {
      method: "POST",
      body: encodeJson({
        title: "Anonymous post attempt",
        body: "This request has no bearer token.",
        author: "anonymous"
      })
    },
    false
  )
  const text = await response.text()
  if (response.ok) {
    setResult(`Anonymous create unexpectedly succeeded (${response.status}).`)
    return
  }
  setResult(`Anonymous create denied (${response.status} ${readError(text)}).`)
}

const createWithToken = async () => {
  if (token === undefined || accountId === undefined) {
    setResult("Log in before creating a post with a token.")
    return
  }

  const title = titleInput.value.trim()
  if (title === "") {
    setResult("Enter a title before creating a post.")
    return
  }

  const response = await apiFetch("/api/collections/posts", {
    method: "POST",
    body: encodeJson({
      title,
      body: bodyInput.value,
      author: accountId
    })
  })
  const text = await response.text()
  if (response.status !== 201) {
    setResult(`Create failed (${response.status} ${readError(text)}).`)
    return
  }

  const created = decodeCreatedPost(text)
  setResult(`Created post "${created.title}" (${created.id}).`)
  await listPosts(true)
}

const IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif"
])

const setFileStatus = (message: string) => {
  fileStatusElement.textContent = message
}

const clearFileContent = () => {
  fileContentElement.replaceChildren()
}

/**
 * The page is the only layer that can keep untrusted bytes from executing on
 * the app origin. Images use `<img>`, text uses `textContent`, and everything
 * else is a download anchor. A Blob URL is never a page, frame, or window
 * target.
 */
const renderAttachment = async (response: Response, contentType: string, filename: string) => {
  const mediaType = contentType.split(";")[0]?.trim() ?? ""
  clearFileContent()
  if (IMAGE_TYPES.has(mediaType)) {
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const image = document.createElement("img")
    image.src = url
    image.alt = `Attachment ${filename}`
    image.addEventListener("load", () => URL.revokeObjectURL(url), { once: true })
    image.addEventListener("error", () => URL.revokeObjectURL(url), { once: true })
    fileContentElement.append(image)
    return
  }
  if (mediaType.startsWith("text/")) {
    fileContentElement.textContent = await response.text()
    return
  }
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.textContent = `Download ${filename}`
  link.addEventListener(
    "click",
    () => {
      setTimeout(() => URL.revokeObjectURL(url), 0)
    },
    { once: true }
  )
  fileContentElement.append(link)
}

const mintFileToken = async (): Promise<string> => {
  const response = await apiFetch("/api/files/token", {
    method: "POST",
    body: encodeJson({ collection: "posts" })
  })
  const text = await response.text()
  if (response.status !== 200) {
    throw new Error(`File token failed (${response.status} ${readError(text)}).`)
  }
  return decodeFileToken(text).token
}

const readAttachment = async (withToken: boolean) => {
  const active = client
  if (active === undefined) {
    setFileStatus("The browser client is not ready yet.")
    return
  }
  if (lastPostId === undefined || lastAttachmentKey === undefined) {
    setFileStatus("Upload an attachment first.")
    return
  }
  const id = lastPostId
  const key = lastAttachmentKey
  let fileToken: string | undefined
  if (withToken) {
    try {
      fileToken = await mintFileToken()
    } catch (error) {
      setFileStatus(`File token failed: ${errorMessage(error)}`)
      return
    }
  }
  const response = await active.fetchFile(
    "posts",
    id,
    key,
    fileToken === undefined ? {} : { token: fileToken }
  )
  const contentType = response.headers.get("content-type") ?? "application/octet-stream"
  if (!response.ok) {
    const text = await response.text()
    setFileStatus(`Read failed (${response.status} ${readError(text)}).`)
    return
  }
  await renderAttachment(response, contentType, key)
  setFileStatus(
    `Read ${key} as ${contentType}${withToken ? " with a protected token" : " without a token"}.`
  )
}

const uploadFile = async () => {
  if (token === undefined || accountId === undefined) {
    setFileStatus("Log in before uploading an attachment.")
    return
  }
  const selected = fileInput.files?.[0]
  if (selected === undefined) {
    setFileStatus("Choose a file before uploading.")
    return
  }
  if (selected.size > filePreflightLimit) {
    setFileStatus(
      `Rejected before upload: file is ${selected.size} bytes, over the page limit of ${filePreflightLimit} bytes.`
    )
    return
  }
  const title = titleInput.value.trim() === "" ? "Attachment post" : titleInput.value.trim()
  const form = new FormData()
  form.set("title", title)
  form.set("body", bodyInput.value)
  form.set("author", accountId)
  form.set("attachment", selected, selected.name)
  setFileStatus(`Uploading ${selected.name} (${selected.size} bytes).`)
  const response = await apiFetch("/api/collections/posts", { method: "POST", body: form })
  const text = await response.text()
  if (response.status !== 201) {
    setFileStatus(`Upload failed (${response.status} ${readError(text)}).`)
    return
  }
  const created = decodeCreatedPost(text)
  lastPostId = created.id
  lastAttachmentKey = created.attachment ?? undefined
  clearFileContent()
  setFileStatus(`Created post "${created.title}" (${created.id}) with attachment (201).`)
  await listPosts(true)
}

const deleteLastPost = async () => {
  if (token === undefined) {
    setFileStatus("Log in before deleting a post.")
    return
  }
  if (lastPostId === undefined) {
    setFileStatus("Create a post with an attachment first.")
    return
  }
  const id = lastPostId
  const response = await apiFetch(`/api/collections/posts/${id}`, { method: "DELETE" })
  if (response.status !== 204) {
    const text = await response.text()
    setFileStatus(`Delete failed (${response.status} ${readError(text)}).`)
    return
  }
  lastPostId = undefined
  lastAttachmentKey = undefined
  clearFileContent()
  const view = await apiFetch(`/api/collections/posts/${id}`)
  setFileStatus(
    view.status === 404
      ? `Deleted post ${id}; a later read returns 404.`
      : `Deleted post ${id}; a later read returned ${view.status}.`
  )
}

const clearFiles = async () => {
  const active = client
  if (active === undefined) {
    setFileStatus("The browser client is not ready yet.")
    return
  }
  const confirmed = window.confirm(
    "Delete every file under this app's file namespace, including attachments that remaining posts still reference? The database rows are kept."
  )
  if (!confirmed) {
    setFileStatus("Clear files canceled.")
    return
  }
  const result = await active.clearFiles()
  clearFileContent()
  lastAttachmentKey = undefined
  setFileStatus(`Cleared ${result.deleted} file(s) from the app file namespace.`)
}

const run = async (action: () => Promise<unknown>) => {
  try {
    await action()
  } catch (error) {
    setResult(`Failed: ${errorMessage(error)}`)
  }
}

const boot = async () => {
  performance.mark("mira-boot-start")
  modeElement.textContent =
    dataMode === "opfs"
      ? "Mode: OPFS. Rows persist across reloads; one tab owns the database."
      : "Mode: memory. Rows are lost on reload."

  // The client spawns the request worker and, in OPFS mode, the SQLite worker.
  const requestWorkerUrl = new URL("./request-worker.js", import.meta.url)
  if (dataMode === "memory") requestWorkerUrl.searchParams.set("mode", "memory")
  if (verifyMode) {
    requestWorkerUrl.searchParams.set("verify", "1")
    if (schemaParam !== null) requestWorkerUrl.searchParams.set("schema", schemaParam)
  }

  // A verification boot must never open the demo database. A manual
  // `?verify=1&schema=v2` without `db` gets its own file, a malformed name gets a
  // safe verification file, and the default demo name is ignored when verification
  // is on.
  const verificationDb = verifyMode
    ? safeDbParam === null || safeDbParam === "example-browser.sqlite3"
      ? `verify-${safeSchema}`
      : safeDbParam
    : dbParam
  const sqliteWorkerUrl = new URL("./sqlite-worker.js", import.meta.url)
  if (verificationDb !== null) sqliteWorkerUrl.searchParams.set("db", verificationDb)

  const created = await createBrowserClient({
    appId: "example-browser",
    requestWorkerUrl,
    ...(dataMode === "opfs" ? { sqliteWorkerUrl } : {}),
    ...(verifyMode && verificationDb !== null
      ? { lockName: `mira-browser-db-${verificationDb}` }
      : {}),
    ...(maxUploadBytes === undefined ? {} : { maxUploadBytes }),
    ...(maxStoreBytes === undefined ? {} : { maxStoreBytes })
  })
  client = created
  await created.ready

  statusElement.textContent = dataMode === "opfs" ? "Ready (OPFS)." : "Ready (memory)."
  if (!verifyMode) {
    const items = await listPosts(true)
    if (items !== undefined) restoreAttachment(items)
  }
  performance.mark("mira-ready")
}

byId("list-posts").addEventListener("click", () => {
  void run(() => listPosts(false))
})
byId("create-anonymous").addEventListener("click", () => {
  void run(createAnonymously)
})
byId("register").addEventListener("click", () => {
  void run(register)
})
byId("login").addEventListener("click", () => {
  void run(login)
})
byId("create-post").addEventListener("click", () => {
  void run(createWithToken)
})
byId("read-telemetry").addEventListener("click", () => {
  void run(readTelemetry)
})
byId("run-retention").addEventListener("click", () => {
  void run(runRetention)
})
byId("upload-file").addEventListener("click", () => {
  void run(uploadFile)
})
byId("read-file").addEventListener("click", () => {
  void run(() => readAttachment(true))
})
byId("read-file-without-token").addEventListener("click", () => {
  void run(() => readAttachment(false))
})
byId("delete-post").addEventListener("click", () => {
  void run(deleteLastPost)
})
byId("clear-files").addEventListener("click", () => {
  void run(clearFiles)
})

window.addEventListener("pagehide", () => {
  void client?.dispose()
})

banner.textContent =
  "In-tab demo. There is no security boundary against the device user. Do not use real data."

const bootPromise = boot()

if (verifyMode) {
  window.__miraVerify = {
    ready: bootPromise,
    request: async (path, init) => {
      await bootPromise
      const response = await apiFetch(path, init, false)
      return { status: response.status, body: await response.text() }
    },
    dispose: async () => {
      await client?.dispose()
    }
  }
}

bootPromise.catch((error: unknown) => {
  statusElement.textContent = `Boot failed: ${errorMessage(error)}`
  setResult("Check the page console for the boot error.")
  console.error(error)
})
