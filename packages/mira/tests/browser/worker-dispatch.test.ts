import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { expect } from "vitest"

import { startRequestWorker } from "@/browser/worker.js"
import { flushMessages, makeScope } from "@tests/browser/worker-scope.js"

describe("request worker control dispatch", () => {
  it.live("rejects an init without an appId", () =>
    Effect.gen(function* () {
      const { messages, scope } = makeScope()
      startRequestWorker(scope, {
        build: () => {
          throw new Error("should not build")
        }
      })
      scope.onmessage?.(new MessageEvent("message", { data: { type: "init" } }))
      yield* flushMessages(messages)
      expect(messages).toContainEqual({
        type: "error",
        error: { tag: "BrowserBootError", message: "Missing appId" }
      })
    })
  )

  it.live("replies to telemetry before boot with a typed boot error", () =>
    Effect.gen(function* () {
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
      yield* flushMessages(messages)
      expect(messages).toContainEqual({
        type: "error",
        id: 7,
        error: { tag: "BrowserBootError", message: "The telemetry worker is not ready." }
      })
    })
  )

  it.live("reports a malformed init with a present appId", () =>
    Effect.gen(function* () {
      const { messages, scope } = makeScope()
      startRequestWorker(scope, {
        build: () => {
          throw new Error("should not build")
        }
      })
      scope.onmessage?.(
        new MessageEvent("message", { data: { type: "init", appId: "a", locked: "yes" } })
      )
      yield* flushMessages(messages)
      expect(messages).toContainEqual({
        type: "error",
        error: { tag: "BrowserBootError", message: "Malformed init message" }
      })
    })
  )

  it.live("ignores a cancel with a non-numeric id", () =>
    Effect.gen(function* () {
      const { messages, scope } = makeScope()
      startRequestWorker(scope, {
        build: () => {
          throw new Error("should not build")
        }
      })
      scope.onmessage?.(new MessageEvent("message", { data: { type: "cancel", id: "x" } }))
      // Negative assertion: give any erroneous reply a tick to arrive, then
      // assert nothing was posted.
      yield* Effect.sleep("10 millis")
      expect(messages).toEqual([])
    })
  )
})
