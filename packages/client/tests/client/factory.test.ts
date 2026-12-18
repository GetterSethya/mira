import type { AnyCollectionDef } from "@gettersethya/mira-collection"
import { Field } from "@gettersethya/mira-collection"
import { Effect } from "effect"
import { afterAll, beforeEach, describe, it } from "@effect/vitest"
import { expect } from "vitest"

import { createMiraClient } from "@/client/factory.js"

const Tasks: AnyCollectionDef = {
  name: "tasks",
  fields: { title: Field.text() },
  schema: {
    "x-collection-kind": "base",
    type: "object",
    properties: { title: { type: "string" } }
  }
}

// Effect resolves the `Fetch` reference default once (memoized), so install a
// single stub for the whole file and reset the capture buffer per test.
const originalFetch = globalThis.fetch
const captured: Array<RequestInit | undefined> = []

const fetchStub: typeof globalThis.fetch = (_input, init) => {
  captured.push(init)
  return Promise.resolve(Response.json({ items: [], nextCursor: null }, { status: 200 }))
}

globalThis.fetch = fetchStub

afterAll(() => {
  globalThis.fetch = originalFetch
})

beforeEach(() => {
  captured.length = 0
})

describe("createMiraClient credentials", () => {
  it.effect("browser mode sends credentials: 'include' on every request", () =>
    Effect.gen(function* () {
      const client = createMiraClient("http://localhost:8989", { type: "browser" }).withCollections({
        tasks: Tasks
      })

      yield* Effect.promise(() => client.tasks.getList().raw())

      expect(captured.length).toBe(1)
      expect(captured[0]?.credentials).toBe("include")
    })
  )

  it.effect("server mode does not force credentials (uses default)", () =>
    Effect.gen(function* () {
      const client = createMiraClient("http://localhost:8989", { type: "server" }).withCollections({
        tasks: Tasks
      })

      yield* Effect.promise(() => client.tasks.getList().raw())

      expect(captured.length).toBe(1)
      expect(captured[0]?.credentials).toBeUndefined()
    })
  )
})
