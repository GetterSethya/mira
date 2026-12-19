import type { AnyCollectionDef, ConstraintKind, FieldDef, JsonSchemaProperty } from "@gettersethya/mira-client"
import { Schema, SchemaIssue } from "effect"

import type { RepoRecord } from "@/repository/types.js"

import { ValidationError } from "./errors.js"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export type InputSchemas = {
  create: Schema.Codec<RepoRecord, RepoRecord>
  update: Schema.Codec<RepoRecord, RepoRecord>
}

type OptionalFieldInput = {
  readonly fieldSchema: Schema.Codec<unknown, unknown>
  readonly nullable: boolean
}

function filterAnnotations(kind: ConstraintKind, fieldDef: FieldDef | undefined): { message: string } | undefined {
  if (fieldDef === undefined) return undefined
  const msg = fieldDef.error?.(kind)
  if (msg === undefined) return undefined
  return { message: msg }
}

function propertyToSchema(prop: JsonSchemaProperty, fieldDef: FieldDef | undefined): Schema.Codec<unknown, unknown> {
  if (prop["x-kind"] === "literalText") {
    const typeMsg = fieldDef?.error?.("type")
    const base = typeMsg !== undefined ? Schema.String.annotate({ message: typeMsg }) : Schema.String
    const literalValues = prop["x-literal"]
    if (literalValues && literalValues.length > 0) {
      const literalSet = new Set(literalValues)
      return base.pipe(
        Schema.check(Schema.makeFilter((a: string) => literalSet.has(a), filterAnnotations("literal", fieldDef)))
      )
    }
    return base
  }

  if (prop["x-kind"] === "json") return Schema.Unknown

  if (prop.type === "string") {
    const typeMsg = fieldDef?.error?.("type")
    const base = typeMsg !== undefined ? Schema.String.annotate({ message: typeMsg }) : Schema.String
    let s = base
    if (prop.format === "email") {
      s = s.pipe(Schema.check(Schema.isPattern(EMAIL_RE, filterAnnotations("email", fieldDef))))
    }
    if (prop.minLength !== undefined) {
      s = s.pipe(Schema.check(Schema.isMinLength(prop.minLength, filterAnnotations("minLength", fieldDef))))
    }
    if (prop.maxLength !== undefined) {
      s = s.pipe(Schema.check(Schema.isMaxLength(prop.maxLength, filterAnnotations("maxLength", fieldDef))))
    }
    return s
  }

  if (prop.type === "integer") {
    const typeMsg = fieldDef?.error?.("type")
    const base = typeMsg !== undefined ? Schema.Finite.annotate({ message: typeMsg }) : Schema.Finite
    let s = base.pipe(Schema.check(Schema.isInt(filterAnnotations("int", fieldDef))))
    if (prop.minimum !== undefined) {
      s = s.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(prop.minimum, filterAnnotations("minimum", fieldDef))))
    }
    if (prop.maximum !== undefined) {
      s = s.pipe(Schema.check(Schema.isLessThanOrEqualTo(prop.maximum, filterAnnotations("maximum", fieldDef))))
    }
    return s
  }

  if (prop.type === "number") {
    const typeMsg = fieldDef?.error?.("type")
    const base = typeMsg !== undefined ? Schema.Finite.annotate({ message: typeMsg }) : Schema.Finite
    let s = base
    if (prop.minimum !== undefined) {
      s = s.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(prop.minimum, filterAnnotations("minimum", fieldDef))))
    }
    if (prop.maximum !== undefined) {
      s = s.pipe(Schema.check(Schema.isLessThanOrEqualTo(prop.maximum, filterAnnotations("maximum", fieldDef))))
    }
    return s
  }

  if (prop.type === "boolean") {
    const typeMsg = fieldDef?.error?.("type")
    return typeMsg !== undefined ? Schema.Boolean.annotate({ message: typeMsg }) : Schema.Boolean
  }

  return Schema.Unknown
}

export function buildInputSchemas(colDef: AnyCollectionDef): InputSchemas {
  const schema = colDef.schema
  const required = new Set(schema.required ?? [])

  const createFields: Record<string, Schema.Codec<unknown, unknown>> = {}
  const updateFields: Record<string, Schema.Codec<unknown, unknown>> = {}
  const isAuth = schema["x-collection-kind"] === "auth"

  const optionalField = (input: OptionalFieldInput) =>
    input.nullable
      ? Schema.optional(Schema.NullOr(input.fieldSchema))
      : Schema.optional(input.fieldSchema)

  for (const [key, prop] of Object.entries(schema.properties)) {
    if (prop["x-generated"]) continue

    const fieldDef = colDef.fields[key]
    const base = propertyToSchema(prop, fieldDef)
    // Create-only: update drops an empty password so blank edit forms keep the stored hash.
    const createBase =
      isAuth && prop["x-kind"] === "password"
        ? base.pipe(
            Schema.check(
              Schema.makeFilter(
                (value: unknown) => typeof value !== "string" || value.length > 0,
                { message: "must not be empty" }
              )
            )
          )
        : base

    // A field whose key may be omitted may only also accept an explicit `null`
    // when its column is DDL-nullable. Non-required, non-system columns are
    // nullable (see `schemaToColumns`), so `null` can clear them. `x-system`
    // columns (e.g. auth `emailVerified`) are NOT NULL even when non-required,
    // so an explicit `null` must still be rejected there rather than reaching
    // the database as a NOT NULL violation.
    const clearsWithNull = !required.has(key) && prop["x-system"] !== true

    if (required.has(key)) {
      const requiredMsg = fieldDef?.error?.("required")
      createFields[key] =
        requiredMsg !== undefined ? createBase.pipe(Schema.annotateKey({ messageMissingKey: requiredMsg })) : createBase
    } else {
      createFields[key] = optionalField({ fieldSchema: createBase, nullable: clearsWithNull })
    }
    // Required fields stay non-nullable when present (null is rejected) but may be
    // omitted on update, matching the partial-patch contract.
    updateFields[key] = optionalField({
      fieldSchema: base,
      nullable: required.has(key) ? false : clearsWithNull
    })
  }

  return {
    create: Schema.Struct(createFields),
    update: Schema.Struct(updateFields)
  }
}

export function parseErrToValidationError(collection: string) {
  return (err: Schema.SchemaError): ValidationError => {
    const issues = SchemaIssue.makeFormatterStandardSchemaV1()(err.issue).issues.map((i) => {
      const path = (i.path ?? []).map((segment) =>
        typeof segment === "object" && segment !== null ? String(segment.key) : String(segment)
      )
      const prefix = path.length > 0 ? `${path.join(".")}: ` : ""
      return `${prefix}${i.message}`
    })
    return new ValidationError({ collection, issues })
  }
}
