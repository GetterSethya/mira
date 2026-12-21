import { NodeFileSystem, NodePath, NodeTerminal } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import type { FileSystem, Path, Terminal } from "effect"

const NodeCliLayer = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, NodeTerminal.layer)

/**
 * Start a CLI Effect. The executable entrypoint is the deliberate bootstrap
 * boundary: the program sets `process.exitCode` for command failures, so a
 * rejected run here means an unexpected defect and Node reports it.
 */
export const runCliProgram = <A, E>(
  program: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Terminal.Terminal>
) => {
  void program.pipe(Effect.provide(NodeCliLayer), Effect.runPromise)
}
