import type { ExecuteFn } from "@gettersethya/mira-client"
import {
  BaseCollection,
  Field,
  makeClientHandler,
  makeCollectionClient,
  makeMutationHandler
} from "@gettersethya/mira-client"
import { Effect, MutableRef } from "effect"
import type { HttpClientRequest } from "effect/http"
import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import type { QueryKey } from "@gettersethya/mira-tanstack-adapter"
import {
  ActionKeys,
  collectionAdapter,
  createCollectionAdapter,
  enrichMutation,
  enrichQuery
} from "@gettersethya/mira-tanstack-adapter"

const Posts = BaseCollection.define("posts", { title: Field.text() })

/*
 * ExecuteFn is generic over the response body while this handler returns a
 * different literal fixture per request. The overload presents each fixture
 * with the static type `never`, which is assignable to every `T`, so no
 * assertion is needed at the boundary.
 */
function mockResponse(value: unknown): never
function mockResponse(value: unknown): unknown {
  return value
}

function makeTestClient() {
  const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      if (req.url.endsWith("/bulk")) {
        if (req.method === "DELETE") return mockResponse({ ids: ["a", "b"] })
        return mockResponse({ records: [{ id: "1", created: "", updated: "", title: "bulk" }] })
      }
      if (req.method === "DELETE") return mockResponse(undefined)
      if (req.url.includes("auth-with-password")) {
        return mockResponse({ token: "tok", record: { id: "1", created: "", updated: "", title: "" } })
      }
      if (req.method === "GET") return mockResponse({ items: [], nextCursor: null })
      return mockResponse({ id: "1", created: "", updated: "", title: "test" })
    })

  return makeCollectionClient({
    collectionName: "posts",
    schema: Posts.schema,
    fields: Posts.fields,
    execute,
    baseUrl: "http://localhost",
    authTokenRef: null,
    loggedInRef: null,
    fileTokenCacheRef: MutableRef.make(new Map()),
    isAuth: false
  })
}

const makeMockQC = () => {
  const calls: Array<{ queryKey: QueryKey }> = []
  return {
    calls,
    qc: {
      invalidateQueries: (opts: { queryKey: QueryKey }) => {
        calls.push(opts)
      }
    }
  }
}

describe("ActionKeys", () => {
  it("has the correct constant values", () => {
    expect(ActionKeys.GetList).toBe("getList")
    expect(ActionKeys.GetOne).toBe("getOne")
    expect(ActionKeys.GetFirstOrNone).toBe("getFirstOrNone")
    expect(ActionKeys.GetFullList).toBe("getFullList")
  })
})

describe("enrichQuery", () => {
  it.effect("attaches queryKey and structural queryOptions to handler", () =>
    Effect.gen(function* () {
      const handler = makeClientHandler(Effect.succeed(42))
      const enriched = enrichQuery(handler, ["col", "getList", {}])
      expect(enriched.queryKey).toEqual(["col", "getList", {}])
      expect(enriched.queryOptions.queryKey).toEqual(["col", "getList", {}])
      expect(yield* Effect.promise(() => enriched.queryOptions.queryFn())).toBe(42)
    })
  )
})

describe("enrichMutation", () => {
  it.effect("attaches structural mutationOptions to handler", () =>
    Effect.gen(function* () {
      const handler = makeMutationHandler((x: string) => Effect.succeed(x.toUpperCase()))
      const enriched = enrichMutation(handler)
      expect(yield* Effect.promise(() => enriched.mutationOptions.mutationFn("hello"))).toBe("HELLO")
    })
  )
})

