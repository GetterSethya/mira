import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { Context, Data, Effect, Option, Redacted } from "effect"
import type { SqlError } from "effect/sql"
import * as jose from "jose"

import { toPublicRecord } from "@/collection-service/decode.js"
import { idClause } from "@/collection-service/where.js"
import { AppConfig } from "@/config/index.js"
import { hmacSha256Base64 } from "@/crypto/hash.js"
import { Dialect } from "@/dialect/dialect.js"
import { Repository } from "@/repository/repository.js"
import type { RepoRecord } from "@/repository/types.js"

import { TokenStore } from "./token-store.js"

export type JwtPayload = { sub: string; col: string }
export type FileTokenPayload = { sub: string; col: string; filecol: string }
export type VerifiedJwt = {
  sub: string
  col: string
  jti: string | null
  exp: number | null
  /** Credential binding: base64 HMAC-SHA-256 of the stored password hash. */
  pwf: string | null
  /** Per-user generation at mint time (invalidation epoch). */
  gen: number | null
}

/** Options for minting a session token bound to the user's current credential. */
export interface SessionTokenOptions {
  /** `pwf` — base64 HMAC-SHA-256 of the user's stored password hash. */
  pwf?: string
  /** Generation the token belongs to (see `TokenStore.currentGeneration`). */
  gen?: number
}

export class AuthError extends Data.TaggedError("AuthError")<{ reason: string }> {}

export class AuthService extends Context.Service<
  AuthService,
  {
    hashPassword(plain: string): Effect.Effect<string>
    verifyPassword(plain: string, stored: string): Effect.Effect<boolean>
    /**
     * Whether a successfully verified stored hash should be upgraded.
     * Optional so existing custom `AuthService` layers keep compiling; a
     * missing method means "never rehash".
     */
    needsRehash?(stored: string): boolean
  }
>()("AuthService") {}

export const hashPassword = (plain: string) => Effect.flatMap(AuthService, (auth) => auth.hashPassword(plain))

export const verifyPassword = (plain: string, stored: string) =>
  Effect.flatMap(AuthService, (auth) => auth.verifyPassword(plain, stored))

const encodeSecret = (secret: string) => new TextEncoder().encode(secret)

const signSessionJwt = (
  payload: JwtPayload,
  secret: string,
  options: SessionTokenOptions | undefined
) => {
  const claims: Record<string, unknown> = {
    sub: payload.sub,
    col: payload.col,
    typ: "session"
  }
  if (options?.pwf !== undefined) claims["pwf"] = options.pwf
  if (options?.gen !== undefined) claims["gen"] = options.gen
  return new jose.SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("72h")
    .setJti(crypto.randomUUID())
    .sign(encodeSecret(secret))
}

