import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import { coerceWorkerEvent } from "@/browser/worker-events.js"

describe("coerceWorkerEvent", () => {
  it("keeps a valid database-kind", () => {
    expect(coerceWorkerEvent({ type: "database-kind", kind: "pg", hasFiles: true })).toEqual({
      type: "database-kind",
      kind: "pg",
      hasFiles: true
    })
  })

  it("reports a wrong-typed database kind as invalid", () => {
    expect(coerceWorkerEvent({ type: "database-kind", kind: 123 })).toEqual({
      type: "invalid-kind"
    })
  })

  it("drops a numeric ready version", () => {
    expect(coerceWorkerEvent({ type: "ready", databaseVersion: 18.7 })).toEqual({
      type: "ready",
      databaseVersion: undefined
    })
  })

  it("keeps a string ready version", () => {
    expect(coerceWorkerEvent({ type: "ready", databaseVersion: "18.7" })).toEqual({
      type: "ready",
      databaseVersion: "18.7"
    })
  })

  it("keeps closed", () => {
    expect(coerceWorkerEvent({ type: "closed" })).toEqual({ type: "closed" })
  })

  it("returns a request error for a numeric id", () => {
    expect(
      coerceWorkerEvent({
        type: "error",
        id: 7,
        error: { tag: "X", message: "boom", status: 500 }
      })
    ).toEqual({
      type: "request-error",
      id: 7,
      tag: "X",
      message: "boom",
      status: 500
    })
  })

  it("returns a request error for a string payload", () => {
    expect(coerceWorkerEvent({ type: "error", id: 7, error: "boom" })).toEqual({
      type: "request-error",
      id: 7,
      tag: undefined,
      message: "boom",
      status: undefined
    })
  })

  it("returns a request error for a NaN id", () => {
    expect(coerceWorkerEvent({ type: "error", id: Number.NaN, error: { message: "boom" } })).toEqual({
      type: "request-error",
      id: Number.NaN,
      tag: undefined,
      message: "boom",
      status: undefined
    })
  })

  it("returns a boot error with the default message", () => {
    expect(coerceWorkerEvent({ type: "error", error: {} })).toEqual({
      type: "boot-error",
      tag: undefined,
      message: "The request worker failed to boot."
    })
  })

  it("returns a boot error with a string payload", () => {
    expect(coerceWorkerEvent({ type: "error", error: "boom" })).toEqual({
      type: "boot-error",
      tag: undefined,
      message: "boom"
    })
  })

  it("returns a boot error with a primitive message", () => {
    expect(coerceWorkerEvent({ type: "error", error: { message: 123 } })).toEqual({
      type: "boot-error",
      tag: undefined,
      message: "123"
    })
  })

  it("drops a wrong-typed error field", () => {
    expect(
      coerceWorkerEvent({
        type: "error",
        id: 1,
        error: { tag: 123, message: 456, status: "x" }
      })
    ).toEqual({
      type: "request-error",
      id: 1,
      tag: undefined,
      message: "[object Object]",
      status: undefined
    })
  })

  it("passes a response through as not-control", () => {
    expect(coerceWorkerEvent({ type: "response", id: 1 })).toEqual({ type: "not-control" })
  })

  it("stringifies an array boot message", () => {
    expect(coerceWorkerEvent({ type: "error", error: { message: [1, 2] } })).toEqual({
      type: "boot-error",
      tag: undefined,
      message: "1,2"
    })
  })

  it("stringifies a symbol error payload", () => {
    const event = coerceWorkerEvent({ type: "error", error: Symbol("s") })
    expect(event).toEqual({ type: "boot-error", tag: undefined, message: "Symbol(s)" })
  })

  it("never throws on a hostile boot message object", () => {
    const hostile = Object.assign(Object.create(null), { message: Object.create(null) })
    const event = coerceWorkerEvent({ type: "error", error: hostile })
    expect(event.type).toBe("boot-error")
  })
})
