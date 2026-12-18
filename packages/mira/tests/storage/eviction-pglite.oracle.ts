/**
 * This oracle owns the browser PGlite eviction decisions: for every marker,
 * runtime, and required flag, the version decision names the action; for every
 * valid app and database, the IndexedDB name and reset order are exact; for
 * every port state, the PGlite presence probe is exact; and for every
 * authorization and store state, Reset refuses exactly when it should.
 *
 * ```ts
 * decideVersion({ version: 1, databaseName: "a.b", kind: "pglite-idb", serverVersion: "18.7" }, "18.8", true)
 * // -> "mismatch"
 * pgliteIdbName("a.b") // -> "/pglite/a.b"
 * pgliteResetPlan("ab-a", "a.b") // -> indexeddb, files/ab-a, marker; marker last
 * probePgliteStore(portWith({ listed: true, keys: 1 }), "a.b") // -> true
 * authorizeReset({ kind: "version-mismatch", serverVersion: "18.7" }, marker18, presence)
 * // -> undefined when the marker still matches; "version" or "instance" otherwise
 * ```
 *
 * The hook is a legacy marker: it has no `serverVersion`, so it is an adoption,
 * not a mismatch. The near case is a PGlite marker with a version and a
 * different runtime version, which is a mismatch even though the database is
 * present.
 *
 * The model is an independent table over the input fields. The driver calls the
 * real functions with a fake port and plain records; the check compares every
 * observation.
 *
 * Limits: the marker codec, read/write storage, the probe composition over the
 * file tree, and the reset executor order are unit and Chrome limits. They are
 * covered by `eviction-policy.test.ts`, `eviction-adapter.test.ts`, and the
 * Chrome eviction smoke.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import { Cause, Effect, Exit, Option } from "effect"
import fc from "fast-check"

import {
  decideBrowserBoot,
  decideVersion,
  type EvictionMarker,
  type MarkerRead
} from "@/storage/eviction-policy.js"
import { pgliteIdbName, pgliteResetPlan } from "@/storage/paths.js"
import { PgliteIdbError, probePgliteStore, type PgliteIdbPort } from "@/storage/pglite-idb.js"
import { authorizeReset, type ResetRefusal } from "@/browser/eviction-adapter.js"
import type { EvictionPresence } from "@/storage/eviction-adapter-types.js"
import type { BrowserStorageResetAuthorization } from "@/storage/eviction-adapter-types.js"

const DATABASE_NAME_PATTERN = /^[a-z0-9._-]{1,64}$/
const APP_ID_PATTERN = /^[a-z0-9-]{1,32}$/
const DATABASE_CHARS: ReadonlyArray<string> = ["a", "b", "0", ".", "_", "-"]
const APP_CHARS: ReadonlyArray<string> = ["a", "b", "0", "1", "-"]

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

const observedAt = (
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
  name: string
): unknown => trace.find((entry) => entry.checkpoint === name)?.value

const checkAll = (
  law: string,
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
  expected: object
) => {
  const entries: ReadonlyArray<readonly [string, unknown]> = Object.entries(expected)
  for (const [name, value] of entries) {
    const difference = differs(name, law, observedAt(trace, name), value)
    if (difference !== undefined) return difference
  }
  return pass
}

// ---------------------------------------------------------------------------
// M2b: the page pre-worker gate
// ---------------------------------------------------------------------------

interface BootHistory {
  readonly marker: "absent" | "legacy" | "versioned" | "unreadable" | "disagree" | "corrupt"
  readonly databaseName: string
  readonly markerOther: boolean
  readonly markerKind: "unknown" | "sqlite-wasm-opfs" | "pglite-idb"
  readonly markerVersioned: boolean
  readonly adapterKind: "sqlite-wasm-opfs" | "pglite-idb"
  readonly versionRequired: boolean
  readonly warnOnMissingFiles: boolean
  readonly databasePresent: boolean
  readonly filesPresent: boolean
  readonly foreignDatabasePresent: boolean
  readonly foreignDatabaseApp: boolean
}

const bootArb: fc.Arbitrary<BootHistory> = fc.record({
  marker: fc.constantFrom("absent", "legacy", "versioned", "unreadable", "disagree", "corrupt"),
  databaseName: databaseNameArb,
  markerOther: fc.boolean(),
  markerKind: fc.constantFrom("unknown", "sqlite-wasm-opfs", "pglite-idb"),
  markerVersioned: fc.boolean(),
  adapterKind: fc.constantFrom("sqlite-wasm-opfs", "pglite-idb"),
  versionRequired: fc.boolean(),
  warnOnMissingFiles: fc.boolean(),
  databasePresent: fc.boolean(),
  filesPresent: fc.boolean(),
  foreignDatabasePresent: fc.boolean(),
  foreignDatabaseApp: fc.boolean()
})

const bootDecisionTable: Readonly<Record<string, "first-boot" | "adopt" | "existing" | "evicted">> = {
  "false,false,false": "first-boot",
  "false,false,true": "evicted",
  "false,true,false": "adopt",
  "false,true,true": "adopt",
  "true,false,false": "evicted",
  "true,false,true": "evicted",
  "true,true,false": "existing",
  "true,true,true": "existing"
}

type WarningKind = "split" | "version" | "marker" | "none"

const SPLIT_WARNING =
  "The database rows are present but the app's OPFS files are missing. " +
  "Restore the files, or use Clear files to keep the rows and accept the missing attachments."
const VERSION_WARNING =
  "The PGlite store had no version marker; the current server version will be recorded."

interface BootModelResult {
  readonly action: string
  readonly warningKind: WarningKind
  readonly warningText: string | null
  readonly warningPresent: boolean
}

const noWarning = (): Pick<BootModelResult, "warningKind" | "warningText" | "warningPresent"> => ({
  warningKind: "none",
  warningText: null,
  warningPresent: false
})

const warningTextOf = (kind: WarningKind): string | null =>
  kind === "split" ? SPLIT_WARNING : kind === "version" ? VERSION_WARNING : null

/**
 * Independent warning table. The key is decision | warnOnMissingFiles |
 * filesPresent | versionApplies. Split wins over version when both apply.
 */
