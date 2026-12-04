/**
 * This oracle owns the two cursor conversions in `cursor.ts`: `cursorFromSeqId`
 * turns a driver `seqId` into a JSON-safe pagination cursor, and `parseCursor`
 * turns the `after` query value back into one. It checks both at the value they
 * return, and at the point where a page is requested.
 *
 * ```ts
 * cursorFromSeqId(42) // → 42
 * cursorFromSeqId(9223372036854775807n) // → "9223372036854775807"
 * cursorFromSeqId(-1) // → null
 * parseCursor("9223372036854775807") // → "9223372036854775807"
 * parseCursor("1.9") // → 1
 * ```
 *
 * The hook is the 2^53 boundary: a `seqId` above 2^53 is exact as a bigint but
 * loses precision as a JavaScript number, so the cursor keeps it as a decimal
 * string. The parser must not route that string through `Number`.
 *
 * Three moving parts decide the answer. The creator accepts a safe integer, a
 * bigint inside the 64-bit range, or an already-canonical decimal string. The
 * parser first tries `Number`, floors a finite non-negative result when the
 * floor is safe, then falls back to the canonical string, then to `null`. The
 * round trip is over the `seqId` value, not the JavaScript type: `"7"` comes
 * back as the number 7.
 *
 * Laws:
 *
 * - C1: for every input, a safe non-negative number becomes that number, a
 *   non-negative bigint at or below 2^63-1 becomes its decimal string, a
 *   canonical decimal string becomes itself, and everything else is `null`.
 * - C2: for every canonical decimal string at or below 2^63-1, `parseCursor`
 *   returns the same numeric value, as a number when it is safe and as the
 *   string above it.
 * - C3: for every string or null input, `parseCursor` returns `null` for null,
 *   parses a string with `Number` and floors a finite non-negative result when
 *   the floor is safe, otherwise falls back to the canonical decimal rule,
 *   otherwise returns `null`.
 * - C4: for every in-domain `seqId`, the text of its emitted cursor parses back
 *   to a cursor denoting the same `seqId`.
 *
 * The model uses bigint range arithmetic and the documented canonical-decimal
 * grammar; it never calls either function. The histories vary the number
 * boundary, the bigint boundary, canonical and non-canonical strings, the
 * legacy numeric forms, and values outside the domain. The driver calls the
 * real function and observes the value together with its type, so a lossless
 * string and a rounded number cannot be confused.
 *
 * Limits: the empty and blank `after` value is a stated open question, so the
 * oracle pins the current `0` result without claiming it is intended. The
 * round-trip law compares decimal values, so a cursor that changes from a
 * string to a number still passes. The oracle does not test the HTTP route or
 * a signed cursor format.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import fc from "fast-check"

import { cursorFromSeqId, parseCursor } from "@/collection-service/cursor.js"

const MAX_CURSOR = 9223372036854775807n

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const CANONICAL_DECIMAL = /^(0|[1-9][0-9]*)$/
const MAX_CURSOR_DIGITS = 19

type ObservedCursor =
  | { type: "number"; value: number }
  | { type: "string"; value: string }
  | { type: "null"; value: null }

type CreateInput =
  | { kind: "number"; value: number }
  | { kind: "bigint"; value: bigint }
  | { kind: "string"; value: string }
  | { kind: "primitive"; value: null | undefined | boolean }

type RoundTripInput =
  | { kind: "number"; value: number }
  | { kind: "bigint"; value: bigint }

const describeCursor = (value: number | string | null): ObservedCursor =>
  value === null
    ? { type: "null", value: null }
    : typeof value === "number"
      ? { type: "number", value }
      : { type: "string", value }

const isCanonicalCursorString = (text: string) => {
  if (text.length > MAX_CURSOR_DIGITS || !CANONICAL_DECIMAL.test(text)) return false
  return BigInt(text) <= MAX_CURSOR
}

const expectedCursor = (input: CreateInput): ObservedCursor => {
  switch (input.kind) {
    case "number":
      return Number.isSafeInteger(input.value) && input.value >= 0
        ? { type: "number", value: input.value }
        : { type: "null", value: null }
    case "bigint":
      return input.value >= 0n && input.value <= MAX_CURSOR
        ? { type: "string", value: input.value.toString() }
        : { type: "null", value: null }
    case "string":
      return isCanonicalCursorString(input.value)
        ? { type: "string", value: input.value }
        : { type: "null", value: null }
    case "primitive":
      return { type: "null", value: null }
  }
}

const expectedParsed = (raw: string | null): ObservedCursor => {
  if (raw === null) return { type: "null", value: null }
  const asNumber = Number(raw)
  if (!Number.isNaN(asNumber) && asNumber >= 0) {
    const floored = Math.floor(asNumber)
    if (Number.isSafeInteger(floored)) return { type: "number", value: floored }
  }
  const trimmed = raw.trim()
  if (!isCanonicalCursorString(trimmed)) return { type: "null", value: null }
  return BigInt(trimmed) <= MAX_SAFE_BIGINT
    ? { type: "number", value: Number(trimmed) }
    : { type: "string", value: trimmed }
}

const stateOfCursor = (input: CreateInput) => {
  switch (expectedCursor(input).type) {
    case "null":
      return "rejected"
    case "number":
      return "number-cursor"
    case "string":
      return "string-cursor"
  }
}

const describeError = (error: unknown) =>
  error instanceof Error
    ? { type: "error", message: error.message }
    : { type: "error", message: "unknown error" }

const observedAt = (
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
  checkpoint: string
) => trace.find((entry) => entry.checkpoint === checkpoint)?.value

const canonicalValue = fc.bigInt({ min: 0n, max: MAX_CURSOR })

const numberValue = fc.oneof(
  fc.integer(),
  fc.double(),
  fc.constant(Number.MAX_SAFE_INTEGER),
  fc.constant(Number.MAX_SAFE_INTEGER + 1),
  fc.constant(-1),
  fc.constant(1.5),
  fc.constant(-0),
  fc.constant(Number.NaN),
  fc.constant(Number.POSITIVE_INFINITY),
  fc.constant(Number.NEGATIVE_INFINITY)
)

const createInput: fc.Arbitrary<CreateInput> = fc.oneof(
  fc.record({ kind: fc.constant("number" as const), value: numberValue }),
  fc.record({
    kind: fc.constant("bigint" as const),
    value: fc.bigInt({ min: -(1n << 66n), max: 1n << 66n })
  }),
  fc.record({
    kind: fc.constant("string" as const),
    value: fc.oneof(
      fc.string({ unit: "binary" }),
      fc.constantFrom("0", "42", "9223372036854775807")
    )
  }),
  fc.record({
    kind: fc.constant("primitive" as const),
    value: fc.constantFrom(null, undefined, true, false)
  })
)

const parseText: fc.Arbitrary<string | null> = fc.oneof(
  fc.string({ unit: "binary" }),
  fc.constant(null),
  fc.constantFrom(
    "1.9",
    "1e3",
    "0x10",
    "+5",
    "",
    "  ",
    "-0",
    "0012",
    "  42  ",
    "0.99999999999999999",
    "9223372036854775807",
    "9223372036854775808",
    "1e400",
    "-1",
    "Infinity",
    "NaN"
  )
)

const roundTripInput: fc.Arbitrary<RoundTripInput> = fc.oneof(
  fc.record({
    kind: fc.constant("number" as const),
    value: fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER })
  }),
  fc.record({
    kind: fc.constant("bigint" as const),
    value: fc.bigInt({ min: 0n, max: MAX_CURSOR })
  })
)

const ROUND_TRIP_LIMITS =
  "Compares decimal value, not JavaScript type, so a string cursor for a small " +
  "value passes when it returns as a number. Does not cover the HTTP route or a " +
  "signed cursor format."

oracleProperty({
  id: "cursor/create",
  law: {
    statement:
      "For every input, a safe non-negative number becomes that number, a " +
      "non-negative bigint at or below 2^63-1 becomes its decimal string, a " +
      "canonical decimal string becomes itself, and everything else becomes null.",
    authority:
      "packages/mira/src/collection-service/cursor.ts:16-38 (cursorFromSeqId) " +
      "and packages/mira/tests/collection-service/cursor.test.ts.",
    limits:
      "Does not decide whether -0 should normalize to 0. Numbers and bigints " +
      "have different safe ranges, so a number above 2^53-1 is rejected while a " +
      "bigint of the same value is accepted."
  },
  owns: ["src/collection-service/cursor.ts#cursorFromSeqId"],
  histories: {
    arbitrary: createInput,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["number-cursor", "string-cursor", "rejected"],
    constructed: [
      {
        name: "number-zero",
        enters: ["number-cursor"],
        build: (): CreateInput => ({ kind: "number", value: 0 })
      },
      {
        name: "bigint-max",
        enters: ["string-cursor"],
        build: (): CreateInput => ({ kind: "bigint", value: MAX_CURSOR })
      },
      {
        name: "bigint-zero",
        enters: ["string-cursor"],
        build: (): CreateInput => ({ kind: "bigint", value: 0n })
      },
      {
        name: "negative",
        enters: ["rejected"],
        build: (): CreateInput => ({ kind: "number", value: -1 })
      }
    ]
  },
  reached: (input) => [stateOfCursor(input)],
  model: (input) => expectedCursor(input),
  driver: (input, observe) => {
    const value = input.kind === "primitive" ? input.value : input.value
    try {
      observe("cursor", describeCursor(cursorFromSeqId(value)))
    } catch (error) {
      observe("cursor", describeError(error))
    }
  },
  check: (_input, trace, expected) =>
    differs("cursor", "C1", observedAt(trace, "cursor"), expected) ?? pass,
  calibrations: [
    {
      name: "cursor-type-swap",
      law: "C1",
      history: { constructed: "number-zero" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "cursor"
            ? { checkpoint: entry.checkpoint, value: { type: "string", value: "0" } }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "cursor/parse-canonical",
  law: {
    statement:
      "For every canonical decimal string at or below 2^63-1, parseCursor " +
      "returns the same numeric value, as a number when it is safe and as the " +
      "string above it.",
    authority:
      "packages/mira/src/collection-service/cursor.ts:40-59 (parseCursor) and " +
      "packages/mira/tests/collection-service/cursor.test.ts.",
    limits:
      "Canonical means no sign, no leading zero except \"0\", and no whitespace. " +
      "The value is compared as a number or a string, so the law is about the " +
      "decimal value and its safe representation."
  },
  owns: ["src/collection-service/cursor.ts#parseCursor"],
  histories: {
    arbitrary: canonicalValue,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["safe", "large"],
    constructed: [
      { name: "zero", enters: ["safe"], build: () => 0n },
      {
        name: "max",
        enters: ["large"],
        build: () => MAX_CURSOR
      }
    ]
  },
  reached: (value) => [value <= MAX_SAFE_BIGINT ? "safe" : "large"],
  model: (value) => expectedParsed(value.toString()),
  driver: (value, observe) => {
    try {
      observe("cursor", describeCursor(parseCursor(value.toString())))
    } catch (error) {
      observe("cursor", describeError(error))
    }
  },
  check: (_value, trace, expected) =>
    differs("cursor", "C2", observedAt(trace, "cursor"), expected) ?? pass,
  calibrations: [
    {
      name: "canonical-type-swap",
      law: "C2",
      history: { constructed: "zero" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "cursor"
            ? { checkpoint: entry.checkpoint, value: { type: "string", value: "0" } }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "cursor/parse-numeric",
  law: {
    statement:
      "For every string or null input, parseCursor returns null for null, " +
      "parses a string with JavaScript's Number and floors a finite " +
      "non-negative result when the floor is a safe integer (empty and blank " +
      "become 0), otherwise falls back to the canonical decimal rule, " +
      "otherwise returns null.",
    authority:
      "packages/mira/src/collection-service/cursor.ts:40-59 (parseCursor) and " +
      "the legacy numeric form cases in " +
      "packages/mira/tests/collection-service/cursor.test.ts.",
    limits:
      "Pins the legacy Number forms, including empty and blank input as 0, " +
      "although the empty value is a stated open question. A decimal within one " +
      "Number ulp of an integer can round up, so 0.99999999999999999 parses as " +
      "1; the doc makes Number the contract. Does not test input that is not a " +
      "string or null."
  },
  owns: ["src/collection-service/cursor.ts#parseCursor"],
  histories: {
    arbitrary: parseText,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["number", "string", "null"],
    constructed: [
      { name: "no-cursor", enters: ["null"], build: () => null },
      { name: "floored", enters: ["number"], build: () => "1.9" },
      {
        name: "number-rounded",
        enters: ["number"],
        build: () => "0.99999999999999999"
      },
      { name: "canonical", enters: ["string"], build: () => "9007199254740993" },
      { name: "rejected", enters: ["null"], build: () => "-1" }
    ]
  },
  reached: (text) => [expectedParsed(text).type],
  model: (text) => expectedParsed(text),
  driver: (text, observe) => {
    try {
      observe("cursor", describeCursor(parseCursor(text)))
    } catch (error) {
      observe("cursor", describeError(error))
    }
  },
  check: (_text, trace, expected) =>
    differs("cursor", "C3", observedAt(trace, "cursor"), expected) ?? pass,
  calibrations: [
    {
      name: "floored-off-by-one",
      law: "C3",
      history: { constructed: "floored" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "cursor"
            ? { checkpoint: entry.checkpoint, value: { type: "number", value: 2 } }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "cursor/round-trip",
  law: {
    statement:
      "For every in-domain seqId, the text of its emitted cursor parses back to " +
      "a cursor denoting the same seqId.",
    authority:
      "packages/mira/src/collection-service/cursor.ts and the pagination use in " +
      "packages/mira/src/http/params.ts:58-63.",
    limits: ROUND_TRIP_LIMITS
  },
  owns: [
    "src/collection-service/cursor.ts#cursorFromSeqId",
    "src/collection-service/cursor.ts#parseCursor"
  ],
  histories: {
    arbitrary: roundTripInput,
    runs: 100,
    fixedSeeds: [20261204],
    states: ["number", "bigint"],
    constructed: [
      {
        name: "number-small",
        enters: ["number"],
        build: (): RoundTripInput => ({ kind: "number", value: 7 })
      },
      {
        name: "bigint-small",
        enters: ["bigint"],
        build: (): RoundTripInput => ({ kind: "bigint", value: 7n })
      },
      {
        name: "bigint-max",
        enters: ["bigint"],
        build: (): RoundTripInput => ({ kind: "bigint", value: MAX_CURSOR })
      }
    ]
  },
  reached: (input) => [input.kind],
  model: (input) => {
    const cursor = expectedCursor(input)
    const text = cursor.type === "string" ? cursor.value : String(cursor.value)
    return { cursor, parsed: expectedParsed(text) }
  },
  driver: (input, observe) => {
    const cursor = cursorFromSeqId(input.value)
    observe("cursor", describeCursor(cursor))
    const text = cursor === null ? "" : String(cursor)
    observe("parsed", describeCursor(parseCursor(text)))
  },
  check: (_input, trace, expected) =>
    differs("cursor", "C4", observedAt(trace, "cursor"), expected.cursor) ??
    differs("parsed", "C4", observedAt(trace, "parsed"), expected.parsed) ??
    pass,
  calibrations: [
    {
      name: "round-trip-dropped",
      law: "C4",
      history: { constructed: "number-small" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "parsed"
            ? { checkpoint: entry.checkpoint, value: { type: "null", value: null } }
            : entry
        )
    }
  ]
})