describe("createCollectionAdapter / collectionAdapter", () => {
  const client = makeTestClient()
  const adapted = createCollectionAdapter()(client, "posts", "base")

  it("getList - query key shape [name, GetList, options]", () => {
    const handler = adapted.getList({ limit: 5 })
    expect(handler.queryKey).toEqual(["posts", ActionKeys.GetList, { limit: 5 }])
  })

  it("getList normalizes number and string cursors to one query key", () => {
    const numberKey = adapted.getList({ cursor: 1 }).queryKey
    const stringKey = adapted.getList({ cursor: "1" }).queryKey
    expect(numberKey).toEqual(stringKey)
  })

  it("getList with no options - options defaults to {}", () => {
    const handler = adapted.getList()
    expect(handler.queryKey).toEqual(["posts", ActionKeys.GetList, {}])
  })

  it("getList - queryOptions.queryKey matches queryKey", () => {
    const handler = adapted.getList()
    expect(handler.queryOptions.queryKey).toEqual(handler.queryKey)
  })

  it.effect("getList - queryOptions.queryFn resolves the raw value", () =>
    Effect.gen(function* () {
      const handler = adapted.getList()
      const result = yield* Effect.promise(() => handler.queryOptions.queryFn())
      expect(result).toEqual({ items: [], nextCursor: null })
    })
  )

  it("getOne - query key shape [name, GetOne, id, options]", () => {
    const handler = adapted.getOne("abc123")
    expect(handler.queryKey[0]).toBe("posts")
    expect(handler.queryKey[1]).toBe(ActionKeys.GetOne)
    expect(handler.queryKey[2]).toBe("abc123")
  })

  it("getFirstOrNone - query key shape includes options", () => {
    const handler = adapted.getFirstOrNone((f) => f.field("title").eq("hi"), { sort: "title" })
    expect(handler.queryKey[1]).toBe(ActionKeys.GetFirstOrNone)
    expect(handler.queryKey[2]).toEqual({ sort: "title" })
  })

  it("getFullList - query key shape", () => {
    const handler = adapted.getFullList()
    expect(handler.queryKey).toEqual(["posts", ActionKeys.GetFullList, {}])
  })

  it.effect("create - mutationOptions.mutationFn delegates to handler.raw", () =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() => adapted.create().mutationOptions.mutationFn({ title: "hi" }))
      expect(result).toEqual(expect.objectContaining({ id: "1" }))
    })
  )

  it.effect("createMany - mutationOptions.mutationFn delegates to handler.raw", () =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() =>
        adapted.createMany().mutationOptions.mutationFn([{ title: "hi" }])
      )
      expect(result).toEqual(expect.arrayContaining([expect.objectContaining({ id: "1" })]))
    })
  )

  it.effect("update - mutationOptions.mutationFn delegates to handler.raw", () =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() =>
        adapted.update().mutationOptions.mutationFn({ id: "x", data: { title: "new" } })
      )
      expect(result).toEqual(expect.objectContaining({ id: "1" }))
    })
  )

  it.effect("updateMany - mutationOptions.mutationFn delegates to handler.raw", () =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() =>
        adapted.updateMany().mutationOptions.mutationFn([{ id: "x", data: { title: "new" } }])
      )
      expect(result).toEqual(expect.arrayContaining([expect.objectContaining({ id: "1" })]))
    })
  )

  it.effect("delete - mutationOptions.mutationFn delegates to handler.raw", () =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() => adapted.delete().mutationOptions.mutationFn("abc"))
      expect(result).toBeUndefined()
    })
  )

  it.effect("deleteMany - mutationOptions.mutationFn delegates to handler.raw", () =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() => adapted.deleteMany().mutationOptions.mutationFn(["a", "b"]))
      expect(result).toEqual(["a", "b"])
    })
  )

  it("invalidateAll calls invalidateQueries with collection key", () => {
    const { calls, qc } = makeMockQC()
    adapted.invalidateAll(qc)
    expect(calls[0]).toEqual({ queryKey: ["posts"] })
  })

  it("invalidateOne calls invalidateQueries with [name, GetOne, id]", () => {
    const { calls, qc } = makeMockQC()
    adapted.invalidateOne(qc, "rec-1")
    expect(calls[0]).toEqual({ queryKey: ["posts", ActionKeys.GetOne, "rec-1"] })
  })

  it("non-overridden fields pass through from original client", () => {
    const original = makeTestClient()
    const wrapped = collectionAdapter(original, "posts", "base")
    expect(wrapped.fields).toBe(original.fields)
  })
})
