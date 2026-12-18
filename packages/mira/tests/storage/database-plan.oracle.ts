/**
 * This oracle owns the browser database plan: for every page descriptor, the
 * plan copies the kind, worker URL, init payload, lock name, eviction adapter,
 * and the preset boot budget; for every PGlite config, the data directory is the
 * documented literal; for every PGlite mode, the preset metadata names the same
 * kind and durability; and for every plan and override pair, the effective
 * timeout is the override, then the plan, then the 20 s / 5 s fallback. It owns
 * `src/browser/database-plan.ts` and the PGlite preset metadata.
 *
 * ```ts
 * planBrowserDatabase({ kind: "sqlite-wasm-opfs", workerUrl: "w.js", lockName: "l" })
 * // -> kind sqlite-wasm-opfs, workerUrl w.js, lockName l, no eviction
 * planBrowserDatabase({ kind: "pglite-idb", lockName: "l" })
 * // -> readyTimeoutMs 60000, disposeTimeoutMs 15000
 * planBrowserDatabase({ kind: "sqlite-wasm-opfs", lockName: "l" })
 * // -> readyTimeoutMs 20000, disposeTimeoutMs 5000
 * resolveBrowserBudget(undefined, { readyTimeoutMs: 90000 })
 * // -> readyTimeoutMs 90000, disposeTimeoutMs 5000
 * pgliteDataDir({ mode: "idb", name: "a.b" }) // -> "idb://a.b"
 * PgliteBrowserDatabase({ mode: "idb", name: "a.b" }).browser
 * // -> { durable: true, kind: "pglite-idb" }
 * ```
 *
 * The model is an independent literal table. The driver observes the real plan
 * and preset metadata; the check compares every field.
 *
 * Limits: the page client, the request worker handshake, the SQLite OPFS
 * preset metadata, and the adapter's storage calls are unit, oracle, and Chrome
 * e2e limits. The client's use of the resolved budget to abort a wait is a unit
 * limit; the oracle owns the pure resolution.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import { Effect } from "effect"
import fc from "fast-check"

import {
  BROWSER_DATABASE_KINDS,
  checkDatabaseBinding,
  isDurableBrowserKind,
  planBrowserDatabase,
  pgliteBrowserMetadata,
  pgliteDataDir,
  resolveBrowserBudget,
  type BrowserDatabaseKind,
  type BrowserDatabaseOptions
} from "@/browser/database-plan.js"
import type { BrowserEvictionAdapter } from "@/storage/eviction-adapter-types.js"

const DATABASE_NAME_PATTERN = /^[a-z0-9._-]{1,64}$/
const DATABASE_CHARS: ReadonlyArray<string> = ["a", "b", "0", ".", "_", "-"]

interface DescriptorHistory {
  readonly kind: BrowserDatabaseKind
  readonly useWorker: boolean
  readonly useInit: boolean
  readonly useEviction: boolean
}

interface DataDirHistory {
  readonly mode: "memory" | "idb"
  readonly name: string
}

interface PresetHistory {
  readonly preset: "pglite-memory" | "pglite-idb"
}

const fakeAdapter: BrowserEvictionAdapter = {
  kind: "sqlite-wasm-opfs",
  readMarker: () => ({ ok: true, value: null }),
  writeMarker: () => ({ wrote: true }),
  probe: () =>
    Effect.succeed({
      databasePresent: false,
      filesPresent: false,
      foreignDatabasePresent: false
    }),
  probeFiles: () => Effect.succeed(false),
  decide: () => "first-boot",
  shouldWrite: () => true,
  matchesDatabase: () => true,
  reset: () => Effect.void
}

const kindArb: fc.Arbitrary<BrowserDatabaseKind> = fc.constantFrom(
  "sqlite-wasm-memory",
  "sqlite-wasm-opfs",
  "pglite-memory",
  "pglite-idb"
)

const descriptorArb: fc.Arbitrary<DescriptorHistory> = fc.record({
  kind: kindArb,
  useWorker: fc.boolean(),
  useInit: fc.boolean(),
  useEviction: fc.boolean()
})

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

const dataDirArb: fc.Arbitrary<DataDirHistory> = fc.record({
  mode: fc.constantFrom("memory", "idb"),
  name: databaseNameArb
})

const presetArb: fc.Arbitrary<PresetHistory> = fc.record({
  preset: fc.constantFrom("pglite-memory", "pglite-idb")
})

const observedAt = (
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
  name: string
): unknown => trace.find((entry) => entry.checkpoint === name)?.value

const descriptorReach = (input: DescriptorHistory) =>
  input.useWorker
    ? input.useEviction
      ? "worker-eviction"
      : "worker-no-eviction"
    : "in-process"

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
  id: "browser-database/plan",
  law: {
    statement:
      "For every browser page descriptor, planBrowserDatabase copies the kind, worker URL, init payload, " +
      "lock name, and eviction adapter exactly.",
    authority: "docs/designs/browser-database-presets.md#decision.",
    limits:
      "The oracle receives descriptor fields. The page client, request worker handshake, and storage " +
      "calls are unit and Chrome e2e limits."
  },
  owns: ["src/browser/database-plan.ts#planBrowserDatabase"],
  histories: {
    arbitrary: descriptorArb,
    runs: 25,
    fixedSeeds: [20261205],
    states: ["worker-eviction", "worker-no-eviction", "in-process"],
    constructed: [
      {
        name: "worker-eviction",
        enters: ["worker-eviction"],
        build: (base: DescriptorHistory): DescriptorHistory => ({
          ...base,
          kind: "sqlite-wasm-opfs",
          useWorker: true,
          useInit: true,
          useEviction: true
        })
      },
      {
        name: "in-process",
        enters: ["in-process"],
        build: (base: DescriptorHistory): DescriptorHistory => ({
          ...base,
          kind: "pglite-idb",
          useWorker: false,
          useInit: false,
          useEviction: false
        })
      },
      {
        name: "worker-no-eviction",
        enters: ["worker-no-eviction"],
        build: (base: DescriptorHistory): DescriptorHistory => ({
          ...base,
          kind: "sqlite-wasm-opfs",
          useWorker: true,
          useInit: false,
          useEviction: false
        })
      }
    ]
  },
  model: (input) => ({
    kind: input.kind,
    workerUrl: input.useWorker ? "worker.js" : undefined,
    init: input.useInit ? { marker: "x" } : undefined,
    lockName: "lock",
    eviction: input.useEviction
  }),
  driver: (input, observe) => {
    observe("reach", descriptorReach(input))
    const options: BrowserDatabaseOptions = {
      kind: input.kind,
      ...(input.useWorker ? { workerUrl: "worker.js" } : {}),
      ...(input.useInit ? { init: { marker: "x" } } : {}),
      lockName: "lock",
      ...(input.useEviction ? { eviction: fakeAdapter } : {})
    }
    const plan = planBrowserDatabase(options)
    observe("kind", plan.kind)
    observe("workerUrl", plan.workerUrl)
    observe("init", plan.init)
    observe("lockName", plan.lockName)
    observe("eviction", plan.eviction === fakeAdapter)
  },
  check: (_input, trace, expected) => checkAll("L1", trace, expected),
  calibrations: [
    {
      name: "drops-worker-url",
      law: "L1",
      history: { constructed: "worker-eviction" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "workerUrl"
            ? { checkpoint: entry.checkpoint, value: undefined }
            : entry
        )
    },
    {
      name: "drops-eviction",
      law: "L1",
      history: { constructed: "worker-eviction" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "eviction"
            ? { checkpoint: entry.checkpoint, value: false }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-database/pglite-data-dir",
  law: {
    statement:
      "For every PGlite browser config, pgliteDataDir returns memory:// for memory and idb://<name> for " +
      "an idb config with a valid name.",
    authority: "docs/designs/browser-database-presets.md#e-pglite-is-a-browser-preset.",
    limits: "The name guard and the PGlite driver are unit and Chrome e2e limits."
  },
  owns: ["src/browser/database-plan.ts#pgliteDataDir"],
  histories: {
    arbitrary: dataDirArb,
    runs: 25,
    fixedSeeds: [20261205],
    states: ["memory", "idb"],
    constructed: [
      {
        name: "memory",
        enters: ["memory"],
        build: (base: DataDirHistory): DataDirHistory => ({ ...base, mode: "memory" })
      },
      {
        name: "idb",
        enters: ["idb"],
        build: (base: DataDirHistory): DataDirHistory => ({ ...base, mode: "idb", name: "a.b" })
      }
    ]
  },
  model: (input) => ({
    dataDir: input.mode === "memory" ? "memory://" : `idb://${input.name}`
  }),
  driver: (input, observe) => {
    observe("reach", input.mode)
    const dataDir =
      input.mode === "memory"
        ? pgliteDataDir({ mode: "memory" })
        : pgliteDataDir({ mode: "idb", name: input.name })
    observe("dataDir", dataDir)
  },
  check: (_input, trace, expected) => checkAll("L2", trace, expected),
  calibrations: [
    {
      name: "idb-missing-name",
      law: "L2",
      history: { constructed: "idb" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "dataDir" ? { checkpoint: entry.checkpoint, value: "idb://" } : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-database/pglite-data-dir-invalid",
  law: {
    statement:
      "For every PGlite idb name that does not match [a-z0-9._-]{1,64}, pgliteDataDir rejects it.",
    authority: "docs/designs/browser-database-presets.md#e-pglite-is-a-browser-preset.",
    limits: "The exact guard message is a unit limit; the law compares acceptance only."
  },
  owns: ["src/browser/database-plan.ts#pgliteDataDir"],
  histories: {
    arbitrary: fc.record({
      name: fc.constantFrom("", "A", "a b", "a/b", "a".repeat(65), "a!b")
    }),
    runs: 10,
    fixedSeeds: [20261205],
    states: ["invalid-name"],
    constructed: [
      {
        name: "invalid-name",
        enters: ["invalid-name"],
        build: (base: { readonly name: string }) => ({ ...base, name: "a b" })
      }
    ]
  },
  model: () => ({ rejected: true }),
  driver: (input, observe) => {
    observe("reach", "invalid-name")
    let rejected = false
    try {
      pgliteDataDir({ mode: "idb", name: input.name })
    } catch {
      rejected = true
    }
    observe("rejected", rejected)
  },
  check: (_input, trace, expected) => checkAll("L2b", trace, expected),
  calibrations: [
    {
      name: "accepts-invalid-name",
      law: "L2b",
      history: { constructed: "invalid-name" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "rejected" ? { checkpoint: entry.checkpoint, value: false } : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-database/pglite-metadata",
  law: {
    statement:
      "For every PGlite browser mode, pgliteBrowserMetadata names the matching kind and durability.",
    authority: "docs/designs/browser-database-presets.md#a-presets-implement-browsermiradatabase.",
    limits: "The SQLite WASM metadata and the PGlite layer bootstrap are unit and Chrome e2e limits."
  },
  owns: ["src/browser/database-plan.ts#pgliteBrowserMetadata"],
  histories: {
    arbitrary: presetArb,
    runs: 10,
    fixedSeeds: [20261205],
    states: ["pglite-memory", "pglite-idb"],
    constructed: [
      {
        name: "pglite-memory",
        enters: ["pglite-memory"],
        build: (base: PresetHistory): PresetHistory => ({ ...base, preset: "pglite-memory" })
      },
      {
        name: "pglite-idb",
        enters: ["pglite-idb"],
        build: (base: PresetHistory): PresetHistory => ({ ...base, preset: "pglite-idb" })
      }
    ]
  },
  model: (input) => ({
    kind: input.preset === "pglite-idb" ? "pglite-idb" : "pglite-memory",
    durable: input.preset === "pglite-idb",
    name: input.preset === "pglite-idb" ? "a.b" : undefined
  }),
  driver: (input, observe) => {
    observe("reach", input.preset)
    const metadata = pgliteBrowserMetadata(
      input.preset === "pglite-idb" ? { mode: "idb", name: "a.b" } : { mode: "memory" }
    )
    observe("kind", metadata.kind)
    observe("durable", metadata.durable)
    observe("name", metadata.name)
  },
  check: (_input, trace, expected) => checkAll("L3", trace, expected),
  calibrations: [
    {
      name: "idb-reported-ephemeral",
      law: "L3",
      history: { constructed: "pglite-idb" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "durable" ? { checkpoint: entry.checkpoint, value: false } : entry
        )
    },
    {
      name: "idb-name-dropped",
      law: "L3",
      history: { constructed: "pglite-idb" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "name" ? { checkpoint: entry.checkpoint, value: undefined } : entry
        )
    }
  ]
})

interface BindingHistory {
  readonly presetKind: string
  readonly presetName: string | undefined
  readonly initKind: string | undefined
  readonly initName: string | undefined
}

const bindingKindArb = fc.constantFrom(...BROWSER_DATABASE_KINDS)

const bindingArb: fc.Arbitrary<BindingHistory> = fc.record({
  presetKind: bindingKindArb,
  presetName: fc.option(databaseNameArb, { nil: undefined }),
  initKind: fc.option(bindingKindArb, { nil: undefined }),
  initName: fc.option(databaseNameArb, { nil: undefined })
})

const bindingReach = (input: BindingHistory) => {
  if (input.initKind !== undefined && input.initKind !== input.presetKind) return "kind-mismatch"
  if (
    input.presetName !== undefined &&
    input.initName !== undefined &&
    input.presetName !== input.initName
  ) {
    return "name-mismatch"
  }
  return "match"
}

const bindingModel = (input: BindingHistory) => {
  const reach = bindingReach(input)
  if (reach === "kind-mismatch") {
    return { _tag: "kind", expected: input.presetKind, received: input.initKind }
  }
  if (reach === "name-mismatch") {
    return { _tag: "name", expected: input.presetName, received: input.initName }
  }
  return { _tag: "none", expected: undefined, received: undefined }
}

oracleProperty({
  id: "browser-database/binding",
  law: {
    statement:
      "For every preset kind and name and every page kind and name, checkDatabaseBinding reports a " +
      "kind mismatch first, then a name mismatch, otherwise no error.",
    authority: "docs/designs/browser-database-presets.md#b-the-page-descriptor-describes-only-page-side-database-concerns.",
    limits: "The page/worker transport and the tagged error construction are Chrome and unit limits."
  },
  owns: ["src/browser/database-plan.ts#checkDatabaseBinding"],
  histories: {
    arbitrary: bindingArb,
    runs: 25,
    fixedSeeds: [20261205],
    states: ["kind-mismatch", "name-mismatch", "match"],
    constructed: [
      {
        name: "kind-mismatch",
        enters: ["kind-mismatch"],
        build: (base: BindingHistory): BindingHistory => ({
          ...base,
          presetKind: "pglite-idb",
          presetName: "a",
          initKind: "sqlite-wasm-opfs",
          initName: "a"
        })
      },
      {
        name: "name-mismatch",
        enters: ["name-mismatch"],
        build: (base: BindingHistory): BindingHistory => ({
          ...base,
          presetKind: "pglite-idb",
          presetName: "a",
          initKind: "pglite-idb",
          initName: "b"
        })
      },
      {
        name: "match",
        enters: ["match"],
        build: (base: BindingHistory): BindingHistory => ({
          ...base,
          presetKind: "pglite-idb",
          presetName: "a",
          initKind: "pglite-idb",
          initName: "a"
        })
      }
    ]
  },
  model: (input) => bindingModel(input),
  driver: (input, observe) => {
    observe("reach", bindingReach(input))
    const preset = {
      kind: input.presetKind,
      ...(input.presetName === undefined ? {} : { name: input.presetName })
    }
    const init = {
      ...(input.initKind === undefined ? {} : { kind: input.initKind }),
      ...(input.initName === undefined ? {} : { name: input.initName })
    }
    const binding = checkDatabaseBinding(preset, init)
    observe("_tag", binding?._tag ?? "none")
    observe("expected", binding?.expected)
    observe("received", binding?.received)
  },
  check: (_input, trace, expected) => checkAll("L4", trace, expected),
  calibrations: [
    {
      name: "kind-mismatch-accepted",
      law: "L4",
      history: { constructed: "kind-mismatch" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "_tag" ? { checkpoint: entry.checkpoint, value: "none" } : entry
        )
    },
    {
      name: "name-mismatch-accepted",
      law: "L4",
      history: { constructed: "name-mismatch" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "_tag" ? { checkpoint: entry.checkpoint, value: "none" } : entry
        )
    },
    {
      name: "kind-expected-dropped",
      law: "L4",
      history: { constructed: "kind-mismatch" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "expected" ? { checkpoint: entry.checkpoint, value: undefined } : entry
        )
    },
    {
      name: "name-received-dropped",
      law: "L4",
      history: { constructed: "name-mismatch" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "received" ? { checkpoint: entry.checkpoint, value: undefined } : entry
        )
    },
    {
      name: "kind-internal-tag-dropped",
      law: "L4",
      history: { constructed: "kind-mismatch" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "_tag" ? { checkpoint: entry.checkpoint, value: "none" } : entry
        )
    }
  ]
})

interface LockHistory {
  readonly kind: BrowserDatabaseKind
  readonly explicitLock: boolean
  readonly useName: boolean
  readonly databaseName: string
}

const lockArb: fc.Arbitrary<LockHistory> = fc.record({
  kind: fc.oneof(kindArb, fc.constantFrom("pglite-custom")),
  explicitLock: fc.boolean(),
  useName: fc.boolean(),
  databaseName: databaseNameArb
})

const lockReach = (input: LockHistory) =>
  input.explicitLock
    ? "explicit"
    : input.kind === "pglite-idb" && input.useName
      ? "derived-pglite"
      : "origin-default"

const lockModel = (input: LockHistory) =>
  input.explicitLock
    ? "custom-lock"
    : input.kind === "pglite-idb" && input.useName
      ? `mira-browser-db-${input.databaseName}`
      : "mira-browser-db"

oracleProperty({
  id: "browser-database/lock-name",
  law: {
    statement:
      "For every browser database kind (builtin or custom), explicit lock choice, supplied-or-" +
      "missing database name, and valid database name, planBrowserDatabase uses the explicit " +
      "lock when given, mira-browser-db-<name> for a pglite-idb database with a name and no " +
      "explicit lock, and the origin-wide mira-browser-db otherwise.",
    authority: "docs/designs/browser-multi-app-origin.md#decision.",
    limits:
      "The oracle owns the pure name rule. Web Lock acquisition and tab contention are unit " +
      "and Chrome e2e limits."
  },
  owns: ["src/browser/database-plan.ts#planBrowserDatabase"],
  histories: {
    arbitrary: lockArb,
    runs: 25,
    fixedSeeds: [20261207],
    states: ["explicit", "derived-pglite", "origin-default"],
    constructed: [
      {
        name: "explicit",
        enters: ["explicit"],
        build: (base: LockHistory): LockHistory => ({
          ...base,
          kind: "pglite-idb",
          explicitLock: true,
          useName: true,
          databaseName: "a.b"
        })
      },
      {
        name: "derived-pglite",
        enters: ["derived-pglite"],
        build: (base: LockHistory): LockHistory => ({
          ...base,
          kind: "pglite-idb",
          explicitLock: false,
          useName: true,
          databaseName: "a.b"
        })
      },
      {
        name: "long-name",
        enters: ["derived-pglite"],
        build: (base: LockHistory): LockHistory => ({
          ...base,
          kind: "pglite-idb",
          explicitLock: false,
          useName: true,
          databaseName: "a".repeat(64)
        })
      },
      {
        name: "no-name",
        enters: ["origin-default"],
        build: (base: LockHistory): LockHistory => ({
          ...base,
          kind: "pglite-idb",
          explicitLock: false,
          useName: false,
          databaseName: "a.b"
        })
      },
      {
        name: "custom-kind",
        enters: ["origin-default"],
        build: (base: LockHistory): LockHistory => ({
          ...base,
          kind: "pglite-custom",
          explicitLock: false,
          useName: true,
          databaseName: "a.b"
        })
      },
      {
        name: "origin-default",
        enters: ["origin-default"],
        build: (base: LockHistory): LockHistory => ({
          ...base,
          kind: "sqlite-wasm-opfs",
          explicitLock: false,
          useName: true,
          databaseName: "a.b"
        })
      }
    ]
  },
  model: (input) => ({ lockName: lockModel(input) }),
  driver: (input, observe) => {
    observe("reach", lockReach(input))
    const plan = planBrowserDatabase({
      kind: input.kind,
      ...(input.useName ? { databaseName: input.databaseName } : {}),
      ...(input.explicitLock ? { lockName: "custom-lock" } : {})
    })
    observe("lockName", plan.lockName)
  },
  check: (_input, trace, expected) => checkAll("L5", trace, expected),
  calibrations: [
    {
      name: "pglite-lock-origin-wide",
      law: "L5",
      history: { constructed: "derived-pglite" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "lockName"
            ? { checkpoint: entry.checkpoint, value: "mira-browser-db" }
            : entry
        )
    },
    {
      name: "explicit-lock-dropped",
      law: "L5",
      history: { constructed: "explicit" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "lockName"
            ? { checkpoint: entry.checkpoint, value: "mira-browser-db-a.b" }
            : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-database/lock-name-invalid",
  law: {
    statement:
      "For every database name that does not match [a-z0-9._-]{1,64}, planBrowserDatabase for " +
      "pglite-idb without an explicit lock rejects it instead of deriving a lock name.",
    authority: "docs/designs/browser-database-presets.md#e-pglite-is-a-browser-preset.",
    limits: "The exact guard message is a unit limit; the law compares acceptance only."
  },
  owns: ["src/browser/database-plan.ts#planBrowserDatabase"],
  histories: {
    arbitrary: fc.record({
      databaseName: fc.oneof(
        fc.constantFrom("", "A", "a b", "a/b", "a!b"),
        fc
          .array(fc.constantFrom(...DATABASE_CHARS), { minLength: 64, maxLength: 64 })
          .map(
            (chars) => `${chars.join("")}!`,
            (value: unknown) => (typeof value === "string" ? value.slice(0, -1).split("") : [])
          ),
        fc
          .array(fc.constantFrom(...DATABASE_CHARS), { minLength: 65, maxLength: 70 })
          .map(
            (chars) => chars.join(""),
            (value: unknown) => (typeof value === "string" ? value.split("") : [])
          )
      )
    }),
    runs: 10,
    fixedSeeds: [20261207],
    states: ["invalid-name"],
    constructed: [
      {
        name: "invalid-name",
        enters: ["invalid-name"],
        build: (base: { readonly databaseName: string }) => ({ ...base, databaseName: "a b" })
      }
    ]
  },
  model: () => ({ rejected: true }),
  driver: (input, observe) => {
    observe("reach", "invalid-name")
    let rejected = false
    try {
      planBrowserDatabase({ kind: "pglite-idb", databaseName: input.databaseName })
    } catch {
      rejected = true
    }
    observe("rejected", rejected)
  },
  check: (_input, trace, expected) => checkAll("L6", trace, expected),
  calibrations: [
    {
      name: "accepts-invalid-name",
      law: "L6",
      history: { constructed: "invalid-name" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "rejected" ? { checkpoint: entry.checkpoint, value: false } : entry
        )
    }
  ]
})

/**
 * The preset table is written here as literals, not derived from production:
 * the two PGlite kinds need the engine's first-boot budget; every other kind,
 * builtin or custom (including a custom kind whose name starts with "pglite"),
 * keeps the worker default.
 */
