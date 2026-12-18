/**
 * Browser storage factory.
 *
 * The app chooses the tree from the database mode; this factory validates the
 * app id, applies the per-app budget default, and builds the `FileStorage`
 * layer from the DOM-free policy. It does not know the database mode and does
 * not define the upload ceiling.
 */
import type { Stream } from "effect"
import { Effect, Layer } from "effect"

import type { MiraStorage } from "@/app/types.js"
import { assertAppId, DEFAULT_BROWSER_MAX_STORE_BYTES } from "@/browser/config.js"
import type { BrowserWorkerInit } from "@/browser/database-plan.js"
import { isDurableBrowserKind } from "@/browser/database-plan.js"
import { makeOpfsFileTree } from "@/browser/opfs-tree.js"
import type { BrowserFileStore, FileTree } from "@/storage/file-store.js"
import { makeBrowserFileStore } from "@/storage/file-store.js"
import { makeMemoryFileTree } from "@/storage/memory-tree.js"
import { FileStorage } from "@/storage/storage.js"

export interface BrowserStorageOptions {
  readonly appId: string
  /** Test seam; the app supplies an OPFS or memory tree. */
  readonly tree: FileTree
  /** Must match the database preset. */
  readonly durable: boolean
  /** Per-app file budget. Default 32 MiB. */
  readonly maxStoreBytes?: number
}

/** Options for the browser storage preset used by the builder. */
export interface BrowserStoragePresetOptions {
  readonly appId: string
  /** `true` uses the OPFS tree; `false` matches a memory database. */
  readonly durable: boolean
  readonly maxStoreBytes?: number
}

/**
 * Build the storage layer and keep the store reference for `clearFiles`.
 */
export const makeBrowserStorage = (options: BrowserStorageOptions) => {
  assertAppId(options.appId)
  const store: BrowserFileStore = makeBrowserFileStore({
    appId: options.appId,
    tree: options.tree,
    maxStoreBytes: options.maxStoreBytes ?? DEFAULT_BROWSER_MAX_STORE_BYTES
  })

  const storage: MiraStorage<never> = {
    layer: Layer.succeed(
      FileStorage,
      FileStorage.of({
        upload: <E>(key: string, stream: Stream.Stream<Uint8Array, E>, mimeType: string) =>
          store.upload(key, stream, mimeType),
        delete: (key) => store.delete(key),
        url: (key) => store.url(key),
        read: (key) => store.read(key),
        exists: (key) => store.exists(key),
        list: (prefix) => store.list(prefix)
      })
    ),
    browser: {
      appId: options.appId,
      durable: options.durable,
      filesPresent: () => store.list("").pipe(Effect.map((files) => files.length > 0)),
      filesRevision: () => store.revision()
    },
    clearFiles: () => store.clear().pipe(Effect.map((deleted) => ({ deleted })))
  }

  return { storage, store }
}

/**
 * Public `MiraStorage` wrapper for the browser backend.
 */
export const BrowserStorage = (options: BrowserStorageOptions): MiraStorage<never> =>
  makeBrowserStorage(options).storage

/**
 * Builder-facing browser storage preset.
 *
 * `durable` must match the database preset: `true` for SQLite OPFS or PGlite
 * IDB, `false` for either memory mode. The storage layer itself needs no
 * `FileSystem` or `Path`; it owns its tree.
 *
 * In the request worker, use `browserStorage.fromWorker(init)` so the page
 * handshake supplies the app id, durability, and store budget.
 */
export const browserStorage: ((
  options: BrowserStoragePresetOptions
) => MiraStorage<never>) & {
  fromWorker(init: BrowserWorkerInit): MiraStorage<never>
} = Object.assign(
  (options: BrowserStoragePresetOptions): MiraStorage<never> =>
    BrowserStorage({
      appId: options.appId,
      tree: options.durable ? makeOpfsFileTree() : makeMemoryFileTree(),
      durable: options.durable,
      ...(options.maxStoreBytes === undefined ? {} : { maxStoreBytes: options.maxStoreBytes })
    }),
  {
    fromWorker: (init: BrowserWorkerInit): MiraStorage<never> =>
      browserStorage({
        appId: init.appId,
        durable: isDurableBrowserKind(init.databaseKind),
        ...(init.maxStoreBytes === undefined ? {} : { maxStoreBytes: init.maxStoreBytes })
      })
  }
)
