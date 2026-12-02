/**
 * Small, runtime-neutral byte encoders.
 *
 * The server used to rely on `Buffer` for record ids and the generated JWT
 * secret. `Buffer` does not exist in a browser worker, so the boot path uses
 * these implementations instead. They are pure functions over `Uint8Array`
 * and work on Node, Bun, and browsers without a runtime check.
 */

const HEX_ALPHABET = "0123456789abcdef"

/** Lowercase hexadecimal encoding. */
export const bytesToHex = (bytes: Uint8Array): string => {
  let out = ""
  for (const byte of bytes) {
    out += HEX_ALPHABET[byte >> 4] + HEX_ALPHABET[byte & 0x0f]
  }
  return out
}

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

/** Unpadded base64url encoding, suitable for ids and URL-safe tokens. */
export const bytesToBase64Url = (bytes: Uint8Array): string => {
  let out = ""
  let index = 0
  for (; index + 2 < bytes.length; index += 3) {
    const value = (bytes[index] << 16) | (bytes[index + 1] << 8) | bytes[index + 2]
    out += BASE64URL_ALPHABET[(value >> 18) & 0x3f]
    out += BASE64URL_ALPHABET[(value >> 12) & 0x3f]
    out += BASE64URL_ALPHABET[(value >> 6) & 0x3f]
    out += BASE64URL_ALPHABET[value & 0x3f]
  }
  const remaining = bytes.length - index
  if (remaining === 1) {
    const value = bytes[index] << 16
    out += BASE64URL_ALPHABET[(value >> 18) & 0x3f]
    out += BASE64URL_ALPHABET[(value >> 12) & 0x3f]
  } else if (remaining === 2) {
    const value = (bytes[index] << 16) | (bytes[index + 1] << 8)
    out += BASE64URL_ALPHABET[(value >> 18) & 0x3f]
    out += BASE64URL_ALPHABET[(value >> 12) & 0x3f]
    out += BASE64URL_ALPHABET[(value >> 6) & 0x3f]
  }
  return out
}