const PRESET_TIMEOUTS: Readonly<
  Record<string, { readonly readyTimeoutMs: number; readonly disposeTimeoutMs: number }>
> = {
  "pglite-idb": { readyTimeoutMs: 60_000, disposeTimeoutMs: 15_000 },
  "pglite-memory": { readyTimeoutMs: 60_000, disposeTimeoutMs: 15_000 },
  "sqlite-wasm-memory": { readyTimeoutMs: 20_000, disposeTimeoutMs: 5_000 },
  "sqlite-wasm-opfs": { readyTimeoutMs: 20_000, disposeTimeoutMs: 5_000 }
}

const DEFAULT_TIMEOUTS = { readyTimeoutMs: 20_000, disposeTimeoutMs: 5_000 }

const presetTimeoutModel = (kind: BrowserDatabaseKind) => PRESET_TIMEOUTS[kind] ?? DEFAULT_TIMEOUTS

interface BudgetHistory {
  readonly kind: BrowserDatabaseKind
}

/**
 * The four builtins plus three custom kinds, two of which start with "pglite"
 * so an `startsWith("pglite")` rule cannot pass as the exact-kind table.
 */
const budgetKindArb = fc.oneof(
  kindArb,
  fc.constantFrom("custom-kind", "pglite-custom", "pglite-idb-v2")
)

