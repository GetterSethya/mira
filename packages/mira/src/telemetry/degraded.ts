import { Cause, Effect, Layer } from "effect"

import type { CryptoService } from "@/crypto/crypto.js"

import { makeConsoleTelemetryLayer } from "./index-core.js"
import { TelemetryFlush } from "./core.js"
import { TelemetryStore, TelemetryStoreError, type TelemetryStoreShape } from "./store.js"

const unavailable = (operation: string) =>
  Effect.fail(
    new TelemetryStoreError({
      operation,
      cause:
        "Persisted telemetry failed to initialize, usually because the origin is out of storage. " +
        "The app keeps serving with console telemetry."
    })
  )

const degradedStore: TelemetryStoreShape = {
  appendLogs: () => unavailable("appendLogs"),
  appendSpans: () => unavailable("appendSpans"),
  deleteOlderThan: () => unavailable("deleteOlderThan"),
  read: null
}

/**
 * Console telemetry plus a refusing store.
 *
 * The browser uses this when the shared store cannot build, for example when
 * the OPFS origin is full before the telemetry tables can be created. The app
 * must still serve collection routes, so telemetry degrades instead of taking
 * the whole layer down.
 */
export const makeDegradedTelemetryLayer = (): Layer.Layer<
  TelemetryStore | TelemetryFlush,
  never,
  CryptoService
> =>
  makeConsoleTelemetryLayer().pipe(
    Layer.provideMerge(Layer.succeed(TelemetryStore, degradedStore)),
    Layer.provideMerge(Layer.succeed(TelemetryFlush, { flush: Effect.void }))
  )

/** Degraded layer plus the warning that explains why the store did not build. */
export const makeDegradedTelemetryLayerWithWarning = (
  cause: Cause.Cause<unknown>
): Layer.Layer<TelemetryStore | TelemetryFlush, never, CryptoService> =>
  Layer.effectDiscard(
    Effect.sync(() => {
      console.warn(`[telemetry] shared store failed to initialize; serving with console telemetry: ${Cause.pretty(cause)}`)
    })
  ).pipe(Layer.provideMerge(makeDegradedTelemetryLayer()))
