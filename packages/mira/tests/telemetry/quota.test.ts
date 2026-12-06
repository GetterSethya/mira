import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import { isDriverQuotaError, isQuotaError } from "@/storage/quota.js"
import { mapStoreError } from "@/telemetry/sql-store.js"

describe("telemetry quota detection", () => {
  it("recognises the browser and SQLite quota shapes", () => {
    expect(isQuotaError({ name: "QuotaExceededError", message: "The quota has been exceeded." })).toBe(true)
    expect(isQuotaError({ code: 13, message: "database or disk is full" })).toBe(true)
    expect(isQuotaError({ code: 13 | (1 << 8), message: "SQLITE_FULL" })).toBe(true)
    expect(isQuotaError({ code: "SQLITE_FULL" })).toBe(true)
    expect(isQuotaError({ message: "database or disk is full" })).toBe(true)
    expect(
      isQuotaError({
        reason: {
          cause: {
            message: "Failed to execute 'write' on 'FileSystemSyncAccessHandle': No space available for this operation",
            code: 22
          }
        }
      })
    ).toBe(true)
    expect(isQuotaError({ reason: { cause: { code: 22 } } })).toBe(false)
    expect(isQuotaError({ reason: { cause: { code: 13, message: "database or disk is full" } } })).toBe(true)
  })

  it("does not treat generic I/O or unrelated codes as quota", () => {
    expect(isQuotaError({ message: "disk I/O error" })).toBe(false)
    expect(isQuotaError({ code: 10, message: "disk I/O error" })).toBe(false)
    expect(isQuotaError({ code: 13, message: "Invalid modification" })).toBe(false)
    expect(isQuotaError({ code: 13 })).toBe(false)
    expect(isQuotaError(new Error("network down"))).toBe(false)
    expect(isQuotaError({ _tag: "SqlError", reason: { message: "short write" } })).toBe(false)
  })

  it("recognises a SqlError whose reason is a quota failure", () => {
    expect(
      isQuotaError({
        _tag: "SqlError",
        reason: { message: "no space left on device" }
      })
    ).toBe(true)
  })

  it("does not treat a constraint or application message as a driver quota", () => {
    expect(
      isDriverQuotaError({
        _tag: "SqlError",
        message: "UNIQUE constraint failed: posts.quota"
      })
    ).toBe(false)
    expect(isDriverQuotaError({ name: "Error", message: "no space in the title" })).toBe(
      false
    )
    expect(
      isDriverQuotaError({ name: "QuotaExceededError", message: "The quota has been exceeded." })
    ).toBe(true)
    expect(isDriverQuotaError({ name: "Error", message: "no space left on device" })).toBe(
      true
    )
    expect(isDriverQuotaError({ code: 13, message: "database or disk is full" })).toBe(true)
    expect(isDriverQuotaError({ code: 13 | (1 << 8), message: "database or disk is full" })).toBe(
      true
    )
    expect(isDriverQuotaError({ code: "SQLITE_FULL" })).toBe(true)
    expect(isDriverQuotaError({ code: 10, message: "disk I/O error" })).toBe(false)
    expect(isDriverQuotaError({ code: 13, message: "quota must be a number" })).toBe(false)
    expect(isDriverQuotaError({ code: 22, message: "no space in the title" })).toBe(false)
  })

  it("maps a quota cause to the tagged quota error", () => {
    const mapped = mapStoreError("appendLogs", { code: 13, message: "database or disk is full" })
    expect(mapped._tag).toBe("TelemetryQuotaExceededError")
  })

  it("maps other causes to a store error", () => {
    const mapped = mapStoreError("appendLogs", { code: 10, message: "disk I/O error" })
    expect(mapped._tag).toBe("TelemetryStoreError")
  })
})