const budgetArb: fc.Arbitrary<BudgetHistory> = fc.record({
  kind: budgetKindArb
})

const budgetReach = (input: BudgetHistory) =>
  input.kind === "pglite-idb"
    ? "pglite-idb"
    : input.kind === "pglite-memory"
      ? "pglite-memory"
      : input.kind === "sqlite-wasm-opfs"
        ? "sqlite-opfs"
        : input.kind === "sqlite-wasm-memory"
          ? "sqlite-memory"
          : input.kind === "custom-kind"
            ? "custom"
            : "custom-pglite-prefix"

oracleProperty({
  id: "browser-database/boot-budget",
  law: {
    statement:
      "For every browser database kind, planBrowserDatabase gives PGlite 60 000 ms ready and " +
      "15 000 ms dispose, and every other builtin or custom kind 20 000 ms ready and 5 000 ms dispose.",
    authority: "docs/designs/browser-pglite-assets.md#decision.",
    limits:
      "The client's use of the budget to abort a worker-ready or storage-probe wait is a unit " +
      "limit; the law owns the plan values."
  },
  owns: ["src/browser/database-plan.ts#planBrowserDatabase"],
  histories: {
    arbitrary: budgetArb,
    runs: 25,
    fixedSeeds: [20261208],
    states: [
      "pglite-idb",
      "pglite-memory",
      "sqlite-opfs",
      "sqlite-memory",
      "custom",
      "custom-pglite-prefix"
    ],
    constructed: [
      {
        name: "pglite-idb",
        enters: ["pglite-idb"],
        build: (base: BudgetHistory): BudgetHistory => ({ ...base, kind: "pglite-idb" })
      },
      {
        name: "pglite-memory",
        enters: ["pglite-memory"],
        build: (base: BudgetHistory): BudgetHistory => ({ ...base, kind: "pglite-memory" })
      },
      {
        name: "sqlite-opfs",
        enters: ["sqlite-opfs"],
        build: (base: BudgetHistory): BudgetHistory => ({ ...base, kind: "sqlite-wasm-opfs" })
      },
      {
        name: "sqlite-memory",
        enters: ["sqlite-memory"],
        build: (base: BudgetHistory): BudgetHistory => ({ ...base, kind: "sqlite-wasm-memory" })
      },
      {
        name: "custom",
        enters: ["custom"],
        build: (base: BudgetHistory): BudgetHistory => ({ ...base, kind: "custom-kind" })
      },
      {
        name: "custom-pglite-prefix",
        enters: ["custom-pglite-prefix"],
        build: (base: BudgetHistory): BudgetHistory => ({ ...base, kind: "pglite-custom" })
      }
    ]
  },
  model: (input) => ({ failure: "none", ...presetTimeoutModel(input.kind) }),
  driver: (input, observe) => {
    // An explicit lock keeps a generated pglite-idb kind from needing a name.
    observe("reach", budgetReach(input))
    let failure = "none"
    let readyTimeoutMs: number | string = "unresolved"
    let disposeTimeoutMs: number | string = "unresolved"
    try {
      const plan = planBrowserDatabase({ kind: input.kind, lockName: "lock" })
      readyTimeoutMs = plan.readyTimeoutMs
      disposeTimeoutMs = plan.disposeTimeoutMs
    } catch (error) {
      // A throw is an observation, so a mutant that dereferences or rejects is
      // a violation, not an unjudged driver crash.
      failure = error instanceof Error ? error.message : "non-error thrown"
    }
    observe("failure", failure)
    observe("readyTimeoutMs", readyTimeoutMs)
    observe("disposeTimeoutMs", disposeTimeoutMs)
  },
  check: (_input, trace, expected) => checkAll("L7", trace, expected),
  calibrations: [
    {
      name: "pglite-kept-at-worker-default",
      law: "L7",
      history: { constructed: "pglite-idb" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 20_000 }
            : entry
        )
    },
    {
      name: "other-raised-to-pglite-budget",
      law: "L7",
      history: { constructed: "sqlite-opfs" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 60_000 }
            : entry
        )
    },
    {
      name: "sqlite-memory-raised-to-pglite-budget",
      law: "L7",
      history: { constructed: "sqlite-memory" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 60_000 }
            : entry
        )
    },
    {
      name: "pglite-dispose-dropped",
      law: "L7",
      history: { constructed: "pglite-memory" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "disposeTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 5_000 }
            : entry
        )
    },
    {
      name: "custom-kind-treated-as-pglite",
      law: "L7",
      history: { constructed: "custom" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 60_000 }
            : entry
        )
    },
    {
      name: "prefixed-custom-kind-treated-as-pglite",
      law: "L7",
      history: { constructed: "custom-pglite-prefix" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 60_000 }
            : entry
        )
    }
  ]
})

