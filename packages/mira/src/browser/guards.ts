/**
 * Pure construction guards for browser file fields.
 *
 * These run before any layer or tree exists and throw
 * `BrowserUnsupportedFeatureError`, so a booted app always has a downloadable,
 * renderable, recoverable file path. No DOM and no file I/O here.
 */
import type { AnyCollectionDef } from "@gettersethya/mira-client"

import {
  DEFAULT_BROWSER_FILE_OVERHEAD_BYTES,
  DEFAULT_BROWSER_MAX_FILE_BYTES
} from "@/browser/config.js"
import { BrowserUnsupportedFeatureError } from "@/browser/host.js"

/**
 * Types that can execute or render as a document on the app origin. The
 * browser path refuses them in a field allowlist and serves a stored key with
 * one of them as `application/octet-stream`.
 */
export const ACTIVE_BROWSER_MIME_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "application/javascript",
  "text/javascript",
  "application/xml",
  "text/xml"
])

export interface BrowserFileGuardOptions {
  readonly collections: ReadonlyArray<AnyCollectionDef>
  readonly auth: "off" | "bearer"
  readonly hasFileFields: boolean
  readonly maxUploadBytes: number
  /** The host can open the file tree; memory mode is always available. */
  readonly storageAvailable: boolean
}

const fail = (feature: string, message: string): never => {
  throw new BrowserUnsupportedFeatureError({ feature, message })
}

/**
 * Reject a browser schema that could never upload, download, or render a file
 * safely:
 *
 * - a protected field without bearer auth or a view rule,
 * - a file field without a non-empty `mimeTypes` allowlist,
 * - an active type in that allowlist,
 * - a collection whose per-file limits cannot fit the request ceiling,
 * - a file field when the host has no file-tree capability.
 */
export const assertBrowserFileCollections = (options: BrowserFileGuardOptions): void => {
  const { collections, auth, hasFileFields, maxUploadBytes, storageAvailable } = options
  if (!hasFileFields) return

  if (!storageAvailable) {
    fail(
      "opfs-storage",
      "File fields require Origin Private File System access, which this host does not provide."
    )
  }

  for (const collection of collections) {
    const fileFields: Array<string> = []
    let effectiveSum = 0

    for (const [field, property] of Object.entries(collection.schema.properties)) {
      if (property["x-kind"] !== "file") continue
      fileFields.push(field)
      effectiveSum += property["x-maxSize"] ?? DEFAULT_BROWSER_MAX_FILE_BYTES

      const allowed = property["x-mimeTypes"]
      if (allowed === undefined || allowed.length === 0) {
        fail(
          "file-mime-allowlist",
          `Field "${collection.name}.${field}" must declare a non-empty mimeTypes allowlist in the browser backend.`
        )
      }
      for (const mimeType of allowed ?? []) {
        if (ACTIVE_BROWSER_MIME_TYPES.has(mimeType)) {
          fail(
            "active-file-mime",
            `Field "${collection.name}.${field}" allows "${mimeType}", which can execute on the app origin. ` +
              "Browser file fields cannot allow HTML, SVG, JavaScript, or XML."
          )
        }
      }

      if (property["x-protected"] === true) {
        if (auth !== "bearer") {
          fail(
            "protected-file-auth",
            `Field "${collection.name}.${field}" is protected but the app auth is "${auth}". ` +
              'Pass auth: "bearer" to mount file tokens.'
          )
        }
        const viewRule = collection.schema["x-rules"]?.view
        if (viewRule === undefined) {
          fail(
            "protected-file-view-rule",
            `Field "${collection.name}.${field}" is protected but collection "${collection.name}" has no view rule. ` +
              "A protected file needs a rule on the record lookup."
          )
        }
      }
    }

    if (fileFields.length === 0) continue
    if (DEFAULT_BROWSER_FILE_OVERHEAD_BYTES + effectiveSum > maxUploadBytes) {
      fail(
        "upload-budget",
        `Collection "${collection.name}" needs ${DEFAULT_BROWSER_FILE_OVERHEAD_BYTES + effectiveSum} bytes ` +
          `(1 MiB framing plus fields ${fileFields.join(", ")}), over the ${maxUploadBytes}-byte browser upload ceiling. ` +
          "Lower x-maxSize or raise maxUploadBytes."
      )
    }
  }
}
