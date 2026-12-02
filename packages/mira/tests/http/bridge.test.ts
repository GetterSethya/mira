import { describe, expect, it } from "vitest"

import {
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

  it("round-trips a JSON request", async () => {
    const request = new Request("https://app.local/api/collections/posts?limit=2", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"title":"hello"}'
    })

    const encoded = await encodeRequest(7, request)
    expect(encoded.id).toBe(7)
    expect(encoded.method).toBe("POST")
    expect(encoded.headers).toContainEqual(["content-type", "application/json"])
    expect(encoded.body).toBe('{"title":"hello"}')

    const decoded = decodeRequest(encoded)
    expect(decoded.method).toBe("POST")
    expect(decoded.url).toBe("https://app.local/api/collections/posts?limit=2")
    expect(await decoded.text()).toBe('{"title":"hello"}')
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

  it("round-trips a JSON response and a no-content response", async () => {
    const json = await encodeResponse(4, Response.json({ ok: true }, { status: 201 }))
    expect(json.type).toBe("response")
    expect(json.status).toBe(201)
    expect(json.body).toBe('{"ok":true}')

    const decoded = decodeResponse(json)
    expect(decoded.status).toBe(201)
    expect(await decoded.text()).toBe('{"ok":true}')

    const empty = await encodeResponse(5, new Response(null, { status: 204 }))
    expect(empty.body).toBeUndefined()
    expect(decodeResponse(empty).status).toBe(204)
  })
})
