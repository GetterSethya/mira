import { describe, expect, it } from "vitest"

import {
  BrowserStorageQuotaError,
  BrowserTelemetryQuotaError,
  isBrowserStorageQuotaError,
  quotaMessageOf
} from "@/browser/host.js"
import { mapWorkerError } from "@/browser/worker-error.js"
import { toBridgeError } from "@/http/bridge.js"

describe("quotaMessageOf", () => {
  it("recognizes a QuotaExceededError tag", () => {
    expect(quotaMessageOf("QuotaExceededError", "The quota has been exceeded.")).toBe(
      "The quota has been exceeded."
    )
  })

  it("recognizes a quota message", () => {
    expect(quotaMessageOf("SqlError", "database or disk is full")).toBe(
      "database or disk is full"
    )
  })

  it("ignores a generic I/O failure", () => {
    expect(quotaMessageOf("SqlError", "SQLITE_IOERR: disk I/O error")).toBeUndefined()
  })

  it("treats an absent tag as a plain error name", () => {
    expect(quotaMessageOf(undefined, "no space left on device")).toBe(
      "no space left on device"
    )
  })

  it("does not classify an application error message", () => {
    expect(quotaMessageOf("ValidationError", "quota must be a number")).toBeUndefined()
    expect(quotaMessageOf("NotFoundError", "no space in the title")).toBeUndefined()
  })
})

describe("mapWorkerError", () => {
  it("maps a quota tag to the storage quota error", () => {
    const mapped = mapWorkerError("QuotaExceededError", "full")
    expect(mapped).toBeInstanceOf(BrowserStorageQuotaError)
  })

  it("maps a quota message to the storage quota error", () => {
    const mapped = mapWorkerError("SqlError", "database or disk is full")
    expect(mapped).toBeInstanceOf(BrowserStorageQuotaError)
  })

  it("maps an absent tag by its message", () => {
    const mapped = mapWorkerError(undefined, "no space left on device")
    expect(mapped).toBeInstanceOf(BrowserStorageQuotaError)
  })

  it("maps a plain Error tag by its message", () => {
    const mapped = mapWorkerError("Error", "no space left on device")
    expect(mapped).toBeInstanceOf(BrowserStorageQuotaError)
  })

  it("keeps a telemetry quota tag as the telemetry type", () => {
    const mapped = mapWorkerError("TelemetryQuotaExceededError", "quota")
    expect(mapped).toBeInstanceOf(BrowserTelemetryQuotaError)
  })

  it("leaves a generic bridge error to the caller", () => {
    expect(mapWorkerError("SqlError", "SQLITE_IOERR: disk I/O error")).toBeUndefined()
  })

  it("leaves an application error that mentions quota to the caller", () => {
    expect(mapWorkerError("ValidationError", "quota must be a number")).toBeUndefined()
  })

  it("does not map a plain Error message about an application field", () => {
    expect(mapWorkerError("Error", "no space in the title")).toBeUndefined()
    expect(mapWorkerError(undefined, "no space in the title")).toBeUndefined()
  })
})

describe("bridge quota name", () => {
  it("preserves the QuotaExceededError name", () => {
    const bridge = toBridgeError(1, new DOMException("full", "QuotaExceededError"))
    expect(bridge.error.tag).toBe("QuotaExceededError")
  })
})

describe("BrowserStorageQuotaError", () => {
  it("carries a tagged message", () => {
    const error = new BrowserStorageQuotaError({ message: "full" })
    expect(error._tag).toBe("BrowserStorageQuotaError")
    expect(error.message).toBe("full")
  })

  it("guards the typed error", () => {
    expect(isBrowserStorageQuotaError(new BrowserStorageQuotaError({ message: "full" }))).toBe(
      true
    )
    expect(isBrowserStorageQuotaError(new Error("full"))).toBe(false)
    expect(isBrowserStorageQuotaError({ _tag: "BrowserStorageQuotaError" })).toBe(false)
  })
})
