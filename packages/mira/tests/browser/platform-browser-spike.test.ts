import { BrowserCrypto } from "@effect/platform-browser"
import { describe, expect, it } from "@effect/vitest"
import { Crypto, Effect, Exit, Layer } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { HttpClientError, InvalidUrlError, TransportError } from "effect/http/HttpClientError"
import { fromWeb } from "effect/http/HttpClientResponse"

import type { MiraPlatform } from "@/app/types.js"
import { CryptoService } from "@/crypto/crypto.js"
import { BrowserPlatform } from "@/platforms/browser.js"

const CryptoServiceLive = Layer.effect(
  CryptoService,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const webCrypto = yield* BrowserCrypto.WebCrypto
    return CryptoService.of({
      randomBytesSync: (size) => webCrypto.getRandomValues(new Uint8Array(size)),
      randomBytes: (size) => crypto.randomBytes(size).pipe(Effect.orDie),
      randomUUID: () => crypto.randomUUIDv4.pipe(Effect.orDie)
    })
  })
).pipe(Layer.provide(BrowserCrypto.layer))

const makeBridgeTransport = (send: (request: Request) => Promise<Response>) =>
  HttpClient.make((request, _url, signal) =>
    Effect.gen(function* () {
      // HttpClient.make already resolves absolute URLs; anchor defensively.
      const absolute = HttpClientRequest.setUrl(request, new URL(request.url, "https://app.local"))
      const web = yield* HttpClientRequest.toWeb(absolute, { signal }).pipe(
        Effect.mapError(
          (cause) => new HttpClientError({ reason: new InvalidUrlError({ request: absolute, cause }) })
        )
      )
      const response = yield* Effect.tryPromise({
        try: () => send(web),
        catch: (cause) => new HttpClientError({ reason: new TransportError({ request: absolute, cause }) })
      })
      return fromWeb(absolute, response)
    })
  )

describe("effect platform browser spike", () => {
  it.effect("adapts BrowserCrypto to Mira CryptoService", () =>
    Effect.gen(function* () {
      const service = yield* CryptoService
      const uuid = yield* service.randomUUID()
      const bytes = yield* service.randomBytes(16)

      expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
      expect(service.randomBytesSync(8)).toHaveLength(8)
      expect(bytes).toHaveLength(16)
    }).pipe(Effect.provide(CryptoServiceLive))
  )

  it("exposes a runMain entry on MiraPlatform", () => {
    const runMain: MiraPlatform["runMain"] = BrowserPlatform.runMain
    expect(typeof runMain).toBe("function")
  })

  it.effect("bridges an absolute HttpClientRequest through Request and back", () =>
    Effect.gen(function* () {
      let seen: Request | undefined
      const transport = makeBridgeTransport((request) => {
        seen = request
        return Promise.resolve(Response.json({ ok: true }))
      })

      const response = yield* transport.execute(
        HttpClientRequest.get("https://app.local/api/collections/tasks")
      )
      const body = yield* response.json

      expect(response.status).toBe(200)
      expect(body).toEqual({ ok: true })
      expect(seen?.url).toBe("https://app.local/api/collections/tasks")
      expect(seen?.method).toBe("GET")
    })
  )

  it.effect("toWeb fails on a relative URL", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Effect.suspend(() => HttpClientRequest.toWeb(HttpClientRequest.get("/api/tasks")))
      )
      expect(Exit.isFailure(exit)).toBe(true)
    })
  )

  it.effect("anchored relative URLs convert safely", () =>
    Effect.gen(function* () {
      const anchored = HttpClientRequest.setUrl(
        HttpClientRequest.get("/api/tasks"),
        new URL("/api/tasks", "https://app.local")
      )
      const web = yield* HttpClientRequest.toWeb(anchored)
      expect(web.url).toBe("https://app.local/api/tasks")
    })
  )

  it.effect("encodes JSON, bytes, and multipart bodies", () =>
    Effect.gen(function* () {
      const jsonRequest = yield* HttpClientRequest.bodyJson(
        HttpClientRequest.post("https://app.local/api/tasks"),
        { title: "Hello" }
      )
      const jsonWeb = yield* HttpClientRequest.toWeb(jsonRequest)
      expect(yield* Effect.promise(() => jsonWeb.json())).toEqual({ title: "Hello" })

      const bytesRequest = HttpClientRequest.post("https://app.local/api/blob").pipe(
        HttpClientRequest.bodyUint8Array(new Uint8Array([1, 2, 3]), "application/octet-stream")
      )
      const bytesWeb = yield* HttpClientRequest.toWeb(bytesRequest)
      expect(Array.from(new Uint8Array(yield* Effect.promise(() => bytesWeb.arrayBuffer())))).toEqual([1, 2, 3])

      const form = new FormData()
      form.set("title", "Hello")
      form.set("file", new Blob(["abc"], { type: "text/plain" }), "a.txt")
      const formRequest = HttpClientRequest.post("https://app.local/api/upload").pipe(
        HttpClientRequest.bodyFormData(form)
      )
      const formWeb = yield* HttpClientRequest.toWeb(formRequest)
      expect(formWeb.headers.get("content-type")).toContain("multipart/form-data")
      const parsed = yield* Effect.promise(() => formWeb.formData())
      expect(parsed.get("title")).toBe("Hello")
    })
  )
})
