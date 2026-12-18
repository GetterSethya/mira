import "./style.css"

import type { BrowserClient, BrowserStorageResetError } from "@gettersethya/mira/browser/client"
import {
  DEFAULT_BROWSER_FILE_OVERHEAD_BYTES,
  DEFAULT_BROWSER_MAX_FILE_BYTES,
  browserPglite,
  browserSqliteWasm,
  createBrowserClient,
  isBrowserDatabaseVersionMismatchError,
  isBrowserEvictionCheckError,
  isBrowserEvictionDetectedError,
  isBrowserStorageQuotaError
} from "@gettersethya/mira/browser/client"
import { Effect, Option, Schema } from "effect"

import { DEMO_DATABASE_NAME, resolveDatabaseName } from "./database-name.js"

/** DOM and UI code is the intentional Promise boundary for the Effect client. */
const runEffect = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

// Vite emits each worker as its own chunk; `?worker&url` gives the emitted URL.
const workerUrls = import.meta.glob<string>("./*worker.ts", {
  eager: true,
  query: "?worker&url",
  import: "default"
})

const workerUrl = (name: string) => {
  const url = workerUrls[name]
  if (url === undefined) throw new Error(`the ${name} worker was not emitted`)
  return url
}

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
  message: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String)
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
const storageStateElement = byId("storage-state")
const storageMessageElement = byId("storage-message")
const storageWarningElement = byId("storage-warning")
const resetStorageButton = (() => {
  const element = document.getElementById("reset-storage")
  if (element instanceof HTMLButtonElement) return element
  throw new Error("Missing button #reset-storage")
})()
const reloadStorageButton = (() => {
  const element = document.getElementById("reload-storage")
  if (element instanceof HTMLButtonElement) return element
  throw new Error("Missing button #reload-storage")
})()
const emailInput = byTextControl("email")
const passwordInput = byTextControl("password")
const titleInput = byTextControl("post-title")
const bodyInput = byTextControl("post-body")
const fileInput = byFileInput("file-input")

const search = new URL(window.location.href).searchParams
const dataMode = search.get("mode") === "memory" ? "memory" : "opfs"
const preset = search.get("preset") === "pglite" ? "pglite" : "sqlite-wasm"
const verifyMode = search.get("verify") === "1"
const schemaParam = search.get("schema")
const dbParam = search.get("db")
const DB_NAME_PATTERN = /^[a-z0-9._-]{1,64}$/
const APP_ID_PATTERN = /^[a-z0-9-]{1,32}$/
const appIdParam = search.get("appId")
const demoAppId =
  appIdParam !== null && APP_ID_PATTERN.test(appIdParam) ? appIdParam : "example-browser"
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
    __miraPreset?: VerifyHandle
    __miraDispose?: () => Promise<void>
    __miraClearAttachment?: () => Promise<number>
    __miraDatabaseVersion?: string
    __miraBootTimeouts?: { readyTimeoutMs: number; disposeTimeoutMs: number }
  }
}

/** The bearer token lives in memory only; the page never persists it. */
let token: string | undefined
let accountId: string | undefined
let client: BrowserClient | undefined
/** The newest post with an attachment, used by read and delete. */
let lastPostId: string | undefined
let lastAttachmentKey: string | undefined
/** The page is in the evicted, version-mismatch, or check-failed state. */
let evictionActive = false
let pendingReset: (() => Promise<void>) | undefined
let resetting = false

