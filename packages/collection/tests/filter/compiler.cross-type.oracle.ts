/**
 * This oracle owns `filterNodeToWhereClause`'s promise that a filter value the
 * compiler accepts but holds a type other than the field's own still selects
 * the rows whose cast value matches. It checks the row set an in-memory
 * `node:sqlite` table returns for the fragment, with a SQLite cast profile that
 * wraps every non-null placeholder in `CAST(? AS TEXT|INTEGER|REAL|INTEGER)`.
 *
 * ```ts
 * const where = filterNodeToWhereClause(
 *   { op: "eq", field: "n", value: "007" },
 *   schema,
 *   "t",
 *   castProfile
 * )
 * // => { sql: 't."n" = CAST(? AS INTEGER)', params: ["007"] }
 * ```
 *
 * The hook is the accepted cross-type value. The compiler accepts a number on
 * a text column (only a boolean is refused there), a numeric string on an
 * integer or number column, and a boolean string on a boolean column. Without
 * a cast, SQLite compares storage classes and these values never match their
 * typed rows. With the cast profile the engine coerces the bound value first,
 * so the only remaining question is whether the emitted cast does what the
 * model says it does.
 *
 * Laws:
 *
 * - C1: for every accepted cross-type filter, history, and row set over the
 *   four typed columns, the emitted SQL compiled with the cast profile selects
 *   exactly the rows where the cast value matches under SQL three-valued
 *   logic.
 *
 * The model is an independent cast evaluator: text comparisons stringify both
 * operands, integer and number comparisons numericize both operands, boolean
 * comparisons normalize both operands to 0/1, null rows stay unknown, and
 * `and`/`or`/`not` follow SQL truth tables. It never calls the compiler. The
 * histories vary rows and trees over `s` text, `n` integer, `r` number, and `b`
 * boolean, including same-type controls, null rows, empty `IN`, and nesting.
 * The driver compiles with the cast profile, executes the fragment against a
 * fresh in-memory `node:sqlite` table, and observes the selected ids. The check
 * compares them.
 *
 * Limits: the cast profile is synthetic; SQLite's own dialect cast is the
 * identity, so this oracle exercises the compiler's cast hook rather than the
 * shipped SQLite options. node:sqlite binds every JS number as REAL, so the
 * driver binds integral numbers as integers to keep `CAST(? AS TEXT)` canonical
 * and faithful to the model's `String(value)`. It covers only comparison and
 * `in` on four scalar types, with no `like`, `bigint`/`seqId`, json, hidden
 * fields, or quoted identifier names. A comparison or `IN` value of null is not
 * generated; a null row is. Server engines and their casts remain the dialect
 * and e2e suites' contract.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import { Cause, Effect, Exit, Option } from "effect"
import fc from "fast-check"
import { DatabaseSync } from "node:sqlite"

import type { CollectionSchema } from "@/collection/types.js"
import type { FilterCompileOptions } from "@/filter/compiler.js"
import { filterNodeToWhereClause } from "@/filter/compiler.js"
import type { FilterNode, FilterValueType } from "@/filter/types.js"

const SCHEMA: CollectionSchema = {
  "x-collection-kind": "base",
  type: "object",
  properties: {
    s: { type: "string" },
    n: { type: "integer" },
    r: { type: "number" },
    b: { type: "boolean" }
  }
}

type Field = "s" | "n" | "r" | "b"

type Row = {
  s: string | null
  n: number | null
  r: number | null
  b: number | null
}

type History = {
  rows: ReadonlyArray<Row>
  node: FilterNode
}

const FIELDS: ReadonlyArray<Field> = ["s", "n", "r", "b"]
const COMPARISONS = ["eq", "neq", "gt", "gte", "lt", "lte"] as const

const TEXT_VALUES = ["", "alpha", "Beta", "7", "1.5", "-3", "007", "0"] as const
const INTEGER_STRINGS = ["5", "+5", " 5 ", "007", "-3", "0", "12"] as const
const NUMBER_STRINGS = ["1.5", "1e3", ".5", "+2", "5", "-0.5", "0"] as const
const BOOLEAN_STRINGS = ["true", "false", "1", "0"] as const

const SQL_TYPE: Record<FilterValueType, string> = {
  text: "TEXT",
  integer: "INTEGER",
  number: "REAL",
  boolean: "INTEGER",
  bigint: "INTEGER"
}

const quoteIdentifier = (field: string) => `"${field.replace(/"/g, '""')}"`

const encodeValue = (field: string, value: unknown) => {
  if (SCHEMA.properties[field]?.type !== "boolean") return value
  if (typeof value === "boolean") return value ? 1 : 0
  if (typeof value === "string") {
    if (value === "true" || value === "1") return 1
    if (value === "false" || value === "0") return 0
  }
  return value
}

const OPTIONS: FilterCompileOptions = {
  quoteIdentifier,
  caseInsensitivePattern: (left, right) => `${left} LIKE ${right}`,
  castValue: (expr, type) => `CAST(${expr} AS ${SQL_TYPE[type]})`,
  encodeValue
}

const isField = (field: string): field is Field =>
  field === "s" || field === "n" || field === "r" || field === "b"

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

const normalizeBoolean = (value: unknown) => {
  if (typeof value === "boolean") return value ? 1 : 0
  if (typeof value === "number") return value === 0 ? 0 : 1
  if (value === "true" || value === "1") return 1
  return 0
}

const asText = (value: unknown) => {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value)
  }
  return ""
}

const castCompare = (field: Field, left: unknown, right: unknown) => {
  if (left === null || right === null) return null
  switch (field) {
    case "s":
      return compareText(asText(left), asText(right))
    case "n":
    case "r": {
      const a = Number(left)
      const b = Number(right)
      return a < b ? -1 : a > b ? 1 : 0
    }
    case "b": {
      const a = normalizeBoolean(left)
      const b = normalizeBoolean(right)
      return a < b ? -1 : a > b ? 1 : 0
    }
  }
}

const fieldValueOf = (row: Row, field: Field) => {
  switch (field) {
    case "s":
      return row.s
    case "n":
      return row.n
    case "r":
      return row.r
    case "b":
      return row.b
  }
}

// @explicit-return -- Recursive tree evaluation needs the return type to break inference.
const evalNode = (node: FilterNode, row: Row): boolean | null => {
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
    case "null": {
      const field = node.field
      return isField(field) ? fieldValueOf(row, field) === null : null
    }
    case "not_null": {
      const field = node.field
      return isField(field) ? fieldValueOf(row, field) !== null : null
    }
    case "like":
      return null
    case "in": {
      if (node.values.length === 0) return false
      const field = node.field
      if (!isField(field)) return null
      const left = fieldValueOf(row, field)
      if (left === null) return null
      return node.values.some((candidate) => castCompare(field, left, candidate) === 0)
    }
    default: {
      const field = node.field
      if (!isField(field)) return null
      const left = fieldValueOf(row, field)
      if (left === null) return null
      const cmp = castCompare(field, left, node.value)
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

// @explicit-return -- Branches return different arbitrary specializations; widen to a single arbitrary.
const valueFor = (field: Field): fc.Arbitrary<unknown> => {
  switch (field) {
    case "s":
      return fc.oneof(
        fc.constantFrom(...TEXT_VALUES),
        fc.integer({ min: -5, max: 12 }),
        fc.constant(1.5),
        fc.constant(-0.5)
      )
    case "n":
      return fc.oneof(fc.integer({ min: -5, max: 12 }), fc.constantFrom(...INTEGER_STRINGS))
    case "r":
      return fc.oneof(
        fc.oneof(fc.integer({ min: -5, max: 12 }), fc.constant(1.5), fc.constant(-0.5)),
        fc.constantFrom(...NUMBER_STRINGS)
      )
    case "b":
      return fc.oneof(
        fc.boolean(),
        fc.constantFrom(...BOOLEAN_STRINGS),
        fc.constantFrom(0, 1)
      )
  }
}

const leafFor = (field: Field) => {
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
  return fc.oneof(comparison, inList)
}

// @explicit-return -- Recursive arbitrary builder needs the return type to break inference.
const nodeArb = (depth: number): fc.Arbitrary<FilterNode> => {
  const leaf = fc.oneof(...FIELDS.map(leafFor))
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

const rowArb: fc.Arbitrary<Row> = fc.record({
  s: fc.option(fc.constantFrom(...TEXT_VALUES), { nil: null }),
  n: fc.option(fc.integer({ min: -5, max: 12 }), { nil: null }),
  r: fc.option(fc.oneof(fc.integer({ min: -5, max: 12 }), fc.constant(1.5), fc.constant(-0.5)), {
    nil: null
  }),
  b: fc.option(fc.constantFrom(0, 1), { nil: null })
})

const historyArb: fc.Arbitrary<History> = fc.record({
  rows: fc.array(rowArb, { maxLength: 4 }),
  node: nodeArb(2)
})

// @explicit-return -- Recursive tree check needs the return type to break inference.
const hasCrossType = (
  node: FilterNode,
  field: Field,
  predicate: (value: unknown) => boolean
): boolean => {
  switch (node.op) {
    case "and":
    case "or":
      return hasCrossType(node.left, field, predicate) || hasCrossType(node.right, field, predicate)
    case "not":
      return hasCrossType(node.node, field, predicate)
    case "in":
      return node.field === field && node.values.some(predicate)
    case "null":
    case "not_null":
    case "like":
      return false
    default:
      return node.field === field && predicate(node.value)
  }
}

const allStates = (history: History) => {
  const states: Array<string> = ["compiled"]
  if (history.rows.length > 0) states.push("rows")
  if (hasCrossType(history.node, "s", (value) => typeof value === "number")) states.push("text-cast")
  if (hasCrossType(history.node, "n", (value) => typeof value === "string")) states.push("integer-cast")
  if (hasCrossType(history.node, "r", (value) => typeof value === "string")) states.push("number-cast")
  if (hasCrossType(history.node, "b", (value) => typeof value === "string")) states.push("boolean-cast")
  return states
}

const statesFor = (history: History, declared: ReadonlyArray<string>) =>
  allStates(history).filter((state) => declared.includes(state))

const compile = (node: FilterNode) =>
  Effect.gen(function* () {
    const program = yield* Effect.try({
      try: () => filterNodeToWhereClause(node, SCHEMA, "oracle", OPTIONS),
      catch: () => ({ ok: false as const, tag: "defect" })
    })
    if (!Effect.isEffect(program)) return { ok: false as const, tag: "defect" }
    const exit = yield* Effect.exit(program)
    if (Exit.isSuccess(exit)) return { ok: true as const, where: exit.value }
    const failure = Cause.findErrorOption(exit.cause)
    return Option.isSome(failure)
      ? { ok: false as const, tag: failure.value._tag }
      : { ok: false as const, tag: "defect" }
  })

const selectRows = (where: { sql: string; params: ReadonlyArray<unknown> }, rows: ReadonlyArray<Row>) =>
  Effect.try({
    try: () => execute(where, rows),
    catch: (error) => describeError(error)
  })

const toSqlParams = (params: ReadonlyArray<unknown>) =>
  params.map((value) => {
    if (value === null || typeof value === "string" || typeof value === "bigint") {
      return value
    }
    if (typeof value === "boolean") return value ? 1n : 0n
    // node:sqlite binds every JS number as SQLite REAL, so CAST(7 AS TEXT)
    // would render "7.0" instead of the model's String(7) === "7". Binding an
    // integral number as an integer keeps the text cast canonical.
    if (typeof value === "number") {
      return Number.isSafeInteger(value) ? BigInt(value) : value
    }
    return null
  })

const execute = (
  where: { sql: string; params: ReadonlyArray<unknown> },
  rows: ReadonlyArray<Row>
) => {
  const db = new DatabaseSync(":memory:")
  try {
    db.exec(
      'CREATE TABLE t (id INTEGER PRIMARY KEY, "s" TEXT, "n" INTEGER, "r" REAL, "b" INTEGER)'
    )
    const insert = db.prepare('INSERT INTO t (id, "s", "n", "r", "b") VALUES (?, ?, ?, ?, ?)')
    rows.forEach((row, index) => {
      insert.run(index + 1, row.s, row.n, row.r, row.b)
    })
    const result = db
      .prepare(`SELECT id FROM t WHERE ${where.sql} ORDER BY id`)
      .all(...toSqlParams(where.params))
    return result.map((row) => Number(row["id"]))
  } finally {
    db.close()
  }
}

const describeError = (error: unknown) =>
  error instanceof Error
    ? { type: "error", message: error.message }
    : { type: "error", message: "unknown error" }

const rowOne: Row = { s: "alpha", n: 1, r: 1.5, b: 1 }
const eqOne: FilterNode = { op: "eq", field: "n", value: 1 }

const textRows: ReadonlyArray<Row> = [
  { s: "7", n: 1, r: 1.5, b: 1 },
  { s: "alpha", n: 2, r: 2, b: 0 },
  { s: null, n: null, r: null, b: null }
]
const textCast: FilterNode = { op: "eq", field: "s", value: 7 }
const textCastIn: FilterNode = { op: "in", field: "s", values: [7, "alpha"] }

const integerRows: ReadonlyArray<Row> = [
  { s: "7", n: 7, r: 1.5, b: 1 },
  { s: "alpha", n: 3, r: 2, b: 0 }
]
const integerCast: FilterNode = { op: "eq", field: "n", value: "007" }

const numberRows: ReadonlyArray<Row> = [
  { s: "alpha", n: 1, r: 1.5, b: 1 },
  { s: "Beta", n: 2, r: 2, b: 0 }
]
const numberCast: FilterNode = { op: "eq", field: "r", value: "1.5" }

const booleanRows: ReadonlyArray<Row> = [
  { s: "alpha", n: 1, r: 1.5, b: 1 },
  { s: "Beta", n: 2, r: 2, b: 0 }
]
const booleanCast: FilterNode = { op: "eq", field: "b", value: "true" }

oracleProperty({
  id: "filter/cross-type-cast",
  law: {
    statement:
      "For every accepted cross-type filter, the emitted SQL with the cast " +
      "profile selects exactly the rows where the cast value matches.",
    authority:
      "packages/collection/src/filter/compiler.ts:303-328 and the dialect cast " +
      "implementations in packages/mira/src/dialect/dialect-postgres.ts:30 and " +
      "dialect-mysql-core.ts:68-75.",
    limits:
      "Synthetic SQLite cast profile, not SQLite's own identity cast. Comparison " +
      "and IN only, four scalar types, no like, bigint/seqId, json, hidden fields, " +
      "quoted names, null values, or server engines."
  },
  owns: ["src/filter/compiler.ts#filterNodeToWhereClause"],
  histories: {
    arbitrary: historyArb,
    runs: 60,
    fixedSeeds: [20261204],
    states: ["compiled", "rows", "text-cast", "integer-cast", "number-cast", "boolean-cast"],
    constructed: [
      {
        name: "compiled",
        enters: ["compiled"],
        build: () => ({ rows: [], node: eqOne })
      },
      {
        name: "rows",
        enters: ["rows"],
        build: () => ({ rows: [rowOne], node: eqOne })
      },
      {
        name: "text-cast",
        enters: ["text-cast", "rows"],
        build: () => ({ rows: textRows, node: textCast })
      },
      {
        name: "text-cast-in",
        enters: ["text-cast", "rows"],
        build: () => ({ rows: textRows, node: textCastIn })
      },
      {
        name: "integer-cast",
        enters: ["integer-cast", "rows"],
        build: () => ({ rows: integerRows, node: integerCast })
      },
      {
        name: "number-cast",
        enters: ["number-cast", "rows"],
        build: () => ({ rows: numberRows, node: numberCast })
      },
      {
        name: "boolean-cast",
        enters: ["boolean-cast", "rows"],
        build: () => ({ rows: booleanRows, node: booleanCast })
      }
    ]
  },
  reached: (history) =>
    statesFor(history, [
      "compiled",
      "rows",
      "text-cast",
      "integer-cast",
      "number-cast",
      "boolean-cast"
    ]),
  model: (history) => selectedIds(history),
  driver: (history, observe) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* compile(history.node)
        if (!result.ok) {
          observe("selected-ids", null)
          return
        }
        yield* Effect.match(selectRows(result.where, history.rows), {
          onFailure: (error) => observe("selected-ids", error),
          onSuccess: (ids) => observe("selected-ids", ids)
        })
      })
    ),
  check: (_history, trace, expected) => {
    const actual = trace.find((entry) => entry.checkpoint === "selected-ids")?.value
    return differs("selected-ids", "A5", actual, expected) ?? pass
  },
  calibrations: [
    {
      name: "cross-type-rows-dropped",
      law: "A5",
      history: { constructed: "text-cast" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "selected-ids"
            ? { checkpoint: entry.checkpoint, value: [] }
            : entry
        )
    }
  ]
})
