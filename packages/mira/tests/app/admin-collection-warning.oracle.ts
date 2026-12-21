/**
 * This oracle owns `adminCollectionCreateWarnings`'s startup diagnostic
 * promise: for every effective collection list and admin collection name list,
 * it returns exactly one warning per unique auth-kind admin name whose
 * effective collection has a structurally public `create` rule, in admin
 * declaration order, with the collection name, both generic routes, the
 * consequence, and both remediation paths. It owns
 * `src/app/startup.ts#adminCollectionCreateWarnings`.
 *
 * ```ts
 * adminCollectionCreateWarnings([publicAdmin], ["_warning_admin"])
 * // -> one warning for _warning_admin with routes and remediations
 * adminCollectionCreateWarnings([safeAdmin], ["_warning_admin"])
 * // -> []
 * adminCollectionCreateWarnings([publicAdmin], ["_warning_admin", "_warning_admin"])
 * // -> one warning for _warning_admin
 * adminCollectionCreateWarnings([publicBase], ["_public_base"])
 * // -> []
 * ```
 *
 * The hook is the duplicate admin name: a plugin or allowlist that repeats the
 * same name still produces one warning, not one per occurrence. The effective
 * collection set is checked by name, only auth-kind collections count, and only
 * the root `create` rule shape `{ op: "public" }` counts. A safe collection
 * shadowing a public definition produces no warning, and a public collection
 * shadowing a safe definition produces one.
 *
 * The model is a pure function over the history data: it maps collection names
 * first-wins, preserves first occurrence of admin names, warns only for auth
 * collections with public create, and builds the expected warning record with
 * the documented message. It never calls production. The driver builds real
 * collection definitions with public, restricted, or absent create rules, calls
 * the production helper, and records the returned warning records. The check
 * compares the records exactly at the `warnings` checkpoint.
 *
 * Limits: the oracle checks the pure selection and message helper. It does not
 * establish that `MiraApp.buildServiceLayer()` invokes the helper, that the
 * logger prints it once, or that the HTTP routes return 403; those are startup
 * and route integration limits tested separately. It detects only the literal
 * `{ op: "public" }` node, not logically equivalent rule expressions.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import { AuthCollection, BaseCollection, Field } from "@gettersethya/mira-client"
import fc from "fast-check"

import { applyRulesToCollections, defineRule } from "@/app/index.js"
import { adminCollectionCreateWarnings } from "@/app/startup.js"

type CollectionKind = "auth" | "base"
type CreateRule = "no-rules" | "absent" | "public" | "restricted"

interface CollectionSpec {
  readonly name: string
  readonly kind: CollectionKind
  readonly create: CreateRule
}

interface WarningHistory {
  readonly collections: ReadonlyArray<CollectionSpec>
  readonly adminNames: ReadonlyArray<string>
}

type ObservedWarning = {
  readonly collection: string
  readonly message: string
}

const WARNING_NAMES: ReadonlyArray<string> = ["_warning_admin", "other", "missing"]
const ADMIN_NAMES: ReadonlyArray<string> = ["_warning_admin", "other", "missing", "unknown"]
const CREATE_RULES: ReadonlyArray<CreateRule> = ["no-rules", "absent", "public", "restricted"]
const COLLECTION_KINDS: ReadonlyArray<CollectionKind> = ["auth", "base"]

const collectionArb: fc.Arbitrary<CollectionSpec> = fc.record({
  name: fc.constantFrom(...WARNING_NAMES),
  kind: fc.constantFrom(...COLLECTION_KINDS),
  create: fc.constantFrom(...CREATE_RULES)
})

const historyArb: fc.Arbitrary<WarningHistory> = fc.record({
  collections: fc.array(collectionArb, {
    maxLength: WARNING_NAMES.length * 2
  }),
  adminNames: fc.array(fc.constantFrom(...ADMIN_NAMES), { maxLength: 4 })
})

const warningMessage = (name: string) =>
  `[mira] Admin collection "${name}" grants public create through its rules. ` +
  `Generic POST /api/collections/${name} and POST /api/collections/${name}/bulk ` +
  `allow unauthenticated account creation, and tokens from this collection bypass ` +
  `all collection rules. Plugin authors should remove the public create rule (for example ` +
  `create: R.public()) from its rules and create records through a plugin route that calls ` +
  `CollectionService with an admin context. Operators should shadow the collection through ` +
  `app config collections with a safe definition or disable the plugin.`

const model = (input: WarningHistory) => {
  const byName = new Map<string, CollectionSpec>()
  for (const collection of input.collections) {
    if (!byName.has(collection.name)) byName.set(collection.name, collection)
  }
  const seen = new Set<string>()
  const warnings: Array<ObservedWarning> = []
  for (const name of input.adminNames) {
    if (seen.has(name)) continue
    seen.add(name)
    const collection = byName.get(name)
    if (collection === undefined || collection.kind !== "auth" || collection.create !== "public") {
      continue
    }
    warnings.push({ collection: name, message: warningMessage(name) })
  }
  return { warnings }
}

const buildCollection = (spec: CollectionSpec) => {
  if (spec.kind === "base") {
    const definition = BaseCollection.define(spec.name, { title: Field.text() })
    if (spec.create === "no-rules") return definition
    const rules = defineRule(definition, (R) => {
      const common = {
        list: R.public(),
        view: R.public(),
        update: R.public(),
        delete: R.public()
      }
      if (spec.create === "public") return { ...common, create: R.public() }
      if (spec.create === "restricted") {
        return { ...common, create: R.field("title").eq(R.literal("")) }
      }
      return common
    })
    const applied = applyRulesToCollections([definition], [rules])[0]
    if (applied === undefined) throw new Error(`could not build collection ${spec.name}`)
    return applied
  }
  const definition = AuthCollection.define(spec.name, {})
  if (spec.create === "no-rules") return definition
  const rules = defineRule(definition, (R) => {
    const common = {
      list: R.authCollection().eq(R.literal(spec.name)),
      view: R.authCollection().eq(R.literal(spec.name)),
      update: R.authCollection().eq(R.literal(spec.name)),
      delete: R.authCollection().eq(R.literal(spec.name))
    }
    if (spec.create === "public") return { ...common, create: R.public() }
    if (spec.create === "restricted") {
      return { ...common, create: R.authCollection().eq(R.literal(spec.name)) }
    }
    return common
  })
  const applied = applyRulesToCollections([definition], [rules])[0]
  if (applied === undefined) throw new Error(`could not build collection ${spec.name}`)
  return applied
}

const stateOf = (input: WarningHistory) => {
  const byName = new Map<string, CollectionSpec>()
  for (const collection of input.collections) {
    if (!byName.has(collection.name)) byName.set(collection.name, collection)
  }
  const publicAuthAdmin = input.adminNames.find((name) => {
    const collection = byName.get(name)
    return collection?.kind === "auth" && collection.create === "public"
  })
  if (publicAuthAdmin !== undefined) {
    const count = input.adminNames.filter((name) => name === publicAuthAdmin).length
    return count > 1 ? "duplicate-admin" : "public-warning"
  }
  const uniqueNames = new Set(input.collections.map((collection) => collection.name))
  if (uniqueNames.size !== input.collections.length) return "first-wins-definition"
  const publicNonAuthAdmin = input.adminNames.find((name) => {
    const collection = byName.get(name)
    return collection?.kind === "base" && collection.create === "public"
  })
  if (publicNonAuthAdmin !== undefined) return "non-auth-admin"
  if (input.collections.every((collection) => collection.create !== "public")) {
    return "no-warning"
  }
  return "missing-admin"
}

const observedAt = (
  trace: ReadonlyArray<{ readonly checkpoint: string; readonly value: unknown }>,
  checkpoint: string
) => trace.find((entry) => entry.checkpoint === checkpoint)?.value

const check = (
  trace: ReadonlyArray<{ readonly checkpoint: string; readonly value: unknown }>,
  expected: ReturnType<typeof model>
) => differs("warnings", "W1", observedAt(trace, "warnings"), expected.warnings) ?? pass

oracleProperty({
  id: "admin-collection-warning/public-create",
  law: {
    statement:
      "For every effective collection list and admin name list, adminCollectionCreateWarnings returns one warning per unique auth-kind admin name whose effective collection has a structurally public create rule, in admin name order, with the documented routes and remediations.",
    authority:
      "Decision by Getter Sethya (GitHub GetterSethya), 2026-12-21: warn for explicit public create on plugin auth admin collections while keeping compatibility; design_draft.md Technical Plan.",
    limits:
      "The oracle covers the pure detector and message helper only. App service-layer wiring, one-time logging, and HTTP route behavior are integration limits tested separately. Only the literal { op: 'public' } node is detected; other always-true rule expressions are not analyzed, and non-auth admin entries are ignored."
  },
  owns: ["src/app/startup.ts#adminCollectionCreateWarnings"],
  histories: {
    arbitrary: historyArb,
    runs: 25,
    fixedSeeds: [20261221],
    states: ["public-warning", "duplicate-admin", "first-wins-definition", "non-auth-admin", "no-warning", "missing-admin"],
    constructed: [
      {
        name: "public-warning",
        enters: ["public-warning"],
        build: (base: WarningHistory) => ({
          ...base,
          collections: [{ name: "_warning_admin", kind: "auth", create: "public" }],
          adminNames: ["_warning_admin"]
        })
      },
      {
        name: "duplicate-admin",
        enters: ["duplicate-admin"],
        build: (base: WarningHistory) => ({
          ...base,
          collections: [{ name: "other", kind: "auth", create: "public" }],
          adminNames: ["other", "other"]
        })
      },
      {
        name: "first-wins-definition",
        enters: ["first-wins-definition"],
        build: (base: WarningHistory) => ({
          ...base,
          collections: [
            { name: "_warning_admin", kind: "auth", create: "absent" },
            { name: "_warning_admin", kind: "auth", create: "public" }
          ],
          adminNames: ["_warning_admin"]
        })
      },
      {
        name: "non-auth-admin",
        enters: ["non-auth-admin"],
        build: (base: WarningHistory) => ({
          ...base,
          collections: [{ name: "other", kind: "base", create: "public" }],
          adminNames: ["other"]
        })
      },
      {
        name: "no-warning",
        enters: ["no-warning"],
        build: (base: WarningHistory) => ({
          ...base,
          collections: [
            { name: "_warning_admin", kind: "auth", create: "absent" },
            { name: "other", kind: "auth", create: "restricted" },
            { name: "missing", kind: "auth", create: "no-rules" }
          ],
          adminNames: ["_warning_admin", "other", "missing"]
        })
      },
      {
        name: "missing-admin",
        enters: ["missing-admin"],
        build: (base: WarningHistory) => ({
          ...base,
          collections: [{ name: "other", kind: "auth", create: "public" }],
          adminNames: ["unknown"]
        })
      }
    ]
  },
  model,
  driver: (input, observe) => {
    observe("reach", stateOf(input))
    try {
      const warnings = adminCollectionCreateWarnings(
        input.collections.map(buildCollection),
        input.adminNames
      )
      observe("warnings", warnings)
    } catch (error) {
      observe("warnings", { error: String(error) })
    }
  },
  check: (_input, trace, expected) => check(trace, expected),
  calibrations: [
    {
      name: "drops-warning",
      law: "W1",
      history: { constructed: "public-warning" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warnings" ? { checkpoint: entry.checkpoint, value: [] } : entry
        )
    },
    {
      name: "adds-warning",
      law: "W1",
      history: { constructed: "no-warning" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warnings"
            ? {
                checkpoint: entry.checkpoint,
                value: [{ collection: "_warning_admin", message: warningMessage("_warning_admin") }]
              }
            : entry
        )
    }
  ]
})