interface ResolutionHistory {
  readonly plan: "none" | "present"
  readonly planReady: number
  readonly planDispose: number
  readonly readyOverride: number | undefined
  readonly disposeOverride: number | undefined
}

/** 0 is a legal instant timeout; `??` keeps it, `||` would not. */
const overrideValueArb = fc.constantFrom(0, 1_000, 45_000, 90_000)

/**
 * L8 uses a synthetic plan, not a preset plan, so a preset-table regression
 * fails L7 only. The two fields are the whole plan contract this law needs.
 */
const resolutionArb: fc.Arbitrary<ResolutionHistory> = fc.record({
  plan: fc.constantFrom("none", "present"),
  planReady: fc.constantFrom(1_000, 60_000),
  planDispose: fc.constantFrom(5_000, 15_000),
  readyOverride: fc.option(overrideValueArb, { nil: undefined }),
  disposeOverride: fc.option(overrideValueArb, { nil: undefined })
})

const resolutionReach = (input: ResolutionHistory) =>
  input.readyOverride !== undefined || input.disposeOverride !== undefined
    ? "override"
    : input.plan === "none"
      ? "no-plan"
      : "plan-present"

const planFrom = (input: ResolutionHistory) =>
  input.plan === "none"
    ? undefined
    : { readyTimeoutMs: input.planReady, disposeTimeoutMs: input.planDispose }

