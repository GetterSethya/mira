import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { Cause, Duration, Effect, Option, Redacted, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"

import { CollectionService, MAX_BULK_RECORDS } from "@/collection-service/collection-service.js"
import { annotateCurrentSpanWhenEnabled, withSpanWhenEnabled } from "@/telemetry/span.js"
import type { RequestCtx } from "@/collection-service/context.js"
import { toPublicRecord } from "@/collection-service/decode.js"
import { PayloadTooLargeError, ValidationError } from "@/collection-service/errors.js"
import { fieldEqualsClause } from "@/collection-service/where.js"
import { AppConfig } from "@/config/index.js"
import type { CryptoService } from "@/crypto/crypto.js"
import { Dialect } from "@/dialect/dialect.js"
import { EmailService } from "@/email/types.js"
import type { RateLimitKeySecret, RateLimiter } from "@/rate-limit/index.js"
import { Repository } from "@/repository/repository.js"
import type { RepoRecord } from "@/repository/types.js"
import { registerSchemaJitRoot } from "@/schema-compiler/index.js"
import { FileStorage } from "@/storage/storage.js"
import type { ThumbnailService } from "@/thumbnail/types.js"

import {
  clientIp,
  confirmEmailChange,
  emailOptionsOf,
  issueLoginOtp,
  loginWithPasswordless,
  requestEmailChange,
  requestEmailVerification,
  requestPasswordReset,
  requestPasswordlessLogin,
  resendLoginOtp,
  resetPassword,
  sendLoginAlert,
  verifyEmail,
  verifyLoginOtp
} from "./auth-email.js"
import type { AuthService } from "./auth.js"
import {
  authenticateSession,
  maybeRehashPassword,
  mintSession as mintSessionFromAuth,
  verifyJwt,
  verifyPassword
} from "./auth.js"
import { consumeLoginRequestLimits } from "./auth-rate-limit.js"
import { catchAuthEmailErrors, catchCollectionErrors } from "./errors.js"
import { makeFileServeRoute } from "./file-serve.js"
import { makeFileTokenRoute } from "./file-token.js"
import { processMultipartUpload } from "./files.js"
import { parseExpandParam, parseFilterParam, parsePaginationParam, parseSelectParam, parseSortParam } from "./params.js"
import { makeSchemaRoute } from "./schema.js"
import { telemetryLogsRoute, telemetrySpansRoute } from "./telemetry-routes.js"
import { TokenStore } from "./token-store.js"

type Ms =
  | CollectionService
  | Repository
  | FileStorage
  | ThumbnailService
  | AppConfig
  | AuthService
  | CryptoService
  | Dialect
  | RateLimiter
  | RateLimitKeySecret

/**
 * Which optional route groups `makeCollectionRouter` mounts.
 *
 * The server mounts every group. The in-tab browser backend mounts only the
 * groups it can actually serve: files, email-driven auth, and admin routes are
 * unsupported there. Persisted telemetry is read through a private Fetch-handler
 * route, so the admin-gated telemetry group stays off. Keeping the flags on the
 * router (rather than deleting handlers) means the server and browser share one
 * implementation.
 */
export interface RouterFeatures {
  /** Password login, `/api/auth/me`, logout, and logout-all. */
  readonly auth: boolean
  /** `/api/files/*` and `/api/files/token`. */
  readonly files: boolean
  /** OTP, passwordless, verification, reset, and email-change routes. */
  readonly emailAuth: boolean
  /** `/api/_schema`. Requires an admin session from a plugin. */
  readonly adminRoutes: boolean
  /**
   * `/api/_telemetry/logs` and `/api/_telemetry/spans`. The server mounts the
   * admin-gated reads. The browser handler mounts private `__mira` paths only
   * when `WebHandlerOptions.internalTelemetryToken` is set.
   */
  readonly telemetryRoutes: boolean
}

export const defaultRouterFeatures: RouterFeatures = {
  auth: true,
  files: true,
  emailAuth: true,
  adminRoutes: true,
  telemetryRoutes: true
}

/**
 * Runtime limits the host may impose on file handling, separate from the
 * boolean route-mount switches in {@link RouterFeatures}.
 *
 * The server leaves every limit unset and keeps its permissive behavior. The
 * in-tab browser backend sets the small request ceiling, derives key extensions
 * from the validated MIME type, and rejects file fields supplied as JSON or
 * multipart text values.
 */
export interface RouterLimits {
  /** Request-body ceiling for a multipart upload, capped by the schema budget. */
  readonly maxUploadBytes?: number
  /** Derive the stored key extension from the MIME type and serve active types as octet-stream. */
  readonly safeFileTypes?: boolean
  /** Reject a JSON or multipart text value for a file field with 422. */
  readonly rejectFileStrings?: boolean
}

const resolveRouterFeatures = (features: Partial<RouterFeatures> | undefined): RouterFeatures => ({
  ...defaultRouterFeatures,
  ...features
})

const AuthBodySchema = Schema.Struct({
  email: Schema.String,
  password: Schema.String
})

const AuthEmailBodySchema = Schema.Struct({ email: Schema.String })
const CodeBodySchema = Schema.Struct({ challengeId: Schema.String, code: Schema.String })
const ResetBodySchema = Schema.Struct({
  token: Schema.String,
  password: Schema.String,
  passwordConfirm: Schema.String
})
const EmailChangeRequestSchema = Schema.Struct({
  newEmail: Schema.String,
  oldPassword: Schema.String
})
const ConfirmEmailChangeSchema = Schema.Struct({ token: Schema.String })

/**
 * Bulk-create body: `{ "records": [ {...}, ... ] }`. Each element is validated
 * individually by the collection service, so the outer schema only enforces the
 * envelope shape.
 */
const BulkCreateBodySchema = Schema.Struct({
  records: Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
})

/**
 * Bulk-update body: `{ "records": [{ "id": string, "data": {...} }, ...] }`.
 * `data` is a patch, decoded per record by the collection's update codec.
 */
const BulkUpdateBodySchema = Schema.Struct({
  records: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      data: Schema.Record(Schema.String, Schema.Unknown)
    })
  )
})

