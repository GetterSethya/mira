import { describe, it } from "@effect/vitest"
import { Effect, Exit, Layer } from "effect"
import { expect } from "vitest"

import { NodeCryptoLayer } from "@/crypto/index.js"
import { makeDegradedTelemetryLayer } from "@/telemetry/degraded.js"
import { TelemetryStore } from "@/telemetry/store.js"

describe("degraded telemetry layer", () => {
  it.effect("keeps the app serving when the shared store dies during build", () =>
    Effect.gen(function* () {
      const broken = Layer.effect(
        TelemetryStore,
        Effect.die(new Error("database or disk is full"))
      )
      const recovered = broken.pipe(
        Layer.catchCause(() => makeDegradedTelemetryLayer()),
        Layer.provide(NodeCryptoLayer)
      )

      const store = yield* TelemetryStore.pipe(Effect.provide(recovered))

      const append = yield* Effect.exit(store.appendLogs([]))
      expect(Exit.isFailure(append)).toBe(true)
      expect(store.read).toBeNull()
    })
  )
})
