/**
 * This oracle owns the dialect wiring of `filterNodeToWhereClause`: for each
 * supported dialect profile, the fragment uses that dialect's identifier
 * quoting, pattern operator, cast style, and parameter list. It checks the
 * compiled fragment, not its execution.
 *
 * ```ts
 * filterNodeToWhereClause(node, schema, "t", sqliteOptions)
 * // → t."s" LIKE ? ESCAPE '\'
 * filterNodeToWhereClause(node, schema, "t", postgresOptions)
 * // → t."s" ILIKE ? ESCAPE E'\\'
 * filterNodeToWhereClause(node, schema, "t", mysqlOptions)
 * // → LOWER(t.`s`) LIKE LOWER(?)
 * ```
 *
 * The hook is the pattern operator. A dialect that renders `LIKE` instead of
 * `ILIKE`, or that forgets to quote an identifier, still returns a string that
 * looks plausible; only a profile check names the promise it broke.
 *
 * Laws:
 *
 * - A4: for every profile and every valid filter, the compiled fragment uses
 *   the profile's identifier quote, its pattern operator when the filter has a
 *   `like`, its cast style when the filter binds a typed value, and the node's
 *   parameter count.
 *
 * The model reads the profile table and the tree; it never calls the compiler.
 * The histories vary the profile, the operator, the field type, and nesting.
 * The driver compiles with the profile's options and observes the quoting,
 * pattern, cast, and params. The check compares them.
 *
 * Limits: checks the emitted fragment only; execution on PostgreSQL is the
 * PGlite oracle, and the server engines are the e2e suites' contract. It does
 * not cover the store's `?` to `$n` rewrite or the MySQL placeholder style. It
 * keeps each value in its column's type. A comparison value of null is an open
 * question and is not generated.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import { Cause, Effect, Exit, Option } from "effect"
import fc from "fast-check"

import type { CollectionSchema } from "@/collection/types.js"
import type { FilterCompileOptions } from "@/filter/compiler.js"
import { filterNodeToWhereClause } from "@/filter/compiler.js"
import type { FilterNode, FilterValueType } from "@/filter/types.js"

const SCHEMA: CollectionSchema = {
  "x-collection-kind": "base",
  type: "object",
  properties: {
    n: { type: "integer" },
    s: { type: "string" },
    b: { type: "boolean" }
  }
}

type Profile = "sqlite" | "postgres" | "mysql"
type Field = "n" | "s" | "b"

type History = {
  profile: Profile
  node: FilterNode
}

const PROFILE = {
  sqlite: {
    quote: "double",
    pattern: "LIKE",
    cast: "none"
  },
  postgres: {
    quote: "double",
    pattern: "ILIKE",
    cast: "postgres"
  },
  mysql: {
    quote: "backtick",
    pattern: "LOWER",
    cast: "cast"
  }
} as const

const doubleQuote = (field: string) => `"${field.replace(/"/g, '""')}"`
const backtickQuote = (field: string) => `\`${field.replace(/`/g, "``")}\``
const sqlitePattern = (left: string, right: string) => `${left} LIKE ${right} ESCAPE '\\'`
const postgresPattern = (left: string, right: string) => `${left} ILIKE ${right} ESCAPE E'\\\\'`
const mysqlPattern = (left: string, right: string) => `LOWER(${left}) LIKE LOWER(${right})`

const pgCast = (expr: string, type: FilterValueType) =>
  `${expr}::${type === "number" ? "double precision" : type}`

const mysqlCast = (expr: string, type: FilterValueType) =>
  type === "text"
    ? `CAST(${expr} AS CHAR)`
    : type === "number"
      ? `CAST(${expr} AS DECIMAL(65,30))`
      : type === "boolean"
        ? `CAST(${expr} AS UNSIGNED)`
        : `CAST(${expr} AS SIGNED)`

const booleanToInteger = (_field: string, value: unknown) =>
  typeof value === "boolean" ? (value ? 1 : 0) : value

const identity = (_field: string, value: unknown) => value

const OPTIONS: Record<Profile, FilterCompileOptions> = {
  sqlite: {
    quoteIdentifier: doubleQuote,
    caseInsensitivePattern: sqlitePattern,
    castValue: (expr) => expr,
    encodeValue: booleanToInteger
  },
  postgres: {
    quoteIdentifier: doubleQuote,
    caseInsensitivePattern: postgresPattern,
    castValue: pgCast,
    encodeValue: identity
  },
  mysql: {
    quoteIdentifier: backtickQuote,
    caseInsensitivePattern: mysqlPattern,
    castValue: mysqlCast,
    encodeValue: booleanToInteger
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

// @explicit-return -- Recursive tree check needs the return type to break inference.
const hasTypedValue = (node: FilterNode): boolean => {
  switch (node.op) {
    case "and":
    case "or":
      return hasTypedValue(node.left) || hasTypedValue(node.right)
    case "not":
      return hasTypedValue(node.node)
    case "in":
      return node.values.length > 0
    case "like":
      return true
    case "null":
    case "not_null":
      return false
    default:
      return node.value !== null
  }
}

// @explicit-return -- Recursive tree count needs the return type to break inference.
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

// @explicit-return -- Recursive tree check needs the return type to break inference.
const hasFieldReference = (node: FilterNode): boolean => {
  switch (node.op) {
    case "and":
    case "or":
      return hasFieldReference(node.left) || hasFieldReference(node.right)
    case "not":
      return hasFieldReference(node.node)
    case "in":
      return node.values.length > 0
    default:
      return true
  }
}

const expectedFlags = (history: History) => ({
  quote: hasFieldReference(history.node) ? PROFILE[history.profile].quote : "none",
  pattern: hasLike(history.node) ? PROFILE[history.profile].pattern : "none",
  cast: hasTypedValue(history.node) ? PROFILE[history.profile].cast : "none",
  params: paramCount(history.node)
})

const TAG = {
  quote: (sql: string) =>
    sql.includes("`") ? "backtick" : sql.includes('"') ? "double" : "none",
  pattern: (sql: string) =>
    sql.includes("ILIKE") ? "ILIKE" : sql.includes("LOWER(") ? "LOWER" : sql.includes(" LIKE ") ? "LIKE" : "none",
  cast: (sql: string) =>
    sql.includes("::") ? "postgres" : sql.includes("CAST(") ? "cast" : "none"
}

const compile = (node: FilterNode, profile: Profile) =>
  Effect.gen(function* () {
    const program = yield* Effect.try({
      try: () => filterNodeToWhereClause(node, SCHEMA, "oracle", OPTIONS[profile]),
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

const TEXT_VALUES = ["", "alpha", "Beta", "a?b"] as const
const PATTERNS = ["%a%", "A%", "_eta", ""] as const
const COMPARISONS = ["eq", "neq", "gt", "gte", "lt", "lte"] as const
const FIELDS: ReadonlyArray<Field> = ["n", "s", "b"]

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
    fc.record({ op: fc.constant("not" as const), node: nodeArb(depth - 1) })
  )
}

const historyArb: fc.Arbitrary<History> = fc.record({
  profile: fc.constantFrom<Profile>("sqlite", "postgres", "mysql"),
  node: nodeArb(2)
})

const eqNode: FilterNode = { op: "eq", field: "n", value: 1 }
const likeNode: FilterNode = { op: "like", field: "s", value: "%a%" }
const nullNode: FilterNode = { op: "null", field: "s" }

const statesFor = (history: History, declared: ReadonlyArray<string>) => {
  const states: Array<string> = [history.profile]
  if (hasLike(history.node)) states.push("like")
  if (!hasTypedValue(history.node)) states.push("value-free")
  return states.filter((state) => declared.includes(state))
}

const LIMITS =
  "Checks the emitted fragment only, not execution on the server engines. " +
  "Does not cover the store's ? to $n rewrite or the MySQL placeholder style. " +
  "Keeps each value in its column's type; a comparison value of null is an " +
  "open question and is not generated."

oracleProperty({
  id: "filter/dialect-profiles",
  law: {
    statement:
      "For every profile and every valid filter, the compiled fragment uses the " +
      "profile's identifier quote, its pattern operator when the filter has a " +
      "like, its cast style when the filter binds a typed value, and the node's " +
      "parameter count.",
    authority:
      "packages/collection/src/filter/compiler.ts:8-38 and the dialect option " +
      "implementations in packages/mira/src/dialect/dialect-postgres.ts:30, " +
      "63-65 and dialect-mysql-core.ts:68-75.",
    limits: LIMITS
  },
  owns: ["src/filter/compiler.ts#filterNodeToWhereClause"],
  histories: {
    arbitrary: historyArb,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["sqlite", "postgres", "mysql", "like", "value-free"],
    constructed: [
      { name: "sqlite", enters: ["sqlite"], build: () => ({ profile: "sqlite", node: eqNode }) },
      {
        name: "postgres-like",
        enters: ["postgres", "like"],
        build: () => ({ profile: "postgres", node: likeNode })
      },
      {
        name: "mysql-null",
        enters: ["mysql", "value-free"],
        build: () => ({ profile: "mysql", node: nullNode })
      }
    ]
  },
  reached: (history) =>
    statesFor(history, ["sqlite", "postgres", "mysql", "like", "value-free"]),
  model: (history) => expectedFlags(history),
  driver: (history, observe) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* compile(history.node, history.profile)
        if (!result.ok) {
          observe("flags", { error: result.tag })
          return
        }
        observe("flags", {
          quote: TAG.quote(result.where.sql),
          pattern: TAG.pattern(result.where.sql),
          cast: TAG.cast(result.where.sql),
          params: result.where.params.length
        })
      })
    ),
  check: (_history, trace, expected) => {
    const actual = trace.find((entry) => entry.checkpoint === "flags")?.value
    return differs("flags", "A4", actual, expected) ?? pass
  },
  calibrations: [
    {
      name: "pattern-downgraded",
      law: "A4",
      history: { constructed: "postgres-like" },
      corrupt: (trace) =>
        trace.map((entry) => {
          if (entry.checkpoint !== "flags") return entry
          return { checkpoint: entry.checkpoint, value: { ...expectedFlags({ profile: "postgres", node: likeNode }), pattern: "LIKE" } }
        })
    }
  ]
})
