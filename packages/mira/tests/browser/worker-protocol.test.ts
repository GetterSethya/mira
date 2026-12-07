import { describe, it } from "@effect/vitest"
import { Option } from "effect"
import { expect } from "vitest"

import {
  decodeWorkerCancel,
  decodeWorkerErrorField,
  decodeWorkerInit,
  decodeWorkerOutbound
} from "@/browser/worker-protocol.js"
import { deepestMessage, errorTag, isError } from "@/errors/cause.js"

const some = <A>(option: Option.Option<A>): A =>
  Option.match(option, {
    onNone: () => {
      throw new Error("expected Some")
    },
    onSome: (value) => value
  })

describe("worker protocol tolerant reads", () => {
  it("keeps a numeric ready version raw", () => {
    const decoded = some(decodeWorkerOutbound({ type: "ready", databaseVersion: 18.7 }))
    expect(decoded.type).toBe("ready")
    if (decoded.type === "ready") expect(decoded.databaseVersion).toBe(18.7)
  })

  it("keeps a boot error with an empty payload", () => {
    expect(some(decodeWorkerOutbound({ type: "error", error: {} })).type).toBe("error")
  })

  it("keeps a boot error with a string payload", () => {
    expect(some(decodeWorkerOutbound({ type: "error", error: "boom" })).type).toBe("error")
  })

  it("keeps a wrong-typed database-kind raw", () => {
    const decoded = some(
      decodeWorkerOutbound({ type: "database-kind", kind: 123, hasFiles: "yes" })
    )
    if (decoded.type === "database-kind") {
      expect(decoded.kind).toBe(123)
      expect(decoded.hasFiles).toBe("yes")
    }
  })

  it("returns None for a message without a type", () => {
    expect(Option.isNone(decodeWorkerOutbound({ error: {} }))).toBe(true)
  })

  it("rejects a wrong-typed init optional field", () => {
    expect(Option.isNone(decodeWorkerInit({ type: "init", appId: "a", locked: "yes" }))).toBe(true)
  })

  it("rejects a non-finite cancel id", () => {
    expect(Option.isNone(decodeWorkerCancel({ type: "cancel", id: Number.NaN }))).toBe(true)
  })

  it("returns None for an error field that is not an object", () => {
    expect(Option.isNone(decodeWorkerErrorField("boom"))).toBe(true)
  })
})

describe("cause reads tolerate a non-string intermediate", () => {
  it("keeps walking past a non-string message", () => {
    expect(deepestMessage({ message: 42, cause: { message: "deep" } })).toBe("deep")
  })

  it("does not call a plain object an Error", () => {
    expect(isError({ name: "X" })).toBe(false)
    expect(isError(new Error("x"))).toBe(true)
  })

  it("returns Error for a plain object with a name", () => {
    expect(errorTag({ name: "X" })).toBe("Error")
  })
})