const warningTable: Readonly<Record<string, WarningKind>> = {
  "existing|true|false|true": "split",
  "existing|true|false|false": "split",
  "existing|true|true|true": "version",
  "existing|true|true|false": "none",
  "existing|false|false|true": "version",
  "existing|false|false|false": "none",
  "existing|false|true|true": "version",
  "existing|false|true|false": "none",
  "adopt|true|false|true": "version",
  "adopt|true|false|false": "none",
  "adopt|true|true|true": "version",
  "adopt|true|true|false": "none",
  "adopt|false|false|true": "version",
  "adopt|false|false|false": "none",
  "adopt|false|true|true": "version",
  "adopt|false|true|false": "none"
}

/**
 * Independent version-warning table. The key is decision | marker version
 * state | versionRequired. `has` means the marker carries a server version,
 * `legacy` means a legacy or versionless marker, and `none` means no marker.
 */
const versionWarningTable: Readonly<Record<string, boolean>> = {
  "adopt|none|true": true,
  "adopt|none|false": false,
  "existing|has|true": false,
  "existing|has|false": false,
  "existing|legacy|true": true,
  "existing|legacy|false": false
}

const bootModel = (input: BootHistory): BootModelResult => {
  if (input.foreignDatabasePresent) {
    return { action: "check-error:foreign-store", ...noWarning() }
  }
  if (input.foreignDatabaseApp && input.databasePresent) {
    return { action: "check-error:database", ...noWarning() }
  }
  if (input.marker === "disagree") {
    return { action: "check-error:marker", ...noWarning() }
  }
  if (input.marker === "unreadable" || input.marker === "corrupt") {
    if (!input.databasePresent || input.versionRequired) {
      return { action: "check-error:marker", ...noWarning() }
    }
    return {
      action: "proceed:adopt",
      warningKind: "marker",
      warningText: input.marker === "unreadable" ? "read failed" : "corrupt",
      warningPresent: true
    }
  }
  const markerPresent = input.marker !== "absent"
  if (markerPresent && input.markerKind !== "unknown" && input.markerKind !== input.adapterKind) {
    return { action: "check-error:kind", ...noWarning() }
  }
  if (markerPresent && input.markerOther) {
    return { action: "check-error:database", ...noWarning() }
  }
  const decision = bootDecisionTable[`${markerPresent},${input.databasePresent},${input.filesPresent}`]
  if (decision === undefined) throw new Error("boot decision table has no row")
  if (decision === "evicted") return { action: "evicted", ...noWarning() }
  if (decision === "first-boot") return { action: "proceed:first-boot", ...noWarning() }
  const markerVersionKey =
    input.marker === "versioned" && input.markerVersioned
      ? "has"
      : input.marker === "absent"
        ? "none"
        : "legacy"
  const versionApplies =
    versionWarningTable[`${decision}|${markerVersionKey}|${input.versionRequired}`]
  if (versionApplies === undefined) {
    throw new Error(`version table has no row ${decision}|${markerVersionKey}|${input.versionRequired}`)
  }
  const key = `${decision}|${input.warnOnMissingFiles}|${input.filesPresent}|${versionApplies}`
  const warningKind = warningTable[key]
  if (warningKind === undefined) throw new Error(`warning table has no row ${key}`)
  return {
    action: `proceed:${decision}`,
    warningKind,
    warningText: warningTextOf(warningKind),
    warningPresent: warningKind !== "none"
  }
}

const bootMarker = (input: BootHistory): MarkerRead => {
  if (input.marker === "absent") return { ok: true, value: null }
  if (input.marker === "unreadable") {
    return { ok: false, reason: "read", message: "read failed" }
  }
  if (input.marker === "disagree") {
    return { ok: false, reason: "disagree", message: "disagree" }
  }
  if (input.marker === "corrupt") {
    return { ok: false, reason: "corrupt", message: "corrupt" }
  }
  const value: EvictionMarker = {
    version: 1,
    databaseName: input.markerOther ? "other.db" : input.databaseName,
    kind: input.markerKind,
    ...(input.marker === "versioned" && input.markerVersioned
      ? { serverVersion: "18.7" }
      : {})
  }
  return { ok: true, value }
}

const bootPresence = (input: BootHistory) => ({
  databasePresent: input.databasePresent,
  filesPresent: input.filesPresent,
  foreignDatabasePresent: input.foreignDatabasePresent
})

const bootReach = (input: BootHistory): string => {
  const model = bootModel(input)
  if (model.action.startsWith("check-error:")) return model.action.slice("check-error:".length)
  if (model.action === "evicted") return "evicted"
  if (model.warningKind === "split") return "split-warning"
  if (model.warningKind === "version" || model.warningKind === "marker") return "adopt-warning"
  return "proceed"
}

