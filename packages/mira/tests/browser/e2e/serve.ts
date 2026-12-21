import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { extname, join, resolve as resolvePath, sep } from "node:path"
import { pathToFileURL } from "node:url"

import { dist } from "./paths.ts"

const DEFAULT_PORT = 4173

/** Strict CSP from the #32 S8 spike: workers and WASM, no `new Function`. */
const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; " +
  "worker-src 'self'; connect-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'"

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".data": "application/octet-stream"
}

/** A build id names one physical directory; the entry document stays revalidated. */
const IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
const REVALIDATE_CACHE = "no-cache"

type ContentEncoding = "identity" | "br" | "gzip"

const ENCODING_SUFFIX: Readonly<Record<Exclude<ContentEncoding, "identity">, string>> = {
  br: ".br",
  gzip: ".gz"
}

export interface StaticRequestRecord {
  readonly path: string
  readonly status: number
  readonly bytes: number
  readonly encoding: ContentEncoding
  readonly immutable: boolean
}

export interface StaticServerHandle {
  readonly url: string
  readonly root: string
  /** `undefined` until the build writes `dist/build-id.json`. */
  readonly buildId: string | undefined
  readonly versionedUrl: string | undefined
  /** Recorded only when `recordRequests` is on. */
  readonly requests: ReadonlyArray<StaticRequestRecord>
  close(): Promise<void>
}

export interface StaticServerOptions {
  readonly port?: number
  readonly root?: string
  readonly recordRequests?: boolean
}

const readBuildId = (root: string) => {
  try {
    const manifest = readFileSync(join(root, "build-id.json"), "utf8")
    return /"buildId"\s*:\s*"([A-Za-z0-9_-]+)"/.exec(manifest)?.[1]
  } catch {
    return undefined
  }
}

const quality = (part: string) => {
  const [token, ...params] = part.trim().toLowerCase().split(";")
  for (const param of params) {
    const [key, value] = param.trim().split("=")
    if (key === "q") {
      const parsed = Number.parseFloat(value ?? "")
      if (Number.isFinite(parsed)) return { token: token ?? "", q: parsed }
    }
  }
  return { token: token ?? "", q: 1 }
}

/** Choose the highest-quality supported encoding; ties go to brotli. */
const selectEncoding = (acceptEncoding: string | undefined) => {
  if (acceptEncoding === undefined) return "identity"
  const entries = acceptEncoding.split(",").map(quality)
  const supports = (name: string) =>
    entries.find((entry) => entry.token === name)?.q ??
    entries.find((entry) => entry.token === "*")?.q ??
    0
  const br = supports("br")
  const gzip = supports("gzip")
  if (br <= 0 && gzip <= 0) return "identity"
  return br >= gzip ? "br" : "gzip"
}

interface ServedBody {
  readonly body: Buffer
  readonly encoding: ContentEncoding
}

/**
 * The build writes a `.br` and a `.gz` sibling for every compressible file
 * above 1 KiB. A missing sibling falls back to the raw file rather than a 404.
 */
const readServedBody = async (filePath: string, encoding: ContentEncoding) => {
  if (encoding === "identity") {
    const result: ServedBody = { body: await readFile(filePath), encoding }
    return result
  }
  try {
    const body = await readFile(`${filePath}${ENCODING_SUFFIX[encoding]}`)
    const result: ServedBody = { body, encoding }
    return result
  } catch {
    const result: ServedBody = { body: await readFile(filePath), encoding: "identity" }
    return result
  }
}

const etagFor = (body: Buffer) =>
  `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`

