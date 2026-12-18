import { NodeFileSystem, NodePath, NodeRuntime } from "@effect/platform-node"
import { Layer } from "effect"

import type { MiraPlatform } from "@/app/types.js"
import { NodeCryptoLayer } from "@/crypto/node.js"
import { NodeAuthServiceLayer } from "@/http/auth-node.js"
import { NodeHttpServerFactoryLayer } from "@/http/server-factory-node.js"
import { ThumbnailServicePhotonLive } from "@/thumbnail/lazy.js"
import { NodeMailTransportLayer } from "./node-email.js"

/**
 * Node.js platform layer preset.
 * Merges all Node-specific service implementations:
 * - NodeFileSystem
 * - NodePath
 * - NodeCryptoLayer (randomBytes, randomUUID via crypto module)
 * - NodeHttpServerFactoryLayer (HTTP server via @effect/platform-node)
 *
 * @example
 * import { NodePlatformLayer } from "@gettersethya/mira"
 *
 * @see NodePlatform — the preset that wraps this layer with runMain and auth
 */
export const NodePlatformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeCryptoLayer,
  NodeHttpServerFactoryLayer,
  NodeMailTransportLayer
)

/**
 * Node.js platform preset combining the platform layer with auth services.
 * Also supplies the Photon thumbnail backend, which statically imports
 * `@cf-wasm/photon/node` and initializes its WASM module when this module
 * loads, and re-exports `NodeRuntime` for custom main functions.
 *
 * @example
 * Mira.builder()
 *   .platform(NodePlatform)
 *   .database(SqliteDatabase({ filename: "data.db" }))
 *   .storage(LocalFileStorage({ directory: "./uploads" }))
 *   .collections([Posts])
 *   .build()
 *   .serve()
 *
 * @see NodePlatformLayer — the underlying service layer
 * @see MiraPlatform — the interface NodePlatform implements
 */
export const NodePlatform: MiraPlatform = {
  layer: Layer.mergeAll(NodePlatformLayer, NodeAuthServiceLayer),
  runMain: (effect) => NodeRuntime.runMain(effect),
  thumbnailLayer: ThumbnailServicePhotonLive
}

/**
 * Node runtime from @effect/platform-node.
 * Re-exported for convenience when writing custom entrypoints.
 */
export { NodeRuntime }
