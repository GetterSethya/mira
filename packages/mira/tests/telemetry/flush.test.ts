import { describe, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Ref } from "effect"
import { expect } from "vitest"

import { NodeCryptoLayer } from "@/crypto/index.js"
import { SqliteDatabase } from "@/databases/sqlite.js"
import { makeTelemetryLayerForClient, TelemetryFlushTimeoutError } from "@/telemetry/core.js"
import { TelemetryFlush } from "@/telemetry/core.js"
import { makeSqlTelemetryStoreLayer } from "@/telemetry/sql-store.js"
import { TelemetryStore, type TelemetryLogEntry } from "@/telemetry/store.js"

const layer = makeTelemetryLayerForClient({ flushBatchSize: 10 }).pipe(
  Layer.provideMerge(
    makeSqlTelemetryStoreLayer({ dedicated: true }).pipe(
      Layer.provide(SqliteDatabase({ filename: ":memory:" }).layer)
    )
  ),
  Layer.provide(NodeCryptoLayer)
)

const emptyPage = { items: [], total: 0, nextCursor: null }

describe("TelemetryFlush", () => {
  it.live("persists the queued rows before the read", () =>
    Effect.gen(function* () {
      yield* Effect.logInfo("flush-marker")

      const flush = yield* TelemetryFlush
      yield* flush.flush

      const store = yield* TelemetryStore
      const read = store.read
      expect(read).not.toBeNull()
      if (read === null) return yield* Effect.die("telemetry store read surface is null")

      const page = yield* read.listLogs({ limit: 10, after: null, filter: null, traceId: null })
      expect(page.items.some((row) => row.message === "flush-marker")).toBe(true)
    }).pipe(Effect.provide(layer))
  )

  it.live("waits for a slow store instead of returning early", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>()
      const rows = yield* Ref.make<ReadonlyArray<TelemetryLogEntry>>([])

      const store = Layer.succeed(TelemetryStore, {
        appendLogs: (batch) => Deferred.await(gate).pipe(Effect.andThen(Ref.set(rows, batch))),
        appendSpans: () => Effect.void,
        deleteOlderThan: () => Effect.succeed({ logs: 0, spans: 0 }),
        read: {
          listLogs: () =>
            Ref.get(rows).pipe(
              Effect.map((items) => ({
                items: items.map((row, index) => ({ ...row, seqId: index + 1 })),
                total: items.length,
                nextCursor: null
              }))
            ),
          listSpans: () => Effect.succeed(emptyPage)
        }
      })

      const slowLayer = makeTelemetryLayerForClient({ flushBatchSize: 10 }).pipe(
        Layer.provideMerge(store),
        Layer.provide(NodeCryptoLayer)
      )

      const fiber = yield* Effect.forkChild(
        Effect.gen(function* () {
          yield* Effect.logInfo("slow-marker")
          const flush = yield* TelemetryFlush
          yield* flush.flush
          const telemetry = yield* TelemetryStore
          return yield* telemetry.read?.listLogs({ limit: 10, after: null, filter: null, traceId: null }) ??
            Effect.succeed(emptyPage)
        }).pipe(Effect.provide(slowLayer))
      )

      yield* Effect.sleep("20 millis")
      yield* Deferred.succeed(gate, undefined)
      const page = yield* Fiber.join(fiber)
      expect(page.items.some((row) => row.message === "slow-marker")).toBe(true)
    })
  )

  it.live("times out the flush deadline when the store stalls", () =>
    Effect.gen(function* () {
      const store = Layer.succeed(TelemetryStore, {
        appendLogs: () => Effect.never,
        appendSpans: () => Effect.void,
        deleteOlderThan: () => Effect.succeed({ logs: 0, spans: 0 }),
        read: null
      })
      const stalledLayer = makeTelemetryLayerForClient({ flushBatchSize: 10 }).pipe(
        Layer.provideMerge(store),
        Layer.provide(NodeCryptoLayer)
      )
      yield* Effect.gen(function* () {
        yield* Effect.logInfo("stalled-marker")
        yield* Effect.sleep("20 millis")
        const flush = yield* TelemetryFlush
        const error = yield* Effect.flip(flush.flush)
        expect(error).toBeInstanceOf(TelemetryFlushTimeoutError)
        expect(error.logs).toBe(1)
      }).pipe(Effect.provide(stalledLayer))
    })
  )
})
