import { describe, it } from "@effect/vitest"
import { AuthCollection, BaseCollection, Field } from "@gettersethya/mira-client"
import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { Effect, Layer, Schema } from "effect"
import { expect, vi } from "vitest"

import { defineRule, applyRulesToCollections, Mira, MiraPlugin } from "@/app/index.js"
import { adminCollectionCreateWarnings } from "@/app/startup.js"
import { SqliteDatabase } from "@/databases/sqlite.js"
import { makeRuleSummary } from "@/http/rule-summary.js"
import { NodePlatform } from "@/platforms/node.js"
import { LocalFileStorage } from "@/storage/index.js"

const authDef = AuthCollection.define("_warning_admin", {})
const safeRules = defineRule(authDef, (R) => ({
  list: R.authCollection().eq(R.literal("_warning_admin")),
  view: R.authCollection().eq(R.literal("_warning_admin")),
  update: R.authCollection().eq(R.literal("_warning_admin")),
  delete: R.authCollection().eq(R.literal("_warning_admin"))
}))
const safeAdmin = applyRulesToCollections([authDef], [safeRules])[0]
if (safeAdmin === undefined) throw new Error("expected safe admin collection")

const publicRules = defineRule(authDef, (R) => ({
  list: R.authCollection().eq(R.literal("_warning_admin")),
  view: R.authCollection().eq(R.literal("_warning_admin")),
  create: R.public(),
  update: R.authCollection().eq(R.literal("_warning_admin")),
  delete: R.authCollection().eq(R.literal("_warning_admin"))
}))
const publicAdmin = applyRulesToCollections([authDef], [publicRules])[0]
if (publicAdmin === undefined) throw new Error("expected public admin collection")

const restrictedRules = defineRule(authDef, (R) => ({
  list: R.authCollection().eq(R.literal("_warning_admin")),
  view: R.authCollection().eq(R.literal("_warning_admin")),
  create: R.authCollection().eq(R.literal("_warning_admin")),
  update: R.authCollection().eq(R.literal("_warning_admin")),
  delete: R.authCollection().eq(R.literal("_warning_admin"))
}))
const restrictedAdmin = applyRulesToCollections([authDef], [restrictedRules])[0]
if (restrictedAdmin === undefined) throw new Error("expected restricted admin collection")

const emptyAndRules = defineRule(authDef, (R) => ({
  list: R.authCollection().eq(R.literal("_warning_admin")),
  view: R.authCollection().eq(R.literal("_warning_admin")),
  create: R.and(),
  update: R.authCollection().eq(R.literal("_warning_admin")),
  delete: R.authCollection().eq(R.literal("_warning_admin"))
}))
const emptyAndAdmin = applyRulesToCollections([authDef], [emptyAndRules])[0]
if (emptyAndAdmin === undefined) throw new Error("expected empty-and admin collection")

const emptyOrRules = defineRule(authDef, (R) => ({
  list: R.authCollection().eq(R.literal("_warning_admin")),
  view: R.authCollection().eq(R.literal("_warning_admin")),
  create: R.or(),
  update: R.authCollection().eq(R.literal("_warning_admin")),
  delete: R.authCollection().eq(R.literal("_warning_admin"))
}))
const emptyOrAdmin = applyRulesToCollections([authDef], [emptyOrRules])[0]
if (emptyOrAdmin === undefined) throw new Error("expected empty-or admin collection")

const publicBaseDef = BaseCollection.define("_public_base", { title: Field.text() })
const publicBaseRules = defineRule(publicBaseDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public()
}))
const publicBase = applyRulesToCollections([publicBaseDef], [publicBaseRules])[0]
if (publicBase === undefined) throw new Error("expected public base collection")

const makeApp = (
  pluginAdmin: AnyCollectionDef,
  collections: ReadonlyArray<AnyCollectionDef>
) =>
  Mira.builder()
    .platform(NodePlatform)
    .database(SqliteDatabase({ filename: ":memory:" }))
    .storage(LocalFileStorage({ directory: "./tmp/test-admin-collection-warning" }))
    .collections(collections)
    .build()
    .extend(MiraPlugin.define({ adminCollections: [pluginAdmin] }))

type LogSpy = {
  readonly mock: {
    readonly calls: ReadonlyArray<ReadonlyArray<unknown>>
  }
}

const warningMessages = (spy: LogSpy) =>
  spy.mock.calls.flatMap((call) => call.filter((arg): arg is string => typeof arg === "string"))

const countWarning = (messages: ReadonlyArray<string>, name: string) =>
  messages.filter((message) => message.includes(`Admin collection "${name}"`)).length

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

