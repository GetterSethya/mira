/**
 * The error schemas, built once at module load.
 *
 * They live apart from `cause.ts` so the oracle can own the helper functions
 * without a module-load mutation becoming an unkillable setup error. The field
 * drops are covered by authored mutants and the L4 histories.
 */
import { Schema } from "effect"

/** `errorTag` reads only `_tag`, so it never touches a sibling `message`. */
export const TagOnlySchema = Schema.Struct({ _tag: Schema.Unknown })

/** `tagFields` preserves both raw fields for the oracle and diagnostics. */
export const TagSchema = Schema.Struct({
  _tag: Schema.optional(Schema.Unknown),
  message: Schema.optional(Schema.Unknown)
})

export const CauseSchema = Schema.Struct({
  message: Schema.optional(Schema.Unknown),
  cause: Schema.optional(Schema.Unknown)
})

export const ErrorSchema = Schema.instanceOf(Error)