/**
 * The plan's own values are whatever that plan carries; the fallback is the
 * documented 20 s / 5 s. An override wins one field at a time, so a ready-only
 * override keeps the plan's dispose value, and 0 is a value, not an absence.
 */
const resolutionModel = (input: ResolutionHistory) => {
  const plan = planFrom(input)
  return {
    failure: "none",
    readyTimeoutMs: input.readyOverride ?? plan?.readyTimeoutMs ?? DEFAULT_TIMEOUTS.readyTimeoutMs,
    disposeTimeoutMs:
      input.disposeOverride ?? plan?.disposeTimeoutMs ?? DEFAULT_TIMEOUTS.disposeTimeoutMs
  }
}

oracleProperty({
  id: "browser-database/boot-budget-resolution",
  law: {
    statement:
      "For every plan or no plan and every ready and dispose override, resolveBrowserBudget returns " +
      "a timeout for each field without throwing: the override when given, otherwise the plan value " +
      "when a plan exists, otherwise 20 000 ms ready and 5 000 ms dispose.",
    authority: "docs/designs/browser-pglite-assets.md#decision.",
    limits:
      "The client that passes its config into the resolver, and the wait those values bound, are " +
      "unit limits; the law owns the pure order."
  },
  owns: ["src/browser/database-plan.ts#resolveBrowserBudget"],
  histories: {
    arbitrary: resolutionArb,
    runs: 25,
    fixedSeeds: [20261208],
    states: ["plan-present", "no-plan", "override"],
    constructed: [
      {
        name: "plan-present",
        enters: ["plan-present"],
        build: (base: ResolutionHistory): ResolutionHistory => ({
          ...base,
          plan: "present",
          planReady: 60_000,
          planDispose: 15_000,
          readyOverride: undefined,
          disposeOverride: undefined
        })
      },
      {
        name: "no-plan",
        enters: ["no-plan"],
        build: (base: ResolutionHistory): ResolutionHistory => ({
          ...base,
          plan: "none",
          planReady: 60_000,
          planDispose: 15_000,
          readyOverride: undefined,
          disposeOverride: undefined
        })
      },
      {
        name: "override-ready",
        enters: ["override"],
        build: (base: ResolutionHistory): ResolutionHistory => ({
          ...base,
          plan: "present",
          planReady: 60_000,
          planDispose: 15_000,
          readyOverride: 90_000,
          disposeOverride: undefined
        })
      },
      {
        name: "override-dispose",
        enters: ["override"],
        build: (base: ResolutionHistory): ResolutionHistory => ({
          ...base,
          plan: "present",
          planReady: 60_000,
          planDispose: 15_000,
          readyOverride: undefined,
          disposeOverride: 1_000
        })
      },
      {
        name: "override-zero",
        enters: ["override"],
        build: (base: ResolutionHistory): ResolutionHistory => ({
          ...base,
          plan: "present",
          planReady: 60_000,
          planDispose: 15_000,
          readyOverride: 0,
          disposeOverride: undefined
        })
      },
      {
        name: "no-plan-override",
        enters: ["override"],
        build: (base: ResolutionHistory): ResolutionHistory => ({
          ...base,
          plan: "none",
          planReady: 60_000,
          planDispose: 15_000,
          readyOverride: 45_000,
          disposeOverride: undefined
        })
      },
      {
        name: "override-both",
        enters: ["override"],
        build: (base: ResolutionHistory): ResolutionHistory => ({
          ...base,
          plan: "present",
          planReady: 60_000,
          planDispose: 15_000,
          readyOverride: 1_000,
          disposeOverride: 45_000
        })
      }
    ]
  },
  model: (input) => resolutionModel(input),
  driver: (input, observe) => {
    observe("reach", resolutionReach(input))
    let failure = "none"
    let readyTimeoutMs: number | string = "unresolved"
    let disposeTimeoutMs: number | string = "unresolved"
    try {
      const budget = resolveBrowserBudget(planFrom(input), {
        ...(input.readyOverride === undefined ? {} : { readyTimeoutMs: input.readyOverride }),
        ...(input.disposeOverride === undefined ? {} : { disposeTimeoutMs: input.disposeOverride })
      })
      readyTimeoutMs = budget.readyTimeoutMs
      disposeTimeoutMs = budget.disposeTimeoutMs
    } catch (error) {
      // A throw is an observation, so a mutant that dereferences a missing
      // plan is a violation, not an unjudged crash.
      failure = error instanceof Error ? error.message : "non-error thrown"
    }
    observe("failure", failure)
    observe("readyTimeoutMs", readyTimeoutMs)
    observe("disposeTimeoutMs", disposeTimeoutMs)
  },
  check: (_input, trace, expected) => checkAll("L8", trace, expected),
  calibrations: [
    {
      name: "plan-ignored",
      law: "L8",
      history: { constructed: "plan-present" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 20_000 }
            : entry
        )
    },
    {
      name: "ready-override-ignored",
      law: "L8",
      history: { constructed: "override-ready" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 60_000 }
            : entry
        )
    },
    {
      name: "dispose-override-ignored",
      law: "L8",
      history: { constructed: "override-dispose" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "disposeTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 15_000 }
            : entry
        )
    },
    {
      name: "zero-override-dropped",
      law: "L8",
      history: { constructed: "override-zero" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 60_000 }
            : entry
        )
    },
    {
      name: "no-plan-override-ignored",
      law: "L8",
      history: { constructed: "no-plan-override" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 20_000 }
            : entry
        )
    },
    {
      name: "both-overrides-swapped",
      law: "L8",
      history: { constructed: "override-both" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 45_000 }
            : entry
        )
    },
    {
      name: "fallback-raised-to-pglite",
      law: "L8",
      history: { constructed: "no-plan" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "readyTimeoutMs"
            ? { checkpoint: entry.checkpoint, value: 60_000 }
            : entry
        )
    },
    {
      name: "resolver-throws",
      law: "L8",
      history: { constructed: "no-plan" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "failure"
            ? { checkpoint: entry.checkpoint, value: "plan is not defined" }
            : entry
        )
    }
  ]
})

