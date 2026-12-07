import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import { startRequestWorker } from "@/browser/worker.js"
import { flushMessages, makeScope } from "@tests/browser/worker-scope.js"

describe("request worker control dispatch", () => {
  it("rejects an init without an appId", async () => {
    const { messages, scope } = makeScope()
    startRequestWorker(scope, {
      build: () => {
        throw new Error("should not build")
      }
    })
    scope.onmessage?.(new MessageEvent("message", { data: { type: "init" } }))
    await flushMessages(messages)
    expect(messages).toContainEqual({
      type: "error",
      error: { tag: "BrowserBootError", message: "Missing appId" }
    })
  })

  it("replies to telemetry before boot with a typed boot error", async () => {
    const { messages, scope } = makeScope()
    startRequestWorker(scope, {
      build: () => {
        throw new Error("should not build")
      }
    })
    scope.onmessage?.(
      new MessageEvent("message", {
        data: { type: "telemetry", id: 7, target: "logs", query: {} }
      })
    )
    await flushMessages(messages)
    expect(messages).toContainEqual({
      type: "error",
      id: 7,
      error: { tag: "BrowserBootError", message: "The telemetry worker is not ready." }
    })
  })

  it("reports a malformed init with a present appId", async () => {
    const { messages, scope } = makeScope()
    startRequestWorker(scope, {
      build: () => {
        throw new Error("should not build")
      }
    })
    scope.onmessage?.(
      new MessageEvent("message", { data: { type: "init", appId: "a", locked: "yes" } })
    )
    await flushMessages(messages)
    expect(messages).toContainEqual({
      type: "error",
      error: { tag: "BrowserBootError", message: "Malformed init message" }
    })
  })

  it("ignores a cancel with a non-numeric id", async () => {
    const { messages, scope } = makeScope()
    startRequestWorker(scope, {
      build: () => {
        throw new Error("should not build")
      }
    })
    scope.onmessage?.(new MessageEvent("message", { data: { type: "cancel", id: "x" } }))
    // Negative assertion: give any erroneous reply a tick to arrive, then
    // assert nothing was posted.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10)
    })
    expect(messages).toEqual([])
  })
})
