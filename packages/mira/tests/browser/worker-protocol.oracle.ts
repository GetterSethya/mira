/**
 * This oracle owns the page-to-worker control protocol: for every control
 * message the worker decodes an `init`, `proceed`, `cancel`, or `drain` value or
 * `None`; for every id-only message it decodes a finite id or `None`; for every
 * port field it keeps only a real `MessagePort`; and for every error value it
 * reports the tagged name and the deepest cause text. It owns
 * `src/browser/worker-protocol.ts` and the error helpers in
 * `src/errors/cause.ts`.
 *
 * ```ts
 * decodeWorkerInit({ type: "init", appId: "a" }) // -> Some: appId a
 * decodeWorkerInit({ appId: "a" }) // -> None: no type
 * readPort(new MessageChannel().port1) // -> the port
 * readPort({ postMessage() {} }) // -> undefined
 * errorText({ _tag: "SqlError", message: "wrap", cause: { message: "deep" } }) // -> "deep"
 * ```
 *
 * The model is an independent table: it reads only the history fields and
 * predicts `Some` or `None`, the copied fields, the port identity, and the
 * error text. The driver calls the real decoders and records what they return.
 * The check compares every checkpoint.
 *
 * Limits: the request worker's `postMessage` driver, cancellation, the
 * transferable port hop, and the telemetry handshake are Chrome e2e and unit
 * limits. The decoders never touch the DOM.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles"
import { Option } from "effect"
import fc from "fast-check"

import {
  decodeWorkerCancel,
  decodeWorkerDrain,
  decodeWorkerId,
  decodeWorkerInit,
  decodeWorkerProceed,
  decodeWorkerType,
  errorTag,
  errorText,
  readPort
} from "@/browser/worker-protocol.js"
import { deepestMessage, errorMessage } from "@/errors/cause.js"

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

interface TotalHistory {
  readonly decoder: Decoder
  readonly value: unknown
}

type ControlKind = "init" | "proceed" | "cancel" | "drain" | "id" | "type"
type Tamper =
  | "none"
  | "drop-type"
  | "wrong-type"
  | "drop-required"
  | "wrong-optional"
  | "port"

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
}

type PortKind = "real" | "fake" | "string" | "null" | "absent"

interface PortHistory {
  readonly kind: PortKind
}

type ErrorShape = "tagged" | "error" | "string" | "nested" | "deep" | "empty-tail"

interface ErrorHistory {
  readonly shape: ErrorShape
  readonly tag: string
  readonly name: string
  readonly message: string
  readonly deepest: string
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
  "errorText"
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

const controlArb: fc.Arbitrary<ControlHistory> = fc.record({
  kind: fc.constantFrom("init", "proceed", "cancel", "drain", "id", "type"),
  appId: stringArb,
  databaseName: fc.option(stringArb, { nil: undefined }),
  databaseKind: fc.option(stringArb, { nil: undefined }),
  locked: fc.option(fc.boolean(), { nil: undefined }),
  maxUploadBytes: fc.option(fc.integer({ min: 0, max: 1000 }), { nil: undefined }),
  maxStoreBytes: fc.option(fc.integer({ min: 0, max: 1000 }), { nil: undefined }),
  port: fc.option(stringArb, { nil: undefined }),
  id: fc.integer({ min: 0, max: 1000 }),
  tamper: fc.constantFrom(
    "none",
    "drop-type",
    "wrong-type",
    "drop-required",
    "wrong-optional",
    "port"
  )
})

const portArb: fc.Arbitrary<PortHistory> = fc.record({
  kind: fc.constantFrom("real", "fake", "string", "null", "absent")
})

const errorArb: fc.Arbitrary<ErrorHistory> = fc.record({
  shape: fc.constantFrom("tagged", "error", "string", "nested", "deep", "empty-tail"),
  tag: stringArb,
  name: stringArb,
  message: stringArb,
  deepest: stringArb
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

const attempt = <A>(decode: () => Option.Option<A>) => {
  try {
    return { threw: false, decoded: decode() }
  } catch {
    return { threw: true, decoded: undefined }
  }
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
  }
}

oracleProperty({
  id: "browser-worker-protocol/total-decode",
  law: {
    statement:
      "For every input value, each worker-protocol decoder returns an Option and never throws, and each error helper returns a value and never throws.",
    authority:
      "Decision by Getter Sethya (GitHub GetterSethya), 2026-12-06: the control protocol decodes with Schema, and a malformed value returns None.",
    limits:
      "The request worker's postMessage driver and the transferable port hop are Chrome e2e limits."
  },
  owns: [
    "src/browser/worker-protocol.ts#decodeWorkerInit",
    "src/browser/worker-protocol.ts#decodeWorkerProceed",
    "src/browser/worker-protocol.ts#decodeWorkerCancel",
    "src/browser/worker-protocol.ts#decodeWorkerDrain",
    "src/browser/worker-protocol.ts#decodeWorkerId",
    "src/browser/worker-protocol.ts#decodeWorkerType",
    "src/browser/worker-protocol.ts#errorText",
    "src/errors/cause.ts#errorTag",
    "src/errors/cause.ts#deepestMessage",
    "src/errors/cause.ts#errorMessage"
  ],
  histories: {
    arbitrary: totalArb,
    runs: 100,
    fixedSeeds: [20261206],
    states: ["hostile"],
    constructed: [
      {
        name: "hostile",
        enters: ["hostile"],
        build: (base: TotalHistory): TotalHistory => ({ ...base, decoder: "init", value: null })
      }
    ]
  },
  model: () => ({
    threw: false
  }),
  driver: (history, observe) => {
    observe("reach", "hostile")
    let threw = false
    try {
      decodeByKind(history)
    } catch {
      threw = true
    }
    observe("threw", threw)
  },
  check: (_history, trace, expected) => checkAll("L1", trace, expected),
  calibrations: [
    {
      name: "decoder-throws",
      law: "L1",
      history: { constructed: "hostile" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "threw" ? { checkpoint: entry.checkpoint, value: true } : entry
        )
    }
  ]
})

oracleProperty({
  id: "browser-worker-protocol/control-round-trip",
  law: {
    statement:
      "For every control history with no tamper, the matching decoder returns Some with the same fields; for every wrong-typed, missing required, or missing type field it returns None.",
    authority:
      "Decision by Getter Sethya (GitHub GetterSethya), 2026-12-06: a wrong-typed control field is rejected instead of silently dropped.",
    limits:
      "The worker's message routing and the boot side effects are unit and Chrome e2e limits."
  },
  owns: [
    "src/browser/worker-protocol.ts#decodeWorkerInit",
    "src/browser/worker-protocol.ts#decodeWorkerCancel",
    "src/browser/worker-protocol.ts#decodeWorkerDrain",
    "src/browser/worker-protocol.ts#decodeWorkerId",
    "src/browser/worker-protocol.ts#decodeWorkerType"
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
      "drop-type-init",
      "drop-type-proceed",
      "drop-type-cancel",
      "drop-type-drain",
      "wrong-type-init",
      "wrong-type-cancel",
      "wrong-type-id",
      "drop-required-init",
      "drop-required-cancel",
      "drop-required-id",
      "wrong-optional-init",
      "port-init",
      "valid-type",
      "drop-required-type",
      "wrong-type-type"
    ],
    constructed: [
      {
        name: "valid-init",
        enters: ["valid-init"],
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
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "proceed",
          tamper: "none"
        })
      },
      {
        name: "valid-cancel",
        enters: ["valid-cancel"],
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
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "drain",
          tamper: "none"
        })
      },
      {
        name: "valid-id",
        enters: ["valid-id"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "id",
          id: 2,
          tamper: "none"
        })
      },
      {
        name: "drop-type-init",
        enters: ["drop-type-init"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "drop-type"
        })
      },
      {
        name: "drop-type-proceed",
        enters: ["drop-type-proceed"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "proceed",
          tamper: "drop-type"
        })
      },
      {
        name: "drop-type-cancel",
        enters: ["drop-type-cancel"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "cancel",
          tamper: "drop-type"
        })
      },
      {
        name: "drop-type-drain",
        enters: ["drop-type-drain"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "drain",
          tamper: "drop-type"
        })
      },
      {
        name: "wrong-type-init",
        enters: ["wrong-type-init"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "wrong-type"
        })
      },
      {
        name: "wrong-type-cancel",
        enters: ["wrong-type-cancel"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "cancel",
          tamper: "wrong-type"
        })
      },
      {
        name: "wrong-type-id",
        enters: ["wrong-type-id"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "id",
          tamper: "wrong-type"
        })
      },
      {
        name: "drop-required-init",
        enters: ["drop-required-init"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "drop-required"
        })
      },
      {
        name: "drop-required-cancel",
        enters: ["drop-required-cancel"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "cancel",
          tamper: "drop-required"
        })
      },
      {
        name: "drop-required-id",
        enters: ["drop-required-id"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "id",
          tamper: "drop-required"
        })
      },
      {
        name: "wrong-optional-init",
        enters: ["wrong-optional-init"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          tamper: "wrong-optional"
        })
      },
      {
        name: "port-init",
        enters: ["port-init"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "init",
          port: "p",
          tamper: "port"
        })
      },
      {
        name: "valid-type",
        enters: ["valid-type"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "type",
          appId: "tele",
          tamper: "none"
        })
      },
      {
        name: "drop-required-type",
        enters: ["drop-required-type"],
        build: (base: ControlHistory): ControlHistory => ({
          ...base,
          kind: "type",
          tamper: "drop-required"
        })
      },
      {
        name: "wrong-type-type",
        enters: ["wrong-type-type"],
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
    const wire = controlWire(history)
    if (history.kind === "init") {
      const result = attempt(() => decodeWorkerInit(wire))
      observe("threw", result.threw)
      if (result.threw || result.decoded === undefined) {
        observe("some", false)
        return
      }
      observe("some", Option.isSome(result.decoded))
      if (Option.isNone(result.decoded)) return
      const value = result.decoded.value
      observe("appId", value.appId)
      observe("databaseName", value.databaseName)
      observe("databaseKind", value.databaseKind)
      observe("locked", value.locked)
      observe("maxUploadBytes", value.maxUploadBytes)
      observe("maxStoreBytes", value.maxStoreBytes)
      observe("port", value.port)
      return
    }
    if (history.kind === "proceed") {
      const result = attempt(() => decodeWorkerProceed(wire))
      observe("threw", result.threw)
      if (result.threw || result.decoded === undefined) {
        observe("some", false)
        return
      }
      observe("some", Option.isSome(result.decoded))
      return
    }
    if (history.kind === "cancel") {
      const result = attempt(() => decodeWorkerCancel(wire))
      observe("threw", result.threw)
      if (result.threw || result.decoded === undefined) {
        observe("some", false)
        return
      }
      observe("some", Option.isSome(result.decoded))
      if (Option.isNone(result.decoded)) return
      observe("id", result.decoded.value.id)
      return
    }
    if (history.kind === "drain") {
      const result = attempt(() => decodeWorkerDrain(wire))
      observe("threw", result.threw)
      if (result.threw || result.decoded === undefined) {
        observe("some", false)
        return
      }
      observe("some", Option.isSome(result.decoded))
      return
    }
    if (history.kind === "type") {
      const result = attempt(() => decodeWorkerType(wire))
      observe("threw", result.threw)
      if (result.threw || result.decoded === undefined) {
        observe("some", false)
        return
      }
      observe("some", Option.isSome(result.decoded))
      if (Option.isNone(result.decoded)) return
      observe("type", result.decoded.value.type)
      return
    }
    const result = attempt(() => decodeWorkerId(wire))
    observe("threw", result.threw)
    if (result.threw || result.decoded === undefined) {
      observe("some", false)
      return
    }
    observe("some", Option.isSome(result.decoded))
    if (Option.isNone(result.decoded)) return
    observe("id", result.decoded.value.id)
  },
  check: (_history, trace, expected) => checkAll("L2", trace, expected),
  calibrations: [
    {
      name: "coerces-wrong-type",
      law: "L2",
      history: { constructed: "wrong-type-init" },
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
    }
  ]
})

oracleProperty({
  id: "browser-worker-protocol/port-brand",
  law: {
    statement:
      "For every port field, readPort returns the value only for a real MessagePort; a shape-alike, string, null, or absent field returns undefined.",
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
      {
        name: "real",
        enters: ["real"],
        build: (base: PortHistory): PortHistory => ({ ...base, kind: "real" })
      },
      {
        name: "fake",
        enters: ["fake"],
        build: (base: PortHistory): PortHistory => ({ ...base, kind: "fake" })
      },
      {
        name: "string",
        enters: ["string"],
        build: (base: PortHistory): PortHistory => ({ ...base, kind: "string" })
      },
      {
        name: "null",
        enters: ["null"],
        build: (base: PortHistory): PortHistory => ({ ...base, kind: "null" })
      },
      {
        name: "absent",
        enters: ["absent"],
        build: (base: PortHistory): PortHistory => ({ ...base, kind: "absent" })
      }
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
      "For every error value, errorTag returns the _tag, then the Error name, then Error, and errorText returns the deepest non-empty cause message.",
    authority:
      "Decision by Getter Sethya (GitHub GetterSethya), 2026-12-06: error tag and cause text come from Schema decoders, not typeof or Reflect.get.",
    limits: "A cross-realm Error and a throwing cause getter are unit limits."
  },
  owns: [
    "src/errors/cause.ts#errorTag",
    "src/errors/cause.ts#deepestMessage",
    "src/errors/cause.ts#errorMessage",
    "src/browser/worker-protocol.ts#errorText"
  ],
  histories: {
    arbitrary: errorArb,
    runs: 100,
    fixedSeeds: [20261206],
    states: ["tagged", "error", "string", "nested", "deep", "empty-tail"],
    constructed: [
      {
        name: "tagged",
        enters: ["tagged"],
        build: (base: ErrorHistory): ErrorHistory => ({ ...base, shape: "tagged" })
      },
      {
        name: "error",
        enters: ["error"],
        build: (base: ErrorHistory): ErrorHistory => ({ ...base, shape: "error" })
      },
      {
        name: "string",
        enters: ["string"],
        build: (base: ErrorHistory): ErrorHistory => ({ ...base, shape: "string" })
      },
      {
        name: "nested",
        enters: ["nested"],
        build: (base: ErrorHistory): ErrorHistory => ({ ...base, shape: "nested" })
      },
      {
        name: "deep",
        enters: ["deep"],
        build: (base: ErrorHistory): ErrorHistory => ({ ...base, shape: "deep" })
      },
      {
        name: "empty-tail",
        enters: ["empty-tail"],
        build: (base: ErrorHistory): ErrorHistory => ({ ...base, shape: "empty-tail" })
      }
    ]
  },
  model: (history) => errorModel(history),
  driver: (history, observe) => {
    observe("reach", history.shape)
    const value = errorValue(history)
    observe("tag", errorTag(value))
    observe("text", errorText(value))
    observe("message", errorMessage(value))
  },
  check: (_history, trace, expected) => checkAll("L4", trace, expected),
  calibrations: [
    {
      name: "returns-wrapper",
      law: "L4",
      history: { constructed: "nested" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "text" ? { checkpoint: entry.checkpoint, value: "" } : entry
        )
    },
    {
      name: "keeps-empty-tail",
      law: "L4",
      history: { constructed: "empty-tail" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "text" ? { checkpoint: entry.checkpoint, value: "" } : entry
        )
    }
  ]
})

function applicableTamper(history: ControlHistory): Tamper {
  if (history.tamper === "none") return "none"
  if (history.kind === "type") {
    if (history.tamper === "wrong-type") return "wrong-type"
    if (history.tamper === "drop-required") return "drop-required"
    return "none"
  }
  if (history.tamper === "drop-type") return history.kind === "id" ? "none" : "drop-type"
  if (history.tamper === "port") return history.kind === "init" ? "port" : "none"
  if (history.tamper === "wrong-optional") return history.kind === "init" ? "wrong-optional" : "none"
  if (history.tamper === "wrong-type") {
    return history.kind === "init" || history.kind === "cancel" || history.kind === "id"
      ? "wrong-type"
      : "none"
  }
  return history.kind === "init" || history.kind === "cancel" || history.kind === "id"
    ? "drop-required"
    : "none"
}

function controlReach(history: ControlHistory) {
  const tamper = applicableTamper(history)
  if (history.kind === "type") {
    if (tamper === "wrong-type") return "wrong-type-type"
    if (tamper === "drop-required") return "drop-required-type"
    return "valid-type"
  }
  if (tamper === "drop-type") return `drop-type-${history.kind}`
  if (tamper === "wrong-type") return `wrong-type-${history.kind}`
  if (tamper === "drop-required") return `drop-required-${history.kind}`
  if (tamper === "wrong-optional") return "wrong-optional-init"
  if (tamper === "port") return "port-init"
  return `valid-${history.kind}`
}

function controlWire(history: ControlHistory): unknown {
  const tamper = applicableTamper(history)
  if (history.kind === "type") {
    if (tamper === "wrong-type") return { type: 123 }
    if (tamper === "drop-required") return {}
    return { type: history.appId }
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
      ...(tamper === "port" ? { port: "sentinel" } : history.port === undefined ? {} : { port: history.port })
    }
    if (tamper === "drop-type") {
      const rest = { ...base }
      delete rest.type
      return rest
    }
    if (tamper === "wrong-type") return { ...base, locked: "yes" }
    if (tamper === "wrong-optional") return { ...base, databaseName: 123 }
    if (tamper === "drop-required") {
      const rest = { ...base }
      delete rest.appId
      return rest
    }
    return base
  }
  if (history.kind === "proceed") {
    return tamper === "drop-type" ? {} : { type: "proceed" }
  }
  if (history.kind === "cancel") {
    if (tamper === "drop-type") return { id: history.id }
    if (tamper === "wrong-type") return { type: "cancel", id: "x" }
    if (tamper === "drop-required") return { type: "cancel" }
    return { type: "cancel", id: history.id }
  }
  if (history.kind === "drain") {
    return tamper === "drop-type" ? {} : { type: "drain" }
  }
  if (tamper === "wrong-type") return { id: "x" }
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
  id: undefined
}

function controlModel(history: ControlHistory) {
  const tamper = applicableTamper(history)
  if (history.kind === "type") {
    if (tamper === "wrong-type") return { some: false, ...emptyControl, type: undefined }
    return {
      some: true,
      ...emptyControl,
      type: tamper === "drop-required" ? undefined : history.appId
    }
  }
  if (tamper !== "none" && tamper !== "port") {
    return { some: false, ...emptyControl }
  }
  if (history.kind === "init") {
    return {
      threw: false,
      some: true,
      appId: history.appId,
      databaseName: history.databaseName,
      databaseKind: history.databaseKind,
      locked: history.locked,
      maxUploadBytes: history.maxUploadBytes,
      maxStoreBytes: history.maxStoreBytes,
      port: tamper === "port" ? "sentinel" : history.port,
      id: undefined
    }
  }
  if (history.kind === "proceed" || history.kind === "drain") {
    return { some: true, ...emptyControl }
  }
  return { some: true, ...emptyControl, id: history.id }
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
  return { message: history.message, cause: { message: "" } }
}

function errorModel(history: ErrorHistory) {
  if (history.shape === "tagged") {
    return { tag: history.tag, text: history.deepest, message: "[object Object]" }
  }
  if (history.shape === "error") {
    return { tag: history.name, text: history.message, message: history.message }
  }
  if (history.shape === "string") {
    return { tag: "Error", text: history.message, message: history.message }
  }
  if (history.shape === "empty-tail") {
    return { tag: "Error", text: history.message, message: "[object Object]" }
  }
  if (history.shape === "nested") {
    return { tag: "Error", text: history.deepest, message: "[object Object]" }
  }
  // The sixth link is outside the five-level walk, so the deep history falls
  // back to the error message.
  return { tag: "Error", text: "[object Object]", message: "[object Object]" }
}
