import type { BrowserClient } from "@gettersethya/mira/browser/client"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Effect } from "effect"
import { useState } from "react"

import type { DemoConfig } from "./browser-client.js"
import type { DemoMira } from "./use-boot.js"

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"])

interface Attachment {
  readonly kind: "image" | "text" | "download"
  readonly url?: string
  readonly text?: string
  readonly name: string
}

const mutationError = (error: unknown) => {
  if (error === null) return ""
  if (error instanceof Error) return error.message
  return "Request failed"
}

export const Demo = (props: {
  readonly config: DemoConfig
  readonly client: BrowserClient
  readonly mira: DemoMira
  readonly warning: string | undefined
}) => {
  const { client, mira, config, warning } = props
  const queryClient = useQueryClient()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [file, setFile] = useState<File | undefined>(undefined)
  const [session, setSession] = useState("")
  const [result, setResult] = useState("")
  const [fileStatus, setFileStatus] = useState("")
  const [attachment, setAttachment] = useState<Attachment | undefined>(undefined)
  const [lastAttachment, setLastAttachment] = useState<{ id: string; key: string } | undefined>(
    undefined
  )
  const [accountId, setAccountId] = useState<string | undefined>(undefined)

  const posts = useQuery(mira.posts.getList({ limit: 50 }).queryOptions)
  const telemetry = useQuery({
    queryKey: ["telemetry"],
    queryFn: async () => {
      const [logs, spans] = await Promise.all([
        Effect.runPromise(client.telemetry.logs({ limit: 1000 })),
        Effect.runPromise(client.telemetry.spans({ limit: 5 }))
      ])
      return { logs, spans }
    },
    enabled: false
  })

  const register = useMutation(mira.users.register().mutationOptions)
  const login = useMutation({
    ...mira.users.authWithPassword().mutationOptions,
    onSuccess: (data) => {
      if ("otpRequired" in data) {
        setResult("This collection requires an email OTP. The demo uses password auth.")
        return
      }
      mira.auth.setToken(data.token)
      setAccountId(data.record.id)
      setSession(`Signed in as ${email}`)
      setResult("Logged in. The token is held in memory only.")
    }
  })
  const create = useMutation({
    ...mira.posts.create().mutationOptions,
    onSuccess: (created) => {
      setResult(`Created post "${created.title}" (${created.id}).`)
      const key = created.attachment
      if (key !== null && key !== undefined) {
        setLastAttachment({ id: created.id, key })
      }
      void mira.posts.invalidateAll(queryClient)
    }
  })
  const anonymous = useMutation({
    mutationFn: () =>
      mira.posts.create().raw({
        title: "Anonymous post attempt",
        body: "This request has no bearer token.",
        author: "anonymous"
      }),
    onError: (error) => setResult(`Anonymous create denied: ${error.message}`)
  })
  const upload = useMutation({
    mutationFn: (input: { title: string; body: string; author: string; attachment: File }) =>
      mira.posts.create().raw(input),
    onSuccess: (created) => {
      setFileStatus(`Created post "${created.title}" (${created.id}) with attachment.`)
      const key = created.attachment
      if (key !== null && key !== undefined) {
        setLastAttachment({ id: created.id, key })
      }
      setAttachment(undefined)
      void mira.posts.invalidateAll(queryClient)
    },
    onError: (error) => setFileStatus(`Upload failed: ${mutationError(error)}`)
  })

  const uploadFile = () => {
    if (file === undefined) {
      setFileStatus("Choose a file before uploading.")
      return
    }
    if (accountId === undefined) {
      setFileStatus("Log in before uploading an attachment.")
      return
    }
    if (title.trim() === "") {
      setFileStatus("Enter a title before uploading an attachment.")
      return
    }
    upload.mutate({ title: title.trim(), body, author: accountId, attachment: file })
  }

  const readAttachment = async (withToken: boolean) => {
    if (lastAttachment === undefined) {
      setFileStatus("Upload an attachment first.")
      return
    }
    try {
      const url = withToken
        ? await mira.posts.fields.attachment.asyncUrl(lastAttachment.id, lastAttachment.key).raw()
        : `${location.origin}/api/files/posts/${lastAttachment.id}/${lastAttachment.key}`
      const response = await Effect.runPromise(client.fetch(new Request(url)))
      if (!response.ok) {
        const text = await response.text()
        setFileStatus(`Read failed (${response.status} ${text}).`)
        return
      }
      const contentType = response.headers.get("content-type") ?? "application/octet-stream"
      const mediaType = contentType.split(";")[0]?.trim() ?? ""
      if (IMAGE_TYPES.has(mediaType)) {
        setAttachment({
          kind: "image",
          url: URL.createObjectURL(await response.blob()),
          name: lastAttachment.key
        })
      } else if (mediaType.startsWith("text/")) {
        setAttachment({ kind: "text", text: await response.text(), name: lastAttachment.key })
      } else {
        setAttachment({
          kind: "download",
          url: URL.createObjectURL(await response.blob()),
          name: lastAttachment.key
        })
      }
      setFileStatus(`Read ${lastAttachment.key} as ${contentType}.`)
    } catch (error) {
      setFileStatus(`Read failed: ${mutationError(error)}`)
    }
  }

  const disabled = false

  return (
    <main className="app">
      <header>
        <h1>Mira in-tab browser example</h1>
        <p className="lead">
          A local-first backend inside one tab: the request worker serves the generated
          collection routes, and this page uses the typed Mira client.
        </p>
        {warning !== undefined && (
          <p className="warning" role="status">
            {warning}
          </p>
        )}
        <p className="mode">{modeLabel(config)}</p>
        <p className="status" role="status">
          {statusLabel(config)}
        </p>
      </header>

      <section className="panel">
        <h2>Anonymous access</h2>
        <p>The list rule is public; the create rule requires a bearer token.</p>
        <div className="row">
          <button type="button" onClick={() => void posts.refetch()} disabled={disabled}>
            List posts
          </button>
          <button type="button" onClick={() => anonymous.mutate()} disabled={disabled}>
            Try an anonymous create
          </button>
        </div>
        {posts.isError && (
          <p className="error-text">List failed: {mutationError(posts.error)}</p>
        )}
        <ul className="posts">
          {(posts.data?.items ?? []).map((post) => (
            <li key={post.id}>
              <strong>{post.title}</strong>
              {post.body !== null && post.body !== undefined && <span> {post.body}</span>}
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>Session</h2>
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault()
            login.mutate({ email, password })
          }}
        >
          <label>
            Email
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="off"
              disabled={disabled}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="off"
              disabled={disabled}
            />
          </label>
          <div className="row">
            <button
              type="button"
              onClick={() => register.mutate({ email, password, passwordConfirm: password })}
              disabled={disabled || register.isPending}
            >
              Register
            </button>
            <button type="submit" disabled={disabled || login.isPending}>
              Log in
            </button>
          </div>
        </form>
        <p className="session">{session}</p>
        {register.isSuccess && <p>Registered. Now log in.</p>}
        {(register.error !== null || login.error !== null) && (
          <p className="error-text">
            {mutationError(register.error) || mutationError(login.error)}
          </p>
        )}
      </section>

      <section className="panel">
        <h2>Posts</h2>
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault()
            create.mutate({ title, body, author: accountId ?? "" })
          }}
        >
          <label>
            Title
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              disabled={disabled}
            />
          </label>
          <label>
            Body
            <input
              value={body}
              onChange={(event) => setBody(event.target.value)}
              disabled={disabled}
            />
          </label>
          <button type="submit" disabled={disabled || create.isPending}>
            Create with token
          </button>
        </form>
        {create.error !== null && (
          <p className="error-text">Create failed: {mutationError(create.error)}</p>
        )}
      </section>

      <section className="panel">
        <h2>Files</h2>
        <p>
          An attachment is stored in OPFS and served through the protected file route. The
          typed client uploads the File; the page fetches the bytes through the bridge.
        </p>
        <input
          type="file"
          onChange={(event) => setFile(event.target.files?.[0])}
          disabled={disabled}
        />
        <div className="row">
          <button type="button" onClick={uploadFile} disabled={disabled || upload.isPending}>
            Upload to a new post
          </button>
          <button type="button" onClick={() => void readAttachment(true)} disabled={disabled}>
            Read with a token
          </button>
          <button type="button" onClick={() => void readAttachment(false)} disabled={disabled}>
            Read without a token
          </button>
        </div>
        <p className="file-status">{fileStatus}</p>
        {attachment?.kind === "image" && attachment.url !== undefined && (
          <img className="attachment" src={attachment.url} alt={attachment.name} />
        )}
        {attachment?.kind === "text" && <pre className="attachment">{attachment.text}</pre>}
        {attachment?.kind === "download" && attachment.url !== undefined && (
          <a className="attachment" href={attachment.url} download={attachment.name}>
            Download {attachment.name}
          </a>
        )}
      </section>

      <section className="panel">
        <h2>Telemetry</h2>
        <button type="button" onClick={() => void telemetry.refetch()} disabled={disabled}>
          Read telemetry
        </button>
        <p className="telemetry">
          {telemetry.data === undefined
            ? "No telemetry read yet."
            : `Telemetry: ${telemetry.data.logs.total} logs, ${telemetry.data.spans.total} span traces.`}
        </p>
      </section>

      <p className="result" role="status">
        {result}
      </p>
    </main>
  )
}

const modeLabel = (config: DemoConfig) => {
  if (config.preset === "pglite") {
    return config.memory
      ? "PGlite in memory. Rows are lost on reload."
      : "PGlite on IndexedDB. Rows persist across reloads; one tab owns the database."
  }
  return config.memory
    ? "SQLite WASM in memory. Rows are lost on reload."
    : "SQLite WASM on OPFS. Rows persist across reloads; one tab owns the database."
}

const statusLabel = (config: DemoConfig) =>
  config.preset === "pglite"
    ? config.memory
      ? "Ready (PGlite, memory)."
      : "Ready (PGlite, IndexedDB)."
    : config.memory
      ? "Ready (memory)."
      : "Ready (OPFS)."
