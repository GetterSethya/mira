import type { AnyCollectionDef } from "@gettersethya/mira-collection"
import { Bytes, Field } from "@gettersethya/mira-collection"
import { Effect, MutableRef, Option, Schedule } from "effect"
import type { HttpClientRequest } from "effect/http"
import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import { makeCollectionClient } from "@/client/collection.js"
import { MiraError } from "@/client/errors.js"
import type { ExecuteFn } from "@/client/handler.js"

/*
 * Adapts a concrete mock value to the unconstrained success type `T` that
 * `ExecuteFn` promises. The overload keeps the runtime value intact while
 * presenting its static type as `never`, which is assignable to every `T`.
 */
function mockResponse(value: unknown): never
function mockResponse(value: unknown): unknown {
  return value
}

const TestCollection: AnyCollectionDef = {
  name: "tasks",
  fields: {
    title: Field.text(),
    completed: Field.boolean({ default: false })
  },
  schema: {
    "x-collection-kind": "base",
    type: "object",
    properties: {
      title: { type: "string" },
      completed: { type: "boolean", default: false }
    }
  }
}

const AuthCollectionDef: AnyCollectionDef = {
  name: "users",
  fields: {
    name: Field.text()
  },
  schema: {
    "x-collection-kind": "auth",
    type: "object",
    properties: {
      name: { type: "string" }
    }
  }
}

const FileCollection: AnyCollectionDef = {
  name: "uploads",
  fields: {
    label: Field.text(),
    attachment: Field.file({ maxSize: Bytes.fromMB(5) })
  },
  schema: {
    "x-collection-kind": "base",
    type: "object",
    properties: {
      label: { type: "string" },
      attachment: { type: "string", "x-kind": "file" }
    }
  }
}

function makeTestExecute(captured: Array<{ method: string; url: string }>): ExecuteFn {
  return (req: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      captured.push({
        method: req.method,
        url: req.url
      })
      if (req.method === "DELETE") {
        return mockResponse(undefined)
      }
      if (req.url.includes("auth-with-password")) {
        return mockResponse({ token: "test-token", record: { id: "1", created: "", updated: "", name: "Test" } })
      }
      if (req.method === "GET" && !req.url.includes("/1")) {
        return mockResponse({ items: [], nextCursor: null })
      }
      return mockResponse({ id: "1", created: "", updated: "" })
    })
}

function makeBodyCapturingExecute(
  captured: Array<{ method: string; url: string; bodyIsFormData: boolean }>
): ExecuteFn {
  return (req: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      captured.push({
        method: req.method,
        url: req.url,
        bodyIsFormData: req.body._tag === "FormData"
      })
      return mockResponse({ id: "1", created: "", updated: "", label: "x", attachment: "x.png" })
    })
}

type CollectionClientConfig = Parameters<typeof makeCollectionClient>[0]

function makeTasksClient(
  execute: ExecuteFn,
  defaultRetryOptions?: CollectionClientConfig["defaultRetryOptions"]
) {
  return makeCollectionClient({
    collectionName: "tasks",
    schema: TestCollection.schema,
    fields: TestCollection.fields,
    execute,
    baseUrl: "http://localhost",
    authTokenRef: null,
    loggedInRef: null,
    fileTokenCacheRef: MutableRef.make(new Map()),
    isAuth: false,
    ...(defaultRetryOptions === undefined ? {} : { defaultRetryOptions })
  })
}

function makeAuthClient(
  execute: ExecuteFn,
  authTokenRef: CollectionClientConfig["authTokenRef"] = null,
  defaultRetryOptions?: CollectionClientConfig["defaultRetryOptions"]
) {
  return makeCollectionClient({
    collectionName: "users",
    schema: AuthCollectionDef.schema,
    fields: AuthCollectionDef.fields,
    execute,
    baseUrl: "http://localhost",
    authTokenRef,
    loggedInRef: null,
    fileTokenCacheRef: MutableRef.make(new Map()),
    isAuth: true,
    ...(defaultRetryOptions === undefined ? {} : { defaultRetryOptions })
  })
}