oracleProperty({
  id: "browser-pglite-eviction/boot-gate",
  law: {
    statement:
      "For every marker read, presence, database name, store kind, marker version presence, version-required " +
      "flag, and warnOnMissingFiles flag, decideBrowserBoot returns the documented action and the documented " +
      "warning kind. A foreign store, foreign kind, different database, another app naming the same " +
      "database, disagreeing marker, or unreadable PGlite " +
      "marker is a check error; an unreadable SQLite marker over a present store is an adoption with the marker " +
      "warning; otherwise the boot table decides. A split warning takes precedence over the version warning when " +
      "both apply, and an eviction, a first boot, an adoption, or a files-present store has no split warning.",
    authority:
      "docs/designs/browser-109-cross-tab.md#2-split-store-warning and " +
      "docs/designs/browser-109-cross-tab.md#4-oracle-laws.",
    limits:
      "The oracle compares the exact warning text and presence. The client computes warnOnMissingFiles and " +
      "foreignDatabaseAppId, the page " +
      "renders the warning, and the tagged error wiring are unit and Chrome limits."
  },
  owns: ["src/storage/eviction-policy.ts#decideBrowserBoot"],
  histories: {
    arbitrary: bootArb,
    runs: 50,
    fixedSeeds: [20261205],
    states: ["proceed", "evicted", "foreign-store", "kind", "database", "marker", "adopt-warning", "split-warning"],
    constructed: [
      {
        name: "first-boot",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: false,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: false,
          adapterKind: "sqlite-wasm-opfs"
        })
      },
      {
        name: "foreign-database",
        enters: ["database"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: true,
          versionRequired: true,
          adapterKind: "pglite-idb"
        })
      },
      {
        name: "foreign-database-evicted",
        enters: ["evicted"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: true,
          adapterKind: "pglite-idb",
          databasePresent: false,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: true,
          versionRequired: true
        })
      },
      {
        name: "adopt-pglite",
        enters: ["adopt-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: true,
          warnOnMissingFiles: true,
          adapterKind: "pglite-idb"
        })
      },
      {
        name: "adopt-no-split",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: false,
          warnOnMissingFiles: true,
          adapterKind: "sqlite-wasm-opfs"
        })
      },
      {
        name: "adopt-files-present",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: true,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: false,
          warnOnMissingFiles: true,
          adapterKind: "sqlite-wasm-opfs"
        })
      },
      {
        name: "adopt-version-no-files",
        enters: ["adopt-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: true,
          warnOnMissingFiles: false,
          adapterKind: "pglite-idb"
        })
      },
      {
        name: "adopt-files-present-version",
        enters: ["adopt-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: true,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: true,
          warnOnMissingFiles: true,
          adapterKind: "pglite-idb"
        })
      },
      {
        name: "adopt-files-present-version-no-warn",
        enters: ["adopt-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: true,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: true,
          warnOnMissingFiles: false,
          adapterKind: "pglite-idb"
        })
      },
      {
        name: "adopt-files-present-no-version",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: true,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: false,
          warnOnMissingFiles: false,
          adapterKind: "sqlite-wasm-opfs"
        })
      },
      {
        name: "adopt-no-files-no-warn",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: false,
          warnOnMissingFiles: false,
          adapterKind: "sqlite-wasm-opfs"
        })
      },
      {
        name: "existing-version-not-required",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: true,
          adapterKind: "pglite-idb",
          versionRequired: false,
          warnOnMissingFiles: false,
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "existing-legacy-not-required",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: false,
          adapterKind: "pglite-idb",
          versionRequired: false,
          warnOnMissingFiles: false,
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "first-boot-warn",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          databasePresent: false,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false,
          versionRequired: false,
          warnOnMissingFiles: true,
          adapterKind: "sqlite-wasm-opfs"
        })
      },
      {
        name: "existing",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: true,
          adapterKind: "pglite-idb",
          versionRequired: true,
          warnOnMissingFiles: false,
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "split-warning",
        enters: ["split-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: true,
          adapterKind: "pglite-idb",
          versionRequired: true,
          warnOnMissingFiles: true,
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "split-files-present",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: true,
          adapterKind: "pglite-idb",
          versionRequired: true,
          warnOnMissingFiles: true,
          databasePresent: true,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "split-over-version",
        enters: ["split-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: false,
          adapterKind: "pglite-idb",
          versionRequired: true,
          warnOnMissingFiles: true,
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "files-present-version",
        enters: ["adopt-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: false,
          adapterKind: "pglite-idb",
          versionRequired: true,
          warnOnMissingFiles: true,
          databasePresent: true,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "files-present-version-no-warn",
        enters: ["adopt-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: false,
          adapterKind: "pglite-idb",
          versionRequired: true,
          warnOnMissingFiles: false,
          databasePresent: true,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "existing-files-present-no-version",
        enters: ["proceed"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: true,
          adapterKind: "pglite-idb",
          versionRequired: true,
          warnOnMissingFiles: false,
          databasePresent: true,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "existing-versionless",
        enters: ["adopt-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: false,
          adapterKind: "pglite-idb",
          versionRequired: true,
          warnOnMissingFiles: false,
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "evicted",
        enters: ["evicted"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "pglite-idb",
          markerVersioned: true,
          adapterKind: "pglite-idb",
          versionRequired: true,
          databasePresent: false,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "evicted-files",
        enters: ["evicted"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          adapterKind: "sqlite-wasm-opfs",
          versionRequired: false,
          warnOnMissingFiles: true,
          databasePresent: false,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "foreign-store",
        enters: ["foreign-store"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "absent",
          foreignDatabasePresent: true,
          foreignDatabaseApp: false
        })
      },
      {
        name: "foreign-kind",
        enters: ["kind"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: false,
          markerKind: "sqlite-wasm-opfs",
          adapterKind: "pglite-idb",
          versionRequired: true,
          databasePresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "database",
        enters: ["database"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "versioned",
          markerOther: true,
          databaseName: "a.b",
          markerKind: "pglite-idb",
          adapterKind: "pglite-idb",
          versionRequired: true,
          databasePresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "unreadable-pglite",
        enters: ["marker"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "unreadable",
          adapterKind: "pglite-idb",
          versionRequired: true,
          databasePresent: true,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "disagree",
        enters: ["marker"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "disagree",
          adapterKind: "sqlite-wasm-opfs",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "corrupt",
        enters: ["adopt-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "corrupt",
          adapterKind: "sqlite-wasm-opfs",
          versionRequired: false,
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      },
      {
        name: "unreadable-sqlite",
        enters: ["adopt-warning"],
        build: (base: BootHistory): BootHistory => ({
          ...base,
          marker: "unreadable",
          adapterKind: "sqlite-wasm-opfs",
          versionRequired: false,
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignDatabaseApp: false
        })
      }
    ]
  },
  model: (input) => {
    const expected = bootModel(input)
    const marker = expected.action.startsWith("check-error") ? null : bootMarker(input)
    return {
      action: expected.action,
      warningKind: expected.warningKind,
      warningText: expected.warningText,
      warningPresent: expected.warningPresent,
      markerIdentity: marker !== null && marker.ok ? marker.value : null
    }
  },
  driver: (input, observe) => {
    observe("reach", bootReach(input))
    try {
      const action = decideBrowserBoot({
        marker: bootMarker(input),
        presence: bootPresence(input),
        databaseName: input.databaseName,
        adapterKind: input.adapterKind,
        versionRequired: input.versionRequired,
        warnOnMissingFiles: input.warnOnMissingFiles,
        ...(input.foreignDatabaseApp ? { foreignDatabaseAppId: "other-app" } : {})
      })
      observe(
        "action",
        action.kind === "check-error"
          ? `check-error:${action.reason}`
          : action.kind === "evicted"
            ? "evicted"
            : `proceed:${action.decision}`
      )
      const warningKind =
        action.kind === "proceed" ? action.warningKind ?? "none" : "none"
      observe("warningKind", warningKind)
      observe("warningText", action.kind === "proceed" ? action.warning ?? null : null)
      observe("warningPresent", action.kind === "proceed" && "warning" in action)
      observe("markerIdentity", action.kind === "check-error" ? null : action.marker)
    } catch {
      observe("action", "threw")
      observe("warningKind", "none")
      observe("warningText", null)
      observe("warningPresent", false)
      observe("markerIdentity", null)
    }
  },
  check: (_input, trace, expected) => checkAll("M2b", trace, expected),
  calibrations: [
    {
      name: "foreign-database-proceeds",
      law: "M2b",
      history: { constructed: "foreign-database" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "action"
            ? { checkpoint: entry.checkpoint, value: "proceed:first-boot" }
            : entry
        )
    },
    {
      name: "foreign-store-proceeds",
      law: "M2b",
      history: { constructed: "foreign-store" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "action"
            ? { checkpoint: entry.checkpoint, value: "proceed:first-boot" }
            : entry
        )
    },
    {
      name: "foreign-kind-adopted",
      law: "M2b",
      history: { constructed: "foreign-kind" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "action"
            ? { checkpoint: entry.checkpoint, value: "proceed:existing" }
            : entry
        )
    },
    {
      name: "unreadable-pglite-adopted",
      law: "M2b",
      history: { constructed: "unreadable-pglite" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "action"
            ? { checkpoint: entry.checkpoint, value: "proceed:adopt" }
            : entry
        )
    },
    {
      name: "split-warning-suppressed",
      law: "M2b",
      history: { constructed: "split-warning" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "none" }
            : entry
        )
    },
    {
      name: "split-warning-as-version",
      law: "M2b",
      history: { constructed: "split-over-version" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "version" }
            : entry
        )
    },
    {
      name: "files-present-warned",
      law: "M2b",
      history: { constructed: "split-files-present" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "split" }
            : entry
        )
    },
    {
      name: "evicted-warned",
      law: "M2b",
      history: { constructed: "evicted-files" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "split" }
            : entry
        )
    },
    {
      name: "version-warning-as-split",
      law: "M2b",
      history: { constructed: "existing-versionless" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "split" }
            : entry
        )
    },
    {
      name: "files-present-version-as-split",
      law: "M2b",
      history: { constructed: "files-present-version" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "split" }
            : entry
        )
    },
    {
      name: "files-present-version-as-none",
      law: "M2b",
      history: { constructed: "files-present-version" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "none" }
            : entry
        )
    },
    {
      name: "adopt-warned-split",
      law: "M2b",
      history: { constructed: "adopt-no-split" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "split" }
            : entry
        )
    },
    {
      name: "first-boot-warned-split",
      law: "M2b",
      history: { constructed: "first-boot-warn" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "split" }
            : entry
        )
    },
    {
      name: "adopt-files-present-version-as-split",
      law: "M2b",
      history: { constructed: "adopt-files-present-version" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "split" }
            : entry
        )
    },
    {
      name: "adopt-files-present-version-as-none",
      law: "M2b",
      history: { constructed: "adopt-files-present-version" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "none" }
            : entry
        )
    },
    {
      name: "adopt-files-present-version-no-warn-as-split",
      law: "M2b",
      history: { constructed: "adopt-files-present-version-no-warn" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "split" }
            : entry
        )
    },
    {
      name: "adopt-files-present-version-no-warn-as-none",
      law: "M2b",
      history: { constructed: "adopt-files-present-version-no-warn" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "none" }
            : entry
        )
    },
    {
      name: "adopt-files-present-no-version-warned",
      law: "M2b",
      history: { constructed: "adopt-files-present-no-version" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "version" }
            : entry
        )
    },
    {
      name: "adopt-no-files-no-warn-warned",
      law: "M2b",
      history: { constructed: "adopt-no-files-no-warn" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "version" }
            : entry
        )
    },
    {
      name: "existing-version-not-required-warned",
      law: "M2b",
      history: { constructed: "existing-version-not-required" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "version" }
            : entry
        )
    },
    {
      name: "existing-legacy-not-required-warned",
      law: "M2b",
      history: { constructed: "existing-legacy-not-required" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "warningKind"
            ? { checkpoint: entry.checkpoint, value: "version" }
            : entry
        )
    }
  ]
})