const setResult = (message: string) => {
  resultElement.textContent = message
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

const resetFailureMessage = (error: unknown) => {
  if (typeof error === "object" && error !== null) {
    const tag: unknown = Reflect.get(error, "_tag")
    const step: unknown = Reflect.get(error, "step")
    if (tag === "BrowserStorageResetError" && typeof step === "string") {
      return `Reset failed at the ${step} step: ${errorMessage(error)}`
    }
  }
  return `Reset failed: ${errorMessage(error)}`
}

const setControlsEnabled = (enabled: boolean) => {
  for (const element of document.querySelectorAll("button, input, textarea, select")) {
    if (
      element instanceof HTMLButtonElement ||
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement
    ) {
      if (element.id === "reset-storage" || element.id === "reload-storage") continue
      element.disabled = !enabled
    }
  }
}

const hideStorageState = () => {
  storageStateElement.hidden = true
  resetStorageButton.hidden = true
  reloadStorageButton.hidden = true
}

const showStorageWarning = (message: string) => {
  storageWarningElement.textContent = `Storage warning: ${message}`
  storageWarningElement.hidden = false
}

const hideStorageWarning = () => {
  storageWarningElement.textContent = ""
  storageWarningElement.hidden = true
}

const clearSignedInState = (message: string) => {
  token = undefined
  accountId = undefined
  sessionElement.textContent = message
  lastPostId = undefined
  lastAttachmentKey = undefined
  clearFileContent()
}

const showEviction = (error: {
  readonly appId: string
  readonly message: string
  readonly reset: () => Effect.Effect<void, BrowserStorageResetError>
}) => {
  evictionActive = true
  pendingReset = () => runEffect(error.reset())
  client = undefined
  statusElement.textContent = "Storage evicted."
  storageMessageElement.textContent =
    `${error.message} Click Reset to delete the database store, files under files/${error.appId}, ` +
    "and the marker, then reload."
  storageStateElement.hidden = false
  resetStorageButton.hidden = false
  resetStorageButton.disabled = false
  reloadStorageButton.hidden = true
  setControlsEnabled(false)
  telemetryElement.textContent = "Telemetry is disabled until Reset."
  setResult("Reset to create a fresh database.")
  clearSignedInState("Signed out. Storage was evicted.")
}

const showVersionMismatch = (error: {
  readonly message: string
  readonly storedVersion: string
  readonly runtimeVersion: string
  readonly reset: () => Effect.Effect<void, BrowserStorageResetError>
}) => {
  evictionActive = true
  pendingReset = () => runEffect(error.reset())
  client = undefined
  statusElement.textContent = "Storage version mismatch."
  storageMessageElement.textContent =
    `${error.message} Stored PostgreSQL ${error.storedVersion}, runtime ${error.runtimeVersion}. ` +
    "Click Reset to delete the store, files, and marker, then reload."
  storageStateElement.hidden = false
  resetStorageButton.hidden = false
  resetStorageButton.disabled = false
  reloadStorageButton.hidden = true
  setControlsEnabled(false)
  telemetryElement.textContent = "Telemetry is disabled until Reset."
  setResult("Reset to create a fresh database.")
  clearSignedInState("Signed out. The stored database version changed.")
}

const showCheckError = (error: { readonly message: string }) => {
  evictionActive = true
  pendingReset = undefined
  client = undefined
  statusElement.textContent = "Storage check failed."
  storageMessageElement.textContent = `${error.message} Reload to try again.`
  storageStateElement.hidden = false
  resetStorageButton.hidden = true
  reloadStorageButton.hidden = false
  reloadStorageButton.disabled = false
  setControlsEnabled(false)
  telemetryElement.textContent = "Telemetry is unavailable until the check succeeds."
  setResult("Reload to retry the storage check.")
}

const showBootError = (error: unknown) => {
  evictionActive = true
  pendingReset = undefined
  client = undefined
  statusElement.textContent = `Boot failed: ${errorMessage(error)}`
  storageMessageElement.textContent = `${errorMessage(error)} Reload to try again.`
  storageStateElement.hidden = false
  resetStorageButton.hidden = true
  reloadStorageButton.hidden = false
  reloadStorageButton.disabled = false
  setControlsEnabled(false)
  telemetryElement.textContent = "Telemetry is unavailable until the boot succeeds."
  setResult("Reload to retry the boot.")
}

const showQuotaError = (error: { readonly message: string }) => {
  evictionActive = true
  pendingReset = undefined
  const disposed = client
  if (disposed !== undefined) void runEffect(disposed.dispose())
  client = undefined
  statusElement.textContent = "Storage quota exceeded."
  storageMessageElement.textContent =
    `${error.message} Free storage space, then Reload to retry.`
  storageStateElement.hidden = false
  resetStorageButton.hidden = true
  reloadStorageButton.hidden = false
  reloadStorageButton.disabled = false
  setControlsEnabled(false)
  telemetryElement.textContent = "Telemetry is unavailable until storage is freed."
  setResult("Storage quota exceeded. Free space, then Reload.")
}

const resetStorage = async () => {
  const reset = pendingReset
  if (reset === undefined || resetting) return
  const confirmed = window.confirm(
    "Reset deletes the browser database store, this app's files, and the version marker. " +
      "This cannot be undone. Continue?"
  )
  if (!confirmed) return
  resetting = true
  resetStorageButton.disabled = true
  storageMessageElement.textContent = "Resetting..."
  try {
    await reset()
    window.location.reload()
  } catch (failure) {
    storageMessageElement.textContent = `${resetFailureMessage(failure)} Reload to try again.`
    resetStorageButton.disabled = false
    resetStorageButton.hidden = true
    reloadStorageButton.hidden = false
    reloadStorageButton.disabled = false
  } finally {
    resetting = false
  }
}

const reloadStorage = () => {
  window.location.reload()
}

const readError = (text: string) => {
  const decoded = decodeErrorOption(text)
  if (Option.isNone(decoded)) return "request failed"
  const { error, issues, message, reason } = decoded.value
  const detail =
    issues !== undefined && issues.length > 0
      ? issues.join("; ")
      : message !== undefined
        ? message
        : reason
  return detail === undefined ? error : `${error}: ${detail}`
}

const apiFetch = async (path: string, init: RequestInit = {}, authenticated = true) => {
  if (evictionActive) {
    throw new Error("Storage was evicted or could not be checked. Reload or Reset first.")
  }
  const active = client
  if (active === undefined) throw new Error("The browser client is not ready yet.")

  const headers = new Headers(init.headers)
  if (typeof init.body === "string") headers.set("content-type", "application/json")
  if (authenticated && token !== undefined) headers.set("authorization", `Bearer ${token}`)

  return runEffect(
    active.fetch(new Request(new URL(path, window.location.origin), { ...init, headers }))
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
  if (evictionActive) {
    telemetryElement.textContent = "Telemetry is disabled until Reset or Reload."
    return
  }
  const active = client
  if (active === undefined) {
    telemetryElement.textContent = "The browser client is not ready yet."
    return
  }
  try {
    const [logs, spans] = await Promise.all([
      runEffect(active.telemetry.logs({ limit: 1000 })),
      runEffect(active.telemetry.spans({ limit: 5 }))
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
  if (evictionActive) {
    telemetryElement.textContent = "Telemetry is disabled until Reset or Reload."
    return
  }
  const active = client
  if (active === undefined) {
    telemetryElement.textContent = "The browser client is not ready yet."
    return
  }
  const deleted = await runEffect(active.telemetry.maintain({ olderThanDays: 0 }))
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
  if (evictionActive) {
    setFileStatus("Storage was evicted. Reset or Reload first.")
    return
  }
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
  const response = await runEffect(
    active.fetchFile(
      "posts",
      id,
      key,
      fileToken === undefined ? {} : { token: fileToken }
    )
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
  if (evictionActive) {
    setFileStatus("Storage was evicted. Reset or Reload first.")
    return
  }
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
  let response: Response
  try {
    response = await apiFetch("/api/collections/posts", { method: "POST", body: form })
  } catch (error) {
    if (isBrowserStorageQuotaError(error)) {
      setFileStatus(`Upload failed (507 insufficient_storage): ${error.message}`)
      return
    }
    throw error
  }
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
  if (evictionActive) {
    setFileStatus("Storage was evicted. Reset or Reload first.")
    return
  }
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
  if (evictionActive) {
    setFileStatus("Storage was evicted. Reset or Reload first.")
    return
  }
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
  const result = await runEffect(active.clearFiles())
  clearFileContent()
  lastAttachmentKey = undefined
  setFileStatus(`Cleared ${result.deleted} file(s) from the app file namespace.`)
}

const run = async (action: () => Promise<unknown>) => {
  try {
    await action()
  } catch (error) {
    if (isBrowserStorageQuotaError(error)) {
      showQuotaError(error)
      return
    }
    setResult(`Failed: ${errorMessage(error)}`)
  }
}

const boot = async () => {
  performance.mark("mira-boot-start")
  setControlsEnabled(false)
  evictionActive = false
  pendingReset = undefined
  client = undefined
  hideStorageState()
  hideStorageWarning()
  modeElement.textContent =
    preset === "pglite"
      ? dataMode === "opfs"
        ? "Mode: PGlite (IndexedDB). Rows persist across reloads; one tab owns the database."
        : "Mode: PGlite (memory). Rows are lost on reload."
      : dataMode === "opfs"
        ? "Mode: OPFS. Rows persist across reloads; one tab owns the database."
        : "Mode: memory. Rows are lost on reload."

  // The client spawns the request worker and, for SQLite WASM, the database worker.
  const presetMismatch = search.get("presetMismatch") === "pglite"
  // Vite emits each worker as its own chunk. The URL is relative to the
  // document, so the production host can rewrite the base to a versioned path.
  const requestWorkerUrl = new URL(
    preset === "pglite" || presetMismatch
      ? workerUrl("./pglite-request-worker.ts")
      : workerUrl("./request-worker.ts"),
    document.baseURI
  )
  if (dataMode === "memory") requestWorkerUrl.searchParams.set("mode", "memory")
  if (verifyMode) {
    requestWorkerUrl.searchParams.set("verify", "1")
    if (schemaParam !== null) requestWorkerUrl.searchParams.set("schema", schemaParam)
  }
  if (search.get("failBoot") === "1") requestWorkerUrl.searchParams.set("failBoot", "1")
  if (search.get("quotaFail") === "1") requestWorkerUrl.searchParams.set("quotaFail", "1")

  // A verification boot must never open the demo database. A manual
  // `?verify=1&schema=v2` without `db` gets its own file, a malformed name gets a
  // safe verification file, and the default demo name is ignored when verification
  // is on.
  const verificationDb = verifyMode
    ? safeDbParam === null || safeDbParam === DEMO_DATABASE_NAME
      ? `verify-${safeSchema}`
      : safeDbParam
    : dbParam
  const databaseName = resolveDatabaseName(verificationDb)
  // PGlite derives its per-database lock from the database name, so only the
  // SQLite verification boot needs an explicit lock name here.
  const verificationLock =
    verifyMode && verificationDb !== null && preset !== "pglite"
      ? `mira-browser-db-${verificationDb}`
      : undefined
  const sqliteWorkerUrl = new URL(workerUrl("./sqlite-worker.ts"), document.baseURI)
  if (dataMode === "opfs") sqliteWorkerUrl.searchParams.set("db", databaseName)
  const database =
    preset === "pglite"
      ? browserPglite({
          ...(dataMode === "memory" ? { mode: "memory" } : {}),
          ...(verificationLock === undefined ? {} : { lockName: verificationLock })
        })
      : dataMode === "opfs"
        ? browserSqliteWasm({
            workerUrl: sqliteWorkerUrl,
            ...(verificationLock === undefined ? {} : { lockName: verificationLock })
          })
        : undefined

  try {
    // No ready or dispose override: the database plan supplies 60 s / 15 s for
    // PGlite and 20 s / 5 s for SQLite. Pass one only to override the preset.
    const created = await runEffect(
      createBrowserClient({
        appId: demoAppId,
        databaseName,
        evictionDetection: verifyMode ? "off" : "on",
        requestWorkerUrl,
        ...(database === undefined ? {} : { database }),
        ...(maxUploadBytes === undefined ? {} : { maxUploadBytes }),
        ...(maxStoreBytes === undefined ? {} : { maxStoreBytes })
      })
    )
    client = created
    window.__miraBootTimeouts = created.timeouts
    await runEffect(created.ready)
    if (created.databaseVersion !== undefined) {
      window.__miraDatabaseVersion = created.databaseVersion
    }
    if (created.storageWarning !== undefined) showStorageWarning(created.storageWarning)
    else hideStorageWarning()

    statusElement.textContent =
      preset === "pglite"
        ? dataMode === "opfs"
          ? "Ready (PGlite, IndexedDB)."
          : "Ready (PGlite, memory)."
        : dataMode === "opfs"
          ? "Ready (OPFS)."
          : "Ready (memory)."
    hideStorageState()
    setControlsEnabled(true)
    if (!verifyMode) {
      const items = await listPosts(true)
      if (items !== undefined) restoreAttachment(items)
    }
    performance.mark("mira-ready")
  } catch (error) {
    if (isBrowserEvictionDetectedError(error)) {
      showEviction(error)
      return
    }
    if (isBrowserDatabaseVersionMismatchError(error)) {
      showVersionMismatch(error)
      return
    }
    if (isBrowserEvictionCheckError(error)) {
      showCheckError(error)
      return
    }
    if (isBrowserStorageQuotaError(error)) {
      showQuotaError(error)
      return
    }
    throw error
  }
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
resetStorageButton.addEventListener("click", () => {
  void resetStorage()
})
reloadStorageButton.addEventListener("click", reloadStorage)

window.__miraDispose = async () => {
  const active = client
  if (active !== undefined) await runEffect(active.dispose())
}

if (search.get("patchTest") === "1") {
  window.__miraClearAttachment = async () => {
    if (lastPostId === undefined) throw new Error("No post with an attachment.")
    const response = await apiFetch(`/api/collections/posts/${lastPostId}`, {
      method: "PATCH",
      body: encodeJson({ attachment: null })
    })
    return response.status
  }
}

window.addEventListener("pagehide", () => {
  const active = client
  if (active !== undefined) void runEffect(active.dispose())
})

banner.textContent =
  "Local-first in-tab runtime. The origin is the trust boundary; do not load untrusted scripts here."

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
      const active = client
      if (active !== undefined) await runEffect(active.dispose())
    }
  }
}

if (search.get("presetTest") === "1") {
  window.__miraPreset = {
    ready: bootPromise,
    request: async (path, init) => {
      await bootPromise
      const response = await apiFetch(path, init, true)
      return { status: response.status, body: await response.text() }
    },
    dispose: async () => {
      const active = client
      if (active !== undefined) await runEffect(active.dispose())
    }
  }
}

const handleBootFailure = async () => {
  try {
    await bootPromise
  } catch (error: unknown) {
    showBootError(error)
    console.error(error)
  }
}
void handleBootFailure()
