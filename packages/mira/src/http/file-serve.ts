import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { Effect, Redacted, Stream } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"

import type { RequestCtx } from "@/collection-service/context.js"
import { andWhere, idClause, resolveCtxPlaceholders } from "@/collection-service/where.js"
import { AppConfig } from "@/config/index.js"
import { Dialect } from "@/dialect/dialect.js"
import { Repository } from "@/repository/repository.js"
import { enforcerForAction } from "@/rule/enforcer.js"
import { FileStorage } from "@/storage/storage.js"
import type { FileStorageError } from "@/storage/storage.js"
import { parseThumbSpec, ThumbnailService } from "@/thumbnail/types.js"

import { verifyFileToken } from "./auth.js"

export type FileServeServices = Repository | FileStorage | ThumbnailService | AppConfig | Dialect

const MIME_MAP: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  txt: "text/plain",
  html: "text/html",
  css: "text/css",
  js: "application/javascript",
  json: "application/json",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  bin: "application/octet-stream"
}

/**
 * Types that can execute as a document, SVG, script, or XML on the app origin.
 * The browser host serves these as `application/octet-stream` so a key set
 * outside the upload path cannot become active content.
 */
const ACTIVE_MIME_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "application/javascript",
  "text/javascript",
  "application/xml",
  "text/xml"
])

function mimeFromKey(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? ""
  return MIME_MAP[ext] ?? "application/octet-stream"
}

/**
 * A served `filename` arrives as a single, percent-decoded route segment. It is
 * only a plain filename when it contains no separator, parent reference (`..`)
 * or NUL byte.
 */
function isSafeFilenameSegment(filename: string) {
  return (
    filename.length > 0 &&
    !filename.includes("/") &&
    !filename.includes("\\") &&
    !filename.includes("..") &&
    !filename.includes("\u0000")
  )
}

/**
 * Reduce a filename to a conservative ASCII token for the
 * `content-disposition` header.
 */
function dispositionFilename(filename: string): string {
  const cleaned = filename.replace(/[^A-Za-z0-9._-]/g, "_")
  return cleaned.length > 0 ? cleaned : "file"
}

function getQueryParam(req: HttpServerRequest.HttpServerRequest, name: string): string | undefined {
  const queryStr = req.url.includes("?") ? req.url.split("?")[1] : ""
  return new URLSearchParams(queryStr).get(name) ?? undefined
}

/** Host-specific download behavior. The server leaves both switches unset. */
export interface FileServeOptions {
  /** Replace an active MIME type with `application/octet-stream`. */
  readonly safeFileTypes?: boolean
}

function storageErrorResponse(error: { readonly reason: string; readonly quota?: boolean }) {
  if (error.quota === true) {
    return HttpServerResponse.jsonUnsafe(
      { error: "insufficient_storage", reason: error.reason },
      { status: 507 }
    )
  }
  return HttpServerResponse.jsonUnsafe(
    { error: "storage_error", reason: error.reason },
    { status: 502 }
  )
}

export function makeFileServeRoute(
  collections: ReadonlyArray<AnyCollectionDef>,
  adminCollections: ReadonlyArray<string> = [],
  options?: FileServeOptions
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  FileServeServices | HttpServerRequest.HttpServerRequest | HttpRouter.RouteContext
> {
  const collectionMap = new Map(collections.map((c) => [c.name, c]))
  const adminSet = new Set(adminCollections)

  return Effect.flatMap(HttpRouter.RouteContext, (routeCtx) => {
    const colName = routeCtx.params["collection"]
    const recordId = routeCtx.params["id"]
    const filename = routeCtx.params["filename"]

    if (colName === undefined || recordId === undefined || filename === undefined) {
      return Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 }))
    }
    // Reject unsafe filename segments before touching storage or the DB.
    if (!isSafeFilenameSegment(filename)) {
      return Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 }))
    }
    const collection = collectionMap.get(colName)
    if (collection === undefined) {
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: "not_found", message: `Unknown collection "${colName}"` },
          { status: 404 }
        )
      )
    }

    return Effect.flatMap(HttpServerRequest.HttpServerRequest, (req) =>
      serveFile(collection, recordId, filename, req, adminSet, options).pipe(
        Effect.catchTag("FileStorageError", (error) =>
          Effect.succeed(storageErrorResponse(error))
        ),
        Effect.catchCause(() =>
          Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "internal" }, { status: 500 }))
        )
      )
    )
  })
}

