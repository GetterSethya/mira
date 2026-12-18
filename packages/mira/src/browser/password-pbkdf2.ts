import { Effect } from "effect"

import { bytesToBase64Url } from "@/encoding/bytes.js"

/**
 * PBKDF2-SHA256 password adapter for the in-tab browser backend.
 *
 * Web Crypto provides PBKDF2 but not scrypt or Argon2id. The stored format is
 * versioned and browser-only:
 *
 * `pbkdf2-sha256$v=1$<iterations>$<salt>$<hash>`
 *
 * Salt is 16 bytes and the derived key is 32 bytes, both unpadded base64url.
 * The iteration floor is fixed (not tuned per device) and capped. A stored hash
 * outside the range is rejected rather than silently weakened.
 */

const SCHEME = "pbkdf2-sha256"
const VERSION = "v=1"
const SALT_BYTES = 16
const HASH_BYTES = 32
const MAX_PASSWORD_BYTES = 1_024

export const PBKDF2_FLOOR = 600_000
export const PBKDF2_CAP = 2_000_000

const encoder = new TextEncoder()

const fromBase64Url = (value: string): Uint8Array<ArrayBuffer> | undefined => {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return undefined
  const padded = value.replace(/-/g, "+").replace(/_/g, "/")
  const withPadding = padded.padEnd(Math.ceil(padded.length / 4) * 4, "=")
  try {
    const binary = atob(withPadding)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return undefined
  }
}

const derive = (
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number
): Effect.Effect<Uint8Array> =>
  Effect.gen(function* () {
    const key = yield* Effect.promise(() =>
      crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"])
    )
    const bits = yield* Effect.promise(() =>
      crypto.subtle.deriveBits(
        { name: "PBKDF2", hash: "SHA-256", salt, iterations },
        key,
        HASH_BYTES * 8
      )
    )
    return new Uint8Array(bits)
  })

const constantTimeEqual = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index] ^ right[index]
  }
  return difference === 0
}

interface ParsedHash {
  readonly iterations: number
  readonly salt: Uint8Array<ArrayBuffer>
  readonly hash: Uint8Array<ArrayBuffer>
}

const parseHash = (stored: string): ParsedHash | undefined => {
  const parts = stored.split("$")
  if (parts.length !== 5) return undefined
  const [scheme, version, iterationsText, saltText, hashText] = parts
  if (scheme !== SCHEME || version !== VERSION) return undefined
  if (!/^[0-9]{1,7}$/.test(iterationsText)) return undefined
  const iterations = Number(iterationsText)
  if (iterations < PBKDF2_FLOOR || iterations > PBKDF2_CAP) return undefined
  const salt = fromBase64Url(saltText)
  const hash = fromBase64Url(hashText)
  if (salt === undefined || hash === undefined) return undefined
  if (salt.length !== SALT_BYTES || hash.length !== HASH_BYTES) return undefined
  return { iterations, salt, hash }
}

const assertPasswordSize = (password: string): void => {
  if (encoder.encode(password).length > MAX_PASSWORD_BYTES) {
    throw new RangeError(`Password exceeds the ${MAX_PASSWORD_BYTES}-byte browser limit`)
  }
}

/** Hash a password with a fresh salt at the current floor. */
export const hashBrowserPassword = (password: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    assertPasswordSize(password)
    const salt = new Uint8Array(SALT_BYTES)
    crypto.getRandomValues(salt)
    const derived = yield* derive(password, salt, PBKDF2_FLOOR)
    return `${SCHEME}$${VERSION}$${PBKDF2_FLOOR}$${bytesToBase64Url(salt)}$${bytesToBase64Url(derived)}`
  })

/** Verify a stored browser hash. Malformed rows are rejected, never thrown. */
export const verifyBrowserPassword = (
  password: string,
  stored: string
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (encoder.encode(password).length > MAX_PASSWORD_BYTES) return false
    const parsed = parseHash(stored)
    if (parsed === undefined) return false
    const derived = yield* derive(password, parsed.salt, parsed.iterations).pipe(
      Effect.catchCause(() => Effect.succeed<Uint8Array | undefined>(undefined))
    )
    if (derived === undefined) return false
    return constantTimeEqual(derived, parsed.hash)
  })

/** Whether a verified hash should be rewritten because the floor moved. */
export const browserPasswordNeedsRehash = (stored: string): boolean => {
  const parsed = parseHash(stored)
  return parsed === undefined || parsed.iterations < PBKDF2_FLOOR
}

export const browserPasswordLayer = {
  hashPassword: (plain: string) => hashBrowserPassword(plain),
  verifyPassword: (plain: string, stored: string) => verifyBrowserPassword(plain, stored),
  needsRehash: (stored: string) => browserPasswordNeedsRehash(stored)
}
