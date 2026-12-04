import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { extname, resolve as resolvePath, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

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
  ".wasm": "application/wasm"
}

export interface StaticServerHandle {
  readonly url: string
  readonly root: string
  close(): Promise<void>
}

export interface StaticServerOptions {
  readonly port?: number
  readonly root?: string
}

/**
 * One-shot static file server for local use and the smoke test.
 *
 * There is no watch mode: the process serves the current `dist/` and exits when
 * the caller closes it or stops it.
 */
export const startStaticServer = async (
  options: StaticServerOptions = {}
): Promise<StaticServerHandle> => {
  const port = options.port ?? DEFAULT_PORT
  const root = resolvePath(options.root ?? fileURLToPath(new URL("../dist", import.meta.url)))
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`

  const server = createServer(async (request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { "content-type": "text/plain; charset=utf-8" })
      response.end("method not allowed")
      return
    }

    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`)
    const pathname = url.pathname === "/" ? "/index.html" : url.pathname
    if (pathname === "/favicon.ico") {
      response.writeHead(204)
      response.end()
      return
    }
    const filePath = resolvePath(root, `.${pathname}`)

    if (filePath !== root && !filePath.startsWith(rootPrefix)) {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" })
      response.end("forbidden")
      return
    }

    try {
      const file = await readFile(filePath)
      response.writeHead(200, {
        "content-type": MIME_TYPES[extname(filePath)] ?? "application/octet-stream",
        "content-security-policy": CONTENT_SECURITY_POLICY,
        "cache-control": "no-store"
      })
      if (request.method === "HEAD") {
        response.end()
      } else {
        response.end(file)
      }
    } catch {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
      response.end("not found")
    }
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

  return {
    url: `http://127.0.0.1:${boundPort}/`,
    root,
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
}
