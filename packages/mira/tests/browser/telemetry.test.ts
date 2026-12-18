import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { expect } from "vitest"

import {
  LOG_QUERY,
  resolveTelemetryQuery,
  telemetryClientError,
  telemetryFailure,
  telemetryUrl,
  toLogPage
} from "@/browser/telemetry.js"

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

describe("browser telemetry helpers", () => {
  it("defaults a partial query", () => {
    const query = resolveTelemetryQuery({ limit: 3 }, LOG_QUERY)
    expect(query).toEqual({ limit: 3, after: null, filter: null, traceId: null })
  })

  it("builds a private URL with the supplied query", () => {
    const url = telemetryUrl("logs", {
      limit: 5,
      after: 12,
      filter: { op: "eq", field: "level", value: "ERROR" },
      traceId: null
    })
    const parsed = new URL(url)
    expect(parsed.pathname).toBe("/__mira/telemetry/logs")
    expect(parsed.searchParams.get("limit")).toBe("5")
    expect(parsed.searchParams.get("after")).toBe("12")
    expect(parsed.searchParams.get("filter")).toContain("level")
    expect(parsed.searchParams.get("filter")).toContain("ERROR")
  })

  it("decodes a logs page", () => {
    const body = encodeJson({
      logs: [
        {
          seqId: 1,
          id: "log-1",
          level: "INFO",
          message: "hello",
          created: "2020-01-01T00:00:00.000Z",
          updated: "2020-01-01T00:00:00.000Z",
          traceId: null,
          spanId: null
        }
      ],
      total: 1,
      limit: 100,
      nextCursor: null
    })
    const page = toLogPage(body)
    expect(page.total).toBe(1)
    expect(page.items[0]?.message).toBe("hello")
  })

  it.effect("maps a quota response to the quota error", () =>
    Effect.gen(function* () {
      const error = yield* telemetryFailure(
        new Response(encodeJson({ error: "quota_exceeded", tag: "TelemetryQuotaExceededError" }), {
          status: 507
        })
      )
      expect(error._tag).toBe("BrowserTelemetryQuotaError")
    })
  )

  it.effect("maps other failures to the unavailable error", () =>
    Effect.gen(function* () {
      const error = yield* telemetryFailure(
        new Response(encodeJson({ error: "not_configured" }), { status: 503 })
      )
      expect(error._tag).toBe("BrowserTelemetryUnavailableError")
    })
  )

  it.effect("maps other failures to a request error", () =>
    Effect.gen(function* () {
      const error = yield* telemetryFailure(
        new Response(encodeJson({ error: "bad_request" }), { status: 400 })
      )
      expect(error._tag).toBe("BrowserTelemetryRequestError")
    })
  )

  it("rehydrates quota and unavailable tags", () => {
    expect(telemetryClientError("TelemetryQuotaExceededError", "full")?._tag).toBe(
      "BrowserTelemetryQuotaError"
    )
    expect(telemetryClientError("BrowserTelemetryUnavailableError", "missing")?._tag).toBe(
      "BrowserTelemetryUnavailableError"
    )
    expect(telemetryClientError("OtherError", "nope")).toBeUndefined()
  })
})
