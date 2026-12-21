/**
 * This oracle owns `filterNodeToWhereClause`'s row-selection promise on
 * PostgreSQL, executed by PGlite in process. It checks the same law as the
 * SQLite selection oracle, with the PostgreSQL option set the dialect uses:
 * double-quoted identifiers, `ILIKE`, and `::` casts.
 *
 * ```ts
 * filterNodeToWhereClause(Filter.field("n").eq(1), schema, "t", postgresOptions)
 * // → { sql: 't."n"::integer = $1', params: [1] }
 * filterNodeToWhereClause(Filter.field("s").like("%a%"), schema, "t", postgresOptions)
 * // → { sql: 't."s" ILIKE $1', params: ["%a%"] }
 * ```
 *
 * The hook is `ILIKE`: PostgreSQL folds case in the engine, while SQLite folds
 * it in `LIKE` for ASCII only. The model folds case itself, so both engines are
 * judged by one rule.
 *
 * Laws:
 *
 * - A2: for every valid filter, schema, and row set over the five typed
 *   columns, the SQL compiled with the PostgreSQL options, with its `?`
 *   placeholders rewritten to `$n`, selects exactly the rows for which the
 *   filter is true under SQL three-valued logic in PGlite.
 *
 * The model is a same-type three-valued evaluator: comparisons use the field's
 * own type, `ILIKE` is a case-insensitive pattern match, `IN` and the null
 * checks follow SQL truth tables. The histories vary rows and trees over the
 * five typed columns, including nulls, empty `IN`, `ILIKE` patterns, and
 * nesting. The driver runs against one PGlite instance, replacing the table for
 * each history, and observes the selected ids. The check compares them.
 *
 * Limits: PGlite only, in process; the server PostgreSQL, MySQL/MariaDB, and
 * libSQL paths are the e2e suites' contract. The grammar keeps each value in
 * its column's type, so it does not test PostgreSQL cross-type casts. It does
 * not cover `json`, hidden fields, or quoted identifiers; the SQLite oracle
 * does. A comparison value of null is the design's open question and is not
 * generated.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import { PGlite } from "@electric-sql/pglite"
import { Cause, Effect, Exit, Option, Result } from "effect"
import fc from "fast-check"
import { afterAll } from "vitest"

import type { CollectionSchema } from "@/collection/types.js"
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
    seq: { type: "integer", "x-kind": "seqId" }
  }
}

type Row = {
  n: number | null
  r: number | null
  s: string | null
  b: boolean | null
  seq: number | null
}

type History = {
  rows: ReadonlyArray<Row>
  node: FilterNode
}

type Field = "n" | "r" | "s" | "b" | "seq"

const FIELDS: ReadonlyArray<Field> = ["n", "r", "s", "b", "seq"]
const TEXT_VALUES = ["", "alpha", "Beta", "100%", "50%_x", "ünïcode"] as const
const PATTERNS = ["%a%", "A%", "_eta", "100%", "50%_x", ""] as const
const COMPARISONS = ["eq", "neq", "gt", "gte", "lt", "lte"] as const

const quoteIdentifier = (field: string) => `"${field.replace(/"/g, '""')}"`
const renderPattern = (left: string, right: string) => `${left} ILIKE ${right}`
const SQL_TYPE: Record<FilterValueType, string> = {
  text: "text",
  integer: "integer",
  number: "double precision",
  boolean: "boolean",
  bigint: "bigint"
}

const options: FilterCompileOptions = {
  quoteIdentifier,
  caseInsensitivePattern: renderPattern,
  castValue: (expr, type) => `${expr}::${SQL_TYPE[type]}`
}

const rewritePlaceholders = (sql: string) => {
  let result = ""
  let quoted = false
  let index = 0
  for (let cursor = 0; cursor < sql.length; cursor += 1) {
    const char = sql[cursor]
    if (char === '"') {
      if (quoted && sql[cursor + 1] === '"') {
        result += '""'
        cursor += 1
      } else {
        quoted = !quoted
        result += char
      }
    } else if (!quoted && char === "?") {
      index += 1
      result += `$${index}`
    } else {
      result += char
    }
  }
  return result
}

const likePattern = (pattern: string) =>
  new RegExp(
    `^${pattern
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%/g, ".*")
      .replace(/_/g, ".")}$`,
    "i"
  )

const compareValues = (left: unknown, right: unknown) => {
  if (typeof left === "boolean" && typeof right === "boolean") {
    const a = left ? 1 : 0
    const b = right ? 1 : 0
    return a < b ? -1 : a > b ? 1 : 0
  }
  if (typeof left === "number" && typeof right === "number") {
    return left < right ? -1 : left > right ? 1 : 0
  }
  if (typeof left === "string" && typeof right === "string") {
    return left < right ? -1 : left > right ? 1 : 0
  }
  return 0
}

const fieldValueOf = (row: Row, field: string) => {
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
    default:
      return null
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
    case "null":
      return fieldValueOf(row, node.field) === null
    case "not_null":
      return fieldValueOf(row, node.field) !== null
    case "like": {
      const value = fieldValueOf(row, node.field)
      return value === null ? null : likePattern(node.value).test(String(value))
    }
    case "in": {
      if (node.values.length === 0) return false
      const value = fieldValueOf(row, node.field)
      if (value === null) return null
      return node.values.some((candidate) => compareValues(value, candidate) === 0)
    }
    default: {
      const left = fieldValueOf(row, node.field)
      if (left === null) return null
      const cmp = compareValues(left, node.value)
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

const leafFor = (field: Field) => {
  const value: fc.Arbitrary<unknown> =
    field === "s"
      ? fc.constantFrom(...TEXT_VALUES)
      : field === "b"
        ? fc.boolean()
        : fc.integer({ min: -5, max: 12 })
  const ops: ReadonlyArray<"eq" | "neq" | "gt" | "gte" | "lt" | "lte"> =
    field === "s" ? ["eq", "neq"] : COMPARISONS
  const comparison = fc.record({
    op: fc.constantFrom(...ops),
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
  if (field === "s") {
    leaves.push(
      fc.record({
        op: fc.constant("like" as const),
        field: fc.constant("s" as const),
        value: fc.constantFrom(...PATTERNS)
      })
    )
  }
  return fc.oneof(...leaves)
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
  n: fc.option(fc.integer({ min: -5, max: 12 }), { nil: null }),
  r: fc.option(fc.oneof(fc.integer({ min: -5, max: 12 }), fc.constant(1.5)), { nil: null }),
  s: fc.option(fc.constantFrom(...TEXT_VALUES), { nil: null }),
  b: fc.option(fc.boolean(), { nil: null }),
  seq: fc.option(fc.integer({ min: 0, max: 12 }), { nil: null })
})

const historyArb: fc.Arbitrary<History> = fc.record({
  rows: fc.array(rowArb, { maxLength: 4 }),
  node: nodeArb(2)
})

let database: PGlite | undefined

const getDatabase = () => {
  database ??= new PGlite()
  return database
}

afterAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      const openDatabase = database
      if (openDatabase === undefined) return
      yield* Effect.promise(() => openDatabase.close())
    })
  )
)

const pgliteCall = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => ({
      type: "error" as const,
      message: error instanceof Error ? error.message : "unknown error"
    })
  })

const createTable = () =>
  Effect.gen(function* () {
    const db = getDatabase()
    yield* pgliteCall(() => db.exec("DROP TABLE IF EXISTS t"))
    yield* pgliteCall(() =>
      db.exec(
        "CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER, r DOUBLE PRECISION, s TEXT, b BOOLEAN, seq BIGINT)"
      )
    )
    return db
  })

const compile = (node: FilterNode) =>
  Effect.gen(function* () {
    const program = yield* Effect.try({
      try: () => filterNodeToWhereClause(node, SCHEMA, "oracle", options),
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

const rowValues = (row: Row) => [row.n, row.r, row.s, row.b, row.seq]

const selectIds = (history: History, sql: string, params: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const db = yield* createTable()
    yield* Effect.forEach(
      history.rows,
      (row, index) =>
        pgliteCall(() =>
          db.query("INSERT INTO t (id, n, r, s, b, seq) VALUES ($1, $2, $3, $4, $5, $6)", [
            index + 1,
            ...rowValues(row)
          ])
        ),
      { discard: true }
    )
    const result = yield* pgliteCall(() =>
      db.query<{ id: number }>(`SELECT id FROM t WHERE ${sql} ORDER BY id`, [...params])
    )
    return result.rows.map((row) => row.id)
  })

const rowOne: Row = { n: 1, r: 1.5, s: "alpha", b: true, seq: 1 }
const eqOne: FilterNode = { op: "eq", field: "n", value: 1 }
const likeS: FilterNode = { op: "like", field: "s", value: "%a%" }
const emptyIn: FilterNode = { op: "in", field: "s", values: [] }
const nested: FilterNode = {
  op: "and",
  left: { op: "eq", field: "n", value: 1 },
  right: { op: "not", node: { op: "eq", field: "b", value: true } }
}

const statesFor = (history: History, declared: ReadonlyArray<string>) => {
  const states: Array<string> = ["compiled"]
  if (history.rows.length > 0) states.push("rows")
  if (history.node.op === "like") states.push("like")
  if (history.node.op === "in" && history.node.values.length === 0) states.push("empty-in")
  if (history.node.op === "and" || history.node.op === "or" || history.node.op === "not") states.push("nested")
  return states.filter((state) => declared.includes(state))
}

oracleProperty({
  id: "filter/postgres-selection",
  law: {
    statement:
      "For every valid filter, schema, and row set over the five typed " +
      "columns, the SQL compiled with the PostgreSQL options, with its ? " +
      "placeholders rewritten to $n, selects exactly the rows for which the " +
      "filter is true under SQL three-valued logic in PGlite.",
    authority:
      "packages/collection/src/filter/compiler.ts:133-164, " +
      "packages/mira/src/dialect/dialect-postgres.ts:30, 63-65, and the " +
      "PGlite e2e suite.",
    limits:
      "PGlite only, in process. Keeps each value in its column's type, so it " +
      "does not test PostgreSQL cross-type casts, json, hidden fields, or " +
      "quoted identifiers. A comparison value of null is an open question and " +
      "is not generated."
  },
  owns: ["src/filter/compiler.ts#filterNodeToWhereClause"],
  histories: {
    arbitrary: historyArb,
    runs: 40,
    fixedSeeds: [20261204],
    states: ["compiled", "rows", "like", "empty-in", "nested"],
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
        name: "like",
        enters: ["like"],
        build: () => ({ rows: [rowOne], node: likeS })
      },
      {
        name: "empty-in",
        enters: ["empty-in"],
        build: () => ({ rows: [rowOne], node: emptyIn })
      },
      {
        name: "nested",
        enters: ["nested"],
        build: () => ({ rows: [rowOne], node: nested })
      }
    ]
  },
  reached: (history) =>
    statesFor(history, ["compiled", "rows", "like", "empty-in", "nested"]),
  model: (history) => selectedIds(history),
  driver: (history, observe) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* compile(history.node)
        if (!result.ok) {
          observe("selected-ids", null)
          return
        }
        const sql = rewritePlaceholders(result.where.sql)
        const selected = yield* Effect.result(selectIds(history, sql, result.where.params))
        observe("selected-ids", Result.isSuccess(selected) ? selected.success : selected.failure)
      })
    ),
  check: (_history, trace, expected) => {
    const actual = trace.find((entry) => entry.checkpoint === "selected-ids")?.value
    return differs("selected-ids", "A2", actual, expected) ?? pass
  },
  calibrations: [
    {
      name: "pglite-rows-dropped",
      law: "A2",
      history: { constructed: "rows" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "selected-ids"
            ? { checkpoint: entry.checkpoint, value: [] }
            : entry
        )
    }
  ]
})
