import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { expect } from "vitest"

import {
  BridgeClearFilesSchema,
  BridgeClearFilesResultSchema,
  BridgeTelemetryRequestSchema,
  decodeRequest,
  decodeResponse,
  encodeRequest,
  encodeResponse,
  MAX_BRIDGE_BODY_BYTES,
  toBridgeError
} from "@/http/bridge.js"

describe("browser bridge codec", () => {
  it("decodes a telemetry request", () => {
    const decoded = Schema.decodeSync(BridgeTelemetryRequestSchema)({
      type: "telemetry",
      id: 4,
      target: "logs",
      query: { limit: 10, after: null, filter: null, traceId: null }
    })
    expect(decoded.target).toBe("logs")
    expect(decoded.query.limit).toBe(10)
  })
  it("decodes a clear-files control message and result", () => {
    const decoded = Schema.decodeSync(BridgeClearFilesSchema)({ type: "clear-files", id: 9 })
    expect(decoded.id).toBe(9)

    const result = Schema.decodeSync(BridgeClearFilesResultSchema)({
      type: "clear-files-result",
      id: 9,
      result: { deleted: 3 }
    })
    expect(result.result.deleted).toBe(3)
  })
  it("prefers the tagged error tag over the Error name", () => {
    const error = Object.assign(new Error("database or disk is full"), {
      _tag: "TelemetryQuotaExceededError"
    })
    expect(toBridgeError(3, error)).toEqual({
      type: "error",
      id: 3,
      error: { tag: "TelemetryQuotaExceededError", message: "database or disk is full" }
    })
  })

  it("keeps a string _tag when the message is not a string", () => {
    // A malformed envelope: the tagged branch needs a string message, so the
    // fallback keeps the _tag instead of reporting Error. This is the narrow
    // delta from the old reader, documented in the design.
    expect(toBridgeError(4, { _tag: "X", message: 42 })).toEqual({
      type: "error",
      id: 4,
      error: { tag: "X", message: "[object Object]" }
    })
  })

  it.effect("round-trips a JSON request as bytes", () =>
    Effect.gen(function* () {
      const request = new Request("https://app.local/api/collections/posts?limit=2", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"title":"hello"}'
      })

      const encoded = yield* encodeRequest(7, request)
      expect(encoded.id).toBe(7)
      expect(encoded.method).toBe("POST")
      expect(encoded.headers).toContainEqual(["content-type", "application/json"])
      expect(encoded.body instanceof Uint8Array).toBe(true)

      const decoded = decodeRequest(encoded)
      expect(decoded.method).toBe("POST")
      expect(decoded.url).toBe("https://app.local/api/collections/posts?limit=2")
      expect(yield* Effect.promise(() => decoded.text())).toBe('{"title":"hello"}')
    })
  )

  it.effect("keeps invalid UTF-8 bytes in a text/plain request", () =>
    Effect.gen(function* () {
      const invalid = new Uint8Array([0x66, 0x6f, 0xff, 0xfe, 0x80, 0x6f])
      const request = new Request("https://app.local/api/files/invalid.txt", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: invalid
      })

      const encoded = yield* encodeRequest(8, request)
      expect(encoded.body instanceof Uint8Array).toBe(true)
      if (encoded.body instanceof Uint8Array) {
        expect(encoded.body).toEqual(invalid)
      }

      const decoded = decodeRequest(encoded)
      expect(new Uint8Array(yield* Effect.promise(() => decoded.arrayBuffer()))).toEqual(invalid)
    })
  )

  it.effect("sends a non-text body as bytes", () =>
    Effect.gen(function* () {
      const request = new Request("https://app.local/api/files", {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array([1, 2, 3])
      })

      const encoded = yield* encodeRequest(1, request)
      expect(encoded.body instanceof Uint8Array).toBe(true)

      const decoded = decodeRequest(encoded)
      expect(new Uint8Array(yield* Effect.promise(() => decoded.arrayBuffer()))).toEqual(
        new Uint8Array([1, 2, 3])
      )
    })
  )

  it.effect("omits the body for GET and HEAD", () =>
    Effect.gen(function* () {
      const encoded = yield* encodeRequest(2, new Request("https://app.local/api/collections/posts"))
      expect(encoded.body).toBeUndefined()
      expect(encoded.method).toBe("GET")
    })
  )

  it.effect("rejects a body over the bridge limit", () =>
    Effect.gen(function* () {
      const request = new Request("https://app.local/api/collections/posts", {
        method: "POST",
        body: new Uint8Array(MAX_BRIDGE_BODY_BYTES + 1)
      })

      const failure = yield* encodeRequest(3, request).pipe(Effect.flip)
      expect(failure._tag).toBe("BridgeBodyTooLargeError")
    })
  )

  it.effect("rejects a response body over the bridge limit", () =>
    Effect.gen(function* () {
      const response = new Response(new Uint8Array(MAX_BRIDGE_BODY_BYTES + 1), {
        status: 200,
        headers: { "content-type": "application/octet-stream" }
      })

      const failure = yield* encodeResponse(6, response).pipe(Effect.flip)
      expect(failure._tag).toBe("BridgeBodyTooLargeError")
    })
  )

  it.effect("round-trips a JSON response as bytes and preserves invalid UTF-8", () =>
    Effect.gen(function* () {
      const json = yield* encodeResponse(4, Response.json({ ok: true }, { status: 201 }))
      expect(json.type).toBe("response")
      expect(json.status).toBe(201)
      expect(json.body instanceof Uint8Array).toBe(true)

      const decoded = decodeResponse(json)
      expect(decoded.status).toBe(201)
      expect(yield* Effect.promise(() => decoded.text())).toBe('{"ok":true}')

      const invalid = new Uint8Array([0x74, 0x65, 0xff, 0xfe, 0x78, 0x74])
      const text = yield* encodeResponse(
        10,
        new Response(invalid, { status: 200, headers: { "content-type": "text/plain" } })
      )
      expect(text.body instanceof Uint8Array).toBe(true)
      if (text.body instanceof Uint8Array) {
        expect(text.body).toEqual(invalid)
      }
      expect(new Uint8Array(yield* Effect.promise(() => decodeResponse(text).arrayBuffer()))).toEqual(invalid)
    })
  )

  it.effect("round-trips a no-content response", () =>
    Effect.gen(function* () {
      const empty = yield* encodeResponse(5, new Response(null, { status: 204 }))
      expect(empty.body).toBeUndefined()
      expect(decodeResponse(empty).status).toBe(204)
    })
  )
})