function serveFile(
  collection: AnyCollectionDef,
  recordId: string,
  filename: string,
  req: HttpServerRequest.HttpServerRequest,
  adminSet: ReadonlySet<string>,
  options?: FileServeOptions
): Effect.Effect<HttpServerResponse.HttpServerResponse, FileStorageError, FileServeServices> {
  return Effect.gen(function* () {
    const config = yield* AppConfig
    const jwtSecret = Redacted.value(config.jwtSecret)
    const repo = yield* Repository
    const fileStorage = yield* FileStorage
    const thumbSvc = yield* ThumbnailService
    const dialect = yield* Dialect
    const resolveOptions = {
      encodeParam: dialect.storesBooleanAsInteger
        ? (value: unknown) => (typeof value === "boolean" ? (value ? 1 : 0) : value)
        : (value: unknown) => value,
      quoteIdentifier: dialect.quoteIdentifier,
      castValue: dialect.castValue
    }

    // Step 2: fetch record directly (no rule enforcement yet)
    const rows = yield* repo
      .viewFilter(collection.name, { where: idClause(recordId, dialect.quoteIdentifier) })
      .pipe(Effect.orElseSucceed(() => []))

    if (rows.length === 0) {
      return HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 })
    }
    const record = rows[0]

    // Step 3: collect every file field whose stored value equals `filename`.
    // Do not stop at the first match: the same key can appear in a public field
    // and a protected field, and any protected match still requires a token.
    const matchedProps: Array<(typeof collection.schema.properties)[string]> = []
    for (const [k, prop] of Object.entries(collection.schema.properties)) {
      if (prop["x-kind"] === "file" && record[k] === filename) {
        matchedProps.push(prop)
      }
    }

    if (matchedProps.length === 0) {
      return HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 })
    }

    // Step 4: protected field — verify token and enforce view rule
    if (matchedProps.some((prop) => prop["x-protected"] === true)) {
      const tokenParam = getQueryParam(req, "token")
      if (tokenParam === undefined) {
        return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
      }

      const tokenPayload = yield* verifyFileToken(tokenParam, jwtSecret).pipe(Effect.orElseSucceed(() => null))
      if (tokenPayload === null || tokenPayload.filecol !== collection.name) {
        return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
      }

      // Reconstruct auth context from file token sub + col
      const authRows = yield* repo
        .viewFilter(tokenPayload.col, { where: idClause(tokenPayload.sub, dialect.quoteIdentifier) })
        .pipe(Effect.orElseSucceed(() => []))

      if (authRows.length === 0) {
        return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
      }

      const ctx: RequestCtx = {
        auth: { collection: tokenPayload.col, record: authRows[0] },
        headers: {},
        query: {}
      }

      // Admin tokens (declared by an admin plugin, e.g. the dashboard) bypass
      // the per-collection view rule for protected file downloads.
      if (!adminSet.has(tokenPayload.col)) {
        // Enforce the collection's view rule against the specific record
        const ruleResult = enforcerForAction(collection.schema, "view", dialect)
        if (ruleResult === null) {
          return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
        }

        const ruleWhere = yield* resolveCtxPlaceholders(ruleResult, ctx, collection.name, "view", resolveOptions).pipe(
          Effect.catchTag("ForbiddenError", () => Effect.succeed(null))
        )

        if (ruleWhere === null) {
          return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
        }

        const allowed = yield* repo
          .viewFilter(collection.name, {
            where: andWhere(ruleWhere, idClause(recordId, dialect.quoteIdentifier))
          })
          .pipe(Effect.orElseSucceed(() => []))

        if (allowed.length === 0) {
          return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
        }
      }
    }

    // Steps 5-8: derive MIME, handle thumbnail with persistent cache, serve bytes
    const mimeType = mimeFromKey(filename)
    const servedMimeType =
      options?.safeFileTypes === true && ACTIVE_MIME_TYPES.has(mimeType)
        ? "application/octet-stream"
        : mimeType
    const rawThumb = getQueryParam(req, "thumb")
    const thumbSpec = rawThumb !== undefined ? parseThumbSpec(rawThumb) : null

    const readOrMissing = (key: string) =>
      fileStorage
        .read(key)
        .pipe(Effect.catchTag("FileStorageNotFound", () => Effect.succeed(null)))

    let bytes: Uint8Array

    if (thumbSpec !== null && rawThumb !== undefined && thumbSvc.supported(mimeType)) {
      const cacheKey = `_thumbs/${filename}/${rawThumb}`
      const hit = yield* fileStorage.exists(cacheKey).pipe(Effect.orElseSucceed(() => false))
      const cached = hit ? yield* readOrMissing(cacheKey) : null

      if (cached !== null) {
        bytes = cached
      } else {
        const original = yield* readOrMissing(filename)
        if (original === null) {
          return HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 })
        }

        // On thumb error fall back to original rather than returning an error
        const resized = yield* thumbSvc.resize(original, mimeType, thumbSpec).pipe(Effect.orElseSucceed(() => original))

        // Best-effort: persist the thumbnail for future requests
        yield* fileStorage.upload(cacheKey, Stream.fromArray([resized]), mimeType).pipe(Effect.catch(() => Effect.void))

        bytes = resized
      }
    } else {
      const result = yield* readOrMissing(filename)
      if (result === null) {
        return HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 })
      }
      bytes = result
    }

    return HttpServerResponse.uint8Array(bytes, {
      status: 200,
      headers: {
        "content-type": servedMimeType,
        "x-content-type-options": "nosniff",
        "content-disposition": `attachment; filename="${dispositionFilename(filename)}"`
      }
    })
  })
}
