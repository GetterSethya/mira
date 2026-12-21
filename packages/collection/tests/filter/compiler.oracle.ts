/**
 * This oracle owns `filterNodeToWhereClause`'s promise that a filter tree
 * becomes a SQL fragment and a bound value list that selects exactly the rows
 * the filter describes, with every value in order and every field checked
 * against the collection schema. It checks the compiled fragment, the row set
 * SQLite returns for it, and the rejection of an invalid filter.
 *
 * ```ts
 * filterNodeToWhereClause(Filter.field("n").eq(1), schema, "t", options)
 * // → { sql: 't."n" = ?', params: [1] }
 * filterNodeToWhereClause(Filter.field("s").in([]), schema, "t", options)
 * // → { sql: "1 = 0", params: [] }
 * filterNodeToWhereClause(Filter.field("hid").eq("x"), schema, "t", options)
 * // → ValidationError: hidden field cannot be filtered
 * ```
 *
 * The hook is a nested `or` under a `not`: the params must come out in the same
 * left-to-right order as the tree, and a null on either side of a comparison
 * must be unknown rather than false.
 *
 * Three moving parts decide the answer. The tree walk emits one fragment per
 * node and concatenates the params; the field table decides each field's scalar
 * type and whether it may be referenced; the dialect options quote identifiers,
 * render the case-insensitive pattern, cast placeholders, and encode values.
 *
 * Laws:
 *
 * - A1: for every filter that compiles, the number of placeholder tokens in the
 *   SQL equals the number of params, and the params follow the tree's
 *   left-to-right order. A token is a `?` outside a quoted identifier.
 * - A2: for every filter, schema, and row set, the emitted SQL with its params,
 *   executed by SQLite, selects exactly the rows for which the filter is true
 *   under SQL three-valued logic.
 * - A3: for every filter that names an unknown or hidden field, or carries a
 *   non-scalar or ill-typed value, compilation fails with `ValidationError` and
 *   produces no SQL.
 * - A4: for every compile with `castValue` and `encodeValue`, comparison and
 *   `IN` placeholders are cast except nulls, `like` casts a non-text column and
 *   its pattern, and the encoder sees each comparison or `IN` value once in
 *   order and not the `like` pattern.
 * - A5: cross-type casts, where an accepted value of another type must select
 *   rows once cast, live in `compiler.cross-type.oracle.ts`.
 *
 * The model is a three-valued evaluator over the tree: one rule per operator,
 * a field table for validity and type, and a storage-class comparison that
 * matches SQLite. It never calls the compiler. The histories vary the rows
 * (nulls included, including empty text and boundary numbers), the tree up to
 * depth two, every operator, empty `IN`, hidden and unknown fields, and field
 * names that need quoting. The driver compiles, executes the SQL against an
 * in-memory SQLite table, and observes the outcome. The check compares the
 * row ids, the ordered params, the placeholder count, the ordered cast types and
 * encoded values, and the rejection at the law that owns it.
 *
 * Limits: the oracle runs SQLite only; PostgreSQL `ILIKE` and MySQL casts are
 * the dialect tests' contract. A comparison value of null reaches
 * `validateTypedValue`'s early accept; one constructed rejection history covers
 * that early return, while the row-selecting laws do not generate a null
 * comparison because `= NULL` never selects a row. The model's text ordering
 * compares UTF-8 bytes, matching SQLite's binary collation.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import { Cause, Effect, Exit, Option, Result } from "effect"
import fc from "fast-check"
import { DatabaseSync } from "node:sqlite"

import type { CollectionSchema } from "@/collection/types.js"
import { Filter } from "@/filter/builder.js"
import type { FilterCompileOptions } from "@/filter/compiler.js"
import { filterNodeToWhereClause } from "@/filter/compiler.js"
import type { FilterNode, FilterValueType } from "@/filter/types.js"

const SCHEMA: CollectionSchema = {
  "x-collection-kind": "base",
  type: "object",
  properties: {
    n: { type: "integer" },
    r: { type: "number" },
    s: { type: "string" },
    b: { type: "boolean" },
    seq: { type: "integer", "x-kind": "seqId" },
    j: { "x-kind": "json" },
    hid: { type: "string", "x-hidden": true },
    "we?ird": { type: "string" },
    'we"ird': { type: "string" }
  }
}

const COLUMNS = ["n", "r", "s", "b", "seq", "j", "hid", "we?ird", 'we"ird'] as const
type Column = (typeof COLUMNS)[number]
type RowValues = {
  [K in Column]: K extends "n" | "r" | "b" | "seq" ? number | null : string | null
}

type History = {
  rows: ReadonlyArray<RowValues>
  node: FilterNode
  allowHidden: boolean
}

const FIELD_NAMES = [
  "n",
  "r",
  "s",
  "b",
  "seq",
  "j",
  "hid",
  "we?ird",
  'we"ird',
  "nope",
  "constructor"
] as const

const FIELD_TYPES: Record<string, FilterValueType | undefined> = {
  n: "integer",
  r: "number",
  s: "text",
  b: "boolean",
  seq: "bigint",
  j: undefined,
  hid: "text",
  "we?ird": "text",
  'we"ird': "text"
}

const COMPARISONS = ["eq", "neq", "gt", "gte", "lt", "lte"] as const
const PATTERNS = ["%a%", "A%", "_eta", "100%", "50%_x", "", "%"] as const
const TEXT_VALUES = ["", "alpha", "Beta", "100%", "a?b", 'q"q', "abc", "h1"] as const
const JSON_VALUES = ['"x"', '{"a":1}'] as const

const INTEGER_PATTERN = /^[+-]?\d+$/
const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const INT64_MIN = -9223372036854775808n
const INT64_MAX = 9223372036854775807n

const isScalar = (value: unknown) =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  typeof value === "bigint"

const isValidInteger = (value: unknown) => {
  if (typeof value === "number") return Number.isInteger(value)
  if (typeof value !== "string") return false
  return INTEGER_PATTERN.test(value.trim())
}

const isValidNumber = (value: unknown) => {
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value !== "string") return false
  const text = value.trim()
  return NUMBER_PATTERN.test(text) && Number.isFinite(Number(text))
}

const isValidBoolean = (value: unknown) => {
  if (typeof value === "boolean") return true
  if (typeof value === "number") return value === 0 || value === 1
  if (typeof value !== "string") return false
  return value === "true" || value === "false" || value === "1" || value === "0"
}

const isValidBigint = (value: unknown) => {
  if (typeof value === "bigint") return value >= INT64_MIN && value <= INT64_MAX
  if (typeof value === "number") return Number.isSafeInteger(value)
  if (typeof value !== "string") return false
  const text = value.trim()
  if (!INTEGER_PATTERN.test(text)) return false
  const parsed = BigInt(text)
  return parsed >= INT64_MIN && parsed <= INT64_MAX
}

const fieldIssue = (field: string, allowHidden: boolean) => {
  if (!Object.hasOwn(FIELD_TYPES, field)) return `Unknown field in filter: "${field}"`
  if (field === "hid" && !allowHidden) return `Hidden field cannot be filtered: "${field}"`
  return null
}

const scalarIssue = (field: string, value: unknown) =>
  isScalar(value) ? null : `Filter value for "${field}" must be a string, number, boolean, bigint, or null`

const typedIssue = (field: string, value: unknown) => {
  // Production returns before any type check when the value is null, so null is
  // accepted on every field type.
  if (value === null) return null
  switch (FIELD_TYPES[field]) {
    case "integer":
      return isValidInteger(value) ? null : `Filter value for "${field}" must be an integer`
    case "number":
      return isValidNumber(value) ? null : `Filter value for "${field}" must be a number`
    case "boolean":
      return isValidBoolean(value) ? null : `Filter value for "${field}" must be a boolean`
    case "bigint":
      return isValidBigint(value) ? null : `Filter value for "${field}" must be a bigint`
    case "text":
      return typeof value === "boolean" ? `Filter value for "${field}" must be a string or number` : null
    default:
      return null
  }
}

// @explicit-return -- Recursive tree check needs the return type to break inference.
const validationIssue = (node: FilterNode, allowHidden: boolean): string | null => {
  switch (node.op) {
    case "and":
    case "or":
      return validationIssue(node.left, allowHidden) ?? validationIssue(node.right, allowHidden)
    case "not":
      return validationIssue(node.node, allowHidden)
    case "in": {
      const issue = fieldIssue(node.field, allowHidden)
      if (issue !== null) return issue
      for (const value of node.values) {
        const valueIssue = scalarIssue(node.field, value) ?? typedIssue(node.field, value)
        if (valueIssue !== null) return valueIssue
      }
      return null
    }
    case "like":
    case "null":
    case "not_null":
      return fieldIssue(node.field, allowHidden)
    default: {
      const issue = fieldIssue(node.field, allowHidden)
      if (issue !== null) return issue
      return scalarIssue(node.field, node.value) ?? typedIssue(node.field, node.value)
    }
  }
}

const validNode = (node: FilterNode, allowHidden: boolean) =>
  validationIssue(node, allowHidden) === null

// @explicit-return
const paramCount = (node: FilterNode): number => {
  switch (node.op) {
    case "and":
    case "or":
      return paramCount(node.left) + paramCount(node.right)
    case "not":
      return paramCount(node.node)
    case "in":
      return node.values.length
    case "like":
      return 1
    case "null":
    case "not_null":
      return 0
    default:
      return 1
  }
}

// @explicit-return -- Recursive tree walk needs the return type to break inference.
const paramValues = (node: FilterNode): ReadonlyArray<unknown> => {
  switch (node.op) {
    case "and":
    case "or":
      return [...paramValues(node.left), ...paramValues(node.right)]
    case "not":
      return paramValues(node.node)
    case "in":
      return node.values.map((value) => normalizeBoolean(node.field, value))
    case "like":
      return [node.value]
    case "null":
    case "not_null":
      return []
    default:
      return [normalizeBoolean(node.field, node.value)]
  }
}

// @explicit-return
const castCount = (node: FilterNode): number => {
  switch (node.op) {
    case "and":
    case "or":
      return castCount(node.left) + castCount(node.right)
    case "not":
      return castCount(node.node)
    case "in":
      return FIELD_TYPES[node.field] === undefined
        ? 0
        : node.values.filter((value) => value !== null).length
    case "like": {
      const type = FIELD_TYPES[node.field]
      const columnCast = type !== undefined && type !== "text" ? 1 : 0
      return columnCast + 1
    }
    case "null":
    case "not_null":
      return 0
    default: {
      const type = FIELD_TYPES[node.field]
      return node.value === null || type === undefined ? 0 : 1
    }
  }
}

// @explicit-return -- Recursive tree walk needs the return type to break inference.
const castTypes = (node: FilterNode): ReadonlyArray<FilterValueType> => {
  switch (node.op) {
    case "and":
    case "or":
      return [...castTypes(node.left), ...castTypes(node.right)]
    case "not":
      return castTypes(node.node)
    case "in": {
      const type = FIELD_TYPES[node.field]
      if (type === undefined) return []
      return node.values.flatMap((value) => (value === null ? [] : [type]))
    }
    case "like": {
      const type = FIELD_TYPES[node.field]
      const column = type !== undefined && type !== "text" ? ["text" as const] : []
      return [...column, "text" as const]
    }
    case "null":
    case "not_null":
      return []
    default: {
      const type = FIELD_TYPES[node.field]
      return node.value === null || type === undefined ? [] : [type]
    }
  }
}

// @explicit-return -- Recursive tree walk needs the return type to break inference.
const castValues = (node: FilterNode): ReadonlyArray<string> => {
  switch (node.op) {
    case "and":
    case "or":
      return [...castValues(node.left), ...castValues(node.right)]
    case "not":
      return castValues(node.node)
    case "in":
      return FIELD_TYPES[node.field] === undefined
        ? []
        : node.values.filter((value) => value !== null).map(() => "?")
    case "like": {
      const type = FIELD_TYPES[node.field]
      const column = type !== undefined && type !== "text" ? [`t.${quoteIdentifier(node.field)}`] : []
      return [...column, "?"]
    }
    case "null":
    case "not_null":
      return []
    default: {
      const type = FIELD_TYPES[node.field]
      return node.value === null || type === undefined ? [] : ["?"]
    }
  }
}

// @explicit-return
const encodeCount = (node: FilterNode): number => {
  switch (node.op) {
    case "and":
    case "or":
      return encodeCount(node.left) + encodeCount(node.right)
    case "not":
      return encodeCount(node.node)
    case "in":
      return node.values.length
    case "like":
      return 0
    case "null":
    case "not_null":
      return 0
    default:
      return 1
  }
}

// @explicit-return -- Recursive tree walk needs the return type to break inference.
const encodeValues = (node: FilterNode): ReadonlyArray<unknown> => {
  switch (node.op) {
    case "and":
    case "or":
      return [...encodeValues(node.left), ...encodeValues(node.right)]
    case "not":
      return encodeValues(node.node)
    case "in":
      return node.values.map((value) => normalizeBoolean(node.field, value))
    case "like":
      return []
    case "null":
    case "not_null":
      return []
    default:
      return [normalizeBoolean(node.field, node.value)]
  }
}

const normalizeBoolean = (field: string, value: unknown) => {
  if (field !== "b") return value
  if (typeof value === "boolean") return value ? 1 : 0
  if (value === "true" || value === "1") return 1
  if (value === "false" || value === "0") return 0
  return value
}

const encoder = new TextEncoder()

const compareText = (left: string, right: string) => {
  const a = encoder.encode(left)
  const b = encoder.encode(right)
  const length = Math.min(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1
  }
  return a.length - b.length
}

const compareValues = (left: unknown, right: unknown) => {
  if (left === null || right === null) return null
  const leftRank = typeof left === "number" ? 1 : 2
  const rightRank = typeof right === "number" ? 1 : 2
  if (leftRank !== rightRank) return leftRank < rightRank ? -1 : 1
  if (typeof left === "number" && typeof right === "number") {
    return left < right ? -1 : left > right ? 1 : 0
  }
  if (typeof left === "string" && typeof right === "string") return compareText(left, right)
  return 0
}

const likePattern = (pattern: string) =>
  new RegExp(
    `^${pattern
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%/g, ".*")
      .replace(/_/g, ".")}$`,
    "i"
  )

const matchesLike = (value: unknown, pattern: string) => {
  if (typeof value === "string") return likePattern(pattern).test(value)
  if (typeof value === "number" || typeof value === "boolean") {
    return likePattern(pattern).test(String(value))
  }
  return null
}

const fieldValueOf = (row: RowValues, field: string) => {
  switch (field) {
    case "n":
      return row.n
    case "r":
      return row.r
    case "s":
      return row.s
    case "b":
      return row.b
    case "seq":
      return row.seq
    case "j":
      return row.j
    case "hid":
      return row.hid
    case "we?ird":
      return row["we?ird"]
    case 'we"ird':
      return row['we"ird']
    default:
      return null
  }
}

// @explicit-return -- Recursive tree evaluation needs the return type to break inference.
const evalNode = (node: FilterNode, row: RowValues): boolean | null => {
  switch (node.op) {
    case "and": {
      const left = evalNode(node.left, row)
      const right = evalNode(node.right, row)
      return left === false || right === false ? false : left === null || right === null ? null : true
    }
    case "or": {
      const left = evalNode(node.left, row)
      const right = evalNode(node.right, row)
      return left === true || right === true ? true : left === null || right === null ? null : false
    }
    case "not": {
      const inner = evalNode(node.node, row)
      return inner === null ? null : !inner
    }
    case "null":
      return fieldValueOf(row, node.field) === null
    case "not_null":
      return fieldValueOf(row, node.field) !== null
    case "like":
      return matchesLike(fieldValueOf(row, node.field), node.value)
    case "in": {
      if (node.values.length === 0) return false
      const value = fieldValueOf(row, node.field)
      if (value === null) return null
      return node.values.some(
        (candidate) => compareValues(normalizeBoolean(node.field, value), normalizeBoolean(node.field, candidate)) === 0
      )
    }
    default: {
      const left = fieldValueOf(row, node.field)
      if (left === null) return null
      const cmp = compareValues(normalizeBoolean(node.field, left), normalizeBoolean(node.field, node.value))
      if (cmp === null) return null
      switch (node.op) {
        case "eq":
          return cmp === 0
        case "neq":
          return cmp !== 0
        case "gt":
          return cmp > 0
        case "gte":
          return cmp >= 0
        case "lt":
          return cmp < 0
        case "lte":
          return cmp <= 0
      }
    }
  }
}

const selectedIds = (history: History) => {
  const ids: Array<number> = []
  history.rows.forEach((row, index) => {
    if (evalNode(history.node, row) === true) ids.push(index + 1)
  })
  return ids
}

const quoteIdentifier = (field: string) => `"${field.replace(/"/g, '""')}"`
const renderPattern = (left: string, right: string) => `${left} LIKE ${right}`
const encodeValue = (field: string, value: unknown) => {
  if (SCHEMA.properties[field]?.type !== "boolean") return value
  if (typeof value === "boolean") return value ? 1 : 0
  if (typeof value === "string") {
    const normalized = value.toLowerCase()
    if (normalized === "true" || normalized === "1") return 1
    if (normalized === "false" || normalized === "0") return 0
  }
  return value
}

const SQL_TYPE: Record<FilterValueType, string> = {
  text: "TEXT",
  integer: "INTEGER",
  number: "REAL",
  boolean: "INTEGER",
  bigint: "INTEGER"
}

// @explicit-return -- Recursive tree walk needs the return type to break inference.
const buildNode = (node: FilterNode): FilterNode => {
  switch (node.op) {
    case "and":
      return Filter.and(buildNode(node.left), buildNode(node.right))
    case "or":
      return Filter.or(buildNode(node.left), buildNode(node.right))
    case "not":
      return Filter.not(buildNode(node.node))
    case "in":
      return Filter.field(node.field).in(node.values)
    case "like":
      return Filter.field(node.field).like(node.value)
    case "null":
      return Filter.field(node.field).null()
    case "not_null":
      return Filter.field(node.field).notNull()
    case "eq":
      return Filter.field(node.field).eq(node.value)
    case "neq":
      return Filter.field(node.field).neq(node.value)
    case "gt":
      return Filter.field(node.field).gt(node.value)
    case "gte":
      return Filter.field(node.field).gte(node.value)
    case "lt":
      return Filter.field(node.field).lt(node.value)
    case "lte":
      return Filter.field(node.field).lte(node.value)
  }
}

const makeOptions = (withCast: boolean) => {
  const counters: {
    casts: number
    encodes: number
    castTypes: Array<FilterValueType>
    castValues: Array<string>
    encodeValues: Array<unknown>
  } = {
    casts: 0,
    encodes: 0,
    castTypes: [],
    castValues: [],
    encodeValues: []
  }
  const options: FilterCompileOptions = {
    quoteIdentifier,
    caseInsensitivePattern: renderPattern,
    encodeValue: (field, value) => {
      counters.encodes += 1
      const encoded = encodeValue(field, value)
      counters.encodeValues.push(encoded)
      return encoded
    }
  }
  if (withCast) {
    options.castValue = (expr, type) => {
      counters.casts += 1
      counters.castTypes.push(type)
      counters.castValues.push(expr)
      return `CAST(${expr} AS ${SQL_TYPE[type]})`
    }
  }
  return { options, counters }
}

const compile = (node: FilterNode, options: FilterCompileOptions) =>
  Effect.gen(function* () {
    const program = yield* Effect.try({
      try: () => filterNodeToWhereClause(node, SCHEMA, "oracle", options),
      catch: () => ({ ok: false as const, tag: "defect", issues: [], collection: "" })
    })
    if (!Effect.isEffect(program)) {
      return { ok: false as const, tag: "defect", issues: [], collection: "" }
    }
    const exit = yield* Effect.exit(program)
    if (Exit.isSuccess(exit)) return { ok: true as const, where: exit.value }
    const failure = Cause.findErrorOption(exit.cause)
    if (Option.isSome(failure)) {
      return {
        ok: false as const,
        tag: failure.value._tag,
        issues: failure.value.issues,
        collection: failure.value.collection
      }
    }
    return { ok: false as const, tag: "defect", issues: [], collection: "" }
  })

const countPlaceholders = (sql: string) => {
  let count = 0
  let quoted = false
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]
    if (char === '"') {
      if (quoted && sql[index + 1] === '"') {
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (!quoted && char === "?") {
      count += 1
    }
  }
  return count
}

const columnType = (column: Column) => {
  switch (column) {
    case "n":
    case "b":
    case "seq":
      return "INTEGER"
    case "r":
      return "REAL"
    default:
      return "TEXT"
  }
}

const toSqlParams = (params: ReadonlyArray<unknown>) =>
  params.map((value) => {
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
      return value
    }
    if (typeof value === "boolean") return value ? 1 : 0
    return null
  })

const execute = (where: { sql: string; params: ReadonlyArray<unknown> }, rows: ReadonlyArray<RowValues>) => {
  const db = new DatabaseSync(":memory:")
  try {
    db.exec(
      `CREATE TABLE t (id INTEGER PRIMARY KEY, ${COLUMNS.map(
        (column) => `${quoteIdentifier(column)} ${columnType(column)}`
      ).join(", ")})`
    )
    const placeholders = ["id", ...COLUMNS].map(() => "?").join(", ")
    const insert = db.prepare(
      `INSERT INTO t (id, ${COLUMNS.map(quoteIdentifier).join(", ")}) VALUES (${placeholders})`
    )
    rows.forEach((row, index) => {
      insert.run(index + 1, ...COLUMNS.map((column) => row[column]))
    })
    const result = db
      .prepare(`SELECT id FROM t WHERE ${where.sql} ORDER BY id`)
      .all(...toSqlParams(where.params))
    return result.map((row) => Number(row["id"]))
  } finally {
    db.close()
  }
}

const observedAt = (
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
  checkpoint: string
) => trace.find((entry) => entry.checkpoint === checkpoint)?.value

type OkOutcome = {
  kind: "ok"
  sql: string
  params: ReadonlyArray<unknown>
  placeholderCount: number
  selectedIds?: ReadonlyArray<number>
}

const isOkOutcome = (value: unknown): value is OkOutcome => {
  if (typeof value !== "object" || value === null) return false
  return "kind" in value && value.kind === "ok"
}

type ErrorOutcome = {
  kind: "error"
  tag: string
  issues?: ReadonlyArray<string>
  collection?: string
}

const isErrorOutcome = (value: unknown): value is ErrorOutcome => {
  if (typeof value !== "object" || value === null) return false
  return "kind" in value && value.kind === "error"
}

// @explicit-return -- Recursive tree check needs the return type to break inference.
const hasEmptyIn = (node: FilterNode): boolean => {
  switch (node.op) {
    case "and":
    case "or":
      return hasEmptyIn(node.left) || hasEmptyIn(node.right)
    case "not":
      return hasEmptyIn(node.node)
    case "in":
      return node.values.length === 0
    default:
      return false
  }
}

// @explicit-return -- Recursive tree check needs the return type to break inference.
const hasField = (node: FilterNode, field: string): boolean => {
  switch (node.op) {
    case "and":
    case "or":
      return hasField(node.left, field) || hasField(node.right, field)
    case "not":
      return hasField(node.node, field)
    case "in":
    case "like":
    case "null":
    case "not_null":
      return node.field === field
    default:
      return node.field === field
  }
}

// @explicit-return -- Recursive tree check needs the return type to break inference.
const hasQuotedField = (node: FilterNode): boolean => {
  switch (node.op) {
    case "and":
    case "or":
      return hasQuotedField(node.left) || hasQuotedField(node.right)
    case "not":
      return hasQuotedField(node.node)
    case "in":
    case "like":
    case "null":
    case "not_null":
      return node.field.includes('"')
    default:
      return node.field.includes('"')
  }
}

// @explicit-return -- Recursive tree check needs the return type to break inference.
const hasLike = (node: FilterNode): boolean => {
  switch (node.op) {
    case "and":
    case "or":
      return hasLike(node.left) || hasLike(node.right)
    case "not":
      return hasLike(node.node)
    case "like":
      return true
    default:
      return false
  }
}

const isNested = (node: FilterNode) =>
  node.op === "and" || node.op === "or" || node.op === "not"

const allStates = (history: History) => {
  const states: Array<string> = [validNode(history.node, history.allowHidden) ? "compiled" : "rejected"]
  if (history.rows.length > 0) states.push("rows")
  if (hasEmptyIn(history.node)) states.push("empty-in")
  if (hasField(history.node, "hid")) states.push("hidden")
  if (hasQuotedField(history.node)) states.push("quoted")
  if (hasLike(history.node)) states.push("like")
  if (isNested(history.node)) states.push("nested")
  return states
}

const statesFor = (history: History, declared: ReadonlyArray<string>) =>
  allStates(history).filter((state) => declared.includes(state))

const rowArb: fc.Arbitrary<RowValues> = fc.record({
  n: fc.option(fc.integer({ min: -5, max: 10 }), { nil: null }),
  r: fc.option(fc.oneof(fc.integer({ min: -5, max: 10 }), fc.constant(1.5), fc.constant(-0.5)), {
    nil: null
  }),
  s: fc.option(fc.constantFrom(...TEXT_VALUES), { nil: null }),
  b: fc.option(fc.constantFrom(0, 1), { nil: null }),
  seq: fc.option(fc.integer({ min: 0, max: 12 }), { nil: null }),
  j: fc.option(fc.constantFrom(...JSON_VALUES), { nil: null }),
  hid: fc.option(fc.constantFrom("h1", "h2"), { nil: null }),
  "we?ird": fc.option(fc.constantFrom("w1", "w2"), { nil: null }),
  'we"ird': fc.option(fc.constantFrom("q1", "q2"), { nil: null })
})

const textValue: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom(...TEXT_VALUES),
  fc.boolean(),
  fc.constant(["arr"]),
  fc.constant({ obj: 1 })
)

const integerValue: fc.Arbitrary<unknown> = fc.oneof(
  fc.integer({ min: -5, max: 12 }),
  fc.constant("abc"),
  fc.boolean(),
  fc.constant(["arr"]),
  fc.constant({ obj: 1 })
)

const numberValue: fc.Arbitrary<unknown> = fc.oneof(
  fc.oneof(fc.integer({ min: -5, max: 12 }), fc.constant(1.5), fc.constant(-0.5)),
  fc.constant("abc"),
  fc.boolean(),
  fc.constant(["arr"]),
  fc.constant({ obj: 1 })
)

const booleanValue: fc.Arbitrary<unknown> = fc.oneof(
  fc.boolean(),
  fc.constantFrom(0, 1),
  fc.constant("true"),
  fc.constant("false"),
  fc.constant("yes"),
  fc.constant(2),
  fc.constant(["arr"]),
  fc.constant({ obj: 1 })
)

const jsonValue: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom(...JSON_VALUES),
  fc.constant(["arr"]),
  fc.constant({ obj: 1 })
)

const unknownValue: fc.Arbitrary<unknown> = fc.oneof(
  fc.integer({ min: -5, max: 12 }),
  fc.constantFrom(...TEXT_VALUES),
  fc.boolean(),
  fc.constant(["arr"]),
  fc.constant({ obj: 1 })
)

const valueFor = (field: string) => {
  switch (field) {
    case "n":
    case "seq":
      return integerValue
    case "r":
      return numberValue
    case "b":
      return booleanValue
    case "j":
      return jsonValue
    case "s":
    case "hid":
    case "we?ird":
    case 'we"ird':
      return textValue
    default:
      return unknownValue
  }
}

const LIKE_FIELD_SET = new Set<string>(["s", "n", "r", "j", "we?ird", 'we"ird', "hid"])

const leafFor = (field: string) => {
  const value = valueFor(field)
  const comparison = fc.record({
    op: fc.constantFrom(...COMPARISONS),
    field: fc.constant(field),
    value
  })
  const inList = fc.record({
    op: fc.constant("in" as const),
    field: fc.constant(field),
    values: fc.array(value, { maxLength: 3 })
  })
  const nullCheck = fc.record({
    op: fc.constantFrom("null" as const, "not_null" as const),
    field: fc.constant(field)
  })
  const leaves: Array<fc.Arbitrary<FilterNode>> = [comparison, inList, nullCheck]
  if (LIKE_FIELD_SET.has(field)) {
    leaves.push(
      fc.record({
        op: fc.constant("like" as const),
        field: fc.constant(field),
        value: fc.constantFrom(...PATTERNS)
      })
    )
  }
  return fc.oneof(...leaves)
}

// @explicit-return -- Recursive arbitrary builder needs the return type to break inference.
const nodeArb = (depth: number): fc.Arbitrary<FilterNode> => {
  const leaf = fc.oneof(...FIELD_NAMES.map(leafFor))
  if (depth <= 0) return leaf
  return fc.oneof(
    leaf,
    fc.record({
      op: fc.constant("and" as const),
      left: nodeArb(depth - 1),
      right: nodeArb(depth - 1)
    }),
    fc.record({
      op: fc.constant("or" as const),
      left: nodeArb(depth - 1),
      right: nodeArb(depth - 1)
    }),
    fc.record({ op: fc.constant("not" as const), node: nodeArb(depth - 1) })
  )
}

// @explicit-return -- Branches return different arbitrary specializations; widen to a single arbitrary.
const validationValueFor = (field: string): fc.Arbitrary<unknown> => {
  switch (field) {
    case "n":
      return fc.oneof(
        fc.integer({ min: -5, max: 12 }),
        fc.constantFrom("+5", " 5 ", "1.5", "1e3", "0x10", "", "007", "5.0"),
        fc.bigInt({ min: -10n, max: 10n }),
        fc.boolean(),
        fc.constant(null),
        fc.constant(["arr"]),
        fc.constant({ obj: 1 })
      )
    case "r":
      return fc.oneof(
        fc.oneof(fc.integer({ min: -5, max: 12 }), fc.constant(1.5), fc.constant(-0.5)),
        fc.constantFrom("1e3", "1.5", ".5", "5.", "+2", "1e400", "Infinity", "-Infinity", ""),
        fc.boolean(),
        fc.constant(null),
        fc.constant(["arr"]),
        fc.constant({ obj: 1 })
      )
    case "b":
      return fc.oneof(
        fc.boolean(),
        fc.constantFrom(0, 1, "true", "false", "TRUE", "False", "1", "0", "yes", ""),
        fc.constant(2),
        fc.constant(-1),
        fc.constant(null),
        fc.constant(["arr"]),
        fc.constant({ obj: 1 })
      )
    case "seq":
      return fc.oneof(
        fc.integer({ min: -5, max: 12 }),
        fc.constantFrom(
          "9223372036854775807",
          "9223372036854775808",
          "-9223372036854775809",
          "-9223372036854775808",
          "+5",
          "5",
          " 5 ",
          "1.5",
          ""
        ),
        fc.bigInt({ min: -(1n << 66n), max: 1n << 66n }),
        fc.constant(Number.MAX_SAFE_INTEGER + 1),
        fc.boolean(),
        fc.constant(null),
        fc.constant(["arr"]),
        fc.constant({ obj: 1 })
      )
    case "j":
      return fc.oneof(
        fc.constantFrom(...JSON_VALUES),
        fc.boolean(),
        fc.integer({ min: -5, max: 12 }),
        fc.constant(["arr"]),
        fc.constant({ obj: 1 })
      )
    default:
      return fc.oneof(
        fc.constantFrom(...TEXT_VALUES),
        fc.integer({ min: -5, max: 12 }),
        fc.constant(1.5),
        fc.boolean(),
        fc.constant(["arr"]),
        fc.constant({ obj: 1 })
      )
  }
}

const validationLeafFor = (field: string) => {
  const value = validationValueFor(field)
  const comparison = fc.record({
    op: fc.constantFrom(...COMPARISONS),
    field: fc.constant(field),
    value
  })
  const inList = fc.record({
    op: fc.constant("in" as const),
    field: fc.constant(field),
    values: fc.array(value, { maxLength: 3 })
  })
  const nullCheck = fc.record({
    op: fc.constantFrom("null" as const, "not_null" as const),
    field: fc.constant(field)
  })
  const leaves: Array<fc.Arbitrary<FilterNode>> = [comparison, inList, nullCheck]
  if (LIKE_FIELD_SET.has(field)) {
    leaves.push(
      fc.record({
        op: fc.constant("like" as const),
        field: fc.constant(field),
        value: fc.constantFrom(...PATTERNS)
      })
    )
  }
  return fc.oneof(...leaves)
}

// @explicit-return -- Recursive arbitrary builder needs the return type to break inference.
const validationNodeArb = (depth: number): fc.Arbitrary<FilterNode> => {
  const leaf = fc.oneof(...FIELD_NAMES.map(validationLeafFor))
  if (depth <= 0) return leaf
  return fc.oneof(
    leaf,
    fc.record({
      op: fc.constant("and" as const),
      left: validationNodeArb(depth - 1),
      right: validationNodeArb(depth - 1)
    }),
    fc.record({
      op: fc.constant("or" as const),
      left: validationNodeArb(depth - 1),
      right: validationNodeArb(depth - 1)
    }),
    fc.record({ op: fc.constant("not" as const), node: validationNodeArb(depth - 1) })
  )
}

const rejectionHistoryArb: fc.Arbitrary<History> = fc.record({
  rows: fc.array(rowArb, { maxLength: 0 }),
  node: validationNodeArb(2),
  allowHidden: fc.boolean()
})

const historyArb: fc.Arbitrary<History> = fc.record({
  rows: fc.array(rowArb, { maxLength: 4 }),
  node: nodeArb(2),
  allowHidden: fc.boolean()
})

const rowOne: RowValues = {
  n: 1,
  r: 1.5,
  s: "alpha",
  b: 1,
  seq: 1,
  j: '"x"',
  hid: "h1",
  "we?ird": "w1",
  'we"ird': "q1"
}

const eqOne: FilterNode = { op: "eq", field: "n", value: 1 }
const hiddenEq: FilterNode = { op: "eq", field: "hid", value: "h1" }
const likeS: FilterNode = { op: "like", field: "s", value: "%a%" }

const compileOnly =
  (withCast: boolean) => (history: History, observe: (checkpoint: string, value: unknown) => void) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { options, counters } = makeOptions(withCast)
        options.allowHiddenFields = history.allowHidden
        const result = yield* compile(buildNode(history.node), options)
        observe("casts", counters.casts)
        observe("cast-types", [...counters.castTypes])
        observe("cast-values", [...counters.castValues])
        observe("encodes", counters.encodes)
        observe("encode-values", [...counters.encodeValues])
        observe("params", result.ok ? [...result.where.params] : [])
        observe(
          "outcome",
          result.ok
            ? {
                kind: "ok",
                sql: result.where.sql,
                params: result.where.params,
                placeholderCount: countPlaceholders(result.where.sql)
              }
            : { kind: "error", tag: result.tag, issues: result.issues, collection: result.collection }
        )
      })
    )

const describeError = (error: unknown) =>
  error instanceof Error
    ? { type: "error", message: error.message }
    : { type: "error", message: "unknown error" }

const selectionDriver = (history: History, observe: (checkpoint: string, value: unknown) => void) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { options, counters } = makeOptions(false)
      options.allowHiddenFields = history.allowHidden
      const result = yield* compile(buildNode(history.node), options)
      observe("casts", counters.casts)
      observe("encodes", counters.encodes)
      if (!result.ok) {
        observe("outcome", {
          kind: "error",
          tag: result.tag,
          issues: result.issues,
          collection: result.collection
        })
        return
      }
      let ids: ReadonlyArray<number> | null = null
      const executed = yield* Effect.result(
        Effect.try({
          try: () => execute(result.where, history.rows),
          catch: (error) => describeError(error)
        })
      )
      if (Result.isSuccess(executed)) ids = executed.success
      else observe("sql-error", executed.failure)
      observe("outcome", {
        kind: "ok",
        sql: result.where.sql,
        params: result.where.params,
        placeholderCount: countPlaceholders(result.where.sql),
        selectedIds: ids
      })
    })
  )

const LIMITS =
  "Runs SQLite only, so PostgreSQL ILIKE and MySQL casts belong to the dialect " +
  "tests. A comparison value of null is accepted by validateTypedValue before any " +
  "type check and is covered by one constructed rejection history; the row-selecting " +
  "laws do not generate it because = NULL never selects a row. Text ordering compares " +
  "UTF-8 bytes, matching SQLite BINARY."

oracleProperty({
  id: "filter/alignment",
  law: {
    statement:
      "For every filter that compiles, the number of placeholder tokens in the " +
      "SQL equals the number of params, and the params follow the tree's " +
      "left-to-right order; a token is a ? outside a quoted identifier.",
    authority:
      "packages/collection/src/filter/compiler.ts:149-152 and the operator " +
      "construction at 303-414.",
    limits: LIMITS
  },
  owns: ["src/filter/compiler.ts#filterNodeToWhereClause"],
  histories: {
    arbitrary: historyArb,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["compiled"],
    constructed: [
      {
        name: "compiled",
        enters: ["compiled"],
        build: () => ({ rows: [], node: eqOne, allowHidden: false })
      }
    ]
  },
  reached: (history) => statesFor(history, ["compiled"]),
  model: (history) => ({
    valid: validNode(history.node, history.allowHidden),
    count: paramCount(history.node),
    params: paramValues(history.node)
  }),
  driver: compileOnly(false),
  check: (_history, trace, expected) => {
    if (!expected.valid) return pass
    const outcome = observedAt(trace, "outcome")
    if (!isOkOutcome(outcome)) return pass
    return (
      differs("params", "A1", observedAt(trace, "params"), expected.params) ??
      differs("param-count", "A1", outcome.params.length, expected.count) ??
      differs("placeholders", "A1", outcome.placeholderCount, expected.count) ??
      pass
    )
  },
  calibrations: [
    {
      name: "placeholder-miscount",
      law: "A1",
      history: { constructed: "compiled" },
      corrupt: (trace) =>
        trace.map((entry) => {
          if (entry.checkpoint !== "params") return entry
          const value = Array.isArray(entry.value) ? [...entry.value, 0] : entry.value
          return { checkpoint: entry.checkpoint, value }
        })
    }
  ]
})

oracleProperty({
  id: "filter/selection",
  law: {
    statement:
      "For every filter, schema, and row set, the emitted SQL with its params, " +
      "executed by SQLite, selects exactly the rows for which the filter is true " +
      "under SQL three-valued logic.",
    authority: "packages/collection/src/filter/compiler.ts:133-164 and filter/types.ts:32-71.",
    limits: LIMITS
  },
  owns: ["src/filter/compiler.ts#filterNodeToWhereClause"],
  histories: {
    arbitrary: historyArb,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["compiled", "rows"],
    constructed: [
      {
        name: "compiled",
        enters: ["compiled"],
        build: () => ({ rows: [], node: eqOne, allowHidden: false })
      },
      {
        name: "rows",
        enters: ["rows"],
        build: () => ({ rows: [rowOne], node: eqOne, allowHidden: false })
      },
      {
        name: "lte",
        enters: ["rows"],
        build: () => ({
          rows: [rowOne],
          node: { op: "lte", field: "n", value: 5 },
          allowHidden: false
        })
      },
      {
        name: "like",
        enters: ["rows"],
        build: () => ({ rows: [rowOne], node: likeS, allowHidden: false })
      }
    ]
  },
  reached: (history) => statesFor(history, ["compiled", "rows"]),
  model: (history) => ({
    valid: validNode(history.node, history.allowHidden),
    ids: selectedIds(history)
  }),
  driver: selectionDriver,
  check: (_history, trace, expected) => {
    if (!expected.valid) return pass
    const outcome = observedAt(trace, "outcome")
    const ids = isOkOutcome(outcome) ? (outcome.selectedIds ?? []) : null
    return differs("selected-ids", "A2", ids, expected.ids) ?? pass
  },
  calibrations: [
    {
      name: "rows-dropped",
      law: "A2",
      history: { constructed: "rows" },
      corrupt: (trace) =>
        trace.map((entry) => {
          if (entry.checkpoint !== "outcome" || !isOkOutcome(entry.value)) return entry
          return {
            checkpoint: entry.checkpoint,
            value: { ...entry.value, selectedIds: [] }
          }
        })
    }
  ]
})

oracleProperty({
  id: "filter/rejection",
  law: {
    statement:
      "For every filter that names an unknown or hidden field, or carries a " +
      "non-scalar or ill-typed value, compilation fails with a ValidationError " +
      "that names the collection and the specific issue, and produces no SQL.",
    authority: "packages/collection/src/filter/compiler.ts:137-147, 206-301, 354-373.",
    limits: LIMITS
  },
  owns: ["src/filter/compiler.ts#filterNodeToWhereClause"],
  histories: {
    arbitrary: rejectionHistoryArb,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["rejected", "hidden", "compiled"],
    constructed: [
      {
        name: "rejected",
        enters: ["rejected"],
        build: () => ({ rows: [], node: hiddenEq, allowHidden: false })
      },
      {
        name: "coercible",
        enters: ["compiled"],
        build: () => ({
          rows: [],
          node: { op: "eq", field: "n", value: "+5" },
          allowHidden: false
        })
      },
      {
        name: "bigint-range",
        enters: ["rejected"],
        build: () => ({
          rows: [],
          node: { op: "eq", field: "seq", value: "9223372036854775808" },
          allowHidden: false
        })
      },
      {
        name: "bigint-value",
        enters: ["compiled"],
        build: () => ({
          rows: [],
          node: { op: "eq", field: "seq", value: 5n },
          allowHidden: false
        })
      },
      {
        name: "bigint-min",
        enters: ["compiled"],
        build: () => ({
          rows: [],
          node: { op: "eq", field: "seq", value: -9223372036854775808n },
          allowHidden: false
        })
      },
      {
        name: "bigint-max",
        enters: ["compiled"],
        build: () => ({
          rows: [],
          node: { op: "eq", field: "seq", value: 9223372036854775807n },
          allowHidden: false
        })
      },
      {
        name: "bigint-over",
        enters: ["rejected"],
        build: () => ({
          rows: [],
          node: { op: "eq", field: "seq", value: 9223372036854775808n },
          allowHidden: false
        })
      },
      {
        name: "hidden",
        enters: ["hidden"],
        build: () => ({ rows: [], node: hiddenEq, allowHidden: true })
      },
      {
        name: "unknown-field",
        enters: ["rejected"],
        build: () => ({ rows: [], node: { op: "eq", field: "nope", value: 1 }, allowHidden: false })
      },
      {
        name: "non-scalar",
        enters: ["rejected"],
        build: () => ({ rows: [], node: { op: "eq", field: "n", value: 5n }, allowHidden: false })
      },
      {
        name: "typed-null",
        enters: ["compiled"],
        build: () => ({ rows: [], node: { op: "eq", field: "n", value: null }, allowHidden: false })
      },
      {
        name: "number-empty-string",
        enters: ["rejected"],
        build: () => ({ rows: [], node: { op: "eq", field: "r", value: "" }, allowHidden: false })
      },
      {
        name: "number-exponent",
        enters: ["compiled"],
        build: () => ({ rows: [], node: { op: "eq", field: "r", value: "1e3" }, allowHidden: false })
      },
      {
        name: "number-overflow",
        enters: ["rejected"],
        build: () => ({ rows: [], node: { op: "eq", field: "r", value: "1e400" }, allowHidden: false })
      },
      {
        name: "number-boolean",
        enters: ["rejected"],
        build: () => ({ rows: [], node: { op: "eq", field: "r", value: true }, allowHidden: false })
      },
      {
        name: "boolean-word",
        enters: ["rejected"],
        build: () => ({ rows: [], node: { op: "eq", field: "b", value: "yes" }, allowHidden: false })
      },
      {
        name: "boolean-case",
        enters: ["rejected"],
        build: () => ({ rows: [], node: { op: "eq", field: "b", value: "TRUE" }, allowHidden: false })
      },
      {
        name: "bigint-min-literal",
        enters: ["compiled"],
        build: () => ({
          rows: [],
          node: { op: "eq", field: "seq", value: "-9223372036854775808" },
          allowHidden: false
        })
      },
      {
        name: "bigint-max-literal",
        enters: ["compiled"],
        build: () => ({
          rows: [],
          node: { op: "eq", field: "seq", value: "9223372036854775807" },
          allowHidden: false
        })
      },
      {
        name: "bigint-number-string",
        enters: ["compiled"],
        build: () => ({ rows: [], node: { op: "eq", field: "seq", value: "5" }, allowHidden: false })
      },
      {
        name: "bigint-non-integer",
        enters: ["rejected"],
        build: () => ({ rows: [], node: { op: "eq", field: "seq", value: "1.5" }, allowHidden: false })
      },
      {
        name: "bigint-boolean",
        enters: ["rejected"],
        build: () => ({ rows: [], node: { op: "eq", field: "seq", value: true }, allowHidden: false })
      }
    ]
  },
  reached: (history) => statesFor(history, ["rejected", "hidden", "compiled"]),
  model: (history) => validationIssue(history.node, history.allowHidden) ?? "ok",
  driver: compileOnly(false),
  check: (_history, trace, expected) => {
    const outcome = observedAt(trace, "outcome")
    if (expected === "ok") {
      return differs("outcome", "A3", isOkOutcome(outcome) ? "ok" : "error", "ok") ?? pass
    }
    const failure = isErrorOutcome(outcome) ? outcome.collection : null
    const issues = isErrorOutcome(outcome) ? outcome.issues : null
    return (
      differs("collection", "A3", failure, "oracle") ??
      differs("issues", "A3", issues, [expected]) ??
      pass
    )
  },
  calibrations: [
    {
      name: "rejection-dropped",
      law: "A3",
      history: { constructed: "rejected" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "outcome"
            ? {
                checkpoint: entry.checkpoint,
                value: { kind: "ok", sql: "1 = 1", params: [], placeholderCount: 0 }
              }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "filter/options",
  law: {
    statement:
      "For every compile with castValue and encodeValue, comparison and IN " +
      "placeholders are cast except nulls, like casts a non-text column and its " +
      "pattern (the cast wraps the column reference itself), and the encoder sees " +
      "each comparison or IN value once in order and not the like pattern.",
    authority:
      "packages/collection/src/filter/compiler.ts:8-38, 124-131, 322-373 and the " +
      "type-aware cases in tests/filter/compiler.test.ts.",
    limits: LIMITS
  },
  owns: ["src/filter/compiler.ts#filterNodeToWhereClause"],
  histories: {
    arbitrary: historyArb,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["compiled", "like"],
    constructed: [
      {
        name: "compiled",
        enters: ["compiled"],
        build: () => ({ rows: [], node: eqOne, allowHidden: false })
      },
      {
        name: "like",
        enters: ["like"],
        build: () => ({ rows: [], node: likeS, allowHidden: false })
      }
    ]
  },
  reached: (history) => statesFor(history, ["compiled", "like"]),
  model: (history) => ({
    valid: validNode(history.node, history.allowHidden),
    casts: castCount(history.node),
    castTypes: castTypes(history.node),
    castValues: castValues(history.node),
    encodes: encodeCount(history.node),
    encodeValues: encodeValues(history.node)
  }),
  driver: compileOnly(true),
  check: (_history, trace, expected) => {
    if (!expected.valid) return pass
    return (
      differs("casts", "A4", observedAt(trace, "casts"), expected.casts) ??
      differs("cast-types", "A4", observedAt(trace, "cast-types"), expected.castTypes) ??
      differs("cast-values", "A4", observedAt(trace, "cast-values"), expected.castValues) ??
      differs("encodes", "A4", observedAt(trace, "encodes"), expected.encodes) ??
      differs("encode-values", "A4", observedAt(trace, "encode-values"), expected.encodeValues) ??
      pass
    )
  },
  calibrations: [
    {
      name: "cast-dropped",
      law: "A4",
      history: { constructed: "like" },
      corrupt: (trace) =>
        trace.map((entry) => {
          if (entry.checkpoint !== "cast-values") return entry
          const value = Array.isArray(entry.value) ? [] : entry.value
          return { checkpoint: entry.checkpoint, value }
        })
    }
  ]
})
