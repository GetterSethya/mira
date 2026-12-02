import { describe, expect, it } from "vitest"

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
  it("hashes at the fixed floor and verifies the password", async () => {
    const stored = await hashBrowserPassword("correct horse battery staple")

    expect(stored.startsWith(`pbkdf2-sha256$v=1$${PBKDF2_FLOOR}$`)).toBe(true)
    expect(stored.split("$")).toHaveLength(5)
    expect(await verifyBrowserPassword("correct horse battery staple", stored)).toBe(true)
    expect(await verifyBrowserPassword("wrong password", stored)).toBe(false)
    expect(browserPasswordNeedsRehash(stored)).toBe(false)
  })

  it("rejects malformed rows without throwing", async () => {
    expect(await verifyBrowserPassword("password", "")).toBe(false)
    expect(await verifyBrowserPassword("password", "scrypt$salt$hash")).toBe(false)
    expect(await verifyBrowserPassword("password", "pbkdf2-sha256$v=2$600000$c2FsdA$aGFzaA")).toBe(false)
    expect(await verifyBrowserPassword("password", "pbkdf2-sha256$v=1$600000$***$aGFzaA")).toBe(false)
  })

  it("rejects a hash below the iteration floor and asks for a rehash", async () => {
    const stored = await hashBrowserPassword("password")
    const weak = withIterations(stored, 1_000)

    expect(await verifyBrowserPassword("password", weak)).toBe(false)
    expect(browserPasswordNeedsRehash(weak)).toBe(true)
  })

  it("rejects a hash above the iteration cap", async () => {
    const stored = await hashBrowserPassword("password")
    const expensive = withIterations(stored, 2_000_001)

    expect(await verifyBrowserPassword("password", expensive)).toBe(false)
    expect(browserPasswordNeedsRehash(expensive)).toBe(true)
  })

  it("rejects a password over the browser byte limit", async () => {
    const tooLong = "a".repeat(1_025)
    await expect(hashBrowserPassword(tooLong)).rejects.toBeInstanceOf(RangeError)
    expect(await verifyBrowserPassword(tooLong, "not-a-hash")).toBe(false)
  })
})
