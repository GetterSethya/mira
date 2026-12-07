import { describe, expect, it } from "vitest"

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
import { Schema } from "effect"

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

  it("round-trips a JSON request as bytes", async () => {
    const request = new Request("https://app.local/api/collections/posts?limit=2", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"title":"hello"}'
    })

    const encoded = await encodeRequest(7, request)
    expect(encoded.id).toBe(7)
    expect(encoded.method).toBe("POST")
    expect(encoded.headers).toContainEqual(["content-type", "application/json"])
    expect(encoded.body instanceof Uint8Array).toBe(true)

    const decoded = decodeRequest(encoded)
    expect(decoded.method).toBe("POST")
    expect(decoded.url).toBe("https://app.local/api/collections/posts?limit=2")
    expect(await decoded.text()).toBe('{"title":"hello"}')
  })

  it("keeps invalid UTF-8 bytes in a text/plain request", async () => {
    const invalid = new Uint8Array([0x66, 0x6f, 0xff, 0xfe, 0x80, 0x6f])
    const request = new Request("https://app.local/api/files/invalid.txt", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: invalid
    })

    const encoded = await encodeRequest(8, request)
    expect(encoded.body instanceof Uint8Array).toBe(true)
    if (encoded.body instanceof Uint8Array) {
      expect(encoded.body).toEqual(invalid)
    }

    const decoded = decodeRequest(encoded)
    expect(new Uint8Array(await decoded.arrayBuffer())).toEqual(invalid)
  })

  it("sends a non-text body as bytes", async () => {
    const request = new Request("https://app.local/api/files", {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array([1, 2, 3])
    })

    const encoded = await encodeRequest(1, request)
    expect(encoded.body instanceof Uint8Array).toBe(true)

    const decoded = decodeRequest(encoded)
    expect(new Uint8Array(await decoded.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })

  it("omits the body for GET and HEAD", async () => {
    const encoded = await encodeRequest(2, new Request("https://app.local/api/collections/posts"))
    expect(encoded.body).toBeUndefined()
    expect(encoded.method).toBe("GET")
  })

  it("rejects a body over the bridge limit", async () => {
    const request = new Request("https://app.local/api/collections/posts", {
      method: "POST",
      body: new Uint8Array(MAX_BRIDGE_BODY_BYTES + 1)
    })

    await expect(encodeRequest(3, request)).rejects.toMatchObject({ _tag: "BridgeBodyTooLargeError" })
  })

  it("rejects a response body over the bridge limit", async () => {
    const response = new Response(new Uint8Array(MAX_BRIDGE_BODY_BYTES + 1), {
      status: 200,
      headers: { "content-type": "application/octet-stream" }
    })

    await expect(encodeResponse(6, response)).rejects.toMatchObject({
      _tag: "BridgeBodyTooLargeError"
    })
  })

  it("round-trips a JSON response as bytes and preserves invalid UTF-8", async () => {
    const json = await encodeResponse(4, Response.json({ ok: true }, { status: 201 }))
    expect(json.type).toBe("response")
    expect(json.status).toBe(201)
    expect(json.body instanceof Uint8Array).toBe(true)

    const decoded = decodeResponse(json)
    expect(decoded.status).toBe(201)
    expect(await decoded.text()).toBe('{"ok":true}')

    const invalid = new Uint8Array([0x74, 0x65, 0xff, 0xfe, 0x78, 0x74])
    const text = await encodeResponse(
      10,
      new Response(invalid, { status: 200, headers: { "content-type": "text/plain" } })
    )
    expect(text.body instanceof Uint8Array).toBe(true)
    if (text.body instanceof Uint8Array) {
      expect(text.body).toEqual(invalid)
    }
    expect(new Uint8Array(await decodeResponse(text).arrayBuffer())).toEqual(invalid)
  })

  it("round-trips a no-content response", async () => {
    const empty = await encodeResponse(5, new Response(null, { status: 204 }))
    expect(empty.body).toBeUndefined()
    expect(decodeResponse(empty).status).toBe(204)
  })
})
