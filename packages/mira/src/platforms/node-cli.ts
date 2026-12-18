import { Effect } from "effect"

/**
 * Start a CLI Effect. The executable entrypoint is the deliberate bootstrap
 * boundary: the program sets `process.exitCode` for command failures, so a
 * rejected run here means an unexpected defect and Node reports it.
 */
export const runCliProgram = <A, E>(program: Effect.Effect<A, E>) => {
  void Effect.runPromise(program)
}
