import { describe, it } from "@effect/vitest"
import { Cause, Effect, Exit } from "effect"
import { expect } from "vitest"

import {
  browserPasswordNeedsRehash,
  hashBrowserPassword,
  PBKDF2_FLOOR,
  verifyBrowserPassword
} from "@/browser/password-pbkdf2.js"

const withIterations = (stored: string, iterations: number) => {
  const parts = stored.split("$")
  parts[2] = String(iterations)
  return parts.join("$")
}

describe("browser PBKDF2 password adapter", () => {
  it.live("hashes at the fixed floor and verifies the password", () =>
    Effect.gen(function* () {
      const stored = yield* hashBrowserPassword("correct horse battery staple")

      expect(stored.startsWith(`pbkdf2-sha256$v=1$${PBKDF2_FLOOR}$`)).toBe(true)
      expect(stored.split("$")).toHaveLength(5)
      expect(yield* verifyBrowserPassword("correct horse battery staple", stored)).toBe(true)
      expect(yield* verifyBrowserPassword("wrong password", stored)).toBe(false)
      expect(browserPasswordNeedsRehash(stored)).toBe(false)
    })
  )

  it.live("rejects malformed rows without throwing", () =>
    Effect.gen(function* () {
      expect(yield* verifyBrowserPassword("password", "")).toBe(false)
      expect(yield* verifyBrowserPassword("password", "scrypt$salt$hash")).toBe(false)
      expect(
        yield* verifyBrowserPassword("password", "pbkdf2-sha256$v=2$600000$c2FsdA$aGFzaA")
      ).toBe(false)
      expect(yield* verifyBrowserPassword("password", "pbkdf2-sha256$v=1$600000$***$aGFzaA")).toBe(
        false
      )
    })
  )

  it.live("rejects a hash below the iteration floor and asks for a rehash", () =>
    Effect.gen(function* () {
      const stored = yield* hashBrowserPassword("password")
      const weak = withIterations(stored, 1_000)

      expect(yield* verifyBrowserPassword("password", weak)).toBe(false)
      expect(browserPasswordNeedsRehash(weak)).toBe(true)
    })
  )

  it.live("rejects a hash above the iteration cap", () =>
    Effect.gen(function* () {
      const stored = yield* hashBrowserPassword("password")
      const expensive = withIterations(stored, 2_000_001)

      expect(yield* verifyBrowserPassword("password", expensive)).toBe(false)
      expect(browserPasswordNeedsRehash(expensive)).toBe(true)
    })
  )

  it.live("rejects a password over the browser byte limit", () =>
    Effect.gen(function* () {
      const tooLong = "a".repeat(1_025)
      const exit = yield* Effect.exit(hashBrowserPassword(tooLong))
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toBeInstanceOf(RangeError)
      }
      expect(yield* verifyBrowserPassword(tooLong, "not-a-hash")).toBe(false)
    })
  )
})
