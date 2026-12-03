import type { IndexEntry } from "./index-builder.js"
import type { CollectionSchema, FieldDef, FieldKind, FieldsMap, JsonSchemaProperty } from "./types.js"

const ID_PROPERTY: JsonSchemaProperty = {
  type: "string",
  "x-system": true,
  "x-generated": true
}

const SEQID_PROPERTY: JsonSchemaProperty = {
  type: "integer",
  "x-kind": "seqId",
  "x-system": true,
  "x-hidden": true,
  "x-generated": true
}

const CREATED_PROPERTY: JsonSchemaProperty = {
  type: "string",
  "x-system": true,
  "x-generated": true
}

const UPDATED_PROPERTY: JsonSchemaProperty = {
  type: "string",
  "x-system": true,
  "x-generated": true
}

/**
 * Converts a user-facing field definition map into a JSON Schema `CollectionSchema`.
 *
 * - Automatically injects `seqId` as the first property.
 - Injects system fields (e.g., auth email/password) before user fields.
 - Collects `required` from fields without defaults.
 - Normalizes `unique`/`indexed` flags into `x-indexes`.
 - Merges collection-level indexes from `options.indexes`.
 - Passes through `x-rules` and `x-view-query` if provided.
 *
 * Used internally by `BaseCollection.define()`, `AuthCollection.define()`, and `ViewCollection.define()`.
 */
export function toJSONSchema<K extends "base" | "auth" | "view">(
  kind: K,
  _name: string,
  fields: FieldsMap,
  options: {
    indexes?: Array<IndexEntry<string>>
    viewQuery?: string
    systemFields?: Record<string, JsonSchemaProperty>
    auth?: CollectionSchema["x-auth"]
  }
): CollectionSchema & { "x-collection-kind": K } {
  const xIndexes: Array<{ fields: Array<string>; unique: boolean }> = []
  const required: Array<string> = []
  const properties: Record<string, JsonSchemaProperty> = {}

  for (const [key, prop] of Object.entries(options.systemFields ?? {})) {
    if (prop.default === undefined) {
      required.push(key)
    }
  }

  for (const [key, field] of Object.entries(fields)) {
    const name = field.name ?? key

    const prop = fieldToProperty(field)

    if (field.required !== false && field.default === undefined) {
      required.push(name)
    }

    if (field.unique) {
      xIndexes.push({ fields: [name], unique: true })
    }
    if (field.indexed) {
      xIndexes.push({ fields: [name], unique: false })
    }

    properties[name] = prop
  }

  for (const idx of options.indexes ?? []) {
    xIndexes.push({ fields: [...idx.fields], unique: idx.unique })
  }

  const result: CollectionSchema & { "x-collection-kind": K } = {
    "x-collection-kind": kind,
    ...(xIndexes.length > 0 ? { "x-indexes": xIndexes } : {}),
    ...(options.auth !== undefined ? { "x-auth": options.auth } : {}),
    ...(options.viewQuery !== undefined ? { "x-view-query": options.viewQuery } : {}),
    type: "object",
    properties: {
      ...(kind !== "view" ? { id: ID_PROPERTY, seqId: SEQID_PROPERTY } : {}),
      ...options.systemFields,
      ...properties,
      ...(kind !== "view" ? { created: CREATED_PROPERTY, updated: UPDATED_PROPERTY } : {})
    },
    ...(required.length > 0 ? { required } : {})
  }

  return result
}

/** `json` stores arbitrary values and `seqId` is an auto-increment column. */
const supportsDefault = (kind: FieldKind) => kind !== "json" && kind !== "seqId"

/**
 * Only emit a default whose value matches the kind's scalar type. Without this,
 * SQLite stringifies an object through `quoteLiteral` and PostgreSQL/MySQL
 * reject it at migration time; an invalid default then turns a previously inert
 * definition into a boot failure.
 */
const isRenderableDefault = (field: FieldDef) => {
  if (!supportsDefault(field.kind)) return false
  const value = field.default
  if (value === null) return true
  switch (field.kind) {
    case "text":
    case "email":
    case "date":
    case "relation":
    case "file":
      return typeof value === "string"
    case "literalText":
      return typeof value === "string" && (field.literal ?? []).includes(value)
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "boolean":
      return typeof value === "boolean" ||
        value === 0 ||
        value === 1 ||
        (typeof value === "string" && ["true", "false", "0", "1"].includes(value.toLowerCase()))
    default:
      return false
  }
}

/** Converts a single `FieldDef` to its JSON Schema property representation. */
function fieldToProperty(field: FieldDef): JsonSchemaProperty {
  const base: JsonSchemaProperty = (() => {
    switch (field.kind) {
    case "text":
      return {
        type: "string",
        ...(field.minLength !== undefined ? { minLength: field.minLength } : {}),
        ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {})
      }
    case "literalText":
      return {
        type: "string",
        "x-kind": "literalText",
        ...(field.literal !== undefined ? { "x-literal": field.literal } : {})
      }
    case "number":
      return {
        type: "number",
        ...(field.min !== undefined ? { minimum: field.min } : {}),
        ...(field.max !== undefined ? { maximum: field.max } : {})
      }
    case "integer":
      return {
        type: "integer",
        ...(field.min !== undefined ? { minimum: field.min } : {}),
        ...(field.max !== undefined ? { maximum: field.max } : {})
      }
    case "boolean":
      return { type: "boolean" }
    case "email":
      return { type: "string", format: "email", maxLength: field.maxLength ?? 320 }
    case "date":
      return { type: "string", "x-kind": "date", maxLength: field.maxLength ?? 64 }
    case "json":
      return { "x-kind": "json" }
    case "relation": {
      const targetCollection = field.targetCollection
      return {
        type: "string",
        "x-kind": "relation",
        maxLength: field.maxLength ?? 320,
        ...(targetCollection !== undefined ? { "x-collection": targetCollection } : {}),
        "x-field": field.targetField ?? "id"
      }
    }
    case "seqId":
      return { type: "integer", "x-kind": "seqId", "x-system": true }
    case "file":
      return {
        type: "string",
        "x-kind": "file",
        maxLength: field.maxLength ?? 255,
        ...(field.maxSize !== undefined ? { "x-maxSize": field.maxSize } : {}),
        ...(field.mimeTypes !== undefined ? { "x-mimeTypes": field.mimeTypes } : {}),
        ...(field.protected === true ? { "x-protected": true } : {})
      }
  }
  })()
  return {
    ...base,
    ...(field.default !== undefined && isRenderableDefault(field) ? { default: field.default } : {}),
    ...(field.hidden === true ? { "x-hidden": true } : {}),
    ...(field.viewOnly ? { "x-view-only": true } : {})
  }
}
