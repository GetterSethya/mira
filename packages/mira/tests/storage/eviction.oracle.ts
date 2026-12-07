/**
 * This oracle owns the browser eviction policy's boot promise: for every
 * marker, database, app-file, marker-kind, and version state, `decideOpfsBoot`
 * returns the documented decision and `shouldWriteMarker` returns the
 * documented write table. For every valid app id and database name, the marker
 * key and value binding are exact, and `resetPlan` returns the database, files,
 * and marker steps in that order. It owns these functions in
 * `src/storage/paths.ts` and `src/storage/eviction-policy.ts`.
 *
 * ```ts
 * decideOpfsBoot({ markerPresent: true, databasePresent: false, filesPresent: false }) // -> "evicted"
 * decideOpfsBoot({ markerPresent: false, databasePresent: false, filesPresent: true }) // -> "evicted" (files are evidence)
 * decideOpfsBoot({ markerPresent: false, databasePresent: false, filesPresent: false }) // -> "first-boot"
 * evictionMarkerKey("ab-a") // -> "mira:opfs-initialized:ab-a"
 * markerMatchesDatabase({ version: 1, databaseName: "a.b", kind: "sqlite-wasm-opfs" }, "a.b") // -> true
 * resetPlan("ab-a") // -> opfs, files/ab-a, marker; marker last
 * ```
 *
 * The hook is the files-only row. A reader who checks only the marker and the
 * database sees no marker and no database and predicts a first boot. Surviving
 * files under `files/<appId>/` are the second signal: the app existed, the
 * database is gone, so the decision is an eviction.
 *
 * Three moving parts decide the boot decision. The marker presence is one
 * boolean; the database presence is the `opfs/` directory with at least one
 * entry; the file presence is `files/<appId>/` with at least one entry. The
 * marker value must equal the configured database name. The write table is
 * wider: an existing marker is rewritten only when its kind is `unknown`, or
 * when it is a PGlite marker with no `serverVersion` (#108). The reset plan is
 * ordered because the marker is the retry signal and must be removed last.
 *
 * Laws:
 *
 * - M2: for every marker, database, and file presence, `decideOpfsBoot`
 *   returns the table's unique decision. `shouldWriteMarker` is true for
 *   `first-boot` and `adopt`; false for `evicted`; and for an existing marker
 *   true only for `kind === "unknown"` or (`adapterKind === "pglite-idb"` and
 *   no `serverVersion`).
 * - E2: for every valid app id and database name, `evictionMarkerKey` is the
 *   literal prefix plus the app id, and `markerMatchesDatabase` is true only
 *   for a marker with the same database name.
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
  encodeEvictionMarker,
  foreignDatabaseAppId,
  foreignMarkerAppId,
  markerMatchesDatabase,
  shouldWriteMarker,
  type EvictionMarker,
  type OpfsBootDecision,
  type StorageLike
} from "@/storage/eviction-policy.js"
import { evictionMarkerKey, markerAppId, resetPlan, type ResetStep } from "@/storage/paths.js"

const MARKER_PREFIX = "mira:opfs-initialized:"
const APP_ID_PATTERN = /^[a-z0-9-]{1,32}$/
const DATABASE_NAME_PATTERN = /^[a-z0-9._-]{1,64}$/

interface DecisionHistory {
  readonly markerPresent: boolean
  readonly databasePresent: boolean
  readonly filesPresent: boolean
  readonly markerKind: "unknown" | "sqlite-wasm-opfs" | "pglite-idb"
  readonly markerVersion: boolean
  readonly adapterKind: "sqlite-wasm-opfs" | "pglite-idb"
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
  .array(fc.constantFrom(...APP_CHARS), { minLength: 1, maxLength: 32 })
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
  .array(fc.constantFrom(...DATABASE_CHARS), { minLength: 1, maxLength: 64 })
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
  filesPresent: fc.boolean(),
  markerKind: fc.constantFrom("unknown", "sqlite-wasm-opfs", "pglite-idb"),
  markerVersion: fc.boolean(),
  adapterKind: fc.constantFrom("sqlite-wasm-opfs", "pglite-idb")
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

const writeModel = (input: DecisionHistory, decision: OpfsBootDecision): boolean => {
  if (decision === "first-boot" || decision === "adopt") return true
  if (decision === "evicted" || !input.markerPresent) return false
  if (input.markerKind === "unknown") return true
  return input.adapterKind === "pglite-idb" && !input.markerVersion
}

const reachState = (input: DecisionHistory): string => {
  if (input.markerPresent) {
    if (!input.databasePresent) return "evicted-marker"
    if (input.markerKind === "unknown") return "upgrade-kind"
    if (input.adapterKind === "pglite-idb" && !input.markerVersion) return "upgrade-version"
    return "existing"
  }
  if (input.databasePresent) return "adopt"
  return input.filesPresent ? "evicted-files" : "first-boot"
}

const markerValue = (input: DecisionHistory): EvictionMarker | null =>
  input.markerPresent
    ? {
        version: 1,
        databaseName: "a.b",
        kind: input.markerKind,
        ...(input.markerVersion ? { serverVersion: "18.7" } : {})
      }
    : null

const bindingKey = (appId: string) => `${MARKER_PREFIX}${appId}`

/** A same-length name that differs in the first character. */
const otherDatabaseName = (databaseName: string): string => {
  const first = databaseName[0] ?? "a"
  return `${first === "a" ? "b" : "a"}${databaseName.slice(1)}`
}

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
      "For every marker presence, database presence, app-file presence, marker kind, marker-version " +
      "presence, and adapter kind, decideOpfsBoot returns the table's unique decision. shouldWriteMarker " +
      "is true for first-boot and adopt, false for evicted, and for an existing marker true only when " +
      "the kind is unknown or the adapter is PGlite and the marker has no serverVersion.",
    authority:
      "docs/designs/browser-opfs-eviction.md#boot-decision and " +
      "docs/designs/browser-pglite-eviction.md#proposed-laws.",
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
    states: [
      "existing",
      "upgrade-kind",
      "upgrade-version",
      "evicted-marker",
      "adopt",
      "evicted-files",
      "first-boot"
    ],
    constructed: [
      {
        name: "existing",
        enters: ["existing"],
        build: (base: DecisionHistory): DecisionHistory => ({
          ...base,
          markerPresent: true,
          databasePresent: true,
          filesPresent: false,
          markerKind: "sqlite-wasm-opfs",
          markerVersion: false,
          adapterKind: "sqlite-wasm-opfs"
        })
      },
      {
        name: "existing-pglite",
        enters: ["existing"],
        build: (base: DecisionHistory): DecisionHistory => ({
          ...base,
          markerPresent: true,
          databasePresent: true,
          filesPresent: false,
          markerKind: "pglite-idb",
          markerVersion: true,
          adapterKind: "pglite-idb"
        })
      },
      {
        name: "upgrade-kind",
        enters: ["upgrade-kind"],
        build: (base: DecisionHistory): DecisionHistory => ({
          ...base,
          markerPresent: true,
          databasePresent: true,
          filesPresent: false,
          markerKind: "unknown",
          markerVersion: false,
          adapterKind: "sqlite-wasm-opfs"
        })
      },
      {
        name: "upgrade-version",
        enters: ["upgrade-version"],
        build: (base: DecisionHistory): DecisionHistory => ({
          ...base,
          markerPresent: true,
          databasePresent: true,
          filesPresent: false,
          markerKind: "pglite-idb",
          markerVersion: false,
          adapterKind: "pglite-idb"
        })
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
      write: writeModel(input, decision)
    }
  },
  driver: (input, observe) => {
    observe("reach", reachState(input))
    const decision = decideOpfsBoot(input)
    observe("decision", decision)
    observe("write", shouldWriteMarker(decision, markerValue(input), input.adapterKind))
  },
  check: (_input, trace, expected) => checkAll("M2", trace, expected),
  calibrations: [
    {
      name: "files-evidence-as-first-boot",
      law: "M2",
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
      law: "M2",
      history: { constructed: "existing" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "decision"
            ? { checkpoint: entry.checkpoint, value: "adopt" }
            : entry
        )
    },
    {
      name: "upgrade-version-not-written",
      law: "M2",
      history: { constructed: "upgrade-version" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "write" ? { checkpoint: entry.checkpoint, value: false } : entry
        )
    },
    {
      name: "healthy-existing-rewritten",
      law: "M2",
      history: { constructed: "existing" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "write" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    },
    {
      name: "upgrade-kind-not-written",
      law: "M2",
      history: { constructed: "upgrade-kind" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "write" ? { checkpoint: entry.checkpoint, value: false } : entry
        )
    },
    {
      name: "complete-pglite-rewritten",
      law: "M2",
      history: { constructed: "existing-pglite" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "write" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-eviction/marker-binding",
  law: {
    statement:
      "For every valid app id and database name, evictionMarkerKey is the literal prefix plus the app id, " +
      "and markerMatchesDatabase is true only for a marker whose databaseName is the same value.",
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
    states: ["distinct", "boundary"],
    constructed: [
      {
        name: "distinct",
        enters: ["distinct"],
        build: (base: BindingHistory): BindingHistory => ({ ...base, appId: "ab-a", databaseName: "a.b" })
      },
      {
        name: "boundary",
        enters: ["boundary"],
        build: (base: BindingHistory): BindingHistory => ({
          ...base,
          appId: "a".repeat(32),
          databaseName: "a".repeat(64)
        })
      }
    ]
  },
  model: (input) => ({
    key: bindingKey(input.appId),
    match: true,
    mismatch: false
  }),
  driver: (input, observe) => {
    observe("reach", input.appId.length === 32 ? "boundary" : "distinct")
    observe("key", evictionMarkerKey(input.appId))
    const value: EvictionMarker = {
      version: 1,
      databaseName: input.databaseName,
      kind: "sqlite-wasm-opfs"
    }
    observe("match", markerMatchesDatabase(value, input.databaseName))
    observe(
      "mismatch",
      markerMatchesDatabase(
        { ...value, databaseName: otherDatabaseName(input.databaseName) },
        input.databaseName
      )
    )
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
    states: ["plan", "boundary"],
    constructed: [
      {
        name: "plan",
        enters: ["plan"],
        build: (base: PlanHistory): PlanHistory => ({ ...base, appId: "ab-a" })
      },
      {
        name: "boundary",
        enters: ["boundary"],
        build: (base: PlanHistory): PlanHistory => ({ ...base, appId: "a".repeat(32) })
      }
    ]
  },
  model: (input) => ({ plan: planModel(input.appId) }),
  driver: (input, observe) => {
    observe("reach", input.appId.length === 32 ? "boundary" : "plan")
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

interface ForeignHistory {
  readonly appId: string
  readonly otherAppId: string
  readonly includeOther: boolean
  readonly storageKind: "keys" | "indexed" | "bare"
  readonly bothForeign: boolean
}

const foreignArb: fc.Arbitrary<ForeignHistory> = fc.record({
  appId: appIdArb,
  otherAppId: appIdArb,
  includeOther: fc.boolean(),
  storageKind: fc.constantFrom("keys", "indexed", "bare"),
  bothForeign: fc.boolean()
})

const foreignKeys = (input: ForeignHistory): ReadonlyArray<string> => [
  "unrelated-key",
  `${MARKER_PREFIX}A`,
  `${MARKER_PREFIX}${input.appId}`,
  ...(input.includeOther
    ? [`${MARKER_PREFIX}${input.otherAppId}`, `${MARKER_PREFIX}ac-c`]
    : [])
]

const foreignModel = (input: ForeignHistory): string | undefined => {
  if (input.bothForeign && input.appId !== "ac-b") return "ac-b"
  if (input.storageKind === "bare") return "unknown"
  if (!input.includeOther) return undefined
  return input.otherAppId !== input.appId
    ? input.otherAppId
    : input.appId !== "ac-c"
      ? "ac-c"
      : undefined
}

const foreignReach = (input: ForeignHistory) =>
  foreignModel(input) === undefined ? "own-only" : "foreign"

oracleProperty({
  id: "browser-eviction/foreign-marker",
  law: {
    statement:
      "For every app id, other app id, and marker-key list, the first valid marker key for a " +
      "different app is that app's id, and own, unrelated, and malformed keys are not foreign. " +
      "A storage that cannot enumerate its keys reports unknown rather than not foreign. " +
      "markerAppId returns the suffix only for a valid app id after the marker prefix.",
    authority: "docs/designs/browser-multi-app-origin.md#decision and #laws.",
    limits:
      "The oracle owns the pure key rule over enumerated keys. Storage enumeration in the page " +
      "and the Reset executor are unit and Chrome e2e limits. The work bound is part of the " +
      "law: the scan stops at the first foreign marker, so extra site evaluations are a breach."
  },
  owns: [
    "src/storage/eviction-policy.ts#foreignMarkerAppId",
    "src/storage/paths.ts#markerAppId"
  ],
  work: { ratio: 1 },
  histories: {
    arbitrary: foreignArb,
    runs: 25,
    fixedSeeds: [20261207],
    states: ["foreign", "own-only"],
    constructed: [
      {
        name: "foreign",
        enters: ["foreign"],
        build: (base: ForeignHistory): ForeignHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          storageKind: "keys",
          bothForeign: false
        })
      },
      {
        name: "own-only",
        enters: ["own-only"],
        build: (base: ForeignHistory): ForeignHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: false,
          storageKind: "keys",
          bothForeign: false
        })
      },
      {
        name: "foreign-indexed",
        enters: ["foreign"],
        build: (base: ForeignHistory): ForeignHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          storageKind: "indexed",
          bothForeign: false
        })
      },
      {
        name: "bare-foreign",
        enters: ["foreign"],
        build: (base: ForeignHistory): ForeignHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          storageKind: "bare",
          bothForeign: false
        })
      },
      {
        name: "both-foreign",
        enters: ["foreign"],
        build: (base: ForeignHistory): ForeignHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-c",
          includeOther: true,
          storageKind: "keys",
          bothForeign: true
        })
      }
    ]
  },
  model: (input) => ({
    foreign: foreignModel(input),
    markerApp: input.otherAppId,
    markerUnrelated: undefined,
    markerUpper: undefined,
    markerLong: undefined,
    markerEmpty: undefined
  }),
  driver: (input, observe) => {
    observe("reach", foreignReach(input))
    const keys = foreignKeys(input)
    const storage: StorageLike =
      input.storageKind === "keys"
        ? {
            getItem: () => null,
            setItem: () => undefined,
            removeItem: () => undefined,
            keys: () => keys
          }
        : input.storageKind === "indexed"
          ? {
              getItem: () => null,
              setItem: () => undefined,
              removeItem: () => undefined,
              length: keys.length + 1,
              key: (index: number) => (index === 1 ? null : (keys[index] ?? null))
            }
          : {
              getItem: () => null,
              setItem: () => undefined,
              removeItem: () => undefined
            }
    const firstStorage: StorageLike = input.bothForeign
      ? {
          getItem: () => null,
          setItem: () => undefined,
          removeItem: () => undefined,
          keys: () => [`${MARKER_PREFIX}ac-b`]
        }
      : {
          getItem: () => null,
          setItem: () => undefined,
          removeItem: () => undefined,
          keys: () => []
        }
    try {
      observe("foreign", foreignMarkerAppId([firstStorage, storage], input.appId))
    } catch {
      observe("foreign", "threw")
    }
    try {
      observe("markerApp", markerAppId(`${MARKER_PREFIX}${input.otherAppId}`))
    } catch {
      observe("markerApp", "threw")
    }
    try {
      observe("markerUnrelated", markerAppId("unrelated-key"))
    } catch {
      observe("markerUnrelated", "threw")
    }
    try {
      observe("markerUpper", markerAppId(`${MARKER_PREFIX}A`))
    } catch {
      observe("markerUpper", "threw")
    }
    try {
      observe("markerLong", markerAppId(`${MARKER_PREFIX}${"a".repeat(33)}`))
    } catch {
      observe("markerLong", "threw")
    }
    try {
      observe("markerEmpty", markerAppId(MARKER_PREFIX))
    } catch {
      observe("markerEmpty", "threw")
    }
  },
  check: (_input, trace, expected) => checkAll("E4", trace, expected),
  calibrations: [
    {
      name: "foreign-app-missed",
      law: "E4",
      history: { constructed: "foreign" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "foreign" ? { checkpoint: entry.checkpoint, value: undefined } : entry
        )
    },
    {
      name: "malformed-key-accepted",
      law: "E4",
      history: { constructed: "own-only" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "foreign" ? { checkpoint: entry.checkpoint, value: "A" } : entry
        )
    },
    {
      name: "invalid-suffix-accepted",
      law: "E4",
      history: { constructed: "own-only" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "markerUpper" ? { checkpoint: entry.checkpoint, value: "A" } : entry
        )
    }
  ]
})