function makeFileClient(execute: ExecuteFn) {
  return makeCollectionClient({
    collectionName: "uploads",
    schema: FileCollection.schema,
    fields: FileCollection.fields,
    execute,
    baseUrl: "http://localhost",
    authTokenRef: null,
    loggedInRef: null,
    fileTokenCacheRef: MutableRef.make(new Map()),
    isAuth: false
  })
}

const filterParam = (url: string) =>
  new URL(url, "http://localhost").searchParams.get("filter") ?? ""

describe("CollectionClient", () => {
  it.effect("getList with no options → GET /api/collections/tasks", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeTasksClient(execute)

      yield* Effect.promise(() => client.getList().raw())
      expect(captured[0].method).toBe("GET")
      expect(captured[0].url).toBe("/api/collections/tasks")
    })
  )

  it.effect("getList with filter, sort, cursor, limit, expand → correct query string", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeTasksClient(execute)

      yield* Effect.promise(() =>
        client
          .getList({
            filter: (f) => f.field("completed").eq(false),
            sort: "title",
            order: "asc",
            cursor: 10,
            limit: 20
          })
          .raw()
      )

      expect(filterParam(captured[0].url)).toContain("completed")
      expect(filterParam(captured[0].url)).toContain("false")
      expect(captured[0].url).toContain("sort=title")
      expect(captured[0].url).toContain("order=asc")
      expect(captured[0].url).toContain("after=10")
      expect(captured[0].url).toContain("limit=20")
    })
  )

  it.effect("cursor option serializes as ?after=", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeTasksClient(execute)

      yield* Effect.promise(() => client.getList({ cursor: 42 }).raw())
      expect(captured[0].url).toContain("after=42")
      expect(captured[0].url).not.toContain("cursor=")
    })
  )

  it.effect("string cursor serializes without rounding", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeTasksClient(execute)

      yield* Effect.promise(() => client.getList({ cursor: "9007199254740993" }).raw())
      expect(captured[0].url).toContain("after=9007199254740993")
    })
  )

  it.effect("getOne → correct path", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeTasksClient(execute)

      yield* Effect.promise(() => client.getOne("abc123").raw())
      expect(captured[0].method).toBe("GET")
      expect(captured[0].url).toBe("/api/collections/tasks/abc123")
    })
  )

  it.effect("create → POST with JSON body", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeTasksClient(execute)

      yield* Effect.promise(() => client.create().raw({ title: "New Task" }))
      expect(captured[0].method).toBe("POST")
      expect(captured[0].url).toBe("/api/collections/tasks")
    })
  )

  it.effect("createMany → POST /bulk and unwraps the records envelope", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) =>
        Effect.sync(() => {
          captured.push({ method: req.method, url: req.url })
          return mockResponse({
            records: [
              { id: "1", created: "", updated: "", title: "A" },
              { id: "2", created: "", updated: "", title: "B" }
            ]
          })
        })
      const client = makeTasksClient(execute)

      const records = yield* Effect.promise(() => client.createMany().raw([{ title: "A" }, { title: "B" }]))
      expect(captured[0].method).toBe("POST")
      expect(captured[0].url).toBe("/api/collections/tasks/bulk")
      expect(records.length).toBe(2)
      expect(records.map((r) => r.title)).toEqual(["A", "B"])
    })
  )

  it.effect("updateMany → PATCH /bulk and unwraps the records envelope", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) =>
        Effect.sync(() => {
          captured.push({ method: req.method, url: req.url })
          return mockResponse({
            records: [
              { id: "1", created: "", updated: "", title: "A2" },
              { id: "2", created: "", updated: "", title: "B2" }
            ]
          })
        })
      const client = makeTasksClient(execute)

      const records = yield* Effect.promise(() =>
        client.updateMany().raw([
          { id: "1", data: { title: "A2" } },
          { id: "2", data: { title: "B2" } }
        ])
      )
      expect(captured[0].method).toBe("PATCH")
      expect(captured[0].url).toBe("/api/collections/tasks/bulk")
      expect(records.map((r) => r.title)).toEqual(["A2", "B2"])
    })
  )

  it.effect("deleteMany → DELETE /bulk and unwraps the ids envelope", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) =>
        Effect.sync(() => {
          captured.push({ method: req.method, url: req.url })
          return mockResponse({ ids: ["a", "b"] })
        })
      const client = makeTasksClient(execute)

      const deleted = yield* Effect.promise(() => client.deleteMany().raw(["a", "b"]))
      expect(captured[0].method).toBe("DELETE")
      expect(captured[0].url).toBe("/api/collections/tasks/bulk")
      expect(deleted).toEqual(["a", "b"])
    })
  )

  it.effect("update → PATCH with JSON body", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeTasksClient(execute)

      yield* Effect.promise(() => client.update().raw({ id: "abc123", data: { title: "Updated" } }))
      expect(captured[0].method).toBe("PATCH")
      expect(captured[0].url).toBe("/api/collections/tasks/abc123")
    })
  )

  it.effect("delete → DELETE", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeTasksClient(execute)

      yield* Effect.promise(() => client.delete().raw("abc123"))
      expect(captured[0].method).toBe("DELETE")
      expect(captured[0].url).toBe("/api/collections/tasks/abc123")
    })
  )

  it.effect("authWithPassword → correct endpoint and body", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeAuthClient(execute)

      const result = yield* Effect.promise(() => {
        if (client.authWithPassword === undefined) {
          throw new Error("authWithPassword should be defined when isAuth=true")
        }
        return client.authWithPassword().raw({ email: "test@example.com", password: "secret" })
      })
      expect(captured[0].method).toBe("POST")
      expect(captured[0].url).toBe("/api/collections/users/auth-with-password")
      if (!("token" in result)) throw new Error("Expected a token result")
      expect(result.token).toBe("test-token")
    })
  )

  it.effect("register → POST to the collection create endpoint", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeAuthClient(execute)

      yield* Effect.promise(() => {
        if (client.register === undefined) {
          throw new Error("register should be defined when isAuth=true")
        }
        return client
          .register()
          .raw({ name: "New User", email: "a@b.com", password: "secret", passwordConfirm: "secret" })
      })
      expect(captured[0].method).toBe("POST")
      expect(captured[0].url).toBe("/api/collections/users")
    })
  )

  it.effect("requestEmailChange → POST to the request endpoint", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const client = makeAuthClient(execute)

      yield* Effect.promise(() => {
        if (client.requestEmailChange === undefined) {
          throw new Error("requestEmailChange should be defined when isAuth=true")
        }
        return client.requestEmailChange().raw({ newEmail: "new@example.com", oldPassword: "secret" })
      })
      expect(captured[0].method).toBe("POST")
      expect(captured[0].url).toBe("/api/collections/users/request-email-change")
    })
  )

  it.effect("confirmEmailChange → POST to the confirm endpoint and clears the session", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute = makeTestExecute(captured)
      const authTokenRef = MutableRef.make<string | null>("token")
      const client = makeAuthClient(execute, authTokenRef)

      yield* Effect.promise(() => {
        if (client.confirmEmailChange === undefined) {
          throw new Error("confirmEmailChange should be defined when isAuth=true")
        }
        return client.confirmEmailChange().raw({ token: "confirm-token" })
      })
      expect(captured[0].method).toBe("POST")
      expect(captured[0].url).toBe("/api/collections/users/confirm-email-change")
      expect(MutableRef.get(authTokenRef)).toBeNull()
    })
  )

  it("register is undefined on non-auth collections", () => {
    const captured: Array<{ method: string; url: string }> = []
    const execute = makeTestExecute(captured)
    const client = makeTasksClient(execute)

    expect("register" in client).toBe(false)
  })

  it.effect("me → GET /api/auth/me and unwraps the envelope to the record", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) =>
        Effect.sync(() => {
          captured.push({ method: req.method, url: req.url })
          return mockResponse({ collection: "users", record: { id: "1", created: "", updated: "", name: "Budi" } })
        })
      const client = makeAuthClient(execute)

      const record = yield* Effect.promise(() => {
        if (client.me === undefined) throw new Error("me should be defined when isAuth=true")
        return client.me().raw()
      })
      expect(captured[0].method).toBe("GET")
      expect(captured[0].url).toBe("/api/auth/me")
      expect(record).toEqual({ id: "1", created: "", updated: "", name: "Budi" })
    })
  )

  it.effect("me → rejects with 401 MiraError when the token belongs to another collection", () =>
    Effect.gen(function* () {
      const execute: ExecuteFn = (_req: HttpClientRequest.HttpClientRequest) =>
        Effect.succeed(mockResponse({ collection: "_superadmin", record: { id: "1", created: "", updated: "" } }))
      const client = makeAuthClient(execute)

      yield* Effect.promise(() => {
        if (client.me === undefined) throw new Error("me should be defined when isAuth=true")
        return expect(client.me().raw()).rejects.toMatchObject({ status: 401 })
      })
    })
  )

  it("me is undefined on non-auth collections", () => {
    const captured: Array<{ method: string; url: string }> = []
    const execute = makeTestExecute(captured)
    const client = makeTasksClient(execute)

    expect("me" in client).toBe(false)
  })

  it.effect("create with Blob value → uses FormData body", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string; bodyIsFormData: boolean }> = []
      const execute = makeBodyCapturingExecute(captured)
      const client = makeFileClient(execute)

      const blob = new Blob(["data"], { type: "text/plain" })
      yield* Effect.promise(() => client.create().raw({ label: "test", attachment: blob }))
      expect(captured[0].bodyIsFormData).toBe(true)
    })
  )

  it.effect("create with no Blob → uses JSON body", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string; bodyIsFormData: boolean }> = []
      const execute = makeBodyCapturingExecute(captured)
      const client = makeFileClient(execute)

      yield* Effect.promise(() => client.create().raw({ label: "test", attachment: "existing-file.png" }))
      expect(captured[0].bodyIsFormData).toBe(false)
    })
  )

  it.effect("update with Blob value → uses FormData body", () =>
    Effect.gen(function* () {
      const captured: Array<{ method: string; url: string; bodyIsFormData: boolean }> = []
      const execute = makeBodyCapturingExecute(captured)
      const client = makeFileClient(execute)

      const blob = new Blob(["new content"], { type: "text/plain" })
      yield* Effect.promise(() => client.update().raw({ id: "abc123", data: { attachment: blob } }))
      expect(captured[0].bodyIsFormData).toBe(true)
    })
  )
})