// ---------------------------------------------------------------------------
// M3: version decision
// ---------------------------------------------------------------------------

interface VersionHistory {
  readonly marker: "absent" | "legacy" | "versioned"
  readonly stored: string
  readonly runtime: string | null
  readonly required: boolean
}

const versionArb: fc.Arbitrary<VersionHistory> = fc.record({
  marker: fc.constantFrom("absent", "legacy", "versioned"),
  stored: fc.constantFrom("18.7", "18.8", "17.5"),
  runtime: fc.constantFrom<string | null>("18.7", "18.8", "17.5", "", null),
  required: fc.boolean()
})

const versionModel = (input: VersionHistory): string => {
  const runtime = input.runtime === null || input.runtime.length === 0 ? undefined : input.runtime
  if (input.required && runtime === undefined) return "unknown"
  if (input.marker === "absent" || input.marker === "legacy") return "adopt"
  if (runtime === undefined) return "unknown"
  return input.stored === runtime ? "match" : "mismatch"
}

const versionMarker = (input: VersionHistory): EvictionMarker | null => {
  if (input.marker === "absent") return null
  if (input.marker === "legacy") {
    return { version: 1, databaseName: "a.b", kind: "sqlite-wasm-opfs" }
  }
  return {
    version: 1,
    databaseName: "a.b",
    kind: "pglite-idb",
    serverVersion: input.stored
  }
}

