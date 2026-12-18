import { Effect } from "effect"
import { expect, vi } from "vitest"

import type { WorkerScope } from "@/browser/worker.js"

/** Fake worker scope that records posted messages. */
export const makeScope = () => {
  const messages: Array<unknown> = []
  const scope: WorkerScope = {
    onmessage: null,
    postMessage: (message) => {
      messages.push(message)
    }
  }
  return { messages, scope }
}

/** Wait until the worker posts at least one message (no fixed tick). */
export const flushMessages = (messages: ReadonlyArray<unknown>) =>
  Effect.promise(() =>
    vi.waitFor(() => {
      expect(messages.length).toBeGreaterThan(0)
    })
  )