describe("getFirstOrNone", () => {
  function makeClient(execute: ExecuteFn) {
    return makeCollectionClient({
      collectionName: "tasks",
      schema: TestCollection.schema,
      fields: TestCollection.fields,
      execute,
      baseUrl: "http://localhost",
      authTokenRef: null,
      loggedInRef: null,
      fileTokenCacheRef: MutableRef.make(new Map()),
      isAuth: false
    })
  }

  it.effect("returns Option.Some when an item matches the filter", () =>
    Effect.gen(function* () {
      const record = { id: "1", seqId: 1, created: "", updated: "", title: "Hello", completed: false }
      const execute: ExecuteFn = () => Effect.succeed(mockResponse({ items: [record], nextCursor: null }))

      const result = yield* Effect.promise(() =>
        makeClient(execute)
          .getFirstOrNone((f) => f.field("completed").eq(false))
          .raw()
      )

      expect(Option.isSome(result)).toBe(true)
      if (Option.isSome(result)) expect(result.value).toEqual(record)
    })
  )

  it.effect("returns Option.None when no item matches", () =>
    Effect.gen(function* () {
      const execute: ExecuteFn = () => Effect.succeed(mockResponse({ items: [], nextCursor: null }))

      const result = yield* Effect.promise(() =>
        makeClient(execute)
          .getFirstOrNone((f) => f.field("completed").eq(true))
          .raw()
      )

      expect(Option.isNone(result)).toBe(true)
    })
  )

  it.effect("always sends limit=1 regardless of other options", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) => {
        captured.push({ url: req.url })
        return Effect.succeed(mockResponse({ items: [], nextCursor: null }))
      }

      yield* Effect.promise(() =>
        makeClient(execute)
          .getFirstOrNone((f) => f.field("completed").eq(false), { sort: "title" })
          .raw()
      )

      expect(captured[0].url).toContain("limit=1")
    })
  )

  it.effect("sends filter in query string", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) => {
        captured.push({ url: req.url })
        return Effect.succeed(mockResponse({ items: [], nextCursor: null }))
      }

      yield* Effect.promise(() =>
        makeClient(execute)
          .getFirstOrNone((f) => f.field("completed").eq(false))
          .raw()
      )

      expect(filterParam(captured[0].url)).toContain("completed")
      expect(filterParam(captured[0].url)).toContain("false")
    })
  )

  it.effect("passes sort and order options through", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) => {
        captured.push({ url: req.url })
        return Effect.succeed(mockResponse({ items: [], nextCursor: null }))
      }

      yield* Effect.promise(() =>
        makeClient(execute)
          .getFirstOrNone((f) => f.field("completed").eq(false), { sort: "title", order: "desc" })
          .raw()
      )

      expect(captured[0].url).toContain("sort=title")
      expect(captured[0].url).toContain("order=desc")
    })
  )
})