oracleProperty({
  id: "browser-pglite-eviction/version-decision",
  law: {
    statement:
      "For every marker state, runtime version, and versionRequired flag, decideVersion returns the " +
      "documented total function: required runtime absent is unknown, a versionless marker is adopt, a " +
      "stored version without a runtime is unknown, equal strings match, and different strings mismatch.",
    authority: "docs/designs/browser-pglite-eviction.md#boot-sequence.",
    limits:
      "The worker transport and the page comparison are Chrome limits. This law owns the pure decision."
  },
  owns: ["src/storage/eviction-policy.ts#decideVersion"],
  histories: {
    arbitrary: versionArb,
    runs: 50,
    fixedSeeds: [20261205],
    states: ["unknown", "adopt", "match", "mismatch"],
    constructed: [
      {
        name: "unknown",
        enters: ["unknown"],
        build: (base: VersionHistory): VersionHistory => ({
          ...base,
          marker: "versioned",
          required: true,
          runtime: null
        })
      },
      {
        name: "adopt",
        enters: ["adopt"],
        build: (base: VersionHistory): VersionHistory => ({
          ...base,
          marker: "legacy",
          required: true,
          runtime: "18.7"
        })
      },
      {
        name: "match",
        enters: ["match"],
        build: (base: VersionHistory): VersionHistory => ({
          ...base,
          marker: "versioned",
          stored: "18.7",
          required: true,
          runtime: "18.7"
        })
      },
      {
        name: "mismatch",
        enters: ["mismatch"],
        build: (base: VersionHistory): VersionHistory => ({
          ...base,
          marker: "versioned",
          stored: "18.7",
          required: true,
          runtime: "18.8"
        })
      }
    ]
  },
  model: (input) => ({ decision: versionModel(input) }),
  driver: (input, observe) => {
    observe("reach", versionModel(input))
    observe("decision", decideVersion(versionMarker(input), input.runtime ?? undefined, input.required))
  },
  check: (_input, trace, expected) => checkAll("M3", trace, expected),
  calibrations: [
    {
      name: "mismatch-accepted",
      law: "M3",
      history: { constructed: "mismatch" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "decision" ? { checkpoint: entry.checkpoint, value: "match" } : entry
        )
    },
    {
      name: "required-absent-adopted",
      law: "M3",
      history: { constructed: "unknown" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "decision" ? { checkpoint: entry.checkpoint, value: "adopt" } : entry
        )
    }
  ]
})

// ---------------------------------------------------------------------------
// M4: PGlite identity and reset order
// ---------------------------------------------------------------------------

interface PlanHistory {
  readonly appId: string
  readonly databaseName: string
}

const planArb: fc.Arbitrary<PlanHistory> = fc.record({
  appId: appIdArb,
  databaseName: databaseNameArb
})

const planModel = (input: PlanHistory) => ({
  idb: `/pglite/${input.databaseName}`,
  plan: [
    { kind: "indexeddb", name: `/pglite/${input.databaseName}` },
    { kind: "files", path: `files/${input.appId}` },
    { kind: "marker", key: `mira:opfs-initialized:${input.appId}` }
  ]
})