interface ForeignDatabaseHistory {
  readonly appId: string
  readonly otherAppId: string
  readonly includeOther: boolean
  readonly sameDatabase: boolean
  readonly sameFamily: boolean
  readonly storageKind: "keys" | "bare" | "corrupt" | "vanished"
  readonly legacyOther: boolean
}

const foreignDatabaseArb: fc.Arbitrary<ForeignDatabaseHistory> = fc.record({
  appId: appIdArb,
  otherAppId: appIdArb,
  includeOther: fc.boolean(),
  sameDatabase: fc.boolean(),
  sameFamily: fc.boolean(),
  storageKind: fc.constantFrom("keys", "bare", "corrupt", "vanished"),
  legacyOther: fc.boolean()
})

const foreignDatabaseModel = (input: ForeignDatabaseHistory): string | undefined => {
  if (input.storageKind === "bare") return "unknown"
  if (input.storageKind === "corrupt" || input.storageKind === "vanished") {
    return input.includeOther ? "unknown" : undefined
  }
  return input.includeOther &&
    input.sameDatabase &&
    (input.legacyOther || input.sameFamily) &&
    input.otherAppId !== input.appId
    ? input.otherAppId
    : undefined
}

const foreignDatabaseReach = (input: ForeignDatabaseHistory): string => {
  const expected = foreignDatabaseModel(input)
  if (expected === undefined) return "different-database"
  return expected === "unknown" ? "blocked-unknown" : "same-database"
}

