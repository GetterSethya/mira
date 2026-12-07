import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { expect } from "vitest"

import { SqliteDatabase } from "@/databases/sqlite.js"
import { makeSqlTelemetryStoreLayer } from "@/telemetry/sql-store.js"
import { TelemetryStore } from "@/telemetry/store.js"

const logEntry = (index: number) => {
  const created = new Date(2020, 0, index + 1).toISOString()
  return {
    id: `log-${index}`,
    level: "INFO",
    message: `message-${index}`,
    created,
    updated: created,
    traceId: null,
    spanId: null
  }
}

const spanEntry = (index: number) => {
  const created = new Date(2020, 0, index + 1).toISOString()
  return {
    id: `span-${index}`,
    name: `span-${index}`,
    traceId: `trace-${index}`,
    spanId: `span-id-${index}`,
    parentSpanId: null,
    kind: "internal",
    durationMs: index,
    status: "ok" as const,
    error: null,
    attributes: {},
    created,
    updated: created
  }
}

const trimmedLayer = (caps: { logs: number; spans: number }) =>
  makeSqlTelemetryStoreLayer({ dedicated: false, caps }).pipe(
    Layer.provide(SqliteDatabase({ filename: ":memory:" }).layer)
  )

describe("telemetry write caps", () => {
  it.live("keeps the newest rows and deletes the oldest", () =>
    Effect.gen(function* () {
      const store = yield* TelemetryStore

      yield* store.appendLogs([1, 2, 3, 4, 5].map(logEntry))
      yield* store.appendSpans([1, 2, 3, 4].map(spanEntry))

      const read = store.read
      expect(read).not.toBeNull()
      if (read === null) return yield* Effect.die("telemetry store read surface is null")

      const logs = yield* read.listLogs({ limit: 10, after: null, filter: null, traceId: null })
      const spans = yield* read.listSpans({ limit: 10, after: null, filter: null, traceId: null })

      expect(logs.items.map((row) => row.id)).toEqual(["log-5", "log-4", "log-3"])
      expect(spans.items.map((row) => row.id)).toEqual(["span-3", "span-4"])
    }).pipe(Effect.provide(trimmedLayer({ logs: 3, spans: 2 })))
  )

  it.live("does not trim below the cap", () =>
    Effect.gen(function* () {
      const store = yield* TelemetryStore
      yield* store.appendLogs([logEntry(1)])

      const read = store.read
      expect(read).not.toBeNull()
      if (read === null) return yield* Effect.die("telemetry store read surface is null")

      const page = yield* read.listLogs({ limit: 10, after: null, filter: null, traceId: null })
      expect(page.total).toBe(1)
    }).pipe(Effect.provide(trimmedLayer({ logs: 10, spans: 10 })))
  )

  it("rejects a non-positive cap", () => {
    expect(() =>
      makeSqlTelemetryStoreLayer({ dedicated: false, caps: { logs: 0, spans: 1 } })
    ).toThrow(/caps\.logs/)
  })
})