oracleProperty({
  id: "browser-pglite-eviction/identity",
  law: {
    statement:
      "For every valid app id and database name, pgliteIdbName is /pglite/<name>, and pgliteResetPlan " +
      "returns the IndexedDB database, files/<appId>, and the marker in that order; the marker is last.",
    authority: "docs/designs/browser-pglite-eviction.md#reset.",
    limits: "The executor's deletion and blocked handling are unit and Chrome limits."
  },
  owns: ["src/storage/paths.ts#pgliteIdbName", "src/storage/paths.ts#pgliteResetPlan"],
  histories: {
    arbitrary: planArb,
    runs: 50,
    fixedSeeds: [20261205],
    states: ["plan", "boundary"],
    constructed: [
      {
        name: "plan",
        enters: ["plan"],
        build: (base: PlanHistory): PlanHistory => ({ ...base, appId: "ab-a", databaseName: "a.b" })
      },
      {
        name: "boundary",
        enters: ["boundary"],
        build: (base: PlanHistory): PlanHistory => ({
          ...base,
          appId: "a".repeat(32),
          databaseName: "a".repeat(64)
        })
      }
    ]
  },
  model: planModel,
  driver: (input, observe) => {
    observe("reach", input.appId.length === 32 ? "boundary" : "plan")
    observe("idb", pgliteIdbName(input.databaseName))
    observe("plan", pgliteResetPlan(input.appId, input.databaseName))
  },
  check: (_input, trace, expected) => checkAll("M4", trace, expected),
  calibrations: [
    {
      name: "marker-first",
      law: "M4",
      history: { constructed: "plan" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "plan"
            ? {
                checkpoint: entry.checkpoint,
                value: [
                  { kind: "marker", key: "mira:opfs-initialized:ab-a" },
                  { kind: "indexeddb", name: "/pglite/a.b" },
                  { kind: "files", path: "files/ab-a" }
                ]
              }
            : entry
        )
    },
    {
      name: "opfs-directory",
      law: "M4",
      history: { constructed: "plan" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "plan"
            ? {
                checkpoint: entry.checkpoint,
                value: [
                  { kind: "database", path: "opfs" },
                  { kind: "files", path: "files/ab-a" },
                  { kind: "marker", key: "mira:opfs-initialized:ab-a" }
                ]
              }
            : entry
        )
    }
  ]
})

// ---------------------------------------------------------------------------
// M5: PGlite IndexedDB presence
// ---------------------------------------------------------------------------

interface PresenceHistory {
  readonly databaseName: string
  readonly listed: boolean
  readonly listOther: boolean
  readonly store: boolean
  readonly keys: number
  readonly listFails: boolean
  readonly countFails: boolean
}

const presenceArb: fc.Arbitrary<PresenceHistory> = fc.record({
  databaseName: databaseNameArb,
  listed: fc.boolean(),
  listOther: fc.boolean(),
  store: fc.boolean(),
  keys: fc.constantFrom(0, 1),
  listFails: fc.boolean(),
  countFails: fc.boolean()
})

const expectedIdbName = (input: PresenceHistory) => `/pglite/${input.databaseName}`
const listedName = (input: PresenceHistory) =>
  input.listOther ? "/pglite/other.db" : expectedIdbName(input)

const presenceModel = (
  input: PresenceHistory
): { readonly present: boolean } | { readonly threw: true; readonly error: string } => {
  if (input.listFails) return { threw: true, error: "list failed" }
  const listed = input.listed && !input.listOther
  if (input.countFails && listed) return { threw: true, error: "count failed" }
  return { present: listed && input.store && input.keys > 0 }
}

const makePort = (input: PresenceHistory): PgliteIdbPort => ({
  list: () =>
    input.listFails
      ? Effect.fail(new PgliteIdbError({ operation: "list", cause: new Error("list failed") }))
      : Effect.succeed(input.listed ? [listedName(input)] : []),
  count: (databaseName, storeName) =>
    input.countFails
      ? Effect.fail(new PgliteIdbError({ operation: "count", cause: new Error("count failed") }))
      : Effect.succeed(
          databaseName !== expectedIdbName(input) || storeName !== "FILE_DATA"
            ? 0
            : input.store
              ? input.keys
              : 0
        ),
  delete: () => Effect.void
})

const causeMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const errorCause = (error: unknown): unknown =>
  typeof error === "object" &&
  error !== null &&
  Reflect.get(error, "_tag") === "PgliteIdbError"
    ? Reflect.get(error, "cause")
    : error

oracleProperty({
  id: "browser-pglite-eviction/presence",
  law: {
    statement:
      "For every valid database name and port state, probePgliteStore lists /pglite/<name>, counts " +
      "FILE_DATA only for that exact name and store, reports present exactly when both calls match and " +
      "the count is positive, reports absent for an unlisted or near-miss name, and propagates a list or " +
      "count failure.",
    authority: "docs/designs/browser-pglite-eviction.md#pglite-probe.",
    limits:
      "The probe composition over the file tree and the raw IndexedDB port are unit and Chrome limits."
  },
  owns: ["src/storage/pglite-idb.ts#probePgliteStore"],
  histories: {
    arbitrary: presenceArb,
    runs: 25,
    fixedSeeds: [20261205],
    states: ["present", "absent", "error"],
    constructed: [
      {
        name: "present",
        enters: ["present"],
        build: (base: PresenceHistory): PresenceHistory => ({
          ...base,
          databaseName: "a.b",
          listed: true,
          listOther: false,
          store: true,
          keys: 1,
          listFails: false,
          countFails: false
        })
      },
      {
        name: "absent",
        enters: ["absent"],
        build: (base: PresenceHistory): PresenceHistory => ({
          ...base,
          databaseName: "a.b",
          listed: true,
          listOther: false,
          store: true,
          keys: 0,
          listFails: false,
          countFails: false
        })
      },
      {
        name: "near-miss",
        enters: ["absent"],
        build: (base: PresenceHistory): PresenceHistory => ({
          ...base,
          databaseName: "a.b",
          listed: true,
          listOther: true,
          store: true,
          keys: 1,
          listFails: false,
          countFails: false
        })
      },
      {
        name: "list-error",
        enters: ["error"],
        build: (base: PresenceHistory): PresenceHistory => ({
          ...base,
          databaseName: "a.b",
          listOther: false,
          listFails: true,
          countFails: false
        })
      },
      {
        name: "count-error",
        enters: ["error"],
        build: (base: PresenceHistory): PresenceHistory => ({
          ...base,
          databaseName: "a.b",
          listed: true,
          listOther: false,
          store: true,
          keys: 1,
          listFails: false,
          countFails: true
        })
      }
    ]
  },
  model: presenceModel,
  driver: (input, observe) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const expected = presenceModel(input)
        observe("reach", "threw" in expected ? "error" : expected.present ? "present" : "absent")
        const program = yield* Effect.try({
          try: () => probePgliteStore(makePort(input), input.databaseName),
          catch: (error) => new PgliteIdbError({ operation: "list", cause: error })
        })
        if (!Effect.isEffect(program)) {
          observe("threw", true)
          observe("error", "probePgliteStore did not return an Effect")
          return
        }
        const exit = yield* Effect.exit(program)
        if (Exit.isSuccess(exit)) {
          observe("present", exit.value)
          return
        }
        const failure = Cause.findErrorOption(exit.cause)
        observe("threw", true)
        observe(
          "error",
          causeMessage(
            Option.isSome(failure)
              ? errorCause(failure.value)
              : Cause.squash(exit.cause)
          )
        )
      })
    ),
  check: (_input, trace, expected) => checkAll("M5", trace, expected),
  calibrations: [
    {
      name: "empty-store-present",
      law: "M5",
      history: { constructed: "absent" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "present" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    },
    {
      name: "near-miss-present",
      law: "M5",
      history: { constructed: "near-miss" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "present" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    },
    {
      name: "count-failure-swallowed",
      law: "M5",
      history: { constructed: "count-error" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "threw" ? { checkpoint: entry.checkpoint, value: false } : entry
        )
    }
  ]
})

