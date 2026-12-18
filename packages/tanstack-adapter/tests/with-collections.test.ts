import { AuthCollection, BaseCollection, createMiraClient, Field } from "@gettersethya/mira-client"
import { Effect } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import type { HttpClientRequest } from "effect/http"
import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import type { QueryKey } from "@gettersethya/mira-tanstack-adapter"
import { ActionKeys, collectionAdapter } from "@gettersethya/mira-tanstack-adapter"

const Todo = BaseCollection.define("todos", {
  title: Field.text(),
  done: Field.boolean({ default: false })
})
const User = AuthCollection.define("users", {
  name: Field.text()
})

const transport = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, respond(request)))
)

function respond(request: HttpClientRequest.HttpClientRequest): Response {
  const url = request.url
  if (url.includes("auth-with-password")) {
    return Response.json({ token: "tok", record: { id: "1", name: "User" } })
  }
  if (url.includes("/bulk")) {
    return Response.json(
      request.method === "DELETE"
        ? { ids: ["1"] }
        : { records: [{ id: "1", title: "t", done: false }] }
    )
  }
  if (request.method === "GET" && url.includes("/auth/me")) {
    return Response.json({ collection: "users", record: { id: "1", name: "Me" } })
  }
  if (request.method === "GET") {
    return Response.json({ items: [{ id: "1", title: "t", done: false }], nextCursor: null })
  }
  return Response.json({ id: "1", title: "t", done: false, name: "x" })
}

// Type-level: the adapter must be accepted by `withCollections(map, { adapter })`
// and the returned accessors must expose query/mutation metadata.
const Mira = createMiraClient("http://localhost:8989", { type: "browser", transport }).withCollections(
  { Todo, User },
  { adapter: collectionAdapter }
)

describe("withCollections({ adapter })", () => {
  it.effect("adapts every accessor - query key uses def.name and carries queryOptions", () =>
    Effect.gen(function* () {
      const handler = Mira.Todo.getList({ limit: 5 })
      expect(handler.queryKey).toEqual(["todos", ActionKeys.GetList, { limit: 5 }])
      expect(handler.queryOptions.queryKey).toEqual(handler.queryKey)
      const data = yield* Effect.promise(() => handler.queryOptions.queryFn())
      expect(data.items).toHaveLength(1)
      expect(data.items[0]?.id).toBe("1")
    })
  )

  it.effect("enriches mutations with mutationOptions", () =>
    Effect.gen(function* () {
      const created = yield* Effect.promise(() =>
        Mira.Todo.create().mutationOptions.mutationFn({ title: "x", done: false })
      )
      expect(created.id).toBe("1")
    })
  )

  it.effect("enriches bulk mutations with mutationOptions", () =>
    Effect.gen(function* () {
      const created = yield* Effect.promise(() =>
        Mira.Todo.createMany().mutationOptions.mutationFn([{ title: "x", done: false }])
      )
      expect(created).toHaveLength(1)
      expect(created[0]?.id).toBe("1")
      const updated = yield* Effect.promise(() =>
        Mira.Todo.updateMany().mutationOptions.mutationFn([{ id: "1", data: { title: "y" } }])
      )
      expect(updated).toHaveLength(1)
      expect(updated[0]?.id).toBe("1")
      const deleted = yield* Effect.promise(() => Mira.Todo.deleteMany().mutationOptions.mutationFn(["a", "b"]))
      expect(deleted).toEqual(["1"])
    })
  )

  it.effect("preserves auth accessors on auth collections", () =>
    Effect.gen(function* () {
      const loggedIn = yield* Effect.promise(() =>
        Mira.User.authWithPassword().mutationOptions.mutationFn({
          email: "e@example.com",
          password: "secret"
        })
      )
      expect(loggedIn).toMatchObject({ token: "tok" })
      const registered = yield* Effect.promise(() =>
        Mira.User.register().mutationOptions.mutationFn({
          name: "x",
          email: "e@example.com",
          password: "secret",
          passwordConfirm: "secret"
        })
      )
      expect(registered.id).toBe("1")
    })
  )

  it.effect("enriches the auth me() query with queryKey/queryOptions", () =>
    Effect.gen(function* () {
      const handler = Mira.User.me()
      expect(handler.queryKey).toEqual(["users", ActionKeys.Me])
      expect(handler.queryOptions.queryKey).toEqual(handler.queryKey)
      const me = yield* Effect.promise(() => handler.queryOptions.queryFn())
      expect(me.id).toBe("1")
    })
  )

  it("getOne query key uses def.name and the record id", () => {
    expect(Mira.Todo.getOne("abc").queryKey).toEqual(["todos", ActionKeys.GetOne, "abc", {}])
  })

  it("invalidateAll targets the collection name prefix", () => {
    const calls: Array<{ queryKey: QueryKey }> = []
    Mira.Todo.invalidateAll({
      invalidateQueries: (opts) => {
        calls.push(opts)
      }
    })
    expect(calls[0]).toEqual({ queryKey: ["todos"] })
  })

  it.effect("the adapted handler retains the original raw() method", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => Mira.Todo.getList().raw())
      expect(data.items).toHaveLength(1)
    })
  )
})
