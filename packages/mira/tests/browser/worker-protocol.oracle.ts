/**
 * This oracle owns the page-to-worker control protocol: for every inbound
 * control message the worker decodes a typed value or `None`; for every
 * outbound message the page extracts the discriminant and keeps the raw
 * enrichment fields; for every port field `readPort` keeps only a real
 * `MessagePort`; and for every error value the helpers report the tag and the
 * deepest cause text. It owns `src/browser/worker-protocol.ts` and the error
 * helpers in `src/errors/cause.ts`.
 *
 * ```ts
 * decodeWorkerInit({ type: "init", appId: "a" }) // -> Some: appId a
 * decodeWorkerInit({ appId: "a" }) // -> None: no type
 * decodeWorkerOutbound({ type: "ready", databaseVersion: 18.7 }) // -> Some: raw 18.7
 * readPort(new MessageChannel().port1) // -> the port
 * errorText({ _tag: "SqlError", message: "wrap", cause: { message: "deep" } }) // -> "deep"
 * ```
 *
 * The model is an independent table: it reads only the history fields and
 * predicts `Some` or `None`, the copied fields, the raw outbound fields, the
 * port identity, and the error text. The driver calls the real decoders and
 * records what they return. The check compares every checkpoint.
 *
 * Limits: the request worker's `postMessage` driver, cancellation, the
 * transferable port hop, and the telemetry handshake are Chrome e2e limits.
 * The schema constants live in `worker-protocol-schemas.ts`, outside this
 * oracle's `--source`; their effects are tested through the decoders. The
 * cause walk stops after five nodes.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import { Option } from "effect"
import fc from "fast-check"

import { coerceWorkerEvent } from "@/browser/worker-events.js"
import {
  decodeSqliteWorkerInit,
  decodeWorkerAppId,
  decodeWorkerCancel,
  decodeWorkerDrain,
  decodeWorkerErrorField,
  decodeWorkerId,
  decodeWorkerInit,
  decodeWorkerOutbound,
  decodeWorkerProceed,
  decodeWorkerType,
  errorText,
  readPort
} from "@/browser/worker-protocol.js"
import { deepestMessage, errorMessage, errorTag, isError, tagFields } from "@/errors/cause.js"

type Decoder =
  | "init"
  | "proceed"
  | "cancel"
  | "drain"
  | "id"
  | "type"
  | "errorTag"
  | "deepestMessage"
  | "errorMessage"
  | "errorText"
  | "isError"
  | "readPort"
  | "outbound"
  | "errorField"
  | "sqliteInit"
  | "appId"

interface TotalHistory {
  readonly decoder: Decoder
  readonly value: unknown
}

type ControlKind = "init" | "proceed" | "cancel" | "drain" | "id" | "type" | "appId"
type Tamper =
  | "none"
  | "drop-type"
  | "wrong-type"
  | "drop-required"
  | "wrong-optional"
  | "port"
  | "real-port"
  | "wrong-id"
  | "non-finite-id"
  | "wrong-appId"
  | "wrong-discriminant"
type WrongField = "databaseName" | "databaseKind" | "locked" | "maxUploadBytes" | "maxStoreBytes"

const WRONG_FIELDS: ReadonlyArray<WrongField> = [
  "databaseName",
  "databaseKind",
  "locked",
  "maxUploadBytes",
  "maxStoreBytes"
]

interface ControlHistory {
  readonly kind: ControlKind
  readonly appId: string
  readonly databaseName: string | undefined
  readonly databaseKind: string | undefined
  readonly locked: boolean | undefined
  readonly maxUploadBytes: number | undefined
  readonly maxStoreBytes: number | undefined
  readonly port: string | undefined
  readonly id: number
  readonly tamper: Tamper
  readonly wrongField: WrongField
}

type PortKind = "real" | "fake" | "string" | "null" | "absent"

interface PortHistory {
  readonly kind: PortKind
}

type ErrorShape =
  | "tagged"
  | "error"
  | "string"
  | "number"
  | "nested"
  | "deep"
  | "five-nodes"
  | "empty-tail"
  | "non-string-intermediate"
  | "wrong-tag-type"
  | "inherited-tag"
  | "hostile-to-string"

interface ErrorHistory {
  readonly shape: ErrorShape
  readonly tag: string
  readonly name: string
  readonly message: string
  readonly deepest: string
}

type OutboundShape =
  | "database-kind"
  | "database-kind-bad"
  | "database-kind-absent"
  | "ready"
  | "ready-bad"
  | "ready-absent"
  | "ready-empty"
  | "database-kind-bad-files"
  | "closed"
  | "error-request"
  | "error-boot"
  | "error-string"
  | "error-absent"
  | "error-bad-id"
  | "error-non-finite-id"
  | "error-bad-fields"
  | "boot-error-bad-message"
  | "missing-type"
  | "wrong-type"
  | "sqlite-init"
  | "sqlite-init-absent"
  | "sqlite-init-no-port"
  | "sqlite-init-bad"

interface OutboundHistory {
  readonly shape: OutboundShape
  readonly kind: string
  readonly hasFiles: boolean
  readonly version: number
  readonly id: number
  readonly tag: string
  readonly message: string
  readonly status: number
  readonly databaseName: string
}

const decoderArb: fc.Arbitrary<Decoder> = fc.constantFrom(
  "init",
  "proceed",
  "cancel",
  "drain",
  "id",
  "type",
  "errorTag",
  "deepestMessage",
  "errorMessage",
  "errorText",
  "isError",
  "readPort",
  "outbound",
  "errorField",
  "sqliteInit",
  "appId"
)

const hostileArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.anything({ maxDepth: 3 }),
  fc.constantFrom(null, "init", 0, 1, true, false, "", "error"),
  fc.constant(undefined)
)

const totalArb: fc.Arbitrary<TotalHistory> = fc.record({
  decoder: decoderArb,
  value: hostileArb
})

const stringArb = fc.string({ minLength: 1, maxLength: 8 })
const idArb = fc.oneof(fc.integer(), fc.double())

const controlArb: fc.Arbitrary<ControlHistory> = fc.record({
  kind: fc.constantFrom("init", "proceed", "cancel", "drain", "id", "type", "appId"),
  appId: stringArb,
  databaseName: fc.option(stringArb, { nil: undefined }),
  databaseKind: fc.option(stringArb, { nil: undefined }),
  locked: fc.option(fc.boolean(), { nil: undefined }),
  maxUploadBytes: fc.option(fc.integer({ min: 0, max: 1000 }), { nil: undefined }),
  maxStoreBytes: fc.option(fc.integer({ min: 0, max: 1000 }), { nil: undefined }),
  port: fc.option(stringArb, { nil: undefined }),
  id: idArb,
  tamper: fc.constantFrom(
    "none",
    "drop-type",
    "wrong-type",
    "drop-required",
    "wrong-optional",
    "port",
    "real-port",
    "wrong-id",
    "non-finite-id",
    "wrong-appId",
    "wrong-discriminant"
  ),
  wrongField: fc.constantFrom(
    "databaseName",
    "databaseKind",
    "locked",
    "maxUploadBytes",
    "maxStoreBytes"
  )
})

const portArb: fc.Arbitrary<PortHistory> = fc.record({
  kind: fc.constantFrom("real", "fake", "string", "null", "absent")
})

const errorArb: fc.Arbitrary<ErrorHistory> = fc.record({
  shape: fc.constantFrom(
    "tagged",
    "error",
    "string",
    "number",
    "nested",
    "deep",
    "five-nodes",
    "empty-tail",
    "non-string-intermediate",
    "wrong-tag-type",
    "inherited-tag",
    "hostile-to-string"
  ),
  tag: stringArb,
  name: stringArb,
  message: stringArb,
  deepest: stringArb
})

const outboundArb: fc.Arbitrary<OutboundHistory> = fc.record({
  shape: fc.constantFrom(
    "database-kind",
    "database-kind-bad",
    "database-kind-absent",
    "ready",
    "ready-bad",
    "ready-absent",
    "ready-empty",
    "database-kind-bad-files",
    "closed",
    "error-request",
    "error-boot",
    "error-string",
    "error-absent",
    "error-bad-id",
    "error-non-finite-id",
    "error-bad-fields",
    "boot-error-bad-message",
    "missing-type",
    "wrong-type",
    "sqlite-init",
    "sqlite-init-absent",
    "sqlite-init-no-port",
    "sqlite-init-bad"
  ),
  kind: stringArb,
  hasFiles: fc.boolean(),
  version: fc.integer({ min: 1, max: 99 }),
  id: fc.integer({ min: 0, max: 1000 }),
  tag: stringArb,
  message: stringArb,
  status: fc.integer({ min: 100, max: 599 }),
  databaseName: stringArb
})

const observedAt = (
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
  name: string
) => trace.find((entry) => entry.checkpoint === name)?.value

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

const attempt = <A>(decode: () => A) => {
  try {
    return { threw: false, decoded: decode() }
  } catch {
    return { threw: true, decoded: undefined }
  }
}

const observeDecoded = <A>(
  result: { threw: boolean; decoded: Option.Option<A> | undefined },
  observe: (checkpoint: string, value: unknown) => void
) => {
  observe("threw", result.threw)
  if (result.threw || result.decoded === undefined) {
    observe("some", false)
    return undefined
  }
  if (Option.isNone(result.decoded)) {
    observe("some", false)
    return undefined
  }
  observe("some", true)
  return result.decoded.value
}

const decodeByKind = (history: TotalHistory) => {
  switch (history.decoder) {
    case "init":
      return decodeWorkerInit(history.value)
    case "proceed":
      return decodeWorkerProceed(history.value)
    case "cancel":
      return decodeWorkerCancel(history.value)
    case "drain":
      return decodeWorkerDrain(history.value)
    case "id":
      return decodeWorkerId(history.value)
    case "type":
      return decodeWorkerType(history.value)
    case "errorTag":
      return errorTag(history.value)
    case "deepestMessage":
      return deepestMessage(history.value)
    case "errorMessage":
      return errorMessage(history.value)
    case "errorText":
      return errorText(history.value)
    case "isError":
      return isError(history.value)
    case "readPort":
      return readPort(history.value)
    case "outbound":
      return decodeWorkerOutbound(history.value)
    case "errorField":
      return decodeWorkerErrorField(history.value)
    case "sqliteInit":
      return decodeSqliteWorkerInit(history.value)
    case "appId":
      return decodeWorkerAppId(history.value)
  }
}

oracleProperty({
  id: "browser-worker-protocol/total-decode",
  law: {
    statement:
      "For every input value, each decoder and each error helper or guard never throws. L2 and L5 verify the Option shape on structured wires.",
    authority:
      "Decision by Getter Sethya (GitHub GetterSethya), 2026-12-06: the control protocol decodes with Schema, and a malformed value returns None.",
    limits:
      "The request worker's postMessage driver and the transferable port hop are Chrome e2e limits. The hostile generator is fc.anything at depth 3 plus null, a string, a number, a boolean, an empty string, and undefined. readPort is total only where MessagePort exists; the test runtime provides it."
  },
  owns: [
    "src/browser/worker-protocol.ts#decodeWorkerInit",
    "src/browser/worker-protocol.ts#decodeWorkerProceed",
    "src/browser/worker-protocol.ts#decodeWorkerCancel",
    "src/browser/worker-protocol.ts#decodeWorkerDrain",
    "src/browser/worker-protocol.ts#decodeWorkerId",
    "src/browser/worker-protocol.ts#decodeWorkerType",
    "src/browser/worker-protocol.ts#decodeSqliteWorkerInit",
    "src/browser/worker-protocol.ts#decodeWorkerAppId",
    "src/browser/worker-protocol.ts#decodeWorkerOutbound",
    "src/browser/worker-protocol.ts#decodeWorkerErrorField",
    "src/browser/worker-protocol.ts#errorText",
    "src/browser/worker-protocol.ts#readPort",
    "src/errors/cause.ts#errorTag",
    "src/errors/cause.ts#deepestMessage",
    "src/errors/cause.ts#errorMessage",
    "src/errors/cause.ts#isError"
  ],
  histories: {
    arbitrary: totalArb,
    runs: 100,
    fixedSeeds: [20261206],
    measured: ["hostile"],
    fixed: [{ name: "hostile", history: { decoder: "init", value: null } }]
  },
  model: () => ({ threw: false }),
  driver: (history, observe) => {
    const result = attempt(() => decodeByKind(history))
    observe("threw", result.threw)
    // hostile is measured, not required: it counts a null input or a throw.
    if (result.threw || history.value === null) observe("reach", "hostile")
  },
  check: (_history, trace, expected) => checkAll("L1", trace, expected),
  calibrations: [
    {
      name: "decoder-throws",
      law: "L1",
      history: { fixed: "hostile" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "threw" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    }
  ]
})

const applicableTamper = (history: ControlHistory) => {
  if (history.tamper === "none") return "none"
  if (history.kind === "type") {
    if (history.tamper === "wrong-type") return "wrong-type"
    if (history.tamper === "drop-type") return "drop-type"
    return "none"
  }
  if (history.kind === "appId") {
    if (history.tamper === "wrong-type") return "wrong-type"
    if (history.tamper === "drop-required") return "drop-required"
    return "none"
  }
  if (history.kind === "init") {
    if (history.tamper === "wrong-appId") return "wrong-appId"
    if (history.tamper === "wrong-discriminant") return "wrong-discriminant"
    if (history.tamper === "real-port") return "real-port"
    if (history.tamper === "port") return "port"
    if (history.tamper === "wrong-optional") return "wrong-optional"
    if (history.tamper === "wrong-type") return "wrong-type"
    if (history.tamper === "drop-type") return "drop-type"
    if (history.tamper === "drop-required") return "drop-required"
    return "none"
  }
  if (history.kind === "proceed" || history.kind === "drain") {
    if (history.tamper === "wrong-discriminant") return "wrong-discriminant"
    return history.tamper === "drop-type" ? "drop-type" : "none"
  }
  if (history.kind === "cancel") {
    if (history.tamper === "wrong-discriminant") return "wrong-discriminant"
    if (history.tamper === "drop-type") return "drop-type"
    if (history.tamper === "wrong-type" || history.tamper === "wrong-id") return "wrong-id"
    if (history.tamper === "non-finite-id") return "non-finite-id"
    if (history.tamper === "drop-required") return "drop-required"
    return "none"
  }
  if (history.tamper === "wrong-type" || history.tamper === "wrong-id") return "wrong-id"
  if (history.tamper === "non-finite-id") return "non-finite-id"
  if (history.tamper === "drop-required") return "drop-required"
  return "none"
}

const wrongValue = (field: WrongField) => {
  if (field === "locked") return "yes"
  if (field === "maxUploadBytes" || field === "maxStoreBytes") return "x"
  return 123
}

const controlReach = (history: ControlHistory) => {
  const tamper = applicableTamper(history)
  if (history.kind === "type") {
    if (tamper === "wrong-type") return "wrong-type-type"
    if (tamper === "drop-type") return "absent-type"
    return "valid-type"
  }
  if (history.kind === "appId") {
    if (tamper === "wrong-type") return "wrong-type-appId"
    if (tamper === "drop-required") return "absent-appId"
    return "valid-appId"
  }
  if (tamper === "wrong-appId") return "wrong-appId-init"
  if (tamper === "wrong-discriminant") return `wrong-discriminant-${history.kind}`
  if (tamper === "drop-type") return `drop-type-${history.kind}`
  if (tamper === "wrong-id") return `wrong-id-${history.kind}`
  if (tamper === "non-finite-id") return `non-finite-id-${history.kind}`
  if (tamper === "drop-required") return `drop-required-${history.kind}`
  if (tamper === "wrong-optional") return `wrong-optional-${history.wrongField}`
  if (tamper === "port") return "port-init"
  if (tamper === "real-port") return "real-port-init"
  return `valid-${history.kind}`
}

const controlWire = (history: ControlHistory, realPort?: MessagePort) => {
  const tamper = applicableTamper(history)
  if (history.kind === "type") {
    if (tamper === "wrong-type") return { type: 123 }
    if (tamper === "drop-type") return {}
    return { type: history.appId }
  }
  if (history.kind === "appId") {
    if (tamper === "drop-required") return {}
    if (tamper === "wrong-type") return { appId: 123 }
    return { appId: history.appId }
  }
  if (history.kind === "init") {
    const base: Record<string, unknown> = {
      type: "init",
      appId: history.appId,
      ...(history.databaseName === undefined ? {} : { databaseName: history.databaseName }),
      ...(history.databaseKind === undefined ? {} : { databaseKind: history.databaseKind }),
      ...(history.locked === undefined ? {} : { locked: history.locked }),
      ...(history.maxUploadBytes === undefined
        ? {}
        : { maxUploadBytes: history.maxUploadBytes }),
      ...(history.maxStoreBytes === undefined ? {} : { maxStoreBytes: history.maxStoreBytes }),
      ...(tamper === "real-port"
        ? { port: realPort }
        : tamper === "port"
          ? { port: "sentinel" }
          : history.port === undefined
            ? {}
            : { port: history.port })
    }
    if (tamper === "wrong-appId") return { ...base, appId: 123 }
    if (tamper === "wrong-discriminant") return { ...base, type: "other" }
    if (tamper === "drop-type") {
      const rest = { ...base }
      delete rest.type
      return rest
    }
    if (tamper === "wrong-type") return { ...base, locked: "yes" }
    if (tamper === "wrong-optional") {
      return { ...base, [history.wrongField]: wrongValue(history.wrongField) }
    }
    if (tamper === "drop-required") {
      const rest = { ...base }
      delete rest.appId
      return rest
    }
    return base
  }
  if (history.kind === "proceed") {
    if (tamper === "wrong-discriminant") return { type: "other" }
    return tamper === "drop-type" ? {} : { type: "proceed" }
  }
  if (history.kind === "cancel") {
    if (tamper === "wrong-discriminant") return { type: "other", id: history.id }
    if (tamper === "drop-type") return { id: history.id }
    if (tamper === "wrong-id") return { type: "cancel", id: "x" }
    if (tamper === "non-finite-id") return { type: "cancel", id: Number.NaN }
    if (tamper === "drop-required") return { type: "cancel" }
    return { type: "cancel", id: history.id }
  }
  if (history.kind === "drain") {
    if (tamper === "wrong-discriminant") return { type: "other" }
    return tamper === "drop-type" ? {} : { type: "drain" }
  }
  if (tamper === "wrong-id") return { id: "x" }
  if (tamper === "non-finite-id") return { id: Number.NaN }
  if (tamper === "drop-required") return {}
  return { id: history.id }
}

const emptyControl = {
  threw: false,
  appId: undefined,
  databaseName: undefined,
  databaseKind: undefined,
  locked: undefined,
  maxUploadBytes: undefined,
  maxStoreBytes: undefined,
  port: undefined,
  portSame: undefined,
  id: undefined,
  type: undefined
}

const controlModel = (history: ControlHistory) => {
  const tamper = applicableTamper(history)
  if (history.kind === "type") {
    if (tamper === "wrong-type") return { some: false, ...emptyControl }
    return {
      some: true,
      ...emptyControl,
      type: tamper === "drop-type" ? undefined : history.appId
    }
  }
  if (history.kind === "appId") {
    if (tamper === "wrong-type" || tamper === "drop-required") {
      return { some: false, ...emptyControl }
    }
    return { some: true, ...emptyControl, appId: history.appId }
  }
  if (
    tamper === "drop-type" ||
    tamper === "wrong-optional" ||
    tamper === "drop-required" ||
    tamper === "wrong-appId" ||
    tamper === "wrong-discriminant"
  ) {
    return { some: false, ...emptyControl }
  }
  if (history.kind === "init") {
    if (tamper === "wrong-type") return { some: false, ...emptyControl }
    if (tamper === "real-port") {
      return {
        some: true,
        ...emptyControl,
        appId: history.appId,
        databaseName: history.databaseName,
        databaseKind: history.databaseKind,
        locked: history.locked,
        maxUploadBytes: history.maxUploadBytes,
        maxStoreBytes: history.maxStoreBytes,
        portSame: true
      }
    }
    return {
      some: true,
      ...emptyControl,
      appId: history.appId,
      databaseName: history.databaseName,
      databaseKind: history.databaseKind,
      locked: history.locked,
      maxUploadBytes: history.maxUploadBytes,
      maxStoreBytes: history.maxStoreBytes,
      port: tamper === "port" ? "sentinel" : history.port
    }
  }
  if (tamper === "wrong-id" || tamper === "non-finite-id") {
    return { some: false, ...emptyControl }
  }
  if (history.kind === "proceed" || history.kind === "drain") {
    return { some: true, ...emptyControl }
  }
  if (!Number.isFinite(history.id)) {
    return { some: false, ...emptyControl }
  }
  return { some: true, ...emptyControl, id: history.id }
}

oracleProperty({
  id: "browser-worker-protocol/control-round-trip",
  law: {
    statement:
      "For every init, proceed, cancel, or drain message, a valid value returns Some with the same fields and a wrong-typed, missing required, or non-matching type field returns None; for every id message, a finite id returns Some and a non-finite or non-number id returns None; for every type-routing message, a string or absent type returns Some and a non-string type returns None; for every appId value, a string returns Some and a missing or non-string value returns None. The port field is preserved raw; its brand is L3.",
    authority:
      "Decision by Getter Sethya (GitHub GetterSethya), 2026-12-06: a wrong-typed control field is rejected instead of silently dropped.",
    limits:
      "The worker's message routing and the boot side effects are unit and Chrome e2e limits. The real-port history checks identity through the decoder; the transfer of the port through postMessage is a Chrome limit."
  },
  owns: [
    "src/browser/worker-protocol.ts#decodeWorkerInit",
    "src/browser/worker-protocol.ts#decodeWorkerProceed",
    "src/browser/worker-protocol.ts#decodeWorkerCancel",
    "src/browser/worker-protocol.ts#decodeWorkerDrain",
    "src/browser/worker-protocol.ts#decodeWorkerId",
    "src/browser/worker-protocol.ts#decodeWorkerType",
    "src/browser/worker-protocol.ts#decodeWorkerAppId"
  ],
  histories: {
    arbitrary: controlArb,
    runs: 100,
    fixedSeeds: [20261206],
    states: [
      "valid-init",
      "valid-proceed",
      "valid-cancel",
      "valid-drain",
      "valid-id",
      "valid-type",
      "drop-type-init",
      "drop-type-proceed",
      "drop-type-cancel",
      "drop-type-drain",
      "wrong-id-cancel",
      "wrong-id-id",
      "non-finite-id-cancel",
      "non-finite-id-id",
      "drop-required-init",
      "drop-required-cancel",
      "drop-required-id",
      "wrong-optional-databaseName",
      "wrong-optional-databaseKind",
      "wrong-optional-locked",
      "wrong-optional-maxUploadBytes",
      "wrong-optional-maxStoreBytes",
      "port-init",
      "real-port-init",
      "wrong-type-type",
      "valid-appId",
      "wrong-type-appId",
      "absent-appId",
      "wrong-appId-init",
      "wrong-discriminant-init",
      "wrong-discriminant-proceed",
      "wrong-discriminant-cancel",
      "wrong-discriminant-drain",
      "absent-type"
    ],
    constructed: [
      {
        name: "valid-init",
        enters: ["valid-init"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          appId: "a",
          databaseName: "db",
          databaseKind: "pg",
          locked: true,
          maxUploadBytes: 1,
          maxStoreBytes: 2,
          port: "p",
          tamper: "none"
        })
      },
      {
        name: "valid-proceed",
        enters: ["valid-proceed"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "proceed",
          tamper: "none"
        })
      },
      {
        name: "valid-cancel",
        enters: ["valid-cancel"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "cancel",
          id: 1,
          tamper: "none"
        })
      },
      {
        name: "valid-drain",
        enters: ["valid-drain"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "drain",
          tamper: "none"
        })
      },
      {
        name: "valid-id",
        enters: ["valid-id"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "id",
          id: 2,
          tamper: "none"
        })
      },
      {
        name: "valid-type",
        enters: ["valid-type"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "type",
          appId: "tele",
          tamper: "none"
        })
      },
      {
        name: "valid-appId",
        enters: ["valid-appId"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "appId",
          appId: "a",
          tamper: "none"
        })
      },
      {
        name: "wrong-type-appId",
        enters: ["wrong-type-appId"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "appId",
          tamper: "wrong-type"
        })
      },
      {
        name: "absent-appId",
        enters: ["absent-appId"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "appId",
          tamper: "drop-required"
        })
      },
      {
        name: "wrong-appId-init",
        enters: ["wrong-appId-init"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "wrong-appId"
        })
      },
      {
        name: "wrong-discriminant-init",
        enters: ["wrong-discriminant-init"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "wrong-discriminant"
        })
      },
      {
        name: "wrong-discriminant-proceed",
        enters: ["wrong-discriminant-proceed"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "proceed",
          tamper: "wrong-discriminant"
        })
      },
      {
        name: "wrong-discriminant-cancel",
        enters: ["wrong-discriminant-cancel"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "cancel",
          tamper: "wrong-discriminant"
        })
      },
      {
        name: "wrong-discriminant-drain",
        enters: ["wrong-discriminant-drain"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "drain",
          tamper: "wrong-discriminant"
        })
      },
      {
        name: "absent-type",
        enters: ["absent-type"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "type",
          tamper: "drop-type"
        })
      },
      {
        name: "drop-type-init",
        enters: ["drop-type-init"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "drop-type"
        })
      },
      {
        name: "drop-type-proceed",
        enters: ["drop-type-proceed"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "proceed",
          tamper: "drop-type"
        })
      },
      {
        name: "drop-type-cancel",
        enters: ["drop-type-cancel"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "cancel",
          tamper: "drop-type"
        })
      },
      {
        name: "drop-type-drain",
        enters: ["drop-type-drain"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "drain",
          tamper: "drop-type"
        })
      },
      {
        name: "wrong-id-cancel",
        enters: ["wrong-id-cancel"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "cancel",
          tamper: "wrong-id"
        })
      },
      {
        name: "wrong-id-id",
        enters: ["wrong-id-id"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "id",
          tamper: "wrong-id"
        })
      },
      {
        name: "non-finite-id-cancel",
        enters: ["non-finite-id-cancel"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "cancel",
          tamper: "non-finite-id"
        })
      },
      {
        name: "non-finite-id-id",
        enters: ["non-finite-id-id"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "id",
          tamper: "non-finite-id"
        })
      },
      {
        name: "drop-required-init",
        enters: ["drop-required-init"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "drop-required"
        })
      },
      {
        name: "drop-required-cancel",
        enters: ["drop-required-cancel"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "cancel",
          tamper: "drop-required"
        })
      },
      {
        name: "drop-required-id",
        enters: ["drop-required-id"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "id",
          tamper: "drop-required"
        })
      },
      ...WRONG_FIELDS.map((field) => ({
        name: `wrong-optional-${field}`,
        enters: [`wrong-optional-${field}`],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "wrong-optional",
          wrongField: field
        })
      })),
      {
        name: "port-init",
        enters: ["port-init"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "port"
        })
      },
      {
        name: "real-port-init",
        enters: ["real-port-init"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "real-port"
        })
      },
      {
        name: "wrong-type-type",
        enters: ["wrong-type-type"],
        // @explicit-return -- preserves history literal union
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "type",
          tamper: "wrong-type"
        })
      }
    ]
  },
  model: (history) => controlModel(history),
  driver: (history, observe) => {
    observe("reach", controlReach(history))
    const channel = new MessageChannel()
    const wire = controlWire(history, channel.port1)
    if (history.kind === "init") {
      const value = observeDecoded(attempt(() => decodeWorkerInit(wire)), observe)
      if (value !== undefined) {
        observe("appId", value.appId)
        observe("databaseName", value.databaseName)
        observe("databaseKind", value.databaseKind)
        observe("locked", value.locked)
        observe("maxUploadBytes", value.maxUploadBytes)
        observe("maxStoreBytes", value.maxStoreBytes)
        const real = applicableTamper(history) === "real-port"
        observe("port", real ? undefined : value.port)
        observe("portSame", real ? value.port === channel.port1 : undefined)
      }
    } else if (history.kind === "proceed") {
      observeDecoded(attempt(() => decodeWorkerProceed(wire)), observe)
    } else if (history.kind === "cancel") {
      const value = observeDecoded(attempt(() => decodeWorkerCancel(wire)), observe)
      if (value !== undefined) observe("id", value.id)
    } else if (history.kind === "drain") {
      observeDecoded(attempt(() => decodeWorkerDrain(wire)), observe)
    } else if (history.kind === "type") {
      const value = observeDecoded(attempt(() => decodeWorkerType(wire)), observe)
      if (value !== undefined) observe("type", value.type)
    } else if (history.kind === "appId") {
      const value = observeDecoded(attempt(() => decodeWorkerAppId(wire)), observe)
      if (value !== undefined) observe("appId", value.appId)
    } else {
      const value = observeDecoded(attempt(() => decodeWorkerId(wire)), observe)
      if (value !== undefined) observe("id", value.id)
    }
    channel.port1.close()
    channel.port2.close()
  },
  check: (_history, trace, expected) => checkAll("L2", trace, expected),
  calibrations: [
    {
      name: "coerces-wrong-type",
      law: "L2",
      history: { constructed: "wrong-optional-locked" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "some" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    },
    {
      name: "drops-optional",
      law: "L2",
      history: { constructed: "valid-init" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "databaseName"
            ? { checkpoint: entry.checkpoint, value: undefined }
            : entry
        )
    },
    {
      name: "drops-type",
      law: "L2",
      history: { constructed: "drop-type-init" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "some" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    },
    {
      name: "drops-port",
      law: "L2",
      history: { constructed: "port-init" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "port" ? { checkpoint: entry.checkpoint, value: undefined } : entry
        )
    },
    {
      name: "drops-real-port",
      law: "L2",
      history: { constructed: "real-port-init" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "portSame" ? { checkpoint: entry.checkpoint, value: false } : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-worker-protocol/port-brand",
  law: {
    statement:
      "For every port field, readPort returns the value only for a real MessagePort; a shape-alike, string, null, or absent value returns undefined.",
    authority:
      "Decision by Getter Sethya (GitHub GetterSethya), 2026-12-06: Schema cannot express a portable MessagePort brand, so one narrow instanceof stays.",
    limits: "The structured-clone transfer of the port is a Chrome e2e limit."
  },
  owns: ["src/browser/worker-protocol.ts#readPort"],
  histories: {
    arbitrary: portArb,
    runs: 50,
    fixedSeeds: [20261206],
    states: ["real", "fake", "string", "null", "absent"],
    constructed: [
      { name: "real", enters: ["real"], build: (base: PortHistory) => ({ ...base, kind: "real" }) },
      { name: "fake", enters: ["fake"], build: (base: PortHistory) => ({ ...base, kind: "fake" }) },
      { name: "string", enters: ["string"], build: (base: PortHistory) => ({ ...base, kind: "string" }) },
      { name: "null", enters: ["null"], build: (base: PortHistory) => ({ ...base, kind: "null" }) },
      { name: "absent", enters: ["absent"], build: (base: PortHistory) => ({ ...base, kind: "absent" }) }
    ]
  },
  model: (history) => ({ result: history.kind === "real" ? "same" : "undefined" }),
  driver: (history, observe) => {
    observe("reach", history.kind)
    const channel = new MessageChannel()
    const value =
      history.kind === "real"
        ? channel.port1
        : history.kind === "fake"
          ? { postMessage: () => undefined }
          : history.kind === "string"
            ? "nope"
            : history.kind === "null"
              ? null
              : undefined
    const result = readPort(value)
    observe(
      "result",
      history.kind === "real"
        ? result === channel.port1
          ? "same"
          : "other"
        : result === undefined
          ? "undefined"
          : "other"
    )
    channel.port1.close()
    channel.port2.close()
  },
  check: (_history, trace, expected) => checkAll("L3", trace, expected),
  calibrations: [
    {
      name: "accepts-shape-alike",
      law: "L3",
      history: { constructed: "fake" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "result" ? { checkpoint: entry.checkpoint, value: "same" } : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-worker-protocol/error-text",
  law: {
    statement:
      "For every error value, errorTag returns the _tag (own or inherited), then the name of a real Error, then Error; errorText returns the deepest non-empty cause message within five nodes; errorMessage returns an Error message, otherwise String(error); tagFields preserves the raw _tag and message of an object and never throws; and isError is true only for a real Error.",
    authority:
      "Decision by Getter Sethya (GitHub GetterSethya), 2026-12-06: error tag and cause text come from Schema decoders, not typeof or Reflect.get.",
    limits:
      "A cross-realm Error and a throwing cause getter are unit limits. The walk reads five nodes (the root plus four cause links); a message on the sixth node is not reported."
  },
  owns: [
    "src/errors/cause.ts#errorTag",
    "src/errors/cause.ts#deepestMessage",
    "src/errors/cause.ts#errorMessage",
    "src/errors/cause.ts#isError",
    "src/errors/cause.ts#tagFields",
    "src/errors/cause.ts#MAX_CAUSE_DEPTH",
    "src/browser/worker-protocol.ts#errorText"
  ],
  histories: {
    arbitrary: errorArb,
    runs: 100,
    fixedSeeds: [20261206],
    states: [
      "tagged",
      "error",
      "string",
      "number",
      "nested",
      "deep",
      "five-nodes",
      "empty-tail",
      "non-string-intermediate",
      "wrong-tag-type",
      "inherited-tag",
      "hostile-to-string"
    ],
    constructed: [
      { name: "tagged", enters: ["tagged"], build: (base: ErrorHistory) => ({ ...base, shape: "tagged", tag: "SqlError" }) },
      { name: "error", enters: ["error"], build: (base: ErrorHistory) => ({ ...base, shape: "error" }) },
      { name: "string", enters: ["string"], build: (base: ErrorHistory) => ({ ...base, shape: "string" }) },
      { name: "number", enters: ["number"], build: (base: ErrorHistory) => ({ ...base, shape: "number" }) },
      {
        name: "nested",
        enters: ["nested"],
        build: (base: ErrorHistory) => ({
          ...base,
          shape: "nested",
          message: "wrapper",
          deepest: "deepest"
        })
      },
      { name: "deep", enters: ["deep"], build: (base: ErrorHistory) => ({ ...base, shape: "deep" }) },
      { name: "five-nodes", enters: ["five-nodes"], build: (base: ErrorHistory) => ({ ...base, shape: "five-nodes" }) },
      { name: "empty-tail", enters: ["empty-tail"], build: (base: ErrorHistory) => ({ ...base, shape: "empty-tail" }) },
      { name: "non-string-intermediate", enters: ["non-string-intermediate"], build: (base: ErrorHistory) => ({ ...base, shape: "non-string-intermediate" }) },
      { name: "wrong-tag-type", enters: ["wrong-tag-type"], build: (base: ErrorHistory) => ({ ...base, shape: "wrong-tag-type" }) },
      { name: "inherited-tag", enters: ["inherited-tag"], build: (base: ErrorHistory) => ({ ...base, shape: "inherited-tag" }) },
      { name: "hostile-to-string", enters: ["hostile-to-string"], build: (base: ErrorHistory) => ({ ...base, shape: "hostile-to-string" }) }
    ]
  },
  model: (history) => ({ tagThrew: false, ...errorModel(history) }),
  driver: (history, observe) => {
    observe("reach", history.shape)
    const value = errorValue(history)
    observe("errorTag", errorTag(value))
    observe("errorText", errorText(value))
    observe("errorMessage", errorMessage(value))
    observe("isError", isError(value))
    const fields = attempt(() => tagFields(value))
    observe("tagThrew", fields.threw)
    const raw = fields.decoded
    observe("tagField", raw !== undefined && Option.isSome(raw) ? raw.value._tag : undefined)
    observe("tagMessage", raw !== undefined && Option.isSome(raw) ? raw.value.message : undefined)
    observe("wrapper", history.message)
  },
  check: (_history, trace, expected) => checkAll("L4", trace, expected),
  calibrations: [
    {
      name: "returns-wrapper",
      law: "L4",
      history: { constructed: "nested" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "errorText"
            ? { checkpoint: entry.checkpoint, value: observedAt(trace, "wrapper") }
            : entry
        )
    },
    {
      name: "keeps-empty-tail",
      law: "L4",
      history: { constructed: "empty-tail" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "errorText"
            ? { checkpoint: entry.checkpoint, value: "" }
            : entry
        )
    },
    {
      name: "tag-fields-throws",
      law: "L4",
      history: { constructed: "tagged" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "tagThrew" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-worker-protocol/outbound-control",
  law: {
    statement:
      "For every outbound control message, the decoder extracts the discriminant and preserves every enrichment field raw, and coerceWorkerEvent returns exactly one of database-kind, invalid-kind, ready, closed, request-error, or boot-error: a numeric ready version becomes undefined, a wrong-typed kind is invalid-kind, a string error keeps its text, a number id stays a request id even when non-finite, a primitive boot message is stringified, and a missing or non-matching type is not-control.",
    authority:
      "Decision by Getter Sethya (GitHub GetterSethya), 2026-12-06: the page must fail a malformed boot fast, not fall into the ready timeout, so the outbound enrichment fields are raw and the page applies the old coercions.",
    limits:
      "The schema constants live in worker-protocol-schemas.ts, outside this oracle's --source; the authored schema mutants and the histories cover their effects. coerceWorkerEvent is driven and observed here, and covered by unit tests (worker-events.test.ts) and the Chrome smoke, but it is not gap-checked: its branch mutants are a written unit limit. The client's invalid-kind to boot-failure branch is a Chrome limit. The transferable port is a Chrome limit."
  },
  owns: [
    "src/browser/worker-protocol.ts#decodeWorkerOutbound",
    "src/browser/worker-protocol.ts#decodeWorkerErrorField",
    "src/browser/worker-protocol.ts#decodeSqliteWorkerInit"
  ],
  histories: {
    arbitrary: outboundArb,
    runs: 50,
    fixedSeeds: [20261206],
    states: [
      "database-kind",
      "database-kind-bad",
      "database-kind-absent",
      "database-kind-bad-files",
      "ready",
      "ready-bad",
      "ready-absent",
      "ready-empty",
      "closed",
      "error-request",
      "error-boot",
      "error-string",
      "error-absent",
      "error-bad-id",
      "error-non-finite-id",
      "error-bad-fields",
      "boot-error-bad-message",
      "missing-type",
      "wrong-type",
      "sqlite-init",
      "sqlite-init-absent",
      "sqlite-init-no-port",
      "sqlite-init-bad"
    ],
    constructed: [
      {
        name: "database-kind",
        enters: ["database-kind"],
        build: (base: OutboundHistory) => ({ ...base, shape: "database-kind", kind: "pg", hasFiles: true })
      },
      {
        name: "database-kind-bad",
        enters: ["database-kind-bad"],
        build: (base: OutboundHistory) => ({ ...base, shape: "database-kind-bad" })
      },
      {
        name: "database-kind-absent",
        enters: ["database-kind-absent"],
        build: (base: OutboundHistory) => ({ ...base, shape: "database-kind-absent" })
      },
      {
        name: "database-kind-bad-files",
        enters: ["database-kind-bad-files"],
        build: (base: OutboundHistory) => ({
          ...base,
          shape: "database-kind-bad-files"
        })
      },
      {
        name: "ready-empty",
        enters: ["ready-empty"],
        build: (base: OutboundHistory) => ({ ...base, shape: "ready-empty" })
      },
      {
        name: "ready",
        enters: ["ready"],
        build: (base: OutboundHistory) => ({ ...base, shape: "ready", version: 18 })
      },
      {
        name: "ready-bad",
        enters: ["ready-bad"],
        build: (base: OutboundHistory) => ({ ...base, shape: "ready-bad" })
      },
      {
        name: "ready-absent",
        enters: ["ready-absent"],
        build: (base: OutboundHistory) => ({ ...base, shape: "ready-absent" })
      },
      {
        name: "closed",
        enters: ["closed"],
        build: (base: OutboundHistory) => ({ ...base, shape: "closed" })
      },
      {
        name: "error-request",
        enters: ["error-request"],
        build: (base: OutboundHistory) => ({ ...base, shape: "error-request" })
      },
      {
        name: "error-boot",
        enters: ["error-boot"],
        build: (base: OutboundHistory) => ({ ...base, shape: "error-boot" })
      },
      {
        name: "error-string",
        enters: ["error-string"],
        build: (base: OutboundHistory) => ({ ...base, shape: "error-string" })
      },
      {
        name: "error-absent",
        enters: ["error-absent"],
        build: (base: OutboundHistory) => ({ ...base, shape: "error-absent" })
      },
      {
        name: "error-bad-id",
        enters: ["error-bad-id"],
        build: (base: OutboundHistory) => ({ ...base, shape: "error-bad-id" })
      },
      {
        name: "error-non-finite-id",
        enters: ["error-non-finite-id"],
        build: (base: OutboundHistory) => ({ ...base, shape: "error-non-finite-id" })
      },
      {
        name: "boot-error-bad-message",
        enters: ["boot-error-bad-message"],
        build: (base: OutboundHistory) => ({ ...base, shape: "boot-error-bad-message" })
      },
      {
        name: "error-bad-fields",
        enters: ["error-bad-fields"],
        build: (base: OutboundHistory) => ({ ...base, shape: "error-bad-fields" })
      },
      {
        name: "missing-type",
        enters: ["missing-type"],
        build: (base: OutboundHistory) => ({ ...base, shape: "missing-type" })
      },
      {
        name: "wrong-type",
        enters: ["wrong-type"],
        build: (base: OutboundHistory) => ({ ...base, shape: "wrong-type" })
      },
      {
        name: "sqlite-init",
        enters: ["sqlite-init"],
        build: (base: OutboundHistory) => ({ ...base, shape: "sqlite-init" })
      },
      {
        name: "sqlite-init-absent",
        enters: ["sqlite-init-absent"],
        build: (base: OutboundHistory) => ({ ...base, shape: "sqlite-init-absent" })
      },
      {
        name: "sqlite-init-no-port",
        enters: ["sqlite-init-no-port"],
        build: (base: OutboundHistory) => ({ ...base, shape: "sqlite-init-no-port" })
      },
      {
        name: "sqlite-init-bad",
        enters: ["sqlite-init-bad"],
        build: (base: OutboundHistory) => ({ ...base, shape: "sqlite-init-bad" })
      }
    ]
  },
  model: (history) => outboundModel(history),
  driver: (history, observe) => {
    observe("reach", history.shape)
    const channel = new MessageChannel()
    const wire = outboundWire(history, channel.port1)
    if (history.shape.startsWith("sqlite-init")) {
      const result = attempt(() => decodeSqliteWorkerInit(wire))
      observe("sqliteThrew", result.threw)
      if (result.threw || result.decoded === undefined || Option.isNone(result.decoded)) {
        observe("sqliteSome", false)
      } else {
        observe("sqliteSome", true)
        observe("databaseName", result.decoded.value.databaseName)
        observe("portSame", result.decoded.value.port === channel.port1)
      }
      channel.port1.close()
      channel.port2.close()
      return
    }
    const result = attempt(() => decodeWorkerOutbound(wire))
    observe("threw", result.threw)
    if (result.threw || result.decoded === undefined) {
      observe("some", false)
    } else if (Option.isSome(result.decoded)) {
      observe("some", true)
      const value = result.decoded.value
      if (value.type === "database-kind") {
        observe("kind", value.kind)
        observe("hasFiles", value.hasFiles)
      } else if (value.type === "ready") {
        observe("databaseVersion", value.databaseVersion)
      } else if (value.type === "error") {
        const field = decodeWorkerErrorField(value.error)
        observe("id", value.id)
        observe("tag", Option.isSome(field) ? field.value.tag : undefined)
        observe("message", Option.isSome(field) ? field.value.message : undefined)
        observe("status", Option.isSome(field) ? field.value.status : undefined)
      }
    } else {
      observe("some", false)
    }
    const event = coerceWorkerEvent(wire)
    observe("eventType", event.type)
    if (event.type === "database-kind") {
      observe("eventKind", event.kind)
      observe("eventHasFiles", event.hasFiles)
    } else if (event.type === "ready") {
      observe("eventVersion", event.databaseVersion)
    } else if (event.type === "request-error") {
      observe("eventId", event.id)
      observe("eventTag", event.tag)
      observe("eventMessage", event.message)
      observe("eventStatus", event.status)
    } else if (event.type === "boot-error") {
      observe("eventTag", event.tag)
      observe("eventMessage", event.message)
    }
    channel.port1.close()
    channel.port2.close()
  },
  check: (_history, trace, expected) => checkAll("L5", trace, expected),
  calibrations: [
    {
      name: "drops-ready-version",
      law: "L5",
      history: { constructed: "ready-bad" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "databaseVersion"
            ? { checkpoint: entry.checkpoint, value: undefined }
            : entry
        )
    },
    {
      name: "rejects-boot-error",
      law: "L5",
      history: { constructed: "error-boot" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "some" ? { checkpoint: entry.checkpoint, value: false } : entry
        )
    }
  ]
})

const outboundWire = (history: OutboundHistory, realPort: MessagePort) => {
  if (history.shape === "database-kind" || history.shape === "database-kind-bad") {
    return {
      type: "database-kind",
      kind: history.shape === "database-kind-bad" ? 123 : history.kind,
      hasFiles: history.shape === "database-kind-bad" ? "yes" : history.hasFiles
    }
  }
  if (history.shape === "database-kind-absent") return { type: "database-kind" }
  if (
    history.shape === "ready" ||
    history.shape === "ready-bad" ||
    history.shape === "ready-absent" ||
    history.shape === "ready-empty"
  ) {
    return {
      type: "ready",
      ...(history.shape === "ready-absent"
        ? {}
        : history.shape === "ready-empty"
          ? { databaseVersion: "" }
          : { databaseVersion: history.shape === "ready-bad" ? history.version : "18.7" })
    }
  }
  if (history.shape === "database-kind-bad-files") {
    return { type: "database-kind", kind: history.kind, hasFiles: "yes" }
  }
  if (history.shape === "closed") return { type: "closed" }
  if (history.shape === "missing-type") return { kind: "pg" }
  if (history.shape === "wrong-type") return { type: "other" }
  if (history.shape === "sqlite-init" || history.shape === "sqlite-init-absent") {
    return {
      ...(history.shape === "sqlite-init" ? { databaseName: history.databaseName } : {}),
      port: realPort
    }
  }
  if (history.shape === "sqlite-init-no-port") return { databaseName: history.databaseName }
  if (history.shape === "sqlite-init-bad") return { databaseName: 123 }
  if (history.shape === "error-string") return { type: "error", id: history.id, error: "boom" }
  if (history.shape === "error-absent") return { type: "error" }
  if (history.shape === "error-bad-id") {
    return {
      type: "error",
      id: "x",
      error: { tag: history.tag, message: history.message, status: history.status }
    }
  }
  if (history.shape === "error-non-finite-id") {
    return {
      type: "error",
      id: Number.POSITIVE_INFINITY,
      error: { tag: history.tag, message: history.message, status: history.status }
    }
  }
  if (history.shape === "boot-error-bad-message") {
    return { type: "error", error: { tag: history.tag, message: 456 } }
  }
  if (history.shape === "error-bad-fields") {
    return {
      type: "error",
      id: history.id,
      error: { tag: 123, message: 456, status: "x" }
    }
  }
  return {
    type: "error",
    ...(history.shape === "error-boot" ? {} : { id: history.id }),
    error: { tag: history.tag, message: history.message, status: history.status }
  }
}

const outboundModel = (history: OutboundHistory) => {
  if (history.shape === "database-kind") {
    return {
      some: true,
      kind: history.kind,
      hasFiles: history.hasFiles,
      eventType: "database-kind",
      eventKind: history.kind,
      eventHasFiles: history.hasFiles
    }
  }
  if (history.shape === "database-kind-bad" || history.shape === "database-kind-absent") {
    return {
      some: true,
      kind: history.shape === "database-kind-bad" ? 123 : undefined,
      hasFiles: history.shape === "database-kind-bad" ? "yes" : undefined,
      eventType: "invalid-kind"
    }
  }
  if (history.shape === "ready") {
    return {
      some: true,
      databaseVersion: "18.7",
      eventType: "ready",
      eventVersion: "18.7"
    }
  }
  if (history.shape === "ready-bad") {
    return {
      some: true,
      databaseVersion: history.version,
      eventType: "ready",
      eventVersion: undefined
    }
  }
  if (history.shape === "ready-absent") {
    return { some: true, databaseVersion: undefined, eventType: "ready", eventVersion: undefined }
  }
  if (history.shape === "ready-empty") {
    return { some: true, databaseVersion: "", eventType: "ready", eventVersion: undefined }
  }
  if (history.shape === "database-kind-bad-files") {
    return {
      some: true,
      kind: history.kind,
      hasFiles: "yes",
      eventType: "database-kind",
      eventKind: history.kind,
      eventHasFiles: false
    }
  }
  if (history.shape === "closed") {
    return { some: true, eventType: "closed" }
  }
  if (history.shape === "missing-type" || history.shape === "wrong-type") {
    return { some: false, eventType: "not-control" }
  }
  if (history.shape === "error-string") {
    return {
      some: true,
      id: history.id,
      tag: undefined,
      message: undefined,
      status: undefined,
      eventType: "request-error",
      eventId: history.id,
      eventTag: undefined,
      eventMessage: "boom",
      eventStatus: undefined
    }
  }
  if (history.shape === "error-absent") {
    return {
      some: true,
      id: undefined,
      tag: undefined,
      message: undefined,
      status: undefined,
      eventType: "boot-error",
      eventTag: undefined,
      eventMessage: "undefined"
    }
  }
  if (history.shape === "error-boot") {
    return {
      some: true,
      id: undefined,
      tag: history.tag,
      message: history.message,
      status: history.status,
      eventType: "boot-error",
      eventTag: history.tag,
      eventMessage: history.message
    }
  }
  if (history.shape === "error-request") {
    return {
      some: true,
      id: history.id,
      tag: history.tag,
      message: history.message,
      status: history.status,
      eventType: "request-error",
      eventId: history.id,
      eventTag: history.tag,
      eventMessage: history.message,
      eventStatus: history.status
    }
  }
  if (history.shape === "error-bad-id") {
    return {
      some: true,
      id: "x",
      tag: history.tag,
      message: history.message,
      status: history.status,
      eventType: "boot-error",
      eventTag: history.tag,
      eventMessage: history.message
    }
  }
  if (history.shape === "error-non-finite-id") {
    return {
      some: true,
      id: Number.POSITIVE_INFINITY,
      tag: history.tag,
      message: history.message,
      status: history.status,
      eventType: "request-error",
      eventId: Number.POSITIVE_INFINITY,
      eventTag: history.tag,
      eventMessage: history.message,
      eventStatus: history.status
    }
  }
  if (history.shape === "boot-error-bad-message") {
    return {
      some: true,
      id: undefined,
      tag: history.tag,
      message: 456,
      status: undefined,
      eventType: "boot-error",
      eventTag: history.tag,
      eventMessage: "456"
    }
  }
  if (history.shape === "error-bad-fields") {
    return {
      some: true,
      id: history.id,
      tag: 123,
      message: 456,
      status: "x",
      eventType: "request-error",
      eventId: history.id,
      eventTag: undefined,
      eventMessage: "[object Object]",
      eventStatus: undefined
    }
  }
  if (history.shape === "sqlite-init") {
    return { sqliteThrew: false, sqliteSome: true, databaseName: history.databaseName, portSame: true }
  }
  if (history.shape === "sqlite-init-absent") {
    return { sqliteThrew: false, sqliteSome: true, databaseName: undefined, portSame: true }
  }
  if (history.shape === "sqlite-init-no-port") {
    return {
      sqliteThrew: false,
      sqliteSome: true,
      databaseName: history.databaseName,
      portSame: false
    }
  }
  return { sqliteThrew: false, sqliteSome: true, databaseName: 123, portSame: false }
}

function errorValue(history: ErrorHistory) {
  if (history.shape === "tagged") {
    return { _tag: history.tag, message: history.message, cause: { message: history.deepest } }
  }
  if (history.shape === "error") {
    const value = new Error(history.message)
    value.name = history.name
    return value
  }
  if (history.shape === "string") return history.message
  if (history.shape === "number") return 42
  if (history.shape === "nested") {
    return { name: history.name, message: history.message, cause: { message: history.deepest } }
  }
  if (history.shape === "deep") {
    return {
      cause: {
        cause: {
          cause: { cause: { cause: { message: history.deepest } } }
        }
      }
    }
  }
  if (history.shape === "five-nodes") {
    return { cause: { cause: { cause: { cause: { message: history.deepest } } } } }
  }
  if (history.shape === "non-string-intermediate") {
    return { message: 42, cause: { message: history.deepest } }
  }
  if (history.shape === "wrong-tag-type") {
    return { _tag: 123, message: history.message }
  }
  if (history.shape === "inherited-tag") {
    return Object.assign(Object.create({ _tag: "SqlError" }), { message: history.message })
  }
  if (history.shape === "hostile-to-string") {
    return Object.create(null)
  }
  return { message: history.message, cause: { message: "" } }
}

function errorModel(history: ErrorHistory) {
  if (history.shape === "tagged") {
    return {
      errorTag: history.tag,
      errorText: history.deepest,
      errorMessage: "[object Object]",
      isError: false,
      tagField: history.tag,
      tagMessage: history.message
    }
  }
  if (history.shape === "error") {
    return {
      errorTag: history.name,
      errorText: history.message,
      errorMessage: history.message,
      isError: true,
      tagField: undefined,
      tagMessage: history.message
    }
  }
  if (history.shape === "string") {
    return {
      errorTag: "Error",
      errorText: history.message,
      errorMessage: history.message,
      isError: false,
      tagField: undefined,
      tagMessage: undefined
    }
  }
  if (history.shape === "number") {
    return {
      errorTag: "Error",
      errorText: "42",
      errorMessage: "42",
      isError: false,
      tagField: undefined,
      tagMessage: undefined
    }
  }
  if (history.shape === "empty-tail") {
    return {
      errorTag: "Error",
      errorText: history.message,
      errorMessage: "[object Object]",
      isError: false,
      tagField: undefined,
      tagMessage: history.message
    }
  }
  if (history.shape === "nested") {
    return {
      errorTag: "Error",
      errorText: history.deepest,
      errorMessage: "[object Object]",
      isError: false,
      tagField: undefined,
      tagMessage: history.message
    }
  }
  if (history.shape === "five-nodes") {
    return {
      errorTag: "Error",
      errorText: history.deepest,
      errorMessage: "[object Object]",
      isError: false,
      tagField: undefined,
      tagMessage: undefined
    }
  }
  // The non-string intermediate is skipped and the walk reaches the next link.
  if (history.shape === "non-string-intermediate") {
    return {
      errorTag: "Error",
      errorText: history.deepest,
      errorMessage: "[object Object]",
      isError: false,
      tagField: undefined,
      tagMessage: 42
    }
  }
  // A wrong-typed _tag is preserved raw, but errorTag only accepts a string.
  // The root `message` is still a string, so errorText returns it.
  if (history.shape === "wrong-tag-type") {
    return {
      errorTag: "Error",
      errorText: history.message,
      errorMessage: "[object Object]",
      isError: false,
      tagField: 123,
      tagMessage: history.message
    }
  }
  // The _tag lives on the prototype; a Struct reads it, a Record would not.
  if (history.shape === "inherited-tag") {
    return {
      errorTag: "SqlError",
      errorText: history.message,
      errorMessage: "[object Object]",
      isError: false,
      tagField: "SqlError",
      tagMessage: history.message
    }
  }
  // A null-prototype object: String() throws, so errorMessage uses its fallback.
  if (history.shape === "hostile-to-string") {
    return {
      errorTag: "Error",
      errorText: "[object Object]",
      errorMessage: "[object Object]",
      isError: false,
      tagField: undefined,
      tagMessage: undefined
    }
  }
  // The sixth node is outside the five-node walk, so the deep history falls
  // back to the error message.
  return {
    errorTag: "Error",
    errorText: "[object Object]",
    errorMessage: "[object Object]",
    isError: false,
    tagField: undefined,
    tagMessage: undefined
  }
}
