import { Effect } from "effect"
import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import { MiraError } from "@/client/errors.js"
import { makeClientHandler } from "@/client/handler.js"

describe("ClientHandler", () => {
  it.effect("raw() resolves the Effect and returns the value", () =>
    Effect.gen(function* () {
      const effect = Effect.succeed({ ok: true })
      const handler = makeClientHandler(effect)
      const result = yield* Effect.promise(() => handler.raw())
      expect(result).toEqual({ ok: true })
    })
  )

  it.effect("raw() rejects with MiraError on failure", () =>
    Effect.gen(function* () {
      const effect = Effect.fail(new MiraError({ status: 404, body: { error: "not_found" } }))
      const handler = makeClientHandler(effect)
      yield* Effect.promise(() => expect(handler.raw()).rejects.toMatchObject({ _tag: "MiraError", status: 404 }))
    })
  )

  it.effect("raw() rejects a defect with its squashed cause", () =>
    Effect.gen(function* () {
      const handler = makeClientHandler(Effect.die("boom"))
      yield* Effect.promise(() => expect(handler.raw()).rejects.toBe("boom"))
    })
  )

  it.effect("raw() keeps the first typed error of a composite cause", () =>
    Effect.gen(function* () {
      const failure = new MiraError({ status: 503, body: { error: "unavailable" } })
      const effect = Effect.zip(Effect.fail(failure), Effect.die("boom"), { concurrent: true })
      const handler = makeClientHandler(effect)
      yield* Effect.promise(() =>
        expect(handler.raw()).rejects.toMatchObject({ _tag: "MiraError", status: 503 })
      )
    })
  )

  it("toEffect() returns an Effect (does not run it)", () => {
    const effect = Effect.succeed(42)
    const handler = makeClientHandler(effect)
    const returned = handler.toEffect()
    expect(returned).toBe(effect)
  })
})