/** GET/HEAD use weak comparison, and `*` matches any current representation. */
const matchesEtag = (header: string | undefined, etag: string) => {
  if (header === undefined) return false
  return header.split(",").some((value) => {
    const trimmed = value.trim()
    return trimmed === "*" || trimmed.replace(/^W\//, "") === etag
  })
}

/**
 * One-shot static file server for local use and the smoke test.
 *
 * There is no watch mode: the process serves the current `dist/` and exits when
 * the caller closes it or stops it. `/` is the revalidated entry document and
 * loads the current build from `./v/<buildId>/assets/...` through its base tag.
 * `/v/<buildId>/...` maps
 * to the physical `dist/v/<buildId>/` directory, so the id and the bytes cannot
 * diverge, and an unknown id answers 404 instead of mixing builds.
 */
export const startStaticServer = async (
  options: StaticServerOptions = {}
): Promise<StaticServerHandle> => {
  const port = options.port ?? DEFAULT_PORT
  const root = resolvePath(options.root ?? dist)
  const buildId = readBuildId(root)
  const requests: Array<StaticRequestRecord> = []

  const record = (
    path: string,
    status: number,
    bytes: number,
    encoding: ContentEncoding,
    immutable: boolean
  ) => {
    if (options.recordRequests === true) requests.push({ path, status, bytes, encoding, immutable })
  }

  const server = createServer(async (request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { "content-type": "text/plain; charset=utf-8" })
      response.end("method not allowed")
      return
    }

    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`)
    const requestedPath = url.pathname
    if (requestedPath === "/favicon.ico") {
      response.writeHead(204)
      response.end()
      return
    }

    let pathname = requestedPath
    let baseDir = root
    let immutable = false
    const versioned = /^\/v\/([^/]+)(\/.*)?$/.exec(pathname)
    if (versioned !== null) {
      const requestedId = versioned[1] ?? ""
      // The directory is the identity: any directory under v/ can be
      // served, so switching the entry document before the manifest cannot 404.
      const requestedDir = /^[A-Za-z0-9_-]+$/.test(requestedId)
        ? join(root, "v", requestedId)
        : undefined
      if (requestedDir === undefined || !existsSync(requestedDir)) {
        record(requestedPath, 404, 0, "identity", false)
        response.writeHead(404, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff"
        })
        response.end("unknown build id")
        return
      }
      if (versioned[2] === undefined || versioned[2] === "/") {
        // `/v/<id>` would make the document's relative script URL resolve one
        // level too high; send it to the revalidated entry instead.
        response.writeHead(308, { location: "/", "cache-control": "no-store" })
        response.end()
        return
      }
      baseDir = requestedDir
      pathname = versioned[2]
      immutable = true
    }
    if (pathname === "/") pathname = "/index.html"
    if (pathname.endsWith(".br") || pathname.endsWith(".gz")) {
      record(requestedPath, 404, 0, "identity", immutable)
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
      response.end("not found")
      return
    }

    const basePrefix = baseDir.endsWith(sep) ? baseDir : `${baseDir}${sep}`
    const filePath = resolvePath(baseDir, `.${pathname}`)
    if (filePath !== baseDir && !filePath.startsWith(basePrefix)) {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
      response.end("forbidden")
      return
    }

    let served: ServedBody
    try {
      served = await readServedBody(filePath, selectEncoding(request.headers["accept-encoding"]))
    } catch {
      record(requestedPath, 404, 0, "identity", immutable)
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
      response.end("not found")
      return
    }

    const headers: Record<string, string> = {
      "content-type": MIME_TYPES[extname(filePath)] ?? "application/octet-stream",
      "content-security-policy": CONTENT_SECURITY_POLICY,
      "x-content-type-options": "nosniff",
      "cache-control": immutable ? IMMUTABLE_CACHE : REVALIDATE_CACHE,
      vary: "accept-encoding"
    }
    if (served.encoding !== "identity") headers["content-encoding"] = served.encoding
    headers["content-length"] = String(served.body.byteLength)

    if (!immutable) {
      headers.etag = etagFor(served.body)
      if (matchesEtag(request.headers["if-none-match"], headers.etag)) {
        const notModified = { ...headers }
        delete notModified["content-length"]
        delete notModified["content-encoding"]
        record(requestedPath, 304, 0, served.encoding, false)
        response.writeHead(304, notModified)
        response.end()
        return
      }
    }

    record(requestedPath, 200, served.body.byteLength, served.encoding, immutable)
    response.writeHead(200, headers)
    if (request.method === "HEAD") response.end()
    else response.end(served.body)
  })

  await new Promise<void>((done, fail) => {
    const onError = (error: Error) => {
      fail(error)
    }
    server.once("error", onError)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError)
      done()
    })
  })

  const address = server.address()
  const boundPort = typeof address === "object" && address !== null ? address.port : port
  const url = `http://127.0.0.1:${boundPort}/`

  return {
    url,
    root,
    buildId,
    versionedUrl: buildId === undefined ? undefined : `${url}v/${buildId}/`,
    requests,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections()
        server.close(() => done())
      })
  }
}

const entry = process.argv[1]
if (entry !== undefined && pathToFileURL(resolvePath(entry)).href === import.meta.url) {
  const server = await startStaticServer()
  console.log(`Serving ${server.root} at ${server.url}`)
  if (server.versionedUrl !== undefined) {
    console.log(`Versioned assets: ${server.versionedUrl}`)
  } else {
    console.log("No dist/build-id.json; run the build to enable the versioned route.")
  }
}