// ---------------------------------------------------------------------------
// M6: Reset authorization
// ---------------------------------------------------------------------------

interface AuthorizationHistory {
  readonly authorization: "evicted" | "version-mismatch"
  readonly marker: "absent" | "versioned" | "legacy"
  readonly storedVersion: string
  readonly authorizedVersion: string
  readonly markerInstance: string
  readonly authorizedInstance: string | null
  readonly markerKind: "unknown" | "sqlite-wasm-opfs" | "pglite-idb"
  readonly storeKind: "sqlite" | "pglite"
  readonly databasePresent: boolean
  readonly filesPresent: boolean
  readonly foreignDatabasePresent: boolean
  readonly foreignAppPresent: boolean
}

const authorizationArb: fc.Arbitrary<AuthorizationHistory> = fc.record({
  authorization: fc.constantFrom("evicted", "version-mismatch"),
  marker: fc.constantFrom("absent", "versioned", "legacy"),
  storedVersion: fc.constantFrom("18.7", "18.8"),
  authorizedVersion: fc.constantFrom("18.7", "18.8"),
  markerInstance: fc.constantFrom("instance-1", "instance-2"),
  authorizedInstance: fc.option(fc.constantFrom("instance-1", "instance-2"), { nil: null }),
  markerKind: fc.constantFrom("unknown", "sqlite-wasm-opfs", "pglite-idb"),
  storeKind: fc.constantFrom("sqlite", "pglite"),
  databasePresent: fc.boolean(),
  filesPresent: fc.boolean(),
  foreignDatabasePresent: fc.boolean(),
  foreignAppPresent: fc.boolean()
})

const authorizationMarker = (input: AuthorizationHistory): EvictionMarker | null => {
  if (input.marker === "absent") return null
  if (input.marker === "legacy") {
    return { version: 1, databaseName: "a.b", kind: input.markerKind }
  }
  return {
    version: 1,
    databaseName: "a.b",
    kind: input.markerKind,
    serverVersion: input.storedVersion,
    instanceId: input.markerInstance
  }
}

const authorizationPresence = (input: AuthorizationHistory): EvictionPresence => ({
  databasePresent: input.databasePresent,
  filesPresent: input.filesPresent,
  foreignDatabasePresent: input.foreignDatabasePresent,
  ...(input.foreignAppPresent ? { foreignAppId: "other-app" } : {})
})

const authorizationModel = (input: AuthorizationHistory): string => {
  if (input.foreignAppPresent) return "foreign-app"
  if (input.foreignDatabasePresent) return "state"
  const adapterKind = input.storeKind === "pglite" ? "pglite-idb" : "sqlite-wasm-opfs"
  if (
    input.marker !== "absent" &&
    input.markerKind !== "unknown" &&
    input.markerKind !== adapterKind
  ) {
    return "state"
  }
  const markerPresent = input.marker !== "absent"
  const present = input.marker === "versioned"
  const instanceMatches =
    input.authorizedInstance === null ||
    (present && input.markerInstance === input.authorizedInstance)
  if (input.authorization === "version-mismatch") {
    if (!present || input.storedVersion !== input.authorizedVersion) return "version"
    return instanceMatches ? "none" : "instance"
  }
  const evicted = markerPresent
    ? !input.databasePresent
    : !input.databasePresent && input.filesPresent
  if (!evicted) return "state"
  return instanceMatches ? "none" : "instance"
}

const makeAuthorization = (input: AuthorizationHistory): BrowserStorageResetAuthorization =>
  input.authorization === "version-mismatch"
    ? {
        kind: "version-mismatch",
        serverVersion: input.authorizedVersion,
        ...(input.authorizedInstance === null ? {} : { instanceId: input.authorizedInstance })
      }
    : {
        kind: "evicted",
        ...(input.authorizedInstance === null ? {} : { instanceId: input.authorizedInstance })
      }

