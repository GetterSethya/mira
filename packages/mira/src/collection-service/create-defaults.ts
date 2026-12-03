import type { CollectionSchema, JsonSchemaProperty } from "@gettersethya/mira-client"

import type { RepoRecord } from "@/repository/types.js"

/**
 * Maps a declared default to the value the row encoder should receive.
 *
 * `undefined` means "do not materialize this default". That covers an absent
 * default, a value that does not match the property's scalar type, and a
 * boolean form the serializer would not have emitted, so a hand-written or
 * stored schema cannot turn an unsupported value into an insert failure.
 * `null` is preserved for a user field. A system column is `NOT NULL` even when
 * it is not required, so a null default there is skipped.
 */
function normalizeDefault(prop: JsonSchemaProperty): unknown {
  const value = prop.default
  if (value === undefined) return undefined
  if (value === null) return prop["x-system"] === true ? undefined : null
  switch (prop.type) {
    case "boolean":
      return normalizeBooleanDefault(value)
    case "integer":
      return typeof value === "number" && Number.isInteger(value) ? value : undefined
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? value : undefined
    case "string":
      if (typeof value !== "string") return undefined
      if (prop["x-kind"] === "literalText") {
        const literals = prop["x-literal"] ?? []
        return literals.includes(value) ? value : undefined
      }
      return value
    default:
      return undefined
  }
}

/**
 * The serializer accepts `true`, `false`, `0`, `1`, `"true"`, `"false"`,
 * `"0"`, and `"1"` for a boolean default. The row encoder only converts a real
 * boolean, so normalize every form here. Otherwise SQLite would store the text
 * `"true"` in an INTEGER column and the decoder would return a string.
 */
function normalizeBooleanDefault(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value
  if (value === 0) return false
  if (value === 1) return true
  if (typeof value !== "string") return undefined
  switch (value.toLowerCase()) {
    case "true":
    case "1":
      return true
    case "false":
    case "0":
      return false
    default:
      return undefined
  }
}

/**
 * The result of scanning a collection schema for create defaults.
 *
 * `skipped` names a property that declares a default the helper will not write,
 * such as a scalar mismatch or a prototype-mutating name. The service logs these
 * names at startup so a hand-written or stored schema does not silently keep the
 * old create/view mismatch.
 */
export interface CreateDefaults {
  readonly values: ReadonlyMap<string, unknown>
  readonly skipped: ReadonlyArray<string>
}

/**
 * The defaults that a create should write for fields the caller omitted.
 *
 * Generated columns are excluded because the database and repository own them.
 * JSON has no portable scalar representation, `seqId` is auto-increment, and a
 * `password` default is excluded because defaults are applied after hashing;
 * materializing one here would write plaintext.
 */
export function collectCreateDefaults(schema: CollectionSchema): CreateDefaults {
  const values = new Map<string, unknown>()
  const skipped: Array<string> = []
  for (const [name, prop] of Object.entries(schema.properties)) {
    if (prop.default === undefined) continue
    if (prop["x-generated"] === true) continue
    if (prop["x-view-only"] === true) continue
    if (prop["x-kind"] === "json" || prop["x-kind"] === "seqId" || prop["x-kind"] === "password") continue
    if (prop.default === null && prop["x-system"] === true) continue
    if (name === "__proto__") {
      skipped.push(name)
      continue
    }
    const value = normalizeDefault(prop)
    if (value === undefined) {
      skipped.push(name)
      continue
    }
    values.set(name, value)
  }
  return { values, skipped }
}

/**
 * Fills a create row with the declared defaults the caller did not send.
 *
 * A present key with a value is authoritative, including an explicit `null`.
 * An absent key, or a key whose value is `undefined`, is filled. The input
 * object is returned unchanged when nothing is missing, so collections without
 * defaults allocate nothing.
 */
export function applyCreateDefaults(
  defaults: ReadonlyMap<string, unknown> | undefined,
  record: RepoRecord
): RepoRecord {
  if (defaults === undefined || defaults.size === 0) return record
  let result: RepoRecord | undefined
  for (const [key, value] of defaults) {
    if (key === "__proto__") continue
    if (Object.hasOwn(record, key) && record[key] !== undefined) continue
    if (result === undefined) result = { ...record }
    result[key] = value
  }
  return result ?? record
}
