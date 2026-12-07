import { randomBytes } from "node:crypto"

import { NodeHttpServer } from "@effect/platform-node"
import { describe, it } from "@effect/vitest"
import { Effect, Layer, Queue, Tracer } from "effect"
import { HttpClient, HttpClientRequest, HttpServer, HttpServerResponse } from "effect/http"
import { expect } from "vitest"

import { ipAnnotationMiddleware } from "@/http/ip-middleware.js"
import type { CompletedSpan } from "@/telemetry/tracer.js"
import { makeConsoleTracer } from "@/telemetry/tracer.js"

const testApp = ipAnnotationMiddleware(Effect.succeed(HttpServerResponse.text("ok")))

function makeIpTestLayer(queue: Queue.Queue<CompletedSpan>) {
  return Layer.mergeAll(
    NodeHttpServer.layerTest,
    Layer.succeed(Tracer.Tracer, makeConsoleTracer(queue, (size) => randomBytes(size))),
  )
}

function findSpanWithIp(spans: ReadonlyArray<CompletedSpan>): CompletedSpan | undefined {
  return spans.find((s) => "http.forwarded_for" in s.attributes)
}

const runWithHeaders = (headers: ReadonlyArray<readonly [string, string]>) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<CompletedSpan>()
    yield* Effect.gen(function* () {
      yield* testApp.pipe(HttpServer.serveEffect())
      let request = HttpClientRequest.get("/")
      for (const [name, value] of headers) {
        request = HttpClientRequest.setHeader(request, name, value)
      }
      yield* HttpClient.execute(request)
    }).pipe(Effect.provide(makeIpTestLayer(queue)))
    const spans = yield* Queue.clear(queue)
    return findSpanWithIp(spans)
  })

describe("ipAnnotationMiddleware", () => {
  it.effect("x-forwarded-for — single IP annotates span", () =>
    Effect.gen(function* () {
      const span = yield* runWithHeaders([["x-forwarded-for", "1.2.3.4"]])
      expect(span?.attributes["http.forwarded_for"]).toBe("1.2.3.4")
    })
  )

  it.effect("x-forwarded-for — multiple IPs uses first entry", () =>
    Effect.gen(function* () {
      const span = yield* runWithHeaders([["x-forwarded-for", "1.2.3.4, 5.6.7.8, 9.0.0.1"]])
      expect(span?.attributes["http.forwarded_for"]).toBe("1.2.3.4")
    })
  )

  it.effect("x-real-ip fallback when no x-forwarded-for", () =>
    Effect.gen(function* () {
      const span = yield* runWithHeaders([["x-real-ip", "2.3.4.5"]])
      expect(span?.attributes["http.forwarded_for"]).toBe("2.3.4.5")
    })
  )

  it.effect("no IP headers — http.forwarded_for attribute absent", () =>
    Effect.gen(function* () {
      const span = yield* runWithHeaders([])
      expect(span).toBeUndefined()
    })
  )
})