/**
 * Bulk-delete body: `{ "ids": string[] }`.
 *
 * DELETE carries a JSON body deliberately: the id list can exceed a practical
 * URL length (up to 1 000 ids), and the endpoint is not a cacheable resource
 * read. Proxies that strip DELETE bodies will surface as a 422 instead of
 * silently deleting nothing.
 */
const BulkDeleteBodySchema = Schema.Struct({
  ids: Schema.Array(Schema.String)
})

for (const schema of [
  AuthBodySchema,
  AuthEmailBodySchema,
  CodeBodySchema,
  ResetBodySchema,
  EmailChangeRequestSchema,
  ConfirmEmailChangeSchema,
  BulkCreateBodySchema,
  BulkUpdateBodySchema,
  BulkDeleteBodySchema
]) {
  registerSchemaJitRoot(schema)
}

/** First id that occurs more than once, or `null` when every id is unique. */
function firstDuplicateId(ids: ReadonlyArray<string>): string | null {
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) return id
    seen.add(id)
  }
  return null
}

/**
 * Shared batch envelope validation for update/delete: non-empty, within
 * `MAX_BULK_RECORDS`, no empty id strings, and no duplicate ids. Duplicates are
 * rejected instead of de-duplicated so a batch can never be partially applied
 * (e.g. updating the same row twice with different patches).
 */
function validateBulkIds(
  collection: string,
  field: "records" | "ids",
  ids: ReadonlyArray<string>
): Effect.Effect<void, ValidationError> {
  return Effect.gen(function* () {
    if (ids.length === 0) {
      return yield* new ValidationError({ collection, issues: [`${field} must not be empty`] })
    }
    if (ids.length > MAX_BULK_RECORDS) {
      return yield* new ValidationError({
        collection,
        issues: [`Batch size ${ids.length} exceeds the ${MAX_BULK_RECORDS} record limit`]
      })
    }
    if (ids.some((id) => id.length === 0)) {
      return yield* new ValidationError({ collection, issues: [`${field} must contain non-empty ids`] })
    }
    const duplicate = firstDuplicateId(ids)
    if (duplicate !== null) {
      return yield* new ValidationError({
        collection,
        issues: [`Duplicate id "${duplicate}" in batch; duplicate ids are not allowed`]
      })
    }
  })
}

const decodeBody = <S extends Schema.Constraint>(
  req: HttpServerRequest.HttpServerRequest,
  schema: S
): Effect.Effect<S["Type"], HttpServerResponse.HttpServerResponse, S["DecodingServices"]> =>
  req.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(() =>
      HttpServerResponse.jsonUnsafe({ error: "validation_failed", issues: ["Invalid request body"] }, { status: 422 })
    )
  )

const normalizeEmail = (email: string): string | null => {
  const trimmed = email.trim()
  if (trimmed.length === 0 || !trimmed.includes("@") || /\s/.test(trimmed)) return null
  return trimmed
}

const invalidEmail = () =>
  HttpServerResponse.jsonUnsafe({ error: "validation_failed", issues: ["Invalid email address"] }, { status: 422 })

const decodeEmailBody = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<{ readonly email: string }, HttpServerResponse.HttpServerResponse> =>
  decodeBody(req, AuthEmailBodySchema).pipe(
    Effect.flatMap(({ email }) => {
      const normalized = normalizeEmail(email)
      return normalized === null ? Effect.fail(invalidEmail()) : Effect.succeed({ email: normalized })
    })
  )

const decodeEmailChangeBody = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<{ readonly newEmail: string; readonly oldPassword: string }, HttpServerResponse.HttpServerResponse> =>
  decodeBody(req, EmailChangeRequestSchema).pipe(
    Effect.flatMap(({ newEmail, oldPassword }) => {
      const normalized = normalizeEmail(newEmail)
      if (normalized === null) return Effect.fail(invalidEmail())
      if (oldPassword.length === 0) {
        return Effect.fail(
          HttpServerResponse.jsonUnsafe(
            { error: "validation_failed", issues: ["oldPassword is required"] },
            { status: 422 }
          )
        )
      }
      return Effect.succeed({ newEmail: normalized, oldPassword })
    })
  )

/**
 * Maximum size of a non-multipart (JSON) request body, enforced from the
 * declared `Content-Length` before the body is read. Multipart bodies use the
 * richer budget in `processMultipartUpload`.
 *
 * 32 MiB is comfortably above normal record payloads while still bounding what a
 * single request can buffer into memory.
 */
const MAX_JSON_BODY_BYTES = 32 * 1024 * 1024

function buildRequestCtx(
  auth: { collection: string; record: RepoRecord } | undefined,
  req: HttpServerRequest.HttpServerRequest,
  isAdmin: boolean
): RequestCtx {
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") headers[k] = v
  }
  const queryStr = req.url.includes("?") ? req.url.split("?")[1] : ""
  const sp = new URLSearchParams(queryStr)
  const query: Record<string, string | ReadonlyArray<string>> = {}
  for (const [k, v] of sp) {
    const existing = query[k]
    if (existing === undefined) {
      query[k] = v
    } else {
      const arr: Array<string> = []
      arr.push(v)
      if (typeof existing === "string") {
        arr.unshift(existing)
      } else {
        arr.unshift(...existing)
      }
      query[k] = arr
    }
  }
  if (auth === undefined) return { headers, query }
  return isAdmin ? { auth, headers, query, admin: true } : { auth, headers, query }
}

function extractToken(req: HttpServerRequest.HttpServerRequest) {
  const auth = req.headers["authorization"]
  if (typeof auth === "string") {
    const m = auth.match(/^Bearer\s+(.+)$/i)
    if (m !== null) return m[1]
  }
  return req.cookies["mira_token"] ?? null
}

