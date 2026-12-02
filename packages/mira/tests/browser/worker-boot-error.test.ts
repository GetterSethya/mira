import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import type { WorkerScope } from "@/browser/worker.js"
import { startRequestWorker } from "@/browser/worker.js"

const makeScope = () => {
  const messages: Array<unknown> = []
  const scope: WorkerScope = {
    onmessage: null,
    postMessage: (message) => {
      messages.push(message)
    }
  }
  return { messages, scope }
}

describe("startRequestWorker boot errors", () => {
  it("posts the deepest cause message", async () => {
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
      createApp: () => {
        throw error
      }
    })
    scope.onmessage?.(new MessageEvent("message", { data: { type: "init", appId: "test" } }))
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })

    expect(messages).toContainEqual({
      type: "error",
      error: { tag: "SqlError", message: "UNIQUE constraint failed: rebuild_items.title" }
    })
  })
})