describe("getFullList", () => {
  function makeClient(execute: ExecuteFn) {
    return makeCollectionClient({
      collectionName: "tasks",
      schema: TestCollection.schema,
      fields: TestCollection.fields,
      execute,
      baseUrl: "http://localhost",
      authTokenRef: null,
      loggedInRef: null,
      fileTokenCacheRef: MutableRef.make(new Map()),
      isAuth: false
    })
  }

  it.effect("defaults to limit=1000", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) => {
        captured.push({ url: req.url })
        return Effect.succeed(mockResponse({ items: [], nextCursor: null }))
      }

      yield* Effect.promise(() => makeClient(execute).getFullList().raw())
      expect(captured[0].url).toContain("limit=1000")
    })
  )

  it.effect("custom limit overrides default", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) => {
        captured.push({ url: req.url })
        return Effect.succeed(mockResponse({ items: [], nextCursor: null }))
      }

      yield* Effect.promise(() => makeClient(execute).getFullList({ limit: 500 }).raw())
      expect(captured[0].url).toContain("limit=500")
      expect(captured[0].url).not.toContain("limit=1000")
    })
  )

  it.effect("returns a flat array unwrapped from the items envelope", () =>
    Effect.gen(function* () {
      const records = [
        { id: "1", seqId: 1, created: "", updated: "", title: "A", completed: false },
        { id: "2", seqId: 2, created: "", updated: "", title: "B", completed: true }
      ]
      const execute: ExecuteFn = () => Effect.succeed(mockResponse({ items: records, nextCursor: null }))

      const result = yield* Effect.promise(() => makeClient(execute).getFullList().raw())
      expect(result).toEqual(records)
    })
  )

  it.effect("never sends a cursor param", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) => {
        captured.push({ url: req.url })
        return Effect.succeed(mockResponse({ items: [], nextCursor: null }))
      }

      yield* Effect.promise(() => makeClient(execute).getFullList().raw())
      expect(captured[0].url).not.toContain("after=")
    })
  )

  it.effect("passes filter, sort, and order through", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) => {
        captured.push({ url: req.url })
        return Effect.succeed(mockResponse({ items: [], nextCursor: null }))
      }

      yield* Effect.promise(() =>
        makeClient(execute)
          .getFullList({ filter: (f) => f.field("completed").eq(true), sort: "title", order: "asc" })
          .raw()
      )

      expect(filterParam(captured[0].url)).toContain("completed")
      expect(filterParam(captured[0].url)).toContain("true")
      expect(captured[0].url).toContain("sort=title")
      expect(captured[0].url).toContain("order=asc")
    })
  )
})