const signFileJwt = (payload: FileTokenPayload, secret: string) =>
  new jose.SignJWT({ sub: payload.sub, col: payload.col, filecol: payload.filecol, typ: "file" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(encodeSecret(secret))

const decodeFileClaims = (payload: jose.JWTPayload): FileTokenPayload => {
  if (payload["typ"] !== "file") {
    throw new Error("Not a file token")
  }
  const sub = payload.sub
  const col = payload["col"]
  const filecol = payload["filecol"]
  if (typeof sub !== "string" || typeof col !== "string" || typeof filecol !== "string") {
    throw new Error("Missing sub, col, or filecol in file token")
  }
  return { sub, col, filecol }
}

const decodeSessionClaims = (payload: jose.JWTPayload): VerifiedJwt => {
  if (payload["typ"] !== "session") {
    throw new Error("Not a session token")
  }
  const sub = payload.sub
  const col = payload["col"]
  if (typeof sub !== "string" || typeof col !== "string") {
    throw new Error("Missing sub or col in JWT")
  }
  const jti = typeof payload["jti"] === "string" ? payload["jti"] : null
  const exp = typeof payload.exp === "number" ? payload.exp : null
  const pwf = typeof payload["pwf"] === "string" ? payload["pwf"] : null
  const gen = typeof payload["gen"] === "number" ? payload["gen"] : null
  return { sub, col, jti, exp, pwf, gen }
}

const verifyAndDecode = <A>(
  token: string,
  secret: string,
  decodeClaims: (payload: jose.JWTPayload) => A
) =>
  Effect.gen(function* () {
    const verified = yield* Effect.tryPromise({
      try: () => jose.jwtVerify(token, encodeSecret(secret)),
      catch: (e) => new AuthError({ reason: String(e) })
    })
    return yield* Effect.try({
      try: () => decodeClaims(verified.payload),
      catch: (e) => new AuthError({ reason: String(e) })
    })
  })

export function signJwt(payload: JwtPayload, secret: string, options?: SessionTokenOptions) {
  return Effect.tryPromise({
    try: () => signSessionJwt(payload, secret, options),
    catch: (e) => new AuthError({ reason: String(e) })
  })
}

export function signFileToken(payload: FileTokenPayload, secret: string) {
  return Effect.tryPromise({
    try: () => signFileJwt(payload, secret),
    catch: (e) => new AuthError({ reason: String(e) })
  })
}

export function verifyFileToken(token: string, secret: string) {
  return verifyAndDecode(token, secret, decodeFileClaims)
}

export function verifyJwt(token: string, secret: string) {
  return verifyAndDecode(token, secret, decodeSessionClaims)
}

// ---------------------------------------------------------------------------
// Credential binding (`pwf`) — binds a session token to the stored password hash
// ---------------------------------------------------------------------------

/**
 * Compute the `pwf` claim: a base64 HMAC-SHA-256 of the user's **stored**
 * password hash, keyed by the JWT secret.
 *
 * A token carrying `pwf` is only accepted while the record's stored hash hashes
 * to the same value, so a password change invalidates previously minted tokens
 * (including the current session).
 *
 * Uses the shared hash helper: `Bun.CryptoHasher` on Bun, WebCrypto elsewhere.
 * No `node:crypto` dependency, so the auth module stays platform-agnostic.
 */
export function computePwf(
  storedHash: string,
  secret: string
): Effect.Effect<string, AuthError> {
  return hmacSha256Base64(secret, storedHash).pipe(
    Effect.mapError((error) => new AuthError({ reason: `pwf computation failed: ${error.message}` }))
  )
}

/**
 * Upgrade a stored password hash after a successful login when the platform's
 * `AuthService` says the current row uses a legacy format (scrypt on Bun).
 *
 * Best-effort: a hash or write failure logs and keeps the old row instead of
 * blocking the login. The returned record carries the effective hash so the
 * newly minted `pwf` claim matches the stored value.
 */
export const maybeRehashPassword = (
  collection: string,
  record: RepoRecord,
  plainPassword: string
): Effect.Effect<RepoRecord, never, AuthService | Repository> =>
  Effect.gen(function* () {
    const stored = record["password"]
    const id = record["id"]
    if (typeof stored !== "string" || typeof id !== "string") return record

    const auth = yield* AuthService
    if (auth.needsRehash?.(stored) !== true) return record

    const rehashed = yield* auth.hashPassword(plainPassword).pipe(
      Effect.catchCause(() =>
        Effect.logWarning("auth.rehash_failed", { collection, stage: "hash" }).pipe(
          Effect.as(null)
        )
      )
    )
    if (rehashed === null) return record

    const repo = yield* Repository
    const updated = yield* repo.update(collection, id, { password: rehashed }).pipe(
      Effect.map(Option.isSome),
      Effect.catchCause(() =>
        Effect.logWarning("auth.rehash_failed", { collection, stage: "update" }).pipe(
          Effect.as(false)
        )
      )
    )
    return updated ? { ...record, password: rehashed } : record
  })

/** Constant-time string compare (both inputs are fixed-length HMAC outputs). */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

// ---------------------------------------------------------------------------
// One shared, fail-closed session-authentication helper
// ---------------------------------------------------------------------------

/** A successfully authenticated session: the auth collection and its stored row. */
export interface SessionAuth {
  collection: string
  record: RepoRecord
}

/**
 * Mints a session token from a stored auth row. Used by password login, login
 * OTP and passwordless login so every path binds `pwf` and `gen` the same way.
 */
export const mintSession = (
  collection: AnyCollectionDef,
  record: RepoRecord
): Effect.Effect<
  { token: string; record: RepoRecord; raw: RepoRecord },
  AuthError | SqlError.SqlError,
  AppConfig | Dialect
> =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    const jwtSecret = Redacted.value(config.jwtSecret)
    const storedHash = record["password"]
    if (typeof storedHash !== "string") {
      return yield* new AuthError({ reason: "Account has no stored password hash" })
    }
    const id = record["id"]
    if (typeof id !== "string") {
      return yield* new AuthError({ reason: "Account has no id" })
    }
    const pwf = yield* computePwf(storedHash, jwtSecret)
    const store = yield* TokenStore
    const gen = yield* store.currentGeneration(collection.name, id)
    const token = yield* signJwt({ sub: id, col: collection.name }, jwtSecret, { pwf, gen })
    const dialect = yield* Dialect
    const publicRecord = yield* toPublicRecord(
      collection.schema,
      dialect.storesBooleanAsInteger,
      record
    )
    return { token, record: publicRecord, raw: record }
  })

