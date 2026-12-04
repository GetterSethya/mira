/**
 * Browser storage factory.
 *
 * The app chooses the tree from the database mode; this factory validates the
 * app id, applies the per-app budget default, and builds the `FileStorage`
 * layer from the DOM-free policy. It does not know the database mode and does
 * not define the upload ceiling.
 */
import { Layer } from "effect"

import type { MiraStorage } from "@/app/types.js"
import { assertAppId, DEFAULT_BROWSER_MAX_STORE_BYTES } from "@/browser/config.js"
import type { BrowserFileStore, FileTree } from "@/storage/file-store.js"
import { makeBrowserFileStore } from "@/storage/file-store.js"
import { FileStorage } from "@/storage/storage.js"

export interface BrowserStorageOptions {
  readonly appId: string
  /** Test seam; the app supplies an OPFS or memory tree. */
  readonly tree: FileTree
  /** Per-app file budget. Default 32 MiB. */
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

  const storage: MiraStorage = {
    layer: Layer.succeed(
      FileStorage,
      FileStorage.of({
        upload: store.upload,
        delete: store.delete,
        url: store.url,
        read: store.read,
        exists: store.exists,
        list: store.list
      })
    )
  }

  return { storage, store }
}

/**
 * Public `MiraStorage` wrapper for the browser backend.
 */
export const BrowserStorage = (options: BrowserStorageOptions): MiraStorage =>
  makeBrowserStorage(options).storage