function readJsonBody(req: HttpServerRequest.HttpServerRequest, collection: AnyCollectionDef) {
  return Effect.gen(function* () {
    // Reject an over-size JSON body from the declared length, before reading it.
    const declared = Number(req.headers["content-length"] ?? "")
    if (Number.isFinite(declared) && declared > MAX_JSON_BODY_BYTES) {
      return yield* new PayloadTooLargeError({
        limit: MAX_JSON_BODY_BYTES,
        detail: `Request body exceeds ${MAX_JSON_BODY_BYTES} bytes`
      })
    }
    const parsed = yield* req.json.pipe(
      Effect.mapError(
        (e) =>
          new ValidationError({
            collection: collection.name,
            issues: [`Invalid JSON body: ${e.message}`]
          })
      )
    )
    const result: RepoRecord = {}
    if (typeof parsed === "object" && parsed !== null) {
      for (const [k, v] of Object.entries(parsed)) {
        result[k] = v
      }
    }
    return result
  }).pipe(
    withSpanWhenEnabled(
      "http.body.parse",
      { kind: "internal", attributes: { content_type: "json" } },
      { captureStackTrace: false }
    )
  )
}

/**
 * First non-empty string value bound to a file field in `record`, or `null`.
 * A JSON or multipart text value must never become a file key when the host
 * sets `rejectFileStrings`; only a multipart file part may set the field.
 */
function firstFileFieldString(collection: AnyCollectionDef, record: RepoRecord): string | null {
  for (const [key, value] of Object.entries(record)) {
    const prop = collection.schema.properties[key]
    if (prop !== undefined && prop["x-kind"] === "file" && typeof value === "string" && value.length > 0) {
      return key
    }
  }
  return null
}

function rejectFileFieldStrings(
  collection: AnyCollectionDef,
  record: RepoRecord
): Effect.Effect<void, ValidationError> {
  const field = firstFileFieldString(collection, record)
  if (field === null) return Effect.void
  return Effect.fail(
    new ValidationError({
      collection: collection.name,
      issues: [`Field "${field}" is a file field; send it as a multipart file part`]
    })
  )
}

function getBody(
  req: HttpServerRequest.HttpServerRequest,
  collection: AnyCollectionDef,
  limits: RouterLimits | undefined
) {
  const ct = req.headers["content-type"] ?? ""
  if (ct.includes("multipart/form-data")) {
    return processMultipartUpload(req, collection.schema, collection.name, limits).pipe(
      withSpanWhenEnabled(
        "http.body.parse",
        { kind: "internal", attributes: { content_type: "multipart" } },
        { captureStackTrace: false }
      )
    )
  }
  return Effect.gen(function* () {
    const body = yield* readJsonBody(req, collection)
    if (limits?.rejectFileStrings === true) {
      yield* rejectFileFieldStrings(collection, body)
    }
    const uploadedKeys: ReadonlyArray<string> = []
    return { body, uploadedKeys }
  })
}

/**
 * Delete every key a successful parse created and did not consume. Best-effort:
 * a failed delete leaves an orphan, never a live record pointing at missing
 * bytes.
 */
const deleteUploadedKeys = (keys: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (keys.length === 0) return
    const storage = yield* FileStorage
    yield* Effect.forEach(
      keys,
      (key) => Effect.ignore(storage.delete(key)),
      { concurrency: "unbounded" }
    )
  })

/**
 * The tags a service raises before it writes the row. Only these mean the
 * uploaded keys have no owner. A batcher timeout/conflict/closed error, a SQL
 * error, a defect, or an interruption can all happen after the row committed,
 * so they must never trigger a delete.
 */
const PRE_WRITE_REJECTION_TAGS: ReadonlySet<string> = new Set([
  "ForbiddenError",
  "ValidationError",
  "NotFoundError",
  "AuthError",
  "ReadOnlyError"
])

const isPreWriteRejection = (error: { readonly _tag: string }) =>
  PRE_WRITE_REJECTION_TAGS.has(error._tag)

/** Delete the parsed upload's keys only when the service rejected it pre-write. */
const cleanupOnPreWriteRejection =
  (keys: ReadonlyArray<string>) =>
  <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((error) =>
        isPreWriteRejection(error) ? deleteUploadedKeys(keys) : Effect.void
      )
    )