/**
 * The single auth decision used by `resolveAuth`, `requireApiAuth` **and** the
 * file-token mint route. Fail-closed throughout:
 *
 * 1. extract token (already done by the caller)
 * 2. `verifyJwt` — must be a `typ: "session"` token
 * 3. deny if the `jti` is revoked
 * 4. load the auth record — it must still exist
 * 5. verify `pwf` matches the record's stored password hash (constant time)
 * 6. verify `gen` matches the user's current generation
 *
 * A `SqlError` from `TokenStore` **denies** — it never falls through as
 * authenticated. The same is true of any other unexpected failure in this path.
 */
export function authenticateSession(
  rawToken: string | null,
  isAuthCollection: (name: string) => boolean
): Effect.Effect<SessionAuth | undefined, never, AppConfig | Repository | Dialect> {
  return Effect.gen(function* () {
    if (rawToken === null) return undefined

    const config = yield* AppConfig
    const dialect = yield* Dialect
    const jwtSecret = Redacted.value(config.jwtSecret)

    const payload = yield* verifyJwt(rawToken, jwtSecret).pipe(Effect.orElseSucceed(() => undefined))
    if (payload === undefined) return undefined

    const store = yield* TokenStore
    if (payload.jti !== null) {
      // `orElseSucceed(true)` = fail closed: a store error denies.
      const revoked = yield* store.isRevoked(payload.jti).pipe(Effect.orElseSucceed(() => true))
      if (revoked) return undefined
    }

    if (!isAuthCollection(payload.col)) return undefined

    const repo = yield* Repository
    const rows = yield* repo
      .viewFilter(payload.col, { where: idClause(payload.sub, dialect.quoteIdentifier) })
      .pipe(Effect.orElseSucceed(() => []))
    if (rows.length === 0) return undefined
    const record = rows[0]

    // Credential binding: reject a token that lacks `pwf`, or whose `pwf` no
    // longer matches the record's stored hash (password changed since mint).
    const storedHash = record["password"]
    if (typeof storedHash !== "string") return undefined
    const expectedPwf = yield* computePwf(storedHash, jwtSecret).pipe(Effect.orElseSucceed(() => null))
    if (expectedPwf === null || payload.pwf === null) return undefined
    if (!constantTimeEqual(payload.pwf, expectedPwf)) return undefined

    // Generation check: rejects tokens minted before a "log out everywhere".
    const currentGen = yield* store
      .currentGeneration(payload.col, payload.sub)
      .pipe(Effect.orElseSucceed(() => null))
    if (currentGen === null) return undefined
    if ((payload.gen ?? 0) !== currentGen) return undefined

    return { collection: payload.col, record }
  })
}

/** Convenience predicate factory for a fixed collection set. */
export function isAuthCollectionName(
  collections: ReadonlyArray<AnyCollectionDef>
): (name: string) => boolean {
  const authNames = new Set(
    collections.filter((c) => c.schema["x-collection-kind"] === "auth").map((c) => c.name)
  )
  return (name) => authNames.has(name)
}