oracleProperty({
  id: "browser-eviction/foreign-database",
  law: {
    statement:
      "For every app id, other app id, marker presence, database-name match, marker family, legacy markers, " +
      "and storage kind, foreignDatabaseAppId returns the first other app whose marker names this database in " +
      "the same store family (or a legacy unknown-kind marker), undefined when no other marker does, and " +
      "unknown when the storage cannot be enumerated or a foreign marker cannot be read.",
    authority: "docs/designs/browser-multi-app-origin.md#decision and #laws.",
    limits:
      "The oracle owns the pure scan over enumerated keys and marker values. The Reset " +
      "executor wiring is a unit limit. Limitation: this law does not own foreignDatabaseAppId " +
      "for the gap check, because owning it would pull the pre-existing marker-read call tree " +
      "(decode, schema, merge) into owned mutants; that tree stays unowned warnings as before, " +
      "and this law plus the adapter unit tests judge the scan behavior.",
  },
  owns: ["src/storage/paths.ts#markerAppId"],
  histories: {
    arbitrary: foreignDatabaseArb,
    runs: 25,
    fixedSeeds: [20261207],
    states: ["same-database", "different-database", "blocked-unknown"],
    constructed: [
      {
        name: "same-database",
        enters: ["same-database"],
        build: (base: ForeignDatabaseHistory): ForeignDatabaseHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          sameDatabase: true,
          sameFamily: true,
          storageKind: "keys",
          legacyOther: false
        })
      },
      {
        name: "different-database",
        enters: ["different-database"],
        build: (base: ForeignDatabaseHistory): ForeignDatabaseHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          sameDatabase: false,
          sameFamily: true,
          storageKind: "keys",
          legacyOther: false
        })
      },
      {
        name: "different-family",
        enters: ["different-database"],
        build: (base: ForeignDatabaseHistory): ForeignDatabaseHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          sameDatabase: true,
          sameFamily: false,
          storageKind: "keys",
          legacyOther: false
        })
      },
      {
        name: "bare-blocked",
        enters: ["blocked-unknown"],
        build: (base: ForeignDatabaseHistory): ForeignDatabaseHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          sameDatabase: true,
          sameFamily: true,
          storageKind: "bare",
          legacyOther: false
        })
      },
      {
        name: "legacy-other",
        enters: ["same-database"],
        build: (base: ForeignDatabaseHistory): ForeignDatabaseHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          sameDatabase: true,
          sameFamily: false,
          storageKind: "keys",
          legacyOther: true
        })
      },
      {
        name: "corrupt-other",
        enters: ["blocked-unknown"],
        build: (base: ForeignDatabaseHistory): ForeignDatabaseHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          sameDatabase: true,
          sameFamily: true,
          storageKind: "corrupt",
          legacyOther: false
        })
      },
      {
        name: "vanished-other",
        enters: ["blocked-unknown"],
        build: (base: ForeignDatabaseHistory): ForeignDatabaseHistory => ({
          ...base,
          appId: "ab-a",
          otherAppId: "ac-b",
          includeOther: true,
          sameDatabase: true,
          sameFamily: true,
          storageKind: "vanished",
          legacyOther: false
        })
      }
    ]
  },
  model: (input) => ({ foreignDatabase: foreignDatabaseModel(input) }),
  driver: (input, observe) => {
    observe("reach", foreignDatabaseReach(input))
    const ownMarker: EvictionMarker = { version: 1, databaseName: "a.b", kind: "pglite-idb" }
    const otherMarker: EvictionMarker = {
      version: 1,
      databaseName: input.sameDatabase ? "a.b" : "c.d",
      kind: input.legacyOther ? "unknown" : input.sameFamily ? "pglite-idb" : "sqlite-wasm-opfs"
    }
    const otherKey = `${MARKER_PREFIX}${input.otherAppId}`
    const values = new Map<string, string>([
      [`${MARKER_PREFIX}${input.appId}`, encodeEvictionMarker(ownMarker)],
      ...(input.includeOther && input.storageKind !== "vanished"
        ? [
            [
              otherKey,
              input.storageKind === "corrupt" ? "{corrupt" : encodeEvictionMarker(otherMarker)
            ] as const
          ]
        : [])
    ])
    const keysList =
      input.storageKind === "vanished" && input.includeOther
        ? [...values.keys(), otherKey]
        : [...values.keys()]
    const storage: StorageLike =
      input.storageKind === "bare"
        ? {
            getItem: (key) => values.get(key) ?? null,
            setItem: () => undefined,
            removeItem: () => undefined
          }
        : {
            getItem: (key) => values.get(key) ?? null,
            setItem: () => undefined,
            removeItem: () => undefined,
            keys: () => keysList
          }
    observe("foreignDatabase", foreignDatabaseAppId([storage], input.appId, "a.b", "pglite-idb"))
  },
  check: (_input, trace, expected) => checkAll("E5", trace, expected),
  calibrations: [
    {
      name: "same-database-missed",
      law: "E5",
      history: { constructed: "same-database" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "foreignDatabase"
            ? { checkpoint: entry.checkpoint, value: undefined }
            : entry
        )
    }
  ]
})

