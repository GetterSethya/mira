import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { expect } from "vitest"

import { startRequestWorker } from "@/browser/worker.js"
import { flushMessages, makeScope } from "@tests/browser/worker-scope.js"

describe("startRequestWorker boot errors", () => {
  it.live("posts the deepest cause message", () =>
    Effect.gen(function* () {
      const { messages, scope } = makeScope()
      const error = {
        _tag: "SqlError",
        message: "Failed to execute statement",
        cause: {
          _tag: "ConstraintError",
          message: "Failed to execute statement",
          cause: { message: "UNIQUE constraint failed: rebuild_items.title", code: 19 }
        }
      }

      startRequestWorker(scope, {
        build: () => {
          throw error
        }
      })
      scope.onmessage?.(new MessageEvent("message", { data: { type: "init", appId: "test" } }))
      yield* flushMessages(messages)

      expect(messages).toContainEqual({
        type: "error",
        error: { tag: "SqlError", message: "UNIQUE constraint failed: rebuild_items.title" }
      })
    })
  )
})
