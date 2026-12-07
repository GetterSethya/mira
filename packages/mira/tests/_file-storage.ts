import { Effect, Layer } from "effect"

import { FileStorage, FileStorageNotFound } from "@/storage/storage.js"

/** Shared in-memory FileStorage stub for unit/integration tests. */
export const FileStorageTest = Layer.succeed(
  FileStorage,
  FileStorage.of({
    upload: (key) => Effect.succeed(key),
    delete: () => Effect.void,
    url: (key) => `/files/${key}`,
    read: (key) => Effect.fail(new FileStorageNotFound({ key })),
    exists: () => Effect.succeed(false),
    list: () => Effect.succeed([])
  })
)