describe("retryOptions", () => {
  function makeRetryExecute(failCount: number): { execute: ExecuteFn; callsMade: () => number } {
    let count = 0
    const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) =>
      Effect.gen(function* () {
        count++
        if (count <= failCount) {
          return yield* new MiraError({ status: 503, body: "unavailable" })
        }
        if (req.method === "DELETE") return mockResponse(undefined)
        if (req.url.includes("auth-with-password")) return mockResponse({ token: "tok", record: { id: "u1" } })
        if (req.method === "GET" && !req.url.includes("/1")) return mockResponse({ items: [], nextCursor: null })
        return mockResponse({ id: "1", created: "", updated: "" })
      })
    return { execute, callsMade: () => count }
  }

  function makeClient(
    execute: ExecuteFn,
    defaultRetryOptions?: { schedule: Schedule.Schedule<unknown, MiraError, never> }
  ) {
    return makeCollectionClient({
      collectionName: "tasks",
      schema: TestCollection.schema,
      fields: TestCollection.fields,
      execute,
      baseUrl: "http://localhost",
      authTokenRef: null,
      loggedInRef: null,
      fileTokenCacheRef: MutableRef.make(new Map()),
      isAuth: false,
      ...(defaultRetryOptions !== undefined ? { defaultRetryOptions } : {})
    })
  }

  const retrySchedule = Schedule.recurs(2)

  it.effect("getList retries on failure and succeeds", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(2)
      yield* Effect.promise(() =>
        makeClient(execute)
          .getList({ retryOptions: { schedule: retrySchedule } })
          .raw()
      )
      expect(callsMade()).toBe(3)
    })
  )

  it.effect("does not retry HTTP 500", () =>
    Effect.gen(function* () {
      let calls = 0
      const execute: ExecuteFn = () =>
        Effect.gen(function* () {
          calls++
          return yield* new MiraError({ status: 500, body: { error: "internal" } })
        })

      yield* Effect.promise(() =>
        expect(
          makeClient(execute)
            .getOne("1", { retryOptions: { schedule: retrySchedule } })
            .raw()
        ).rejects.toBeInstanceOf(MiraError)
      )
      expect(calls).toBe(1)
    })
  )

  it.effect("getOne retries on failure and succeeds", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(2)
      yield* Effect.promise(() =>
        makeClient(execute)
          .getOne("1", { retryOptions: { schedule: retrySchedule } })
          .raw()
      )
      expect(callsMade()).toBe(3)
    })
  )

  it.effect("create retries on failure via defaultRetryOptions", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(2)
      yield* Effect.promise(() => makeClient(execute, { schedule: retrySchedule }).create().raw({ title: "t" }))
      expect(callsMade()).toBe(3)
    })
  )

  it.effect("update retries on failure via defaultRetryOptions", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(2)
      yield* Effect.promise(() =>
        makeClient(execute, { schedule: retrySchedule })
          .update()
          .raw({ id: "1", data: { title: "t" } })
      )
      expect(callsMade()).toBe(3)
    })
  )

  it.effect("delete retries on failure via defaultRetryOptions", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(2)
      yield* Effect.promise(() => makeClient(execute, { schedule: retrySchedule }).delete().raw("1"))
      expect(callsMade()).toBe(3)
    })
  )

  it.effect("authWithPassword retries on failure via defaultRetryOptions", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(2)
      const client = makeAuthClient(execute, null, { schedule: retrySchedule })
      yield* Effect.promise(() => {
        if (client.authWithPassword === undefined) {
          throw new Error("authWithPassword should be defined when isAuth=true")
        }
        return client.authWithPassword().raw({ email: "u@test.com", password: "pass" })
      })
      expect(callsMade()).toBe(3)
    })
  )

  it.effect("propagates error once the retry schedule is exhausted", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(Infinity)
      yield* Effect.promise(() =>
        expect(
          makeClient(execute)
            .getOne("1", { retryOptions: { schedule: retrySchedule } })
            .raw()
        ).rejects.toBeInstanceOf(MiraError)
      )
      expect(callsMade()).toBe(3)
    })
  )

  it.effect("without retryOptions failure propagates on the first attempt with no retry", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(Infinity)
      yield* Effect.promise(() => expect(makeClient(execute).getOne("1").raw()).rejects.toBeInstanceOf(MiraError))
      expect(callsMade()).toBe(1)
    })
  )

  it.effect("defaultRetryOptions applies when no method-level retryOptions is given", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(2)
      const client = makeTasksClient(execute, { schedule: retrySchedule })
      yield* Effect.promise(() => client.getOne("1").raw())
      expect(callsMade()).toBe(3)
    })
  )

  it.effect("method-level retryOptions.schedule overrides defaultRetryOptions for queries", () =>
    Effect.gen(function* () {
      const { callsMade, execute } = makeRetryExecute(1)
      const client = makeTasksClient(execute, { schedule: Schedule.recurs(5) })
      yield* Effect.promise(() => client.getOne("1", { retryOptions: { schedule: Schedule.recurs(1) } }).raw())
      expect(callsMade()).toBe(2)
    })
  )
})

