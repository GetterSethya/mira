import { Effect } from "effect"

/**
 * Start a page or worker Effect from a synchronous browser callback.
 *
 * A `MessageEvent` handler and a `pagehide` listener cannot return an Effect,
 * so this is the deliberate fork boundary for browser host callbacks. Failures
 * are swallowed here because every program that uses this runner posts or logs
 * its own error before it ends.
 */
export const runBrowserProgram = <A, E>(program: Effect.Effect<A, E>) => {
  Effect.runFork(program.pipe(Effect.catchCause(() => Effect.void)))
}
