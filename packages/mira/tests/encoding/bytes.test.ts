import { describe, expect, it } from "vitest"

import { bytesToBase64Url, bytesToHex } from "@/encoding/bytes.js"

describe("bytes encoding", () => {
  it("encodes hex with lowercase digits and leading zeroes", () => {
    expect(bytesToHex(new Uint8Array([0, 1, 15, 16, 255]))).toBe("00010f10ff")
    expect(bytesToHex(new Uint8Array([]))).toBe("")
  })

  it("encodes base64url without padding for every remainder length", () => {
    expect(bytesToBase64Url(new Uint8Array([]))).toBe("")
    expect(bytesToBase64Url(new TextEncoder().encode("f"))).toBe("Zg")
    expect(bytesToBase64Url(new TextEncoder().encode("fo"))).toBe("Zm8")
    expect(bytesToBase64Url(new TextEncoder().encode("foo"))).toBe("Zm9v")
    expect(bytesToBase64Url(new TextEncoder().encode("foobar"))).toBe("Zm9vYmFy")
  })

  it("uses the url-safe alphabet", () => {
    // 0xfb 0xff encodes to "+/8" in standard base64 and "-_8" in base64url.
    expect(bytesToBase64Url(new Uint8Array([0xfb, 0xff]))).toBe("-_8")
  })

  it("keeps 15 characters for the record id length used by the repository", () => {
    const id = bytesToBase64Url(new Uint8Array(12)).slice(0, 15)
    expect(id).toHaveLength(15)
  })
})
