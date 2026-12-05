import type { AnyCollectionDef } from "@gettersethya/mira-collection"
import { Field } from "@gettersethya/mira-collection"
import { Effect, Option } from "effect"
import { Headers, HttpClient, HttpClientResponse } from "effect/http"
import type { HttpClientRequest } from "effect/http"
import { describe, expect, it } from "vitest"

import { MiraError } from "@/client/errors.js"
import { createMiraClient } from "@/client/factory.js"

const Tasks = {
  name: "tasks",
  fields: { title: Field.text() },
  schema: {
    "x-collection-kind": "base",
    type: "object",
    properties: { title: { type: "string" } }
  }
} satisfies AnyCollectionDef

const makeTransport = (respond: (request: HttpClientRequest.HttpClientRequest) => Response) => {
  const calls: Array<HttpClientRequest.HttpClientRequest> = []
  const transport = HttpClient.make((request) => {
    calls.push(request)
    return Effect.succeed(HttpClientResponse.fromWeb(request, respond(request)))
  })
  return { transport, calls }
}

const firstCall = (calls: ReadonlyArray<HttpClientRequest.HttpClientRequest>) => {
  const first = calls[0]
  if (first === undefined) throw new Error("expected one transport call")
  return first
}

describe("createMiraClient transport", () => {
  it("sends through the injected transport, not global fetch", async () => {
    const originalFetch = globalThis.fetch
    let fetched = false
    globalThis.fetch = async () => {
      fetched = true
      throw new Error("global fetch must not be used")
    }
    try {
      const { transport, calls } = makeTransport(() => Response.json({ id: "1", title: "Hello" }))
      const client = createMiraClient("https://app.local", { type: "server", transport }).withCollections({
        tasks: Tasks
      })

      const created = await client.tasks.create().raw({ title: "Hello" })

      expect(created).toEqual({ id: "1", title: "Hello" })
      expect(calls).toHaveLength(1)
      expect(firstCall(calls).method).toBe("POST")
      expect(firstCall(calls).url).toBe("https://app.local/api/collections/tasks")
      expect(fetched).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it("keeps 4xx mapping in MiraError", async () => {
    const { transport } = makeTransport(() => Response.json({ error: "denied" }, { status: 403 }))
    const client = createMiraClient("https://app.local", { type: "server", transport }).withCollections({
      tasks: Tasks
    })

    await expect(client.tasks.getList().raw()).rejects.toBeInstanceOf(MiraError)
    await expect(client.tasks.getList().raw()).rejects.toMatchObject({ status: 403 })
  })

  it("returns undefined for 204", async () => {
    const { transport } = makeTransport(() => new Response(null, { status: 204 }))
    const client = createMiraClient("https://app.local", { type: "server", transport }).withCollections({
      tasks: Tasks
    })

    await expect(client.tasks.delete().raw("1")).resolves.toBeUndefined()
  })

  it("injects the bearer token before the transport", async () => {
    const { transport, calls } = makeTransport(() => Response.json({ items: [], nextCursor: null }))
    const client = createMiraClient("https://app.local", { type: "server", transport }).withCollections({
      tasks: Tasks
    })
    client.auth.setToken("secret")

    await client.tasks.getList().raw()

    const authorization = Headers.get(firstCall(calls).headers, "authorization")
    expect(Option.isSome(authorization)).toBe(true)
    if (Option.isSome(authorization)) expect(authorization.value).toBe("Bearer secret")
  })
})