interface DurabilityHistory {
  readonly kind: BrowserDatabaseKind | undefined
}

const durabilityArb: fc.Arbitrary<DurabilityHistory> = fc.record({
  kind: fc.option(budgetKindArb, { nil: undefined })
})

const durabilityReach = (input: DurabilityHistory) => {
  if (input.kind === undefined) return "undefined"
  if (input.kind === "sqlite-wasm-opfs" || input.kind === "pglite-idb") return "durable"
  return input.kind === "custom-kind" ? "custom" : "ephemeral"
}

oracleProperty({
  id: "browser-database/durability",
  law: {
    statement:
      "For every browser database kind or undefined, isDurableBrowserKind is true for " +
      "sqlite-wasm-opfs and pglite-idb only, and false for every other builtin or custom kind.",
    authority: "docs/designs/browser-pglite-assets.md#decision.",
    limits: "The storage layer that consumes the flag is a unit limit."
  },
  owns: ["src/browser/database-plan.ts#isDurableBrowserKind"],
  histories: {
    arbitrary: durabilityArb,
    runs: 25,
    fixedSeeds: [20261208],
    states: ["durable", "ephemeral", "custom", "undefined"],
    constructed: [
      {
        name: "sqlite-opfs",
        enters: ["durable"],
        build: (base: DurabilityHistory): DurabilityHistory => ({
          ...base,
          kind: "sqlite-wasm-opfs"
        })
      },
      {
        name: "pglite-idb",
        enters: ["durable"],
        build: (base: DurabilityHistory): DurabilityHistory => ({ ...base, kind: "pglite-idb" })
      },
      {
        name: "sqlite-memory",
        enters: ["ephemeral"],
        build: (base: DurabilityHistory): DurabilityHistory => ({
          ...base,
          kind: "sqlite-wasm-memory"
        })
      },
      {
        name: "pglite-memory",
        enters: ["ephemeral"],
        build: (base: DurabilityHistory): DurabilityHistory => ({
          ...base,
          kind: "pglite-memory"
        })
      },
      {
        name: "custom",
        enters: ["custom"],
        build: (base: DurabilityHistory): DurabilityHistory => ({ ...base, kind: "custom-kind" })
      },
      {
        name: "pglite-custom",
        enters: ["ephemeral"],
        build: (base: DurabilityHistory): DurabilityHistory => ({ ...base, kind: "pglite-custom" })
      },
      {
        name: "undefined-kind",
        enters: ["undefined"],
        build: (base: DurabilityHistory): DurabilityHistory => ({ ...base, kind: undefined })
      }
    ]
  },
  model: (input) => ({
    durable: input.kind === "sqlite-wasm-opfs" || input.kind === "pglite-idb"
  }),
  driver: (input, observe) => {
    observe("reach", durabilityReach(input))
    observe("durable", isDurableBrowserKind(input.kind))
  },
  check: (_input, trace, expected) => checkAll("L9", trace, expected),
  calibrations: [
    {
      name: "pglite-idb-ephemeral",
      law: "L9",
      history: { constructed: "pglite-idb" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "durable" ? { checkpoint: entry.checkpoint, value: false } : entry
        )
    },
    {
      name: "sqlite-memory-durable",
      law: "L9",
      history: { constructed: "sqlite-memory" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "durable" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    },
    {
      name: "undefined-kind-durable",
      law: "L9",
      history: { constructed: "undefined-kind" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "durable" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    }
  ]
})
