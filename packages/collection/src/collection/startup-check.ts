import { Effect } from "effect"

/** Result of a pure startup configuration check. */
export type StartupCheck<A = undefined, E extends Error = Error> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: E }

/** Return the checked value or throw the tagged startup error. */
export const runStartupCheck = <A, E extends Error>(check: StartupCheck<A, E>): A => {
  if (!check.ok) throw check.error
  return check.value
}

/** Fail with the tagged startup error inside an Effect, or do nothing. */
export const failStartupCheck = <A, E extends Error>(
  check: StartupCheck<A, E>
): Effect.Effect<void, E> =>
  Effect.suspend(() => (check.ok ? Effect.void : Effect.fail(check.error)))
