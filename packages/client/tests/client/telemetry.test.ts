import { Effect } from "effect"
import type { HttpClientRequest } from "effect/http"
import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import type { ExecuteFn } from "@/client/handler.js"
import { makeTelemetryClient } from "@/client/telemetry.js"

import { respondWith } from "./respond.js"

function captureUrls(urls: Array<string>): ExecuteFn {
  return <T>(req: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      urls.push(req.url)
      return respondWith<T>(undefined)
    })
}

describe("makeTelemetryClient", () => {
  it.effect("getLogs targets /api/_telemetry/logs with query params", () =>
    Effect.gen(function* () {
      const urls: Array<string> = []
      const client = makeTelemetryClient(captureUrls(urls))
      yield* Effect.promise(() => client.getLogs({ limit: 5, cursor: 10 }).raw())
      expect(urls[0]).toBe("/api/_telemetry/logs?limit=5&after=10")
    })
  )

  it.effect("getSpans targets /api/_telemetry/spans", () =>
    Effect.gen(function* () {
      const urls: Array<string> = []
      const client = makeTelemetryClient(captureUrls(urls))
      yield* Effect.promise(() => client.getSpans({ limit: 1 }).raw())
      expect(urls[0]).toBe("/api/_telemetry/spans?limit=1")
    })
  )

  it.effect("getSchema targets /api/_schema", () =>
    Effect.gen(function* () {
      const urls: Array<string> = []
      const client = makeTelemetryClient(captureUrls(urls))
      yield* Effect.promise(() => client.getSchema().raw())
      expect(urls[0]).toBe("/api/_schema")
    })
  )
})
