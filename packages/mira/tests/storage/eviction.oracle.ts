/**
 * This oracle owns the browser eviction policy's promise: for every marker,
 * database, and app-file state, `decideOpfsBoot` returns the documented
 * decision and `shouldWriteMarker` is true only for first boot and adoption.
 * For every valid app id and database name, the marker key and value binding
 * are exact, and `resetPlan` returns the database, files, and marker steps in
 * that order. It owns `src/storage/paths.ts` and
 * `src/storage/eviction-policy.ts`.
 *
 * ```ts
 * decideOpfsBoot({ markerPresent: true, databasePresent: false, filesPresent: false }) // -> "evicted"
 * decideOpfsBoot({ markerPresent: false, databasePresent: false, filesPresent: true }) // -> "evicted" (files are evidence)
 * decideOpfsBoot({ markerPresent: false, databasePresent: false, filesPresent: false }) // -> "first-boot"
 * evictionMarkerKey("ab-a") // -> "mira:opfs-initialized:ab-a"
 * markerMatchesDatabase("a.b", "a.b") // -> true; any other value is false
 * resetPlan("ab-a") // -> opfs, files/ab-a, marker; marker last
 * ```
 *
 * The hook is the files-only row. A reader who checks only the marker and the
 * database sees no marker and no database and predicts a first boot. Surviving
 * files under `files/<appId>/` are the second signal: the app existed, the
 * database is gone, so the decision is an eviction.
 *
 * Three moving parts decide the answer. The marker presence is one boolean;
 * the database presence is the `opfs/` directory with at least one entry; the
 * file presence is `files/<appId>/` with at least one entry. The marker value
 * must equal the configured database name. The reset plan is ordered because
 * the marker is the retry signal and must be removed last.
 *
 * Laws:
 *
 * - E1: for every marker, database, and file presence, `decideOpfsBoot`
 *   returns the table's unique decision, and `shouldWriteMarker` is true only
 *   for `first-boot` and `adopt`.
 * - E2: for every valid app id and database name, `evictionMarkerKey` is the
 *   literal prefix plus the app id, and `markerMatchesDatabase` is true only
 *   for the same value.
 * - E3: for every valid app id, `resetPlan` returns the database directory,
 *   `files/<appId>`, and the marker key in that order; the marker is last.
 *
 * The model is an independent table and literal strings. It never calls the
 * production functions. The driver observes the real return values and the
 * check compares them at each checkpoint.
 *
 * Limits: the oracle does not cover the OPFS adapter, the marker storage
 * calls, the page client, or the worker gate. Those are unit and Chrome e2e
 * limits.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import fc from "fast-check"

import {
  decideOpfsBoot,
  markerMatchesDatabase,
  shouldWriteMarker,
  type OpfsBootDecision
} from "@/storage/eviction-policy.js"
import { evictionMarkerKey, resetPlan, type ResetStep } from "@/storage/paths.js"

const MARKER_PREFIX = "mira:opfs-initialized:"
const APP_ID_PATTERN = /^[a-z0-9-]{1,32}$/
const DATABASE_NAME_PATTERN = /^[a-z0-9._-]{1,64}$/

interface DecisionHistory {
  readonly markerPresent: boolean
  readonly databasePresent: boolean
  readonly filesPresent: boolean
}

interface BindingHistory {
  readonly appId: string
  readonly databaseName: string
}

interface PlanHistory {
  readonly appId: string
}

const APP_CHARS: ReadonlyArray<string> = ["a", "b", "c", "0", "1", "-"]
const DATABASE_CHARS: ReadonlyArray<string> = ["a", "b", "0", ".", "_", "-"]

const appIdArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...APP_CHARS), { minLength: 1, maxLength: 8 })
  .map(
    (chars) => chars.join(""),
    (value) => {
      if (typeof value !== "string" || !APP_ID_PATTERN.test(value)) {
        throw new Error(`cannot map "${String(value)}" back to an app id`)
      }
      return value.split("")
    }
  )

const databaseNameArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...DATABASE_CHARS), { minLength: 1, maxLength: 8 })
  .map(
    (chars) => chars.join(""),
    (value) => {
      if (typeof value !== "string" || !DATABASE_NAME_PATTERN.test(value)) {
        throw new Error(`cannot map "${String(value)}" back to a database name`)
      }
      return value.split("")
    }
  )

const decisionArb: fc.Arbitrary<DecisionHistory> = fc.record({
  markerPresent: fc.boolean(),
  databasePresent: fc.boolean(),
  filesPresent: fc.boolean()
})

const bindingArb: fc.Arbitrary<BindingHistory> = fc.record({
  appId: appIdArb,
  databaseName: databaseNameArb
})

const planArb: fc.Arbitrary<PlanHistory> = fc.record({ appId: appIdArb })

const decisionTable: Readonly<Record<string, OpfsBootDecision>> = {
  "true,true,true": "existing",
  "true,true,false": "existing",
  "true,false,true": "evicted",
  "true,false,false": "evicted",
  "false,true,true": "adopt",
  "false,true,false": "adopt",
  "false,false,true": "evicted",
  "false,false,false": "first-boot"
}

const decisionModel = (input: DecisionHistory): OpfsBootDecision => {
  const key = `${input.markerPresent},${input.databasePresent},${input.filesPresent}`
  const expected = decisionTable[key]
  if (expected === undefined) throw new Error(`decision table has no row ${key}`)
  return expected
}

const reachState = (input: DecisionHistory): string => {
  if (input.markerPresent) return input.databasePresent ? "existing" : "evicted-marker"
  if (input.databasePresent) return "adopt"
  return input.filesPresent ? "evicted-files" : "first-boot"
}

const bindingKey = (appId: string) => `${MARKER_PREFIX}${appId}`

// oxlint-disable-next-line mira/no-unnecessary-return-type -- ResetStep literals need the named return type
const planModel = (appId: string): ReadonlyArray<ResetStep> => [
  { kind: "database", path: "opfs" },
  { kind: "files", path: `files/${appId}` },
  { kind: "marker", key: `${MARKER_PREFIX}${appId}` }
]

const observedAt = (
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
  name: string
): unknown => trace.find((entry) => entry.checkpoint === name)?.value

const checkAll = (
  law: string,
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
  expected: Readonly<Record<string, unknown>>
) => {
  for (const [name, value] of Object.entries(expected)) {
    const difference = differs(name, law, observedAt(trace, name), value)
    if (difference !== undefined) return difference
  }
  return pass
}

oracleProperty({
  id: "browser-eviction/decision",
  law: {
    statement:
      "For every marker presence, database presence, and app-file presence, decideOpfsBoot returns " +
      "the table's unique decision, and shouldWriteMarker is true only for first-boot and adoption.",
    authority: "docs/designs/browser-opfs-eviction.md#boot-decision.",
    limits:
      "The oracle receives the three presences as booleans. The OPFS probe that computes them is a " +
      "unit and Chrome e2e limit."
  },
  owns: [
    "src/storage/eviction-policy.ts#decideOpfsBoot",
    "src/storage/eviction-policy.ts#shouldWriteMarker"
  ],
  histories: {
    arbitrary: decisionArb,
    runs: 25,
    fixedSeeds: [20261204],
    states: ["existing", "evicted-marker", "adopt", "evicted-files", "first-boot"],
    constructed: [
      {
        name: "existing",
        enters: ["existing"],
        build: (base: DecisionHistory): DecisionHistory => ({ ...base, markerPresent: true, databasePresent: true, filesPresent: false })
      },
      {
        name: "evicted-marker",
        enters: ["evicted-marker"],
        build: (base: DecisionHistory): DecisionHistory => ({ ...base, markerPresent: true, databasePresent: false, filesPresent: false })
      },
      {
        name: "adopt",
        enters: ["adopt"],
        build: (base: DecisionHistory): DecisionHistory => ({ ...base, markerPresent: false, databasePresent: true, filesPresent: false })
      },
      {
        name: "evicted-files",
        enters: ["evicted-files"],
        build: (base: DecisionHistory): DecisionHistory => ({ ...base, markerPresent: false, databasePresent: false, filesPresent: true })
      },
      {
        name: "first-boot",
        enters: ["first-boot"],
        build: (base: DecisionHistory): DecisionHistory => ({ ...base, markerPresent: false, databasePresent: false, filesPresent: false })
      }
    ]
  },
  model: (input) => {
    const decision = decisionModel(input)
    return {
      decision,
      write: decision === "first-boot" || decision === "adopt"
    }
  },
  driver: (input, observe) => {
    observe("reach", reachState(input))
    const decision = decideOpfsBoot(input)
    observe("decision", decision)
    observe("write", shouldWriteMarker(decision))
  },
  check: (_input, trace, expected) => checkAll("E1", trace, expected),
  calibrations: [
    {
      name: "files-evidence-as-first-boot",
      law: "E1",
      history: { constructed: "evicted-files" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "decision"
            ? { checkpoint: entry.checkpoint, value: "first-boot" }
            : entry
        )
    },
    {
      name: "existing-reported-as-adopt",
      law: "E1",
      history: { constructed: "existing" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "decision"
            ? { checkpoint: entry.checkpoint, value: "adopt" }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-eviction/marker-binding",
  law: {
    statement:
      "For every valid app id and database name, evictionMarkerKey is the literal prefix plus the app id, " +
      "and markerMatchesDatabase is true only for the same value.",
    authority: "docs/designs/browser-opfs-eviction.md#boot-decision and #errors-and-warnings.",
    limits:
      "The oracle covers the key and the value comparison. The storage reads, fallback order, and warnings " +
      "are unit and Chrome e2e limits."
  },
  owns: [
    "src/storage/paths.ts#evictionMarkerKey",
    "src/storage/eviction-policy.ts#markerMatchesDatabase"
  ],
  histories: {
    arbitrary: bindingArb,
    runs: 25,
    fixedSeeds: [20261204],
    states: ["distinct"],
    constructed: [
      {
        name: "distinct",
        enters: ["distinct"],
        build: (base: BindingHistory): BindingHistory => ({ ...base, appId: "ab-a", databaseName: "a.b" })
      }
    ]
  },
  model: (input) => ({
    key: bindingKey(input.appId),
    match: true,
    mismatch: false
  }),
  driver: (input, observe) => {
    observe("reach", "distinct")
    observe("key", evictionMarkerKey(input.appId))
    observe("match", markerMatchesDatabase(input.databaseName, input.databaseName))
    observe("mismatch", markerMatchesDatabase(`${input.databaseName}x`, input.databaseName))
  },
  check: (_input, trace, expected) => checkAll("E2", trace, expected),
  calibrations: [
    {
      name: "key-omits-app",
      law: "E2",
      history: { constructed: "distinct" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "key"
            ? { checkpoint: entry.checkpoint, value: MARKER_PREFIX }
            : entry
        )
    },
    {
      name: "mismatch-accepted",
      law: "E2",
      history: { constructed: "distinct" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "mismatch"
            ? { checkpoint: entry.checkpoint, value: true }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-eviction/reset-plan",
  law: {
    statement:
      "For every valid app id, resetPlan returns the database directory, files/<appId>, and the marker key " +
      "in that order; the marker is last.",
    authority: "docs/designs/browser-opfs-eviction.md#reset-sequence.",
    limits:
      "The oracle covers the ordered plan. The adapter's deletion, NotFound handling, lock, and partial " +
      "failure behavior are unit and Chrome e2e limits."
  },
  owns: ["src/storage/paths.ts#resetPlan", "src/storage/paths.ts#fileNamespace"],
  histories: {
    arbitrary: planArb,
    runs: 25,
    fixedSeeds: [20261204],
    states: ["plan"],
    constructed: [
      {
        name: "plan",
        enters: ["plan"],
        build: (base: PlanHistory): PlanHistory => ({ ...base, appId: "ab-a" })
      }
    ]
  },
  model: (input) => ({ plan: planModel(input.appId) }),
  driver: (input, observe) => {
    observe("reach", "plan")
    observe("plan", resetPlan(input.appId))
  },
  check: (_input, trace, expected) => checkAll("E3", trace, expected),
  calibrations: [
    {
      name: "marker-first",
      law: "E3",
      history: { constructed: "plan" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "plan"
            ? {
                checkpoint: entry.checkpoint,
                value: [
                  { kind: "marker", key: `${MARKER_PREFIX}ab-a` },
                  { kind: "database", path: "opfs" },
                  { kind: "files", path: "files/ab-a" }
                ]
              }
            : entry
        )
    },
    {
      name: "files-without-app",
      law: "E3",
      history: { constructed: "plan" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "plan"
            ? {
                checkpoint: entry.checkpoint,
                value: [
                  { kind: "database", path: "opfs" },
                  { kind: "files", path: "files" },
                  { kind: "marker", key: `${MARKER_PREFIX}ab-a` }
                ]
              }
            : entry
        )
    }
  ]
})

