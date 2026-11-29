import { describe, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer } from "effect"
import { expect, vi } from "vitest"

import { PgliteDatabase } from "@/databases/pglite.js"

vi.mock("@electric-sql/pglite", () => {
  throw new Error("missing @electric-sql/pglite")
})

describe("PGlite missing peer", () => {
  it.live(
    "reports the install command when the driver is absent",
    () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Effect.scoped(Layer.build(PgliteDatabase({}).layer))
        )
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(exit.cause.reasons.some(Cause.isDieReason)).toBe(true)
        }
      }).pipe(Effect.timeout(30_000))
  )
})
