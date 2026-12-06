import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SqlError } from "effect/sql"
import { expect } from "vitest"

import { catchCollectionErrors } from "@/http/errors.js"

describe("catchCollectionErrors quota mapping", () => {
  it.effect("maps a quota-shaped SqlError to 507", () =>
    Effect.gen(function* () {
      const error = new SqlError.SqlError({
        reason: new SqlError.UnknownError({
          cause: new DOMException("The quota has been exceeded.", "QuotaExceededError"),
          message: "The quota has been exceeded."
        })
      })
      const response = yield* catchCollectionErrors(Effect.fail(error)).pipe(Effect.flip)
      expect(response.status).toBe(507)
    })
  )

  it.effect("keeps a generic SqlError at 500", () =>
    Effect.gen(function* () {
      const error = new SqlError.SqlError({
        reason: new SqlError.UnknownError({
          cause: undefined,
          message: "SQLITE_IOERR: disk I/O error"
        })
      })
      const response = yield* catchCollectionErrors(Effect.fail(error)).pipe(Effect.flip)
      expect(response.status).toBe(500)
    })
  )

  it.effect("keeps a constraint error that mentions quota at 500", () =>
    Effect.gen(function* () {
      const error = new SqlError.SqlError({
        reason: new SqlError.UnknownError({
          cause: undefined,
          message: "UNIQUE constraint failed: posts.quota"
        })
      })
      const response = yield* catchCollectionErrors(Effect.fail(error)).pipe(Effect.flip)
      expect(response.status).toBe(500)
    })
  )
})