oracleProperty({
  id: "browser-pglite-eviction/authorization",
  law: {
    statement:
      "For every authorization kind, marker state, marker kind, store kind, stored and authorized " +
      "version, instance id, and presence, authorizeReset returns no refusal exactly when the " +
      "authorization still describes the store, and otherwise names version, instance, state, or " +
      "foreign-app. A foreign store or a known foreign marker kind is state; a blocking foreign " +
      "app (another app's marker on a present SQLite pool, or a marker naming the same PGlite " +
      "database) is foreign-app.",
    authority:
      "docs/designs/browser-pglite-eviction.md#reset and #decisions; " +
      "docs/designs/browser-multi-app-origin.md#decision.",
    limits:
      "The executor order, the lock, and IndexedDB delete are unit and Chrome limits. This law owns the pure authorization."
  },
  owns: ["src/browser/eviction-adapter.ts#authorizeReset"],
  histories: {
    arbitrary: authorizationArb,
    runs: 50,
    fixedSeeds: [20261205],
    states: ["allowed", "version", "instance", "state", "foreign-app"],
    constructed: [
      {
        name: "allowed",
        enters: ["allowed"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "version-mismatch",
          marker: "versioned",
          markerKind: "pglite-idb",
          storeKind: "pglite",
          storedVersion: "18.7",
          authorizedVersion: "18.7",
          markerInstance: "instance-1",
          authorizedInstance: "instance-1",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignAppPresent: false
        })
      },
      {
        name: "evicted-allowed",
        enters: ["allowed"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "evicted",
          marker: "versioned",
          markerKind: "pglite-idb",
          storeKind: "pglite",
          storedVersion: "18.7",
          authorizedVersion: "18.7",
          markerInstance: "instance-1",
          authorizedInstance: "instance-1",
          databasePresent: false,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignAppPresent: false
        })
      },
      {
        name: "partial-reset",
        enters: ["allowed"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "version-mismatch",
          marker: "versioned",
          markerKind: "pglite-idb",
          storeKind: "pglite",
          storedVersion: "18.7",
          authorizedVersion: "18.7",
          markerInstance: "instance-1",
          authorizedInstance: "instance-1",
          databasePresent: false,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignAppPresent: false
        })
      },
      {
        name: "version",
        enters: ["version"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "version-mismatch",
          marker: "absent",
          markerKind: "pglite-idb",
          storeKind: "pglite",
          storedVersion: "18.8",
          authorizedVersion: "18.7",
          markerInstance: "instance-1",
          authorizedInstance: null,
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignAppPresent: false
        })
      },
      {
        name: "instance",
        enters: ["instance"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "version-mismatch",
          marker: "versioned",
          markerKind: "pglite-idb",
          storeKind: "pglite",
          storedVersion: "18.7",
          authorizedVersion: "18.7",
          markerInstance: "instance-1",
          authorizedInstance: "instance-2",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignAppPresent: false
        })
      },
      {
        name: "state",
        enters: ["state"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "evicted",
          marker: "absent",
          markerKind: "pglite-idb",
          storeKind: "pglite",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignAppPresent: false
        })
      },
      {
        name: "foreign",
        enters: ["state"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "evicted",
          marker: "versioned",
          markerKind: "pglite-idb",
          storeKind: "pglite",
          markerInstance: "instance-1",
          authorizedInstance: "instance-1",
          databasePresent: false,
          filesPresent: true,
          foreignDatabasePresent: true,
          foreignAppPresent: false
        })
      },
      {
        name: "foreign-kind",
        enters: ["state"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "version-mismatch",
          marker: "versioned",
          markerKind: "sqlite-wasm-opfs",
          storeKind: "pglite",
          storedVersion: "18.7",
          authorizedVersion: "18.7",
          markerInstance: "instance-1",
          authorizedInstance: "instance-1",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignAppPresent: false
        })
      },
      {
        name: "foreign-app",
        enters: ["foreign-app"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "evicted",
          marker: "versioned",
          markerKind: "sqlite-wasm-opfs",
          storeKind: "sqlite",
          storedVersion: "18.7",
          authorizedVersion: "18.7",
          markerInstance: "instance-1",
          authorizedInstance: "instance-1",
          databasePresent: true,
          filesPresent: false,
          foreignDatabasePresent: false,
          foreignAppPresent: true
        })
      },
      {
        name: "evicted-instance",
        enters: ["instance"],
        build: (base: AuthorizationHistory): AuthorizationHistory => ({
          ...base,
          authorization: "evicted",
          marker: "absent",
          markerKind: "pglite-idb",
          storeKind: "pglite",
          markerInstance: "instance-1",
          authorizedInstance: "instance-1",
          databasePresent: false,
          filesPresent: true,
          foreignDatabasePresent: false,
          foreignAppPresent: false
        })
      }
    ]
  },
  model: (input) => ({ refusal: authorizationModel(input) }),
  driver: (input, observe) => {
    observe("reach", authorizationModel(input) === "none" ? "allowed" : authorizationModel(input))
    try {
      const refusal: ResetRefusal | undefined = authorizeReset(
        makeAuthorization(input),
        authorizationMarker(input),
        authorizationPresence(input),
        input.storeKind === "pglite" ? "pglite-idb" : "sqlite-wasm-opfs"
      )
      observe("refusal", refusal ?? "none")
    } catch {
      observe("refusal", "threw")
    }
  },
  check: (_input, trace, expected) => checkAll("M6", trace, expected),
  calibrations: [
    {
      name: "stale-instance-allowed",
      law: "M6",
      history: { constructed: "instance" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "refusal" ? { checkpoint: entry.checkpoint, value: "none" } : entry
        )
    },
    {
      name: "present-store-reset-allowed",
      law: "M6",
      history: { constructed: "state" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "refusal" ? { checkpoint: entry.checkpoint, value: "none" } : entry
        )
    },
    {
      name: "foreign-app-reset-allowed",
      law: "M6",
      history: { constructed: "foreign-app" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "refusal" ? { checkpoint: entry.checkpoint, value: "none" } : entry
        )
    }
  ]
})