const postCreate = (handler: (request: Request) => Promise<Response>, name: string) =>
  Effect.promise(() =>
    handler(
      new Request(`https://app.local/api/collections/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: encodeJson({
          email: "user@example.com",
          password: "user-password",
          passwordConfirm: "user-password"
        })
      })
    )
  )

describe("adminCollectionCreateWarnings", () => {
  it("reports the effective auth admin collection with routes, consequence, and both remediations", () => {
    const warnings = adminCollectionCreateWarnings([publicAdmin, publicBase], ["_warning_admin"])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.collection).toBe("_warning_admin")
    const message = warnings[0]?.message ?? ""
    expect(message).toContain('Admin collection "_warning_admin"')
    expect(message).toContain("POST /api/collections/_warning_admin")
    expect(message).toContain("POST /api/collections/_warning_admin/bulk")
    expect(message).toContain("allow unauthenticated account creation")
    expect(message).toContain("tokens from this collection bypass all collection rules")
    expect(message).toContain(
      "Plugin authors should remove the public create rule (for example create: R.public()) from its rules"
    )
    expect(message).toContain(
      "create records through a plugin route that calls CollectionService with an admin context"
    )
    expect(message).toContain(
      "Operators should shadow the collection through app config collections with a safe definition or disable the plugin"
    )
  })

  it("deduplicates admin names, skips missing and non-auth collections, and ignores safe rules", () => {
    expect(adminCollectionCreateWarnings([safeAdmin], ["_warning_admin"])).toEqual([])
    expect(adminCollectionCreateWarnings([restrictedAdmin], ["_warning_admin"])).toEqual([])
    expect(adminCollectionCreateWarnings([publicAdmin], ["missing"])).toEqual([])
    expect(adminCollectionCreateWarnings([publicBase], [])).toEqual([])
    expect(adminCollectionCreateWarnings([publicBase], ["_public_base"])).toEqual([])
    expect(adminCollectionCreateWarnings([publicAdmin], ["_warning_admin", "_warning_admin"])).toHaveLength(1)
  })

  it("checks the effective served collection definition", () => {
    expect(adminCollectionCreateWarnings([safeAdmin], ["_warning_admin"])).toEqual([])
    expect(adminCollectionCreateWarnings([publicAdmin], ["_warning_admin"])).toHaveLength(1)
    expect(adminCollectionCreateWarnings([safeAdmin, publicAdmin], ["_warning_admin"])).toEqual([])
    expect(adminCollectionCreateWarnings([publicAdmin, safeAdmin], ["_warning_admin"])).toHaveLength(1)
  })

  it("detects zero-argument R.and() and R.or() public create nodes", () => {
    expect(emptyAndAdmin.schema["x-rules"]?.create).toEqual({ op: "public" })
    expect(emptyOrAdmin.schema["x-rules"]?.create).toEqual({ op: "public" })
    expect(adminCollectionCreateWarnings([emptyAndAdmin], ["_warning_admin"])).toHaveLength(1)
    expect(adminCollectionCreateWarnings([emptyOrAdmin], ["_warning_admin"])).toHaveLength(1)
  })

  it("aligns public create classification with makeRuleSummary", () => {
    const publicSummary = makeRuleSummary("auth", publicAdmin.schema["x-rules"]).find(
      (entry) => entry.action === "create"
    )
    expect(publicSummary?.kind).toBe("public")
    expect(adminCollectionCreateWarnings([publicAdmin], ["_warning_admin"])).toHaveLength(1)

    const safeSummary = makeRuleSummary("auth", safeAdmin.schema["x-rules"]).find(
      (entry) => entry.action === "create"
    )
    expect(safeSummary?.kind).toBe("deny")
    expect(adminCollectionCreateWarnings([safeAdmin], ["_warning_admin"])).toEqual([])

    const restrictedSummary = makeRuleSummary("auth", restrictedAdmin.schema["x-rules"]).find(
      (entry) => entry.action === "create"
    )
    expect(restrictedSummary?.kind).toBe("expr")
    expect(adminCollectionCreateWarnings([restrictedAdmin], ["_warning_admin"])).toEqual([])
  })
})

describe("MiraApp admin collection warning", () => {
  it.live("logs one warning per offending effective collection during service-layer startup", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {})
    const layer = makeApp(publicAdmin, []).buildServiceLayer()

    return Effect.scoped(Layer.build(layer)).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          expect(countWarning(warningMessages(spy), "_warning_admin")).toBe(1)
          spy.mockRestore()
        })
      )
    )
  })

  it.live("logs one warning per handler and not per request", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {})
    const { handler, dispose } = makeApp(publicAdmin, []).buildWebHandler()

    return Effect.gen(function* () {
      const first = yield* Effect.promise(() =>
        handler(new Request("https://app.local/__mira/ready"))
      )
      expect(first.status).toBe(200)
      const second = yield* Effect.promise(() =>
        handler(new Request("https://app.local/__mira/ready"))
      )
      expect(second.status).toBe(200)
      expect(countWarning(warningMessages(spy), "_warning_admin")).toBe(1)
    }).pipe(
      Effect.ensuring(
        Effect.promise(() => dispose()).pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())))
      )
    )
  })

  it.live("suppresses the warning for a safe app-config shadow and closes anonymous create", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {})
    const app = makeApp(publicAdmin, [safeAdmin])
    const { handler, dispose } = app.buildWebHandler()

    return Effect.gen(function* () {
      const response = yield* postCreate(handler, "_warning_admin")
      expect(response.status).toBe(403)
      expect(yield* Effect.promise(() => response.text())).toBe('{"error":"forbidden"}')
      expect(countWarning(warningMessages(spy), "_warning_admin")).toBe(0)
    }).pipe(
      Effect.ensuring(
        Effect.promise(() => dispose()).pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())))
      )
    )
  })

  it.live("keeps a third-party public-create auth admin bootable, warned, and anonymously creatable", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {})
    const { handler, dispose } = makeApp(publicAdmin, []).buildWebHandler()

    return Effect.gen(function* () {
      const response = yield* postCreate(handler, "_warning_admin")
      expect(response.status).toBe(201)
      expect(countWarning(warningMessages(spy), "_warning_admin")).toBe(1)
    }).pipe(
      Effect.ensuring(
        Effect.promise(() => dispose()).pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())))
      )
    )
  })

  it.live("warns when app config shadows a safe declaration with a public definition", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {})
    const layer = makeApp(safeAdmin, [publicAdmin]).buildServiceLayer()

    return Effect.scoped(Layer.build(layer)).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          expect(countWarning(warningMessages(spy), "_warning_admin")).toBe(1)
          spy.mockRestore()
        })
      )
    )
  })
})
