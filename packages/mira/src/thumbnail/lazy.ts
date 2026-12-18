import type { Layer } from "effect"

import * as PhotonModule from "./photon.js"
import type { PhotonThumbnailOptions } from "./photon.js"
import type { ThumbnailService } from "./types.js"

/**
 * Photon backend entry point.
 *
 * `photon.ts` pulls in `@cf-wasm/photon/node`, so the WASM binary is initialized
 * when this module is imported. Static imports are the project policy; apps that
 * never use a file field still pay the module init at load time.
 */

/** Photon-backed thumbnail layer. */
export const ThumbnailServicePhotonLive: Layer.Layer<ThumbnailService> =
  PhotonModule.ThumbnailServicePhotonLive

/** Photon-backed layer with a custom pixel budget. */
export const makeThumbnailServicePhotonLive = (
  options: PhotonThumbnailOptions = {}
): Layer.Layer<ThumbnailService> => PhotonModule.makeThumbnailServicePhotonLive(options)

/** Photon resize factory. */
export const makeResizePhoton = (options: PhotonThumbnailOptions = {}) =>
  PhotonModule.makeResizePhoton(options)

export type { PhotonThumbnailOptions }
