import { Effect, Layer } from "effect"

import type { MiraStorage } from "@/app/types.js"
import { FileStorage, FileStorageError } from "@/storage/storage.js"

const unsupported = (operation: string) =>
  new FileStorageError({
    reason:
      `File storage is not supported by the in-tab browser backend (${operation}). ` +
      "File uploads, S3, and thumbnails are out of scope for the browser slice."
  })

/**
 * Storage preset for the in-tab browser backend.
 *
 * Every operation dies with a `FileStorageError` defect. The preset exists
 * because the Mira builder requires a storage layer even when no collection
 * declares a file field. Browser app construction rejects file fields before
 * this layer is used, so this is a guard against accidental use, not a data
 * path. A defect (rather than a typed failure) keeps the layer's error channel
 * closed, which is what the builder's `MiraStorage` contract expects.
 */
export const BrowserStorage: MiraStorage = {
  layer: Layer.succeed(
    FileStorage,
    FileStorage.of({
      upload: () => Effect.die(unsupported("upload")),
      delete: () => Effect.die(unsupported("delete")),
      url: (key: string) => `/files/${key}`,
      read: () => Effect.die(unsupported("read")),
      exists: () => Effect.die(unsupported("exists")),
      list: () => Effect.die(unsupported("list"))
    })
  )
}