describe("literalText field - filter builder", () => {
  const LiteralCollection: AnyCollectionDef = {
    name: "roles",
    fields: {
      role: Field.literalText({ literal: ["admin", "agent", "readonly"] })
    },
    schema: {
      "x-collection-kind": "base",
      type: "object",
      properties: {
        role: { type: "string", "x-kind": "literalText", "x-literal": ["admin", "agent", "readonly"] }
      }
    }
  }

  function makeClient(execute: ExecuteFn) {
    return makeCollectionClient({
      collectionName: "roles",
      schema: LiteralCollection.schema,
      fields: LiteralCollection.fields,
      execute,
      baseUrl: "http://localhost",
      authTokenRef: null,
      loggedInRef: null,
      fileTokenCacheRef: MutableRef.make(new Map()),
      isAuth: false
    })
  }

  it.effect("filter builder eq on literalText compiles correctly", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) => {
        captured.push({ url: req.url })
        return Effect.succeed(mockResponse({ items: [], nextCursor: null }))
      }

      yield* Effect.promise(() =>
        makeClient(execute)
          .getList({
            filter: (f) => f.field("role").eq("admin")
          })
          .raw()
      )

      expect(filterParam(captured[0].url)).toContain("role")
      expect(filterParam(captured[0].url)).toContain("admin")
    })
  )

  it.effect("filter builder in on literalText compiles correctly", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string }> = []
      const execute: ExecuteFn = (req: HttpClientRequest.HttpClientRequest) => {
        captured.push({ url: req.url })
        return Effect.succeed(mockResponse({ items: [], nextCursor: null }))
      }

      yield* Effect.promise(() =>
        makeClient(execute)
          .getList({
            filter: (f) => f.field("role").in(["admin", "agent"])
          })
          .raw()
      )

      expect(filterParam(captured[0].url)).toContain("role")
      expect(filterParam(captured[0].url)).toContain("admin")
      expect(filterParam(captured[0].url)).toContain("agent")
    })
  )
})
