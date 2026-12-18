import { Effect, MutableRef, Schema } from "effect"
import type { HttpClientRequest } from "effect/http"
import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import { makeBrowserAuth, makeServerAuth } from "@/client/auth.js"
import { MiraError } from "@/client/errors.js"
import type { ExecuteFn } from "@/client/handler.js"
import { makeClientHandler } from "@/client/handler.js"

import { respondWith } from "./respond.js"

const encodeJwtPayload = Schema.encodeSync(Schema.fromJsonString(Schema.Struct({ exp: Schema.Finite })))

describe("BrowserAuth", () => {
  it.effect("refresh() checks /api/auth/me, sets the flag, and returns true", () =>
    Effect.gen(function* () {
      const loggedInRef = MutableRef.make(false)
      let calls = 0
      const execute: ExecuteFn = <T>() =>
        Effect.sync(() => {
          calls++
          return respondWith<T>({ collection: "users", record: {} })
        })
      const auth = makeBrowserAuth(execute, makeClientHandler, loggedInRef)

      expect(yield* Effect.promise(() => auth.refresh())).toBe(true)
      expect(calls).toBe(1)
      expect(auth.isLoggedIn()).toBe(true)
    })
  )

  it.effect("refresh() returns false and clears the flag when the check fails", () =>
    Effect.gen(function* () {
      const loggedInRef = MutableRef.make(true)
      const execute: ExecuteFn = () => Effect.fail(new MiraError({ status: 401, body: "unauthorized" }))
      const auth = makeBrowserAuth(execute, makeClientHandler, loggedInRef)

      expect(yield* Effect.promise(() => auth.refresh())).toBe(false)
      expect(auth.isLoggedIn()).toBe(false)
    })
  )

  it.effect("ensureSession() memoizes - concurrent calls share a single check", () =>
    Effect.gen(function* () {
      const loggedInRef = MutableRef.make(false)
      let calls = 0
      const execute: ExecuteFn = <T>() =>
        Effect.sync(() => {
          calls++
          return respondWith<T>({ collection: "users", record: {} })
        })
      const auth = makeBrowserAuth(execute, makeClientHandler, loggedInRef)

      const [first, second] = yield* Effect.all(
        [Effect.promise(() => auth.ensureSession()), Effect.promise(() => auth.ensureSession())],
        { concurrency: "unbounded" }
      )
      expect(first).toBe(true)
      expect(second).toBe(true)
      expect(calls).toBe(1)
      expect(auth.isLoggedIn()).toBe(true)
    })
  )

  it.effect("ensureSession() reuses the resolved check on later calls", () =>
    Effect.gen(function* () {
      const loggedInRef = MutableRef.make(false)
      let calls = 0
      const execute: ExecuteFn = <T>() =>
        Effect.sync(() => {
          calls++
          return respondWith<T>({ collection: "users", record: {} })
        })
      const auth = makeBrowserAuth(execute, makeClientHandler, loggedInRef)

      yield* Effect.promise(() => auth.ensureSession())
      yield* Effect.promise(() => auth.ensureSession())
      expect(calls).toBe(1)
    })
  )

  it.effect("clear() pins the memo to false so ensureSession() short-circuits without a re-check", () =>
    Effect.gen(function* () {
      const loggedInRef = MutableRef.make(false)
      let meCalls = 0
      const execute: ExecuteFn = <T>(req: HttpClientRequest.HttpClientRequest) =>
        Effect.sync(() => {
          if (req.url.includes("/api/auth/me")) meCalls++
          return respondWith<T>({ collection: "users", record: {} })
        })
      const auth = makeBrowserAuth(execute, makeClientHandler, loggedInRef)

      yield* Effect.promise(() => auth.ensureSession())
      expect(meCalls).toBe(1)
      auth.clear()
      // Post-logout the memo is pinned to `false` (the logout POST is async and
      // the cookie may still be valid), so no new `/api/auth/me` request is made.
      expect(yield* Effect.promise(() => auth.ensureSession())).toBe(false)
      expect(meCalls).toBe(1)
    })
  )
})

describe("ServerAuth", () => {
  it("token is null initially", () => {
    const authTokenRef = MutableRef.make<string | null>(null)
    const fileTokenCacheRef = MutableRef.make(new Map())
    const auth = makeServerAuth(authTokenRef, fileTokenCacheRef)
    expect(auth.token).toBeNull()
  })

  it("setToken stores the token, token reads it back", () => {
    const authTokenRef = MutableRef.make<string | null>(null)
    const fileTokenCacheRef = MutableRef.make(new Map())
    const auth = makeServerAuth(authTokenRef, fileTokenCacheRef)
    auth.setToken("my-jwt-token")
    expect(auth.token).toBe("my-jwt-token")
  })

  it("clear() sets token to null, clears file token cache", () => {
    const authTokenRef = MutableRef.make<string | null>(null)
    const fileTokenCacheRef = MutableRef.make(new Map([["users", { token: "t", expiresAt: 123 }]]))
    const auth = makeServerAuth(authTokenRef, fileTokenCacheRef)
    auth.setToken("my-jwt-token")
    auth.clear()
    expect(auth.token).toBeNull()
    expect(MutableRef.get(fileTokenCacheRef).size).toBe(0)
  })

  it("isValid() returns false for null token", () => {
    const authTokenRef = MutableRef.make<string | null>(null)
    const fileTokenCacheRef = MutableRef.make(new Map())
    const auth = makeServerAuth(authTokenRef, fileTokenCacheRef)
    expect(auth.isValid()).toBe(false)
  })

  it("isValid() returns true for valid JWT", () => {
    const futureExp = Math.floor(Date.now() / 1000) + 3600
    const payload = encodeJwtPayload({ exp: futureExp })
    const fakeJwt = `header.${Buffer.from(payload).toString("base64")}.sig`
    const authTokenRef = MutableRef.make<string | null>(fakeJwt)
    const fileTokenCacheRef = MutableRef.make(new Map())
    const auth = makeServerAuth(authTokenRef, fileTokenCacheRef)
    expect(auth.isValid()).toBe(true)
  })

  it("isValid() returns false for expired JWT", () => {
    const pastExp = Math.floor(Date.now() / 1000) - 3600
    const payload = encodeJwtPayload({ exp: pastExp })
    const fakeJwt = `header.${Buffer.from(payload).toString("base64")}.sig`
    const authTokenRef = MutableRef.make<string | null>(fakeJwt)
    const fileTokenCacheRef = MutableRef.make(new Map())
    const auth = makeServerAuth(authTokenRef, fileTokenCacheRef)
    expect(auth.isValid()).toBe(false)
  })
})
