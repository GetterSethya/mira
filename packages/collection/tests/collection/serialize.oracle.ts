/**
 * This oracle owns `toJSONSchema`'s promise that a field map becomes one
 * collection JSON Schema: the property map and its order, the required list,
 * the normalized index list, the rendered defaults, and the system fields each
 * collection kind adds. It checks the schema that the public builders return,
 * and owns `src/collection/serialize.ts#toJSONSchema`.
 *
 * ```ts
 * BaseCollection.define("posts", { title: Field.text() }).schema
 * // → properties id, seqId, title, created, updated; required ["title"]
 * BaseCollection.define("posts", { slug: Field.text({ unique: true }) }).schema
 * // → x-indexes [{ fields: ["slug"], unique: true }]
 * ViewCollection.define("v", "SELECT 1", { id: Field.text().view(), seqId: Field.integer().view() }).schema
 * // → no injected system fields; both properties carry x-view-only
 * ```
 *
 * The hook is a default that does not match its field kind. The serializer
 * drops it from the property, but the field also leaves `required`, because
 * the two decisions read different things: the raw declaration and the
 * renderable value. The schema then says "optional, no default".
 *
 * Three moving parts decide the answer. One walk over the field map builds each
 * property from the kind table and decides whether to emit its default, one
 * pass collects the required names, and one pass collects the index entries in
 * field order. System fields are inserted before user fields, and the
 * collection-level indexes follow the field-level ones.
 *
 * Laws:
 *
 * - B1: for every kind and field map, the property keys are the injected system
 *   keys, the auth system keys, each user field under its declared name, and
 *   the timestamps, in that order. Exact property shapes are out of scope for
 *   this law; the existing serializer tests cover them.
 * - B2: for every schema, `required` is the auth system fields without a
 *   default, then user fields that are not optional and declare no default.
 * - B3: for every schema, `x-indexes` walks fields in declaration order and
 *   appends each field's unique entry then its indexed entry, then the
 *   collection-level indexes in order.
 * - B4: for every field, a default is emitted exactly when its declared value
 *   is renderable for the kind; `json` and `seqId` never emit one.
 * - B5: for every auth collection the system fields and the email index
 *   appear; for every view, the query appears, no system fields are injected,
 *   and every field carries `x-view-only`.
 *
 * The model reads the field specs and the kind table; it never imports the
 * serializer. The histories vary the kind, the field kinds, flags, name
 * overrides, constraints, valid and invalid defaults, and collection-level
 * indexes. The driver builds the collection through the public builder and
 * observes the schema's slices. The check compares each slice at its own law.
 *
 * Limits: the oracle reads the schema object, not the DDL a dialect renders,
 * and it does not validate a default's length, range, format, relation target,
 * or file existence. A view field without `.view()`, or with an index flag, is
 * outside the view law, because the type only enforces `.view()` on id and
 * seqId.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import fc from "fast-check"

import { toJSONSchema } from "@/collection/serialize.js"
import type { CollectionSchema, FieldDef, FieldKind, JsonSchemaProperty } from "@/collection/types.js"

type CollectionKind = "base" | "auth" | "view"
type FieldKey = "a" | "b" | "c" | "d" | "e"
type IndexField = FieldKey | "created"

type SpecOpts = {
  rename: boolean | undefined
  required: boolean | undefined
  unique: boolean | undefined
  indexed: boolean | undefined
  hidden: boolean | undefined
  default: unknown
  minLength: number | undefined
  maxLength: number | undefined
  min: number | undefined
  max: number | undefined
  literal: ReadonlyArray<string> | undefined
  targetField: "id" | "email" | undefined
  maxSize: number | undefined
  mimeTypes: ReadonlyArray<string> | undefined
  protected: boolean | undefined
}

type FieldSpec = {
  key: FieldKey
  kind: FieldKind
  opts: SpecOpts
}

type IndexSpec = {
  fields: ReadonlyArray<IndexField>
  unique: boolean
}

type History = {
  kind: CollectionKind
  fields: ReadonlyArray<FieldSpec>
  indexes: ReadonlyArray<IndexSpec>
  authEmail?: boolean
}

type SchemaView = {
  propertyKeys: ReadonlyArray<string>
  defaults: Record<string, { present: boolean; value: unknown }>
  required: ReadonlyArray<string>
  indexes: ReadonlyArray<{ fields: ReadonlyArray<string>; unique: boolean }>
  kind: {
    kind: CollectionKind
    query: string | null
    authKeys: ReadonlyArray<string>
    viewOnlyKeys: ReadonlyArray<string>
    emailIndexPosition: number
  }
}

const ID: JsonSchemaProperty = { type: "string", "x-system": true, "x-generated": true }
const SEQ_ID: JsonSchemaProperty = {
  type: "integer",
  "x-kind": "seqId",
  "x-system": true,
  "x-hidden": true,
  "x-generated": true
}
const TIMESTAMP: JsonSchemaProperty = { type: "string", "x-system": true, "x-generated": true }
const AUTH_EMAIL: JsonSchemaProperty = {
  type: "string",
  format: "email",
  maxLength: 320,
  "x-system": true
}
const AUTH_PASSWORD: JsonSchemaProperty = {
  type: "string",
  "x-system": true,
  "x-hidden": true,
  "x-kind": "password"
}
const AUTH_VERIFIED: JsonSchemaProperty = { type: "boolean", "x-system": true, default: false }
const AUTH_SYSTEM_KEYS = ["email", "password", "emailVerified"]
const AUTH_SYSTEM_PROPERTIES: Record<string, JsonSchemaProperty> = {
  email: AUTH_EMAIL,
  password: AUTH_PASSWORD,
  emailVerified: AUTH_VERIFIED
}
const VIEW_ID: FieldDef = { _tag: "FieldDef", kind: "text", viewOnly: true }
const VIEW_SEQ_ID: FieldDef = { _tag: "FieldDef", kind: "integer", viewOnly: true }

const propertyName = (spec: FieldSpec) => (spec.opts.rename === true ? `col_${spec.key}` : spec.key)
const literalValues = (spec: FieldSpec) => spec.opts.literal ?? []

const isRenderableDefault = (spec: FieldSpec) => {
  const value = spec.opts.default
  if (value === undefined) return false
  if (spec.kind === "json" || spec.kind === "seqId") return false
  if (value === null) return true
  switch (spec.kind) {
    case "text":
    case "email":
    case "date":
    case "relation":
    case "file":
      return typeof value === "string"
    case "literalText":
      return typeof value === "string" && literalValues(spec).includes(value)
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "boolean":
      return (
        typeof value === "boolean" ||
        value === 0 ||
        value === 1 ||
        (typeof value === "string" && ["true", "false", "0", "1"].includes(value.toLowerCase()))
      )
  }
}

const userProperty = (spec: FieldSpec, view: boolean): JsonSchemaProperty => {
  const o = spec.opts
  const base: JsonSchemaProperty = (() => {
    switch (spec.kind) {
      case "text":
        return {
          type: "string",
          ...(o.minLength !== undefined ? { minLength: o.minLength } : {}),
          ...(o.maxLength !== undefined ? { maxLength: o.maxLength } : {})
        }
      case "literalText":
        return { type: "string", "x-kind": "literalText", "x-literal": [...literalValues(spec)] }
      case "number":
        return {
          type: "number",
          ...(o.min !== undefined ? { minimum: o.min } : {}),
          ...(o.max !== undefined ? { maximum: o.max } : {})
        }
      case "integer":
        return {
          type: "integer",
          ...(o.min !== undefined ? { minimum: o.min } : {}),
          ...(o.max !== undefined ? { maximum: o.max } : {})
        }
      case "boolean":
        return { type: "boolean" }
      case "email":
        return { type: "string", format: "email", maxLength: o.maxLength ?? 320 }
      case "date":
        return { type: "string", "x-kind": "date", maxLength: o.maxLength ?? 64 }
      case "json":
        return { "x-kind": "json" }
      case "seqId":
        return { type: "integer", "x-kind": "seqId", "x-system": true }
      case "relation":
        return {
          type: "string",
          "x-kind": "relation",
          maxLength: o.maxLength ?? 320,
          "x-collection": "targets",
          "x-field": o.targetField ?? "id"
        }
      case "file":
        return {
          type: "string",
          "x-kind": "file",
          maxLength: o.maxLength ?? 255,
          ...(o.maxSize !== undefined ? { "x-maxSize": o.maxSize } : {}),
          ...(o.mimeTypes !== undefined ? { "x-mimeTypes": [...o.mimeTypes] } : {}),
          ...(o.protected === true ? { "x-protected": true } : {})
        }
    }
  })()
  return {
    ...base,
    ...(isRenderableDefault(spec) ? { default: o.default } : {}),
    ...(o.hidden === true ? { "x-hidden": true } : {}),
    ...(view ? { "x-view-only": true } : {})
  }
}

const expectedSchema = (history: History) => {
  const entries: Array<[string, JsonSchemaProperty]> = []
  const required: Array<string> = []
  const indexes: Array<{ fields: Array<string>; unique: boolean }> = []

  if (history.kind === "view") {
    entries.push(["id", { type: "string", "x-view-only": true }])
    entries.push(["seqId", { type: "integer", "x-view-only": true }])
    required.push("id", "seqId")
  } else {
    entries.push(["id", ID], ["seqId", SEQ_ID])
  }

  if (history.kind === "auth") {
    entries.push(["email", AUTH_EMAIL], ["password", AUTH_PASSWORD], ["emailVerified", AUTH_VERIFIED])
    required.push("email", "password")
  }

  for (const spec of history.fields) {
    const name = propertyName(spec)
    entries.push([name, userProperty(spec, history.kind === "view")])
    if (spec.opts.required !== false && spec.opts.default === undefined) required.push(name)
    if (history.kind !== "view") {
      if (spec.opts.unique === true) indexes.push({ fields: [name], unique: true })
      if (spec.opts.indexed === true) indexes.push({ fields: [name], unique: false })
    }
  }

  if (history.kind !== "view") entries.push(["created", TIMESTAMP], ["updated", TIMESTAMP])
  if (history.kind === "auth") indexes.push({ fields: ["email"], unique: true })
  if (history.kind !== "view") {
    for (const index of history.indexes) {
      indexes.push({ fields: [...index.fields], unique: index.unique })
    }
  }

  const properties = Object.fromEntries(entries)
  const emailIndexPosition = indexes.findIndex(
    (index) => index.unique && index.fields.length === 1 && index.fields[0] === "email"
  )
  return {
    propertyKeys: entries.map(([key]) => key),
    properties,
    required,
    indexes,
    kind: {
      kind: history.kind,
      query: history.kind === "view" ? "SELECT 1" : null,
      authKeys: history.kind === "auth" ? AUTH_SYSTEM_KEYS : [],
      authOptions:
        history.kind === "auth" && history.authEmail === true
          ? { email: { verification: true } }
          : null,
      viewOnlyKeys: history.kind === "view" ? entries.map(([key]) => key) : [],
      emailIndexPosition
    }
  }
}

const defaultsOf = (properties: Record<string, JsonSchemaProperty>) =>
  Object.fromEntries(
    Object.keys(properties).map((key) => {
      const hasDefault = Object.hasOwn(properties[key], "default")
      return [key, hasDefault ? { present: true, value: properties[key].default } : { present: false, value: null }]
    })
  )

const kindView = (schema: CollectionSchema) => {
  const properties = schema.properties
  const indexes = schema["x-indexes"] ?? []
  const emailIndexPosition = indexes.findIndex(
    (index) => index.unique && index.fields.length === 1 && index.fields[0] === "email"
  )
  return {
    kind: schema["x-collection-kind"],
    query: schema["x-view-query"] ?? null,
    authKeys: schema["x-collection-kind"] === "auth" ? AUTH_SYSTEM_KEYS.filter((key) => Object.hasOwn(properties, key)) : [],
    authOptions: schema["x-auth"] ?? null,
    viewOnlyKeys:
      schema["x-collection-kind"] === "view"
        ? Object.keys(properties).filter((key) => properties[key]["x-view-only"] === true)
        : [],
    emailIndexPosition
  }
}

const schemaView = (schema: CollectionSchema): SchemaView => ({
  propertyKeys: Object.keys(schema.properties),
  defaults: defaultsOf(schema.properties),
  required: schema.required ?? [],
  indexes: schema["x-indexes"] ?? [],
  kind: kindView(schema)
})

const observedAt = (
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
  checkpoint: string
) => trace.find((entry) => entry.checkpoint === checkpoint)?.value

const cleanCommon = (spec: FieldSpec): Partial<FieldDef> => {
  const o = spec.opts
  return {
    ...(o.rename === true ? { name: `col_${spec.key}` } : {}),
    ...(o.required !== undefined ? { required: o.required } : {}),
    ...(o.unique !== undefined ? { unique: o.unique } : {}),
    ...(o.indexed !== undefined ? { indexed: o.indexed } : {}),
    ...(o.hidden !== undefined ? { hidden: o.hidden } : {}),
    ...(o.default !== undefined ? { default: o.default } : {})
  }
}

const toFieldDef = (spec: FieldSpec): FieldDef => {
  const o = spec.opts
  const base = { _tag: "FieldDef" as const, kind: spec.kind, ...cleanCommon(spec) }
  switch (spec.kind) {
    case "text":
      return {
        ...base,
        ...(o.minLength !== undefined ? { minLength: o.minLength } : {}),
        ...(o.maxLength !== undefined ? { maxLength: o.maxLength } : {})
      }
    case "literalText":
      return { ...base, literal: literalValues(spec), _literal: literalValues(spec) }
    case "number":
    case "integer":
      return {
        ...base,
        ...(o.min !== undefined ? { min: o.min } : {}),
        ...(o.max !== undefined ? { max: o.max } : {})
      }
    case "email":
    case "date":
      return { ...base, ...(o.maxLength !== undefined ? { maxLength: o.maxLength } : {}) }
    case "relation":
      return {
        ...base,
        targetCollection: "targets",
        targetField: o.targetField ?? "id",
        ...(o.maxLength !== undefined ? { maxLength: o.maxLength } : {})
      }
    case "file":
      return {
        ...base,
        ...(o.maxLength !== undefined ? { maxLength: o.maxLength } : {}),
        ...(o.maxSize !== undefined ? { maxSize: o.maxSize } : {}),
        ...(o.mimeTypes !== undefined ? { mimeTypes: [...o.mimeTypes] } : {}),
        ...(o.protected === true ? { protected: true } : {})
      }
    case "boolean":
    case "json":
    case "seqId":
      return base
  }
}

const buildFields = (history: History) =>
  Object.fromEntries(
    history.fields.map((spec) => [
      spec.key,
      history.kind === "view" ? { ...toFieldDef(spec), viewOnly: true } : toFieldDef(spec)
    ])
  )

const buildSchema = (history: History): CollectionSchema => {
  const fields = buildFields(history)
  const indexes = history.indexes.map((index) => ({ fields: [...index.fields], unique: index.unique }))
  if (history.kind === "view") {
    return toJSONSchema(
      "view",
      "spec",
      { id: VIEW_ID, seqId: VIEW_SEQ_ID, ...fields },
      { viewQuery: "SELECT 1" }
    )
  }
  if (history.kind === "auth") {
    return toJSONSchema("auth", "spec", fields, {
      indexes: [{ fields: ["email"], unique: true }, ...indexes],
      systemFields: AUTH_SYSTEM_PROPERTIES,
      ...(history.authEmail === true ? { auth: { email: { verification: true } } } : {})
    })
  }
  return toJSONSchema("base", "spec", fields, { indexes })
}

const describeError = (error: unknown) =>
  error instanceof Error
    ? { type: "error", message: error.message }
    : { type: "error", message: "unknown error" }

const observeSchema = (
  history: History,
  observe: (checkpoint: string, value: unknown) => void,
  run: (schema: CollectionSchema) => void
) => {
  try {
    run(buildSchema(history))
  } catch (error) {
    observe("error", describeError(error))
  }
}

const optsArbitrary = (allowIndexFlags: boolean): fc.Arbitrary<SpecOpts> =>
  fc.record({
    rename: fc.option(fc.boolean(), { nil: undefined }),
    required: fc.option(fc.boolean(), { nil: undefined }),
    unique: allowIndexFlags ? fc.option(fc.boolean(), { nil: undefined }) : fc.constant(undefined),
    indexed: allowIndexFlags ? fc.option(fc.boolean(), { nil: undefined }) : fc.constant(undefined),
    hidden: fc.option(fc.boolean(), { nil: undefined }),
    default: fc.oneof(
      fc.constant(undefined),
      fc.constant(null),
      fc.string({ maxLength: 6 }),
      fc.integer(),
      fc.boolean(),
      fc.constant("a"),
      fc.constant("zzz"),
      fc.constant({ a: 1 })
    ),
    minLength: fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
    maxLength: fc.option(fc.integer({ min: 6, max: 20 }), { nil: undefined }),
    min: fc.option(fc.integer({ min: -10, max: 0 }), { nil: undefined }),
    max: fc.option(fc.integer({ min: 1, max: 10 }), { nil: undefined }),
    literal: fc.option(
      fc.uniqueArray(fc.constantFrom("a", "b", "c", "x", "y"), { maxLength: 3 }),
      { nil: undefined }
    ),
    targetField: fc.option(fc.constantFrom<"id" | "email">("id", "email"), { nil: undefined }),
    maxSize: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: undefined }),
    mimeTypes: fc.option(
      fc.uniqueArray(fc.constantFrom("image/png", "text/plain"), { maxLength: 2 }),
      { nil: undefined }
    ),
    protected: fc.option(fc.boolean(), { nil: undefined })
  })

const fieldSpecArbitrary = (allowIndexFlags: boolean): fc.Arbitrary<FieldSpec> =>
  fc.record({
    key: fc.constantFrom<FieldKey>("a", "b", "c", "d", "e"),
    kind: fc.constantFrom<FieldKind>(
      "text",
      "literalText",
      "number",
      "integer",
      "boolean",
      "email",
      "date",
      "json",
      "relation",
      "file",
      "seqId"
    ),
    opts: optsArbitrary(allowIndexFlags)
  })

const indexSpecArbitrary: fc.Arbitrary<IndexSpec> = fc.record({
  fields: fc.uniqueArray(fc.constantFrom<IndexField>("a", "b", "c", "created"), {
    minLength: 1,
    maxLength: 2
  }),
  unique: fc.boolean()
})

const historyArbitrary: fc.Arbitrary<History> = fc.oneof(
  fc.record({
    kind: fc.constant("base" as const),
    fields: fc.uniqueArray(fieldSpecArbitrary(true), { selector: (spec) => spec.key, maxLength: 4 }),
    indexes: fc.array(indexSpecArbitrary, { maxLength: 2 })
  }),
  fc.record({
    kind: fc.constant("auth" as const),
    fields: fc.uniqueArray(fieldSpecArbitrary(true), { selector: (spec) => spec.key, maxLength: 4 }),
    indexes: fc.array(indexSpecArbitrary, { maxLength: 2 }),
    authEmail: fc.boolean()
  }),
  fc.record({
    kind: fc.constant("view" as const),
    fields: fc.uniqueArray(fieldSpecArbitrary(false), { selector: (spec) => spec.key, maxLength: 4 }),
    indexes: fc.array(indexSpecArbitrary, { maxLength: 0 })
  })
)

const opts = (partial: Partial<SpecOpts>): SpecOpts => ({
  rename: undefined,
  required: undefined,
  unique: undefined,
  indexed: undefined,
  hidden: undefined,
  default: undefined,
  minLength: undefined,
  maxLength: undefined,
  min: undefined,
  max: undefined,
  literal: undefined,
  targetField: undefined,
  maxSize: undefined,
  mimeTypes: undefined,
  protected: undefined,
  ...partial
})

const textSpec = (key: FieldKey, partial: Partial<SpecOpts>): FieldSpec => ({
  key,
  kind: "text",
  opts: opts(partial)
})

const authHistory: History = {
  kind: "auth",
  fields: [textSpec("a", { unique: true })],
  indexes: [],
  authEmail: true
}

const viewHistory: History = {
  kind: "view",
  fields: [textSpec("a", { default: "x" })],
  indexes: []
}

const invalidDefaultHistory: History = {
  kind: "base",
  fields: [
    { key: "a", kind: "text", opts: opts({ default: 42 }) },
    { key: "b", kind: "literalText", opts: opts({ literal: ["a"], default: "zzz" }) }
  ],
  indexes: []
}

const indexHistory: History = {
  kind: "base",
  fields: [
    textSpec("a", { indexed: true }),
    textSpec("b", { unique: true }),
    textSpec("c", { unique: true, indexed: true })
  ],
  indexes: [{ fields: ["created"], unique: false }]
}

const requiredHistory: History = {
  kind: "base",
  fields: [textSpec("b", {}), textSpec("a", {})],
  indexes: []
}

const seqIdHistory: History = {
  kind: "base",
  fields: [{ key: "a", kind: "seqId", opts: opts({}) }],
  indexes: []
}

const LIMITS =
  "Reads the schema object, not the DDL a dialect renders, and does not " +
  "validate a default's length, range, format, relation target, or file " +
  "existence."

const B1_LIMITS =
  LIMITS +
  " This law checks property keys and their order only; exact property " +
  "shapes are covered by the existing serializer tests."

oracleProperty({
  id: "serializer/properties",
  law: {
    statement:
      "For every collection kind and field map, the property keys are the " +
      "injected system keys, the auth system keys, each user field under its " +
      "declared name, and the timestamps, in that order.",
    authority:
      "packages/collection/src/collection/serialize.ts:30-40, 86-99, 140-205 " +
      "and the AGENTS.md design conventions.",
    limits: B1_LIMITS
  },
  owns: ["src/collection/serialize.ts#toJSONSchema"],
  histories: {
    arbitrary: historyArbitrary,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["base", "auth", "view"],
    constructed: [
      { name: "base", enters: ["base"], build: (): History => indexHistory },
      { name: "auth", enters: ["auth"], build: (): History => authHistory },
      { name: "view", enters: ["view"], build: (): History => viewHistory },
      { name: "seqId", enters: ["base"], build: (): History => seqIdHistory }
    ]
  },
  reached: (history) => [history.kind],
  model: (history) => expectedSchema(history).propertyKeys,
  driver: (history, observe) => {
    observeSchema(history, observe, (schema) => {
      observe("property-keys", schemaView(schema).propertyKeys)
    })
  },
  check: (_history, trace, expected) =>
    differs("property-keys", "B1", observedAt(trace, "property-keys"), expected) ?? pass,
  calibrations: [
    {
      name: "property-key-order-reversed",
      law: "B1",
      history: { constructed: "base" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "property-keys" && Array.isArray(entry.value)
            ? { checkpoint: entry.checkpoint, value: [...entry.value].reverse() }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "serializer/required",
  law: {
    statement:
      "For every schema, required is the auth system fields without a default, " +
      "then user fields that are not optional and declare no default.",
    authority: "packages/collection/src/collection/serialize.ts:57-70, 98 and serialize.test.ts:19-20.",
    limits: LIMITS
  },
  owns: ["src/collection/serialize.ts#toJSONSchema"],
  histories: {
    arbitrary: historyArbitrary,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["optional", "required"],
    constructed: [
      {
        name: "optional",
        enters: ["optional"],
        build: (): History => ({ kind: "base", fields: [textSpec("a", { default: 0 })], indexes: [] })
      },
      {
        name: "required",
        enters: ["required"],
        build: (): History => requiredHistory
      }
    ]
  },
  reached: (history) => [
    expectedSchema(history).required.length > 0 ? "required" : "optional"
  ],
  model: (history) => expectedSchema(history).required,
  driver: (history, observe) => {
    observeSchema(history, observe, (schema) => {
      observe("required", schema.required ?? [])
    })
  },
  check: (_history, trace, expected) =>
    differs("required", "B2", observedAt(trace, "required"), expected) ?? pass,
  calibrations: [
    {
      name: "required-sorted",
      law: "B2",
      history: { constructed: "required" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "required" && Array.isArray(entry.value)
            ? { checkpoint: entry.checkpoint, value: ["a", "b"] }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "serializer/indexes",
  law: {
    statement:
      "For every schema, x-indexes walks fields in declaration order and " +
      "appends each field's unique entry then its indexed entry, then the " +
      "collection-level indexes in order, and system fields appear only when " +
      "the collection declared them.",
    authority:
      "packages/collection/src/collection/serialize.ts:72-88 and AGENTS.md " +
      "(\"normalized into x-indexes ... never appear on properties\").",
    limits: LIMITS
  },
  owns: ["src/collection/serialize.ts#toJSONSchema"],
  histories: {
    arbitrary: historyArbitrary,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["indexed", "auth-email"],
    constructed: [
      { name: "indexed", enters: ["indexed"], build: (): History => indexHistory },
      { name: "auth-email", enters: ["auth-email"], build: (): History => authHistory }
    ]
  },
  reached: (history) => [
    history.kind === "auth" ? "auth-email" : "indexed"
  ],
  model: (history) => expectedSchema(history).indexes,
  driver: (history, observe) => {
    observeSchema(history, observe, (schema) => {
      observe("indexes", schema["x-indexes"] ?? [])
    })
  },
  check: (_history, trace, expected) =>
    differs("indexes", "B3", observedAt(trace, "indexes"), expected) ?? pass,
  calibrations: [
    {
      name: "index-order-reversed",
      law: "B3",
      history: { constructed: "indexed" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "indexes" && Array.isArray(entry.value)
            ? { checkpoint: entry.checkpoint, value: [...entry.value].reverse() }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "serializer/defaults",
  law: {
    statement:
      "For every field, a default is emitted exactly when its declared value is " +
      "renderable for the kind, and json and seqId never emit one.",
    authority:
      "packages/collection/src/collection/serialize.ts:104-138 and " +
      "docs/designs/collection-field-defaults.md.",
    limits: LIMITS
  },
  owns: ["src/collection/serialize.ts#toJSONSchema"],
  histories: {
    arbitrary: historyArbitrary,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["emitted", "dropped"],
    constructed: [
      {
        name: "emitted",
        enters: ["emitted"],
        build: (): History => ({ kind: "base", fields: [textSpec("a", { default: "x" })], indexes: [] })
      },
      { name: "dropped", enters: ["dropped"], build: (): History => invalidDefaultHistory }
    ]
  },
  reached: (history) => [
    history.fields.some((spec) => isRenderableDefault(spec)) ? "emitted" : "dropped"
  ],
  model: (history) => expectedSchema(history).properties,
  driver: (history, observe) => {
    observeSchema(history, observe, (schema) => {
      observe("defaults", defaultsOf(schema.properties))
    })
  },
  check: (_history, trace, expected) => {
    const actual = observedAt(trace, "defaults")
    const expectedDefaults = defaultsOf(expected)
    return differs("defaults", "B4", actual, expectedDefaults) ?? pass
  },
  calibrations: [
    {
      name: "default-dropped",
      law: "B4",
      history: { constructed: "emitted" },
      corrupt: (trace) =>
        trace.map((entry) => {
          if (entry.checkpoint !== "defaults") return entry
          const defaults = entry.value
          if (typeof defaults !== "object" || defaults === null) return entry
          return {
            checkpoint: entry.checkpoint,
            value: Object.fromEntries(
              Object.entries(defaults).map(([key, value]) => [
                key,
                value !== null && typeof value === "object" && "present" in value && value.present === true
                  ? { present: false, value: null }
                  : value
              ])
            )
          }
        })
    }
  ]
})

oracleProperty({
  id: "serializer/collection-kind",
  law: {
    statement:
      "For every auth collection the email, password, and emailVerified " +
      "properties appear and the email index follows the field-level entries; " +
      "for every view the query appears, no system fields are injected, and " +
      "every field carries x-view-only.",
    authority:
      "packages/collection/src/collection/auth.ts:45-101, view.ts:22-44, and " +
      "AGENTS.md.",
    limits: LIMITS
  },
  owns: ["src/collection/serialize.ts#toJSONSchema"],
  histories: {
    arbitrary: historyArbitrary,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["auth", "view"],
    constructed: [
      { name: "auth", enters: ["auth"], build: (): History => authHistory },
      { name: "view", enters: ["view"], build: (): History => viewHistory }
    ]
  },
  reached: (history) => (history.kind === "base" ? [] : [history.kind]),
  model: (history) => expectedSchema(history).kind,
  driver: (history, observe) => {
    observeSchema(history, observe, (schema) => {
      observe("kind", kindView(schema))
    })
  },
  check: (_history, trace, expected) => {
    const actual = observedAt(trace, "kind")
    return differs("kind", "B5", actual, expected) ?? pass
  },
  calibrations: [
    {
      name: "auth-email-index-last",
      law: "B5",
      history: { constructed: "auth" },
      corrupt: (trace) =>
        trace.map((entry) => {
          if (entry.checkpoint !== "kind") return entry
          const kind = entry.value
          if (typeof kind !== "object" || kind === null || !("emailIndexPosition" in kind)) return entry
          return { checkpoint: entry.checkpoint, value: { ...kind, emailIndexPosition: 99 } }
        })
    }
  ]
})
