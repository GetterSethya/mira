import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { expect } from "vitest"

import { PgliteDatabase } from "@/databases/pglite.js"
import { SqliteDatabase } from "@/databases/sqlite.js"
import { NodeCryptoLayer } from "@/crypto/index.js"
import { makeTelemetryLayer, TelemetryConfigError } from "@/telemetry/layer.js"
import type { TelemetryDatabase } from "@/telemetry/layer.js"

const root = mkdtempSync(join(tmpdir(), "mira-pglite-telemetry-"))
let sequence = 0

const nextDir = () => {
  sequence += 1
  return join(root, `case-${sequence}`)
}

describe("PGlite telemetry guard", () => {
  it("throws synchronously for dedicated telemetry on a file-backed PGlite", () => {
    const dir = nextDir()
    const preset = PgliteDatabase({ dataDir: dir })
    expect(preset.supportsDedicatedTelemetry).toBe(false)
    expect(() =>
      makeTelemetryLayer({
        storage: { mode: "dedicated", database: preset }
      })
    ).toThrow(TelemetryConfigError)
  })

  it("allows dedicated telemetry on memory PGlite", () => {
    const preset = PgliteDatabase({})
    expect(preset.supportsDedicatedTelemetry).toBe(true)
    expect(() =>
      makeTelemetryLayer({
        storage: { mode: "dedicated", database: preset }
      })
    ).not.toThrow()
  })

  it("keeps dedicated telemetry allowed for a preset with an undefined flag", () => {
    const database: TelemetryDatabase = SqliteDatabase({ filename: ":memory:" })
    expect(() =>
      makeTelemetryLayer({
        storage: { mode: "dedicated", database }
      })
    ).not.toThrow()
  })

  it.live(
    "builds a shared telemetry layer on memory PGlite",
    () =>
      Effect.gen(function* () {
        const layer = makeTelemetryLayer({
          storage: { mode: "shared" }
        }).pipe(
          Layer.provide(PgliteDatabase({}).layer),
          Layer.provide(NodeCryptoLayer)
        )
        yield* Effect.scoped(Layer.build(layer))
      }).pipe(Effect.timeout(60_000))
  )

  it("removes the temp root", () => {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(existsSync(root)).toBe(false)
  })
})