export function makeCollectionRouter(
  collections: ReadonlyArray<AnyCollectionDef>,
  adminCollections: ReadonlyArray<string> = [],
  features?: Partial<RouterFeatures>,
  limits?: RouterLimits
) {
  const enabled = resolveRouterFeatures(features)
  const collectionMap = new Map(collections.map((c) => [c.name, c]))
  const adminSet = new Set(adminCollections)
  const authNames = new Set(collections.filter((c) => c.schema["x-collection-kind"] === "auth").map((c) => c.name))
  const isAuthCol = (name: string) => authNames.has(name)

  function collectionRoute(
    operation: string,
    body: (
      col: AnyCollectionDef,
      ctx: RequestCtx,
      req: HttpServerRequest.HttpServerRequest,
      params: Readonly<Record<string, string | undefined>>
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerResponse.HttpServerResponse, Ms>
  ) {
    return Effect.flatMap(HttpRouter.params, (params) => {
      const name = params["name"]
      if (name === undefined) {
        return Effect.succeed(
          HttpServerResponse.jsonUnsafe({ error: "not_found", message: "Missing collection" }, { status: 404 })
        )
      }
      const col = collectionMap.get(name)
      if (col === undefined) {
        return Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: "not_found", message: `Unknown collection "${name}"` },
            { status: 404 }
          )
        )
      }
      return Effect.flatMap(HttpServerRequest.HttpServerRequest, (req) =>
        Effect.gen(function* () {
          const auth = yield* resolveAuth(req)
          const isAdmin = auth !== undefined && adminSet.has(auth.collection)
          const ctx = buildRequestCtx(auth ?? undefined, req, isAdmin)
          yield* annotateCurrentSpanWhenEnabled((span) => {
            span.attribute("auth.result", auth !== undefined ? "authenticated" : "anonymous")
            span.attribute("auth.collection", auth?.collection ?? "")
            const parent = span.parent
            if (Option.isSome(parent) && parent.value._tag === "Span") {
              parent.value.attribute("auth.collection", auth?.collection ?? "")
            }
          })
          return yield* Effect.catchCause(body(col, ctx, req, params), (cause) => {
            const failure = Cause.findErrorOption(cause)
            if (Option.isSome(failure)) {
              return Effect.succeed(failure.value)
            }
            return Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "internal" }, { status: 500 }))
          })
        }).pipe(
          // Request-path spans opt out of stack capture (`{ captureStackTrace: false }`
          // as the third argument): the captured stack is never exported, and taking
          // it on every request costs measurable CPU. The other request-path spans
          // here and in the repository/cache/hook layers do the same.
          withSpanWhenEnabled(
            "http.handler",
            { kind: "server", attributes: { collection: col.name, operation } },
            { captureStackTrace: false }
          )
        )
      )
    })
  }

  function resolveAuth(req: HttpServerRequest.HttpServerRequest) {
    const token = extractToken(req)

    return Effect.gen(function* () {
      const annotate = (key: string, value: string | boolean) =>
        annotateCurrentSpanWhenEnabled((span) => span.attribute(key, value))

      if (token === null) {
        yield* annotate("auth.result", "anonymous")
        return undefined
      }

      // Single fail-closed auth decision shared with `requireApiAuth` and the
      // file-token mint route: session typ + jti deny-list + record existence +
      // `pwf` credential binding + generation check.
      const auth = yield* authenticateSession(token, isAuthCol).pipe(
        withSpanWhenEnabled("http.session-auth", { kind: "internal" }, { captureStackTrace: false })
      )
      if (auth === undefined) {
        yield* annotate("auth.result", "invalid_token")
        return undefined
      }

      yield* annotate("auth.result", "authenticated")
      yield* annotate("auth.collection", auth.collection)
      return { collection: auth.collection, record: auth.record }
    }).pipe(withSpanWhenEnabled("http.auth", { kind: "internal" }, { captureStackTrace: false }))
  }

  const listRoute = collectionRoute("list", (col, ctx) =>
    Effect.gen(function* () {
      const svc = yield* CollectionService
      const filter = yield* parseFilterParam(ctx.query, col.schema, col.name).pipe(catchCollectionErrors)
      const sort = parseSortParam(ctx.query, col.schema)
      const { cursor, limit } = parsePaginationParam(ctx.query)
      const select = parseSelectParam(ctx.query)
      const expand = parseExpandParam(ctx.query)
      const list = yield* svc
        .list(col, cursor, limit, ctx, filter ?? undefined, sort ?? undefined, select, expand)
        .pipe(catchCollectionErrors)
      return HttpServerResponse.jsonUnsafe(list, { status: 200 })
    })
  )

  const createRoute = collectionRoute("create", (col, ctx, req) =>
    Effect.gen(function* () {
      const { body, uploadedKeys } = yield* getBody(req, col, limits).pipe(catchCollectionErrors)
      const svc = yield* CollectionService
      const record = yield* svc
        .create(col, body, ctx)
        .pipe(cleanupOnPreWriteRejection(uploadedKeys), catchCollectionErrors)

      const verificationResponse = Effect.gen(function* () {
        const email = yield* EmailService
        const address = record["email"]
        if (!email.enabled || typeof address !== "string") return null
        const verification = yield* requestEmailVerification(col, address, clientIp(req)).pipe(
          Effect.map((result) => ({ kind: "issued" as const, ...result })),
          Effect.catchTags({
            RateLimitedError: (error) =>
              Effect.succeed({
                kind: "deferred" as const,
                retryAfterSeconds: error.retryAfterSeconds
              }),
            RateLimitUnavailableError: () => Effect.succeed({ kind: "deferred" as const }),
            EmailNotConfiguredError: () => Effect.succeed({ kind: "deferred" as const }),
            EmailFlowDisabledError: () => Effect.succeed({ kind: "deferred" as const })
          }),
          Effect.mapError(() => HttpServerResponse.jsonUnsafe({ error: "internal_error" }, { status: 500 }))
        )
        if (verification.kind === "issued") {
          return HttpServerResponse.jsonUnsafe(
            {
              ...record,
              emailVerification: {
                challengeId: verification.challengeId,
                expiresAt: verification.expiresAt
              }
            },
            { status: 201 }
          )
        }
        const retryAfterSeconds = "retryAfterSeconds" in verification ? verification.retryAfterSeconds : undefined
        return HttpServerResponse.jsonUnsafe(
          {
            ...record,
            verificationDeferred: true,
            ...(retryAfterSeconds === undefined ? {} : { verificationRetryAfterSeconds: retryAfterSeconds })
          },
          { status: 201 }
        )
      })

      if (col.schema["x-collection-kind"] === "auth" && ctx.admin !== true && emailOptionsOf(col).verification) {
        const verification = yield* verificationResponse
        if (verification !== null) return verification
      }
      return HttpServerResponse.jsonUnsafe(record, { status: 201 })
    })
  )

  /**
   * `POST /api/collections/:name/bulk` — create up to `MAX_BULK_RECORDS`
   * records in a single transaction.
   *
   * Auth-collection email-verification challenges are not issued for bulk
   * creates (unlike a single create): a batch is a data-import/seed operation,
   * not an interactive signup. Every other create semantic — rules, credential
   * checks, password hashing, hidden-field stripping — is applied per record by
   * `CollectionService.createMany`, and any failure rolls the whole batch back.
   */
  const bulkCreateRoute = collectionRoute("bulk-create", (col, ctx, req) =>
    Effect.gen(function* () {
      const raw = yield* readJsonBody(req, col).pipe(catchCollectionErrors)
      const body = yield* Schema.decodeUnknownEffect(BulkCreateBodySchema)(raw).pipe(
        Effect.mapError(
          () =>
            new ValidationError({
              collection: col.name,
              issues: ['Body must be an object with a "records" array']
            })
        ),
        catchCollectionErrors
      )
      if (body.records.length === 0) {
        return yield* new ValidationError({
          collection: col.name,
          issues: ["records must not be empty"]
        }).pipe(catchCollectionErrors)
      }
      if (body.records.length > MAX_BULK_RECORDS) {
        return yield* new ValidationError({
          collection: col.name,
          issues: [`Batch size ${body.records.length} exceeds the ${MAX_BULK_RECORDS} record limit`]
        }).pipe(catchCollectionErrors)
      }
      if (limits?.rejectFileStrings === true) {
        yield* Effect.forEach(body.records, (record) => rejectFileFieldStrings(col, record)).pipe(
          Effect.asVoid,
          catchCollectionErrors
        )
      }
      const svc = yield* CollectionService
      const records = yield* svc.createMany(col, body.records, ctx).pipe(catchCollectionErrors)
      return HttpServerResponse.jsonUnsafe({ records }, { status: 201 })
    })
  )

  /**
   * `PATCH /api/collections/:name/bulk` — update up to `MAX_BULK_RECORDS`
   * records in one transaction, 200 `{ records }` in input order.
   *
   * Each entry is `{ id, data }` and runs the normal `update` path, so rules are
   * evaluated against the effective post-write row. A missing id, denied rule or
   * invalid patch rolls the whole batch back.
   */
  const bulkUpdateRoute = collectionRoute("bulk-update", (col, ctx, req) =>
    Effect.gen(function* () {
      const raw = yield* readJsonBody(req, col).pipe(catchCollectionErrors)
      const body = yield* Schema.decodeUnknownEffect(BulkUpdateBodySchema)(raw).pipe(
        Effect.mapError(
          () =>
            new ValidationError({
              collection: col.name,
              issues: ['Body must be { "records": [{ "id": string, "data": {...} }] }']
            })
        ),
        catchCollectionErrors
      )
      yield* validateBulkIds(
        col.name,
        "records",
        body.records.map((record) => record.id)
      ).pipe(catchCollectionErrors)
      if (limits?.rejectFileStrings === true) {
        yield* Effect.forEach(body.records, (record) => rejectFileFieldStrings(col, record.data)).pipe(
          Effect.asVoid,
          catchCollectionErrors
        )
      }
      const svc = yield* CollectionService
      const records = yield* svc.updateMany(col, body.records, ctx).pipe(catchCollectionErrors)
      return HttpServerResponse.jsonUnsafe({ records }, { status: 200 })
    })
  )

  /**
   * `DELETE /api/collections/:name/bulk` — delete up to `MAX_BULK_RECORDS`
   * records in one transaction, 200 `{ ids }` in input order.
   *
   * The JSON body (`{ ids }`) is intentional — see `BulkDeleteBodySchema`. A
   * missing id or denied rule rolls the whole batch back, so `ids` is exactly the
   * set of rows removed.
   */
  const bulkDeleteRoute = collectionRoute("bulk-delete", (col, ctx, req) =>
    Effect.gen(function* () {
      const raw = yield* readJsonBody(req, col).pipe(catchCollectionErrors)
      const body = yield* Schema.decodeUnknownEffect(BulkDeleteBodySchema)(raw).pipe(
        Effect.mapError(
          () =>
            new ValidationError({
              collection: col.name,
              issues: ['Body must be { "ids": string[] }']
            })
        ),
        catchCollectionErrors
      )
      yield* validateBulkIds(col.name, "ids", body.ids).pipe(catchCollectionErrors)
      const svc = yield* CollectionService
      const ids = yield* svc.deleteMany(col, body.ids, ctx).pipe(catchCollectionErrors)
      return HttpServerResponse.jsonUnsafe({ ids }, { status: 200 })
    })
  )

  const viewRoute = collectionRoute("view", (col, ctx, _req, params) => {
    const id = params["id"]
    if (id === undefined) {
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe({ error: "not_found", message: "Missing id" }, { status: 404 })
      )
    }
    const select = parseSelectParam(ctx.query)
    const expand = parseExpandParam(ctx.query)
    return Effect.gen(function* () {
      const svc = yield* CollectionService
      const record = yield* svc.view(col, id, ctx, select, expand).pipe(catchCollectionErrors)
      return HttpServerResponse.jsonUnsafe(record, { status: 200 })
    })
  })

  const updateRoute = collectionRoute("update", (col, ctx, req, params) => {
    const id = params["id"]
    if (id === undefined) {
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe({ error: "not_found", message: "Missing id" }, { status: 404 })
      )
    }
    return Effect.gen(function* () {
      const { body, uploadedKeys } = yield* getBody(req, col, limits).pipe(catchCollectionErrors)
      const svc = yield* CollectionService
      const record = yield* svc
        .update(col, id, body, ctx)
        .pipe(cleanupOnPreWriteRejection(uploadedKeys), catchCollectionErrors)
      return HttpServerResponse.jsonUnsafe(record, { status: 200 })
    })
  })

  const deleteRoute = collectionRoute("delete", (col, ctx, _req, params) => {
    const id = params["id"]
    if (id === undefined) {
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe({ error: "not_found", message: "Missing id" }, { status: 404 })
      )
    }
    return Effect.gen(function* () {
      const svc = yield* CollectionService
      yield* svc.delete(col, id, ctx).pipe(catchCollectionErrors)
      return HttpServerResponse.empty({ status: 204 })
    })
  })

  const authRoute = collectionRoute("auth", (col, _ctx, req) =>
    Effect.gen(function* () {
      if (col.schema["x-collection-kind"] !== "auth") {
        return HttpServerResponse.jsonUnsafe({ error: "read_only" }, { status: 405 })
      }
      const { email, password } = yield* req.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(AuthBodySchema)),
        Effect.mapError(() =>
          HttpServerResponse.jsonUnsafe(
            { error: "validation_failed", issues: ["email and password are required"] },
            { status: 422 }
          )
        )
      )
      // Charge the login budget before the user lookup and password check.
      // This fails closed on a store outage and does not reveal whether the
      // submitted address exists.
      yield* consumeLoginRequestLimits(email, clientIp(req)).pipe(catchAuthEmailErrors)
      const repo = yield* Repository
      const dialect = yield* Dialect
      const rows = yield* repo
        .viewFilter(col.name, {
          where: fieldEqualsClause("email", email, dialect.quoteIdentifier)
        })
        .pipe(Effect.orElseSucceed(() => []))
      if (rows.length === 0) {
        return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
      }
      const fullRow = rows[0]
      const storedHash = fullRow["password"]
      if (typeof storedHash !== "string") {
        return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
      }
      const rid = fullRow["id"]
      if (typeof rid !== "string") {
        return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
      }
      const valid = yield* verifyPassword(password, storedHash).pipe(Effect.orElseSucceed(() => false))
      if (!valid) {
        return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
      }
      // Opportunistically upgrade a legacy scrypt row to the platform's current
      // hash (Argon2id on Bun). The returned row carries the effective hash so
      // the newly minted `pwf` claim matches what is stored.
      const effectiveRow = yield* maybeRehashPassword(col.name, fullRow, password)
      const options = emailOptionsOf(col)
      if (options.loginOtp === "required") {
        const email = yield* EmailService
        if (!email.enabled) {
          return HttpServerResponse.jsonUnsafe({ error: "email_not_configured" }, { status: 503 })
        }
        const address = effectiveRow["email"]
        if (typeof address !== "string") {
          return HttpServerResponse.jsonUnsafe({ error: "internal" }, { status: 500 })
        }
        const challenge = yield* issueLoginOtp(col, effectiveRow, clientIp(req), address).pipe(
          catchAuthEmailErrors,
          Effect.catch((response) => Effect.succeed(response))
        )
        if ("id" in challenge) {
          return HttpServerResponse.jsonUnsafe(
            {
              otpRequired: true,
              challengeId: challenge.id,
              expiresAt: new Date(challenge.expiresAt).toISOString()
            },
            { status: 200 }
          )
        }
        return challenge
      }

      const session = yield* mintSessionFromAuth(col, effectiveRow).pipe(
        Effect.mapError(() => HttpServerResponse.jsonUnsafe({ error: "internal" }, { status: 500 }))
      )
      yield* Effect.ignoreCause(sendLoginAlert(col, effectiveRow, req))
      return HttpServerResponse.jsonUnsafe({ token: session.token, record: session.record }, { status: 200 }).pipe(
        HttpServerResponse.setCookieUnsafe("mira_token", session.token, {
          httpOnly: true,
          sameSite: "strict",
          path: "/",
          maxAge: Duration.hours(72)
        })
      )
    })
  )

  const authConfigRoute = collectionRoute("auth-config", (col) =>
    Effect.gen(function* () {
      if (col.schema["x-collection-kind"] !== "auth") {
        return HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 })
      }
      const email = yield* EmailService
      return HttpServerResponse.jsonUnsafe({
        collection: col.name,
        emailConfigured: email.enabled,
        email: emailOptionsOf(col)
      })
    })
  )

  const passwordResetRequestRoute = collectionRoute("password-reset-request", (col, _ctx, req) =>
    Effect.gen(function* () {
      const { email } = yield* decodeEmailBody(req)
      yield* requestPasswordReset(col, email, clientIp(req)).pipe(catchAuthEmailErrors)
      return HttpServerResponse.jsonUnsafe(
        { message: "If the address exists, a reset link has been sent." },
        { status: 202 }
      )
    })
  )

  const passwordResetRoute = collectionRoute("password-reset", (col, _ctx, req) =>
    Effect.gen(function* () {
      const body = yield* decodeBody(req, ResetBodySchema)
      if (body.password !== body.passwordConfirm) {
        return HttpServerResponse.jsonUnsafe(
          { error: "validation_failed", issues: ["passwordConfirm must match password"] },
          { status: 422 }
        )
      }
      yield* resetPassword(col, body.token, body.password).pipe(catchAuthEmailErrors)
      return HttpServerResponse.jsonUnsafe({ ok: true }, { status: 200 })
    })
  )

  const verifyEmailRequestRoute = collectionRoute("verify-email-request", (col, _ctx, req) =>
    Effect.gen(function* () {
      const { email } = yield* decodeEmailBody(req)
      const result = yield* requestEmailVerification(col, email, clientIp(req)).pipe(catchAuthEmailErrors)
      return HttpServerResponse.jsonUnsafe(result, { status: 202 })
    })
  )

  const verifyEmailRoute = collectionRoute("verify-email", (col, _ctx, req) =>
    Effect.gen(function* () {
      const body = yield* decodeBody(req, CodeBodySchema)
      yield* verifyEmail(col, body.challengeId, body.code).pipe(catchAuthEmailErrors)
      return HttpServerResponse.jsonUnsafe({ verified: true }, { status: 200 })
    })
  )

  const requestEmailChangeRoute = collectionRoute("request-email-change", (col, ctx, req) =>
    Effect.gen(function* () {
      if (col.schema["x-collection-kind"] !== "auth") {
        return HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 })
      }
      const auth = ctx.auth
      if (auth === undefined) {
        return HttpServerResponse.jsonUnsafe({ error: "unauthorized" }, { status: 401 })
      }
      if (auth.collection !== col.name) {
        return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
      }
      const body = yield* decodeEmailChangeBody(req)
      yield* requestEmailChange(col, auth.record, body.newEmail, body.oldPassword, clientIp(req)).pipe(
        catchAuthEmailErrors
      )
      return HttpServerResponse.jsonUnsafe(
        { message: "If the address can be changed, a confirmation link has been sent." },
        { status: 202 }
      )
    })
  )

  const confirmEmailChangeRoute = collectionRoute("confirm-email-change", (col, _ctx, req) =>
    Effect.gen(function* () {
      if (col.schema["x-collection-kind"] !== "auth") {
        return HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 })
      }
      const body = yield* decodeBody(req, ConfirmEmailChangeSchema)
      const result = yield* confirmEmailChange(col, body.token).pipe(catchAuthEmailErrors)
      return HttpServerResponse.jsonUnsafe(result, { status: 200 }).pipe(
        HttpServerResponse.setCookieUnsafe("mira_token", "", {
          httpOnly: true,
          sameSite: "strict",
          path: "/",
          maxAge: Duration.zero
        })
      )
    })
  )

  const passwordlessRequestRoute = collectionRoute("passwordless-request", (col, _ctx, req) =>
    Effect.gen(function* () {
      const { email } = yield* decodeEmailBody(req)
      const result = yield* requestPasswordlessLogin(col, email, clientIp(req)).pipe(catchAuthEmailErrors)
      return HttpServerResponse.jsonUnsafe(result, { status: 202 })
    })
  )

  const passwordlessLoginRoute = collectionRoute("passwordless-login", (col, _ctx, req) =>
    Effect.gen(function* () {
      const body = yield* decodeBody(req, CodeBodySchema)
      const session = yield* loginWithPasswordless(col, body.challengeId, body.code).pipe(catchAuthEmailErrors)
      yield* Effect.ignoreCause(sendLoginAlert(col, session.raw, req))
      return HttpServerResponse.jsonUnsafe({ token: session.token, record: session.record }, { status: 200 }).pipe(
        HttpServerResponse.setCookieUnsafe("mira_token", session.token, {
          httpOnly: true,
          sameSite: "strict",
          path: "/",
          maxAge: Duration.hours(72)
        })
      )
    })
  )

  const loginOtpVerifyRoute = collectionRoute("login-otp-verify", (col, _ctx, req) =>
    Effect.gen(function* () {
      const body = yield* decodeBody(req, CodeBodySchema)
      const session = yield* verifyLoginOtp(col, body.challengeId, body.code).pipe(catchAuthEmailErrors)
      yield* Effect.ignoreCause(sendLoginAlert(col, session.raw, req))
      return HttpServerResponse.jsonUnsafe({ token: session.token, record: session.record }, { status: 200 }).pipe(
        HttpServerResponse.setCookieUnsafe("mira_token", session.token, {
          httpOnly: true,
          sameSite: "strict",
          path: "/",
          maxAge: Duration.hours(72)
        })
      )
    })
  )

  const resendLoginOtpRoute = collectionRoute("login-otp-resend", (col, _ctx, req) =>
    Effect.gen(function* () {
      const body = yield* decodeBody(req, Schema.Struct({ challengeId: Schema.String }))
      const result = yield* resendLoginOtp(col, body.challengeId, clientIp(req)).pipe(catchAuthEmailErrors)
      return HttpServerResponse.jsonUnsafe(
        { challengeId: result.id, expiresAt: new Date(result.expiresAt).toISOString() },
        { status: 202 }
      )
    })
  )

  const logoutRoute = Effect.flatMap(HttpServerRequest.HttpServerRequest, (req) => {
    const clearCookie = HttpServerResponse.empty({ status: 204 }).pipe(
      HttpServerResponse.setCookieUnsafe("mira_token", "", {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
        maxAge: Duration.zero
      })
    )
    const token = extractToken(req)
    if (token === null) {
      return Effect.succeed(clearCookie)
    }
    return Effect.gen(function* () {
      const config = yield* AppConfig
      const jwtSecret = Redacted.value(config.jwtSecret)
      const payload = yield* verifyJwt(token, jwtSecret).pipe(Effect.orElseSucceed(() => undefined))
      if (payload !== undefined && payload.jti !== null) {
        const expiresAtMs = payload.exp !== null ? payload.exp * 1000 : Date.now() + 72 * 60 * 60 * 1000
        const store = yield* TokenStore
        // Best-effort: a store failure must not stop the cookie from clearing.
        yield* store.revoke(payload.jti, expiresAtMs).pipe(Effect.orElseSucceed(() => undefined))
      }
      return clearCookie
    })
  })

  /**
   * "Log out everywhere": bump the per-user generation so every token minted
   * before this call (on any instance) is rejected by the `gen` check, then
   * clear the presented cookie.
   */
  const logoutAllRoute = Effect.flatMap(HttpServerRequest.HttpServerRequest, (req) => {
    const clearCookie = HttpServerResponse.empty({ status: 204 }).pipe(
      HttpServerResponse.setCookieUnsafe("mira_token", "", {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
        maxAge: Duration.zero
      })
    )
    return Effect.gen(function* () {
      const auth = yield* authenticateSession(extractToken(req), isAuthCol)
      if (auth === undefined) {
        return HttpServerResponse.jsonUnsafe({ error: "unauthorized" }, { status: 401 })
      }
      const userId = auth.record["id"]
      if (typeof userId !== "string") {
        return HttpServerResponse.jsonUnsafe({ error: "unauthorized" }, { status: 401 })
      }
      const store = yield* TokenStore
      yield* store.bumpGeneration(auth.collection, userId).pipe(Effect.orElseSucceed(() => undefined))
      return clearCookie
    }).pipe(
      withSpanWhenEnabled(
        "http.handler",
        { kind: "server", attributes: { operation: "logout_all" } },
        { captureStackTrace: false }
      )
    )
  })

  const meRoute = Effect.flatMap(HttpServerRequest.HttpServerRequest, (req) =>
    Effect.gen(function* () {
      const auth = yield* resolveAuth(req)
      yield* annotateCurrentSpanWhenEnabled((span) => {
        span.attribute("auth.result", auth !== undefined ? "authenticated" : "anonymous")
        span.attribute("auth.collection", auth?.collection ?? "")
        const parent = span.parent
        if (Option.isSome(parent) && parent.value._tag === "Span") {
          parent.value.attribute("auth.collection", auth?.collection ?? "")
        }
      })
      if (!auth) {
        return HttpServerResponse.jsonUnsafe({ error: "unauthorized" }, { status: 401 })
      }
      // `auth.record` is the full stored row (used as `ctx.auth` for rule
      // placeholders), so it is in storage form: booleans are `0`/`1` and hidden
      // fields (e.g. `password`) are present. Decode it the same way list/view do
      // and strip hidden fields before serialising to the client.
      const meCollection = collectionMap.get(auth.collection)
      if (meCollection === undefined) {
        return HttpServerResponse.jsonUnsafe({ error: "unauthorized" }, { status: 401 })
      }
      const dialect = yield* Dialect
      const publicRecord = yield* toPublicRecord(meCollection.schema, dialect.storesBooleanAsInteger, auth.record)
      return HttpServerResponse.jsonUnsafe({ collection: auth.collection, record: publicRecord }, { status: 200 })
    }).pipe(
      withSpanWhenEnabled(
        "http.handler",
        { kind: "server", attributes: { operation: "me" } },
        { captureStackTrace: false }
      )
    )
  )

  const fileServeRoute = makeFileServeRoute(collections, adminCollections, limits)
  const fileTokenRoute = makeFileTokenRoute(collections)
  const schemaRoute = requireApiAuth("schema", makeSchemaRoute(collections))

  function requireApiAuth<E, R>(operation: string, effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) {
    return Effect.gen(function* () {
      const req = yield* HttpServerRequest.HttpServerRequest
      const token = extractToken(req)

      const annotate = (key: string, value: string) =>
        annotateCurrentSpanWhenEnabled((span) => span.attribute(key, value))

      const gate = yield* Effect.gen(function* () {
        if (token === null) {
          yield* annotate("auth.result", "anonymous")
          return "unauthorized" as const
        }

        // Same fail-closed session decision as `resolveAuth`: a file token, a
        // revoked token, a token for a deleted user, a stale `pwf`, or a
        // pre-`logout-all` generation all land here as `undefined` → 401.
        const auth = yield* authenticateSession(token, isAuthCol).pipe(
          withSpanWhenEnabled("http.session-auth", { kind: "internal" }, { captureStackTrace: false })
        )
        if (auth === undefined) {
          yield* annotate("auth.result", "invalid_token")
          return "unauthorized" as const
        }

        // Privileged endpoints are admin-only.
        if (!adminSet.has(auth.collection)) {
          yield* annotate("auth.result", "forbidden")
          return "forbidden" as const
        }

        yield* annotate("auth.result", "authenticated")
        yield* annotate("auth.collection", auth.collection)
        yield* annotateCurrentSpanWhenEnabled((span) => {
          const parent = span.parent
          if (Option.isSome(parent) && parent.value._tag === "Span") {
            parent.value.attribute("auth.collection", auth.collection)
          }
        })
        return "ok" as const
      }).pipe(withSpanWhenEnabled("http.auth", { kind: "internal" }, { captureStackTrace: false }))

      if (gate === "forbidden") {
        return HttpServerResponse.jsonUnsafe({ error: "forbidden" }, { status: 403 })
      }
      if (gate === "unauthorized") {
        return HttpServerResponse.jsonUnsafe({ error: "unauthorized" }, { status: 401 })
      }

      return yield* effect.pipe(
        Effect.orElseSucceed(() => HttpServerResponse.jsonUnsafe({ error: "internal" }, { status: 500 }))
      )
    }).pipe(
      withSpanWhenEnabled("http.handler", { kind: "server", attributes: { operation } }, { captureStackTrace: false })
    )
  }

  const telemetryLogs = requireApiAuth("telemetry_logs", telemetryLogsRoute)
  const telemetrySpans = requireApiAuth("telemetry_spans", telemetrySpansRoute)

  return [
    HttpRouter.route("GET", "/api/collections/:name", listRoute),
    HttpRouter.route("POST", "/api/collections/:name", createRoute),
    HttpRouter.route("POST", "/api/collections/:name/bulk", bulkCreateRoute),
    // Bulk routes must precede `/:id` routes so `bulk` is never parsed as an id.
    HttpRouter.route("PATCH", "/api/collections/:name/bulk", bulkUpdateRoute),
    HttpRouter.route("DELETE", "/api/collections/:name/bulk", bulkDeleteRoute),
    HttpRouter.route("GET", "/api/collections/:name/:id", viewRoute),
    HttpRouter.route("PATCH", "/api/collections/:name/:id", updateRoute),
    HttpRouter.route("DELETE", "/api/collections/:name/:id", deleteRoute),
    ...(enabled.auth
      ? [
          HttpRouter.route("POST", "/api/collections/:name/auth-with-password", authRoute),
          HttpRouter.route("POST", "/api/auth/logout", logoutRoute),
          HttpRouter.route("POST", "/api/auth/logout-all", logoutAllRoute),
          HttpRouter.route("GET", "/api/auth/me", meRoute)
        ]
      : []),
    ...(enabled.emailAuth
      ? [
          HttpRouter.route("POST", "/api/collections/:name/auth-with-password/verify-otp", loginOtpVerifyRoute),
          HttpRouter.route("POST", "/api/collections/:name/auth-with-password/resend-otp", resendLoginOtpRoute),
          HttpRouter.route("POST", "/api/collections/:name/auth-with-otp/request", passwordlessRequestRoute),
          HttpRouter.route("POST", "/api/collections/:name/auth-with-otp", passwordlessLoginRoute),
          HttpRouter.route("POST", "/api/collections/:name/verify-email/request", verifyEmailRequestRoute),
          HttpRouter.route("POST", "/api/collections/:name/verify-email", verifyEmailRoute),
          HttpRouter.route("POST", "/api/collections/:name/request-email-change", requestEmailChangeRoute),
          HttpRouter.route("POST", "/api/collections/:name/confirm-email-change", confirmEmailChangeRoute),
          HttpRouter.route("POST", "/api/collections/:name/password-reset/request", passwordResetRequestRoute),
          HttpRouter.route("POST", "/api/collections/:name/password-reset", passwordResetRoute),
          HttpRouter.route("GET", "/api/collections/:name/auth-config", authConfigRoute)
        ]
      : []),
    ...(enabled.files
      ? [
          HttpRouter.route("GET", "/api/files/:collection/:id/:filename", fileServeRoute),
          HttpRouter.route("POST", "/api/files/token", fileTokenRoute)
        ]
      : []),
    ...(enabled.adminRoutes ? [HttpRouter.route("GET", "/api/_schema", schemaRoute)] : []),
    ...(enabled.telemetryRoutes
      ? [
          HttpRouter.route("GET", "/api/_telemetry/logs", telemetryLogs),
          HttpRouter.route("GET", "/api/_telemetry/spans", telemetrySpans)
        ]
      : [])
  ]
}
