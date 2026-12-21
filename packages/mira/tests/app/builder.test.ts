import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { AuthCollection, BaseCollection, Field } from "@gettersethya/mira-client"
import { Effect, Layer } from "effect"
import { describe, expect,it } from "vitest"

import { MiraApp } from "@/app/app.js"
import { assertValidEmailTemplateCollections } from "@/app/app.js"
import { MiraBuilder } from "@/app/builder.js"
import { defineRule } from "@/app/index.js"
import { MiraPlugin } from "@/app/plugin.js"
import { AppConfig } from "@/config/index.js"
import { SqliteDatabase } from "@/databases/sqlite.js"
import { BuilderOrderError, IncompleteBuilderError } from "@/errors/startup.js"
import { defaultCorsConfig } from "@/http/cors.js"
import { NodePlatform } from "@/platforms/node.js"
import { LocalFileStorage } from "@/storage/index.js"
import { ConsoleTelemetryLayer } from "@/telemetry/index.js"

// Use real presets as stubs — builder stores them without invoking them in unit tests
const stubPlatform = NodePlatform
const stubDatabase = SqliteDatabase({ filename: ":memory:" })
const stubStorage = LocalFileStorage({ directory: "./tmp/test" })
const stubCollections: ReadonlyArray<AnyCollectionDef> = []

const fullBuilder = () =>
  new MiraBuilder()
    .platform(stubPlatform)
    .database(stubDatabase)
    .storage(stubStorage)
    .collections(stubCollections)

describe("MiraBuilder", () => {
  it("stores platform on builder", () => {
    const b = new MiraBuilder().platform(stubPlatform)
    expect(b._getPartialConfig().platform).toBe(stubPlatform)
  })

  it("stores database on builder", () => {
    const b = new MiraBuilder().database(stubDatabase)
    expect(b._getPartialConfig().database).toBe(stubDatabase)
  })

  it("stores storage on builder", () => {
    const b = new MiraBuilder().storage(stubStorage)
    expect(b._getPartialConfig().storage).toBe(stubStorage)
  })

  it("stores collections on builder", () => {
    const b = new MiraBuilder().collections(stubCollections)
    expect(b._getPartialConfig().collections).toBe(stubCollections)
  })

  it("rejects .platform() after .storage() with BuilderOrderError", () => {
    expect(() =>
      new MiraBuilder()
        .storage(stubStorage)
        .platform(stubPlatform)
    ).toThrow(BuilderOrderError)
    const error = (() => {
      try {
        new MiraBuilder().storage(stubStorage).platform(stubPlatform)
        return undefined
      } catch (caught) {
        return caught
      }
    })()
    expect(error).toBeInstanceOf(BuilderOrderError)
    if (error instanceof BuilderOrderError) {
      expect(error._tag).toBe("BuilderOrderError")
      expect(error.method).toBe("platform")
      expect(error.blockedBy).toBe("storage")
      expect(error.message).toBe("Call .platform() before .storage().")
    }
  })

  it("rejects build() on an incomplete builder with IncompleteBuilderError", () => {
    const incomplete = new MiraBuilder().platform(stubPlatform)
    const error = (() => {
      try {
        incomplete.build()
        return undefined
      } catch (caught) {
        return caught
      }
    })()
    expect(error).toBeInstanceOf(IncompleteBuilderError)
    if (error instanceof IncompleteBuilderError) {
      expect(error._tag).toBe("IncompleteBuilderError")
      expect(error.message).toBe("build() called on incomplete builder")
      expect(error.missing).toEqual(["database", "storage", "collections"])
    }
  })

  it("build() returns MiraApp when all required steps are satisfied", () => {
    const app = fullBuilder().build()
    expect(app).toBeInstanceOf(MiraApp)
  })

  it("defaults telemetry to ConsoleTelemetryLayer when .telemetry() not called", () => {
    const app = fullBuilder().build()
    expect(app._getConfig().telemetry).toBe(ConsoleTelemetryLayer)
  })

  it("uses provided telemetry when .telemetry() is called", () => {
    const customTelemetry = Layer.empty
    const app = fullBuilder().telemetry(customTelemetry).build()
    expect(app._getConfig().telemetry).toBe(customTelemetry)
  })

  it("each builder step returns a new builder (immutable)", () => {
    const b0 = new MiraBuilder()
    const b1 = b0.platform(stubPlatform)
    expect(b0).not.toBe(b1)
  })

  it("defaults batchMutation to an empty config when .batchMutation() is not called", () => {
    const app = fullBuilder().build()
    expect(app._getConfig().batchMutation).toEqual({})
  })

  it("threads .batchMutation() through build()'s config literal", () => {
    const batchMutation = { windowMs: 5, create: { maxBatchSize: 25 } }
    const app = fullBuilder().batchMutation(batchMutation).build()
    expect(app._getConfig().batchMutation).toEqual(batchMutation)
  })

  it("accepts an empty create object as enabled", () => {
    const app = fullBuilder().batchMutation({ create: {} }).build()
    expect(app._getConfig().batchMutation).toEqual({ create: {} })
  })
})

describe("MiraBuilder.schemaCompiler()", () => {
  it("defaults to off through build()", () => {
    const app = fullBuilder().build()
    expect(app._getConfig().schemaCompiler).toEqual({ mode: "off" })
  })

  it("stores an explicit jit mode on the builder", () => {
    const b = fullBuilder().schemaCompiler({ mode: "jit" })
    expect(b._getPartialConfig().schemaCompiler).toEqual({ mode: "jit" })
  })
})

describe("MiraApp.extend()", () => {
  it("returns this (chainable)", () => {
    const app = fullBuilder().build()
    const result = app.extend(MiraPlugin.fromLayer(Layer.empty))
    expect(result).toBe(app)
  })

  it("accumulates extras in order", () => {
    const pluginA = MiraPlugin.fromLayer(Layer.empty)
    const pluginB = MiraPlugin.fromLayer(Layer.empty)
    const app = fullBuilder().build()
    app.extend(pluginA).extend(pluginB)
    expect(app._getExtras()).toEqual([pluginA, pluginB])
  })

  it("accepts wrapped and defined plugin layers requiring app services", () => {
    const layer = Layer.effectDiscard(
      Effect.gen(function* () {
        yield* AppConfig
        yield* Effect.void
      })
    )
    const wrapped = MiraPlugin.fromLayer(layer)
    const defined = MiraPlugin.define({ layer })
    const app = fullBuilder().build().extend(wrapped).extend(defined)
    expect(app._getExtras()).toEqual([wrapped, defined])
  })
})

describe("MiraBuilder.rules()", () => {
  const postsDef = BaseCollection.define("posts", { title: Field.text() })

  it("stores rules on builder config", () => {
    const rb = defineRule(postsDef, (R) => ({ list: R.public() }))
    const b = fullBuilder().rules([rb])
    expect(b._getPartialConfig().rules).toEqual([rb])
  })

  it("throws on duplicate collection names", () => {
    const rb1 = defineRule(postsDef, (R) => ({ list: R.public() }))
    const rb2 = defineRule(postsDef, (R) => ({ view: R.public() }))
    expect(() => fullBuilder().rules([rb1, rb2])).toThrow(
      'Duplicate rule binding for collection "posts"'
    )
  })

  it("rules survive through build", () => {
    const rb = defineRule(postsDef, (R) => ({ list: R.public() }))
    const app = fullBuilder().rules([rb]).build()
    expect(app._getConfig().rules).toEqual([rb])
  })
})

describe("MiraBuilder.emailTemplates()", () => {
  const postsDef = BaseCollection.define("posts", { title: Field.text() })
  const usersDef = AuthCollection.define("users", {})

  it("stores config on the builder and defaults it to {}", () => {
    const config = { defaults: { loginOtp: () => ({ subject: "s", text: "t" }) } }
    const b = fullBuilder().emailTemplates(config)
    expect(b._getPartialConfig().emailTemplates).toEqual(config)
    expect(fullBuilder().build()._getConfig().emailTemplates).toEqual({})
  })

  it("accepts registered auth collections", () => {
    expect(() =>
      assertValidEmailTemplateCollections([postsDef, usersDef], {
        collections: { users: {} }
      })
    ).not.toThrow()
  })

  it("rejects an unknown collection key", () => {
    expect(() =>
      assertValidEmailTemplateCollections([postsDef, usersDef], {
        collections: { missing: {} }
      })
    ).toThrow('emailTemplates.collections references unknown collection "missing"')
  })

  it("rejects a non-auth collection key", () => {
    expect(() =>
      assertValidEmailTemplateCollections([postsDef, usersDef], {
        collections: { posts: {} }
      })
    ).toThrow('"posts" is not an auth collection')
  })
})

describe("MiraBuilder.cors()", () => {
  it("stores cors on builder config", () => {
    const cors = { allowedOrigins: ["http://localhost:3000"] }
    const b = fullBuilder().cors(cors)
    expect(b._getPartialConfig().cors).toEqual(cors)
  })

  it("defaults cors to defaultCorsConfig when .cors() not called", () => {
    const app = fullBuilder().build()
    expect(app._getConfig().cors).toBe(defaultCorsConfig)
  })

  it("custom cors survives through build", () => {
    const cors = { allowedOrigins: ["http://localhost:3000"], credentials: true }
    const app = fullBuilder().cors(cors).build()
    expect(app._getConfig().cors).toEqual(cors)
  })

  it("throws on wildcard origin with credentials", () => {
    expect(() => fullBuilder().cors({ allowedOrigins: ["*"], credentials: true })).toThrow(
      "credentials: true requires explicit allowedOrigins"
    )
  })

  it("throws on omitted origins with credentials", () => {
    expect(() => fullBuilder().cors({ credentials: true })).toThrow(
      "credentials: true requires explicit allowedOrigins"
    )
  })

  it("allows explicit origin with credentials", () => {
    const b = fullBuilder().cors({ allowedOrigins: ["http://localhost:3000"], credentials: true })
    expect(b._getPartialConfig().cors).toBeDefined()
  })
})

describe("MiraBuilder.migrations()", () => {
  it("stores migrations on builder config", () => {
    const b = fullBuilder().migrations({ allowDestructive: true })
    expect(b._getPartialConfig().migrations).toEqual({ allowDestructive: true })
  })

  it("defaults migrations to {} when .migrations() not called", () => {
    const app = fullBuilder().build()
    expect(app._getConfig().migrations).toEqual({})
  })

  it("custom migrations survive through build", () => {
    const app = fullBuilder().migrations({ allowDestructive: true, logLevel: 2 }).build()
    expect(app._getConfig().migrations).toEqual({ allowDestructive: true, logLevel: 2 })
  })

  it("returns a new builder (immutable)", () => {
    const b0 = fullBuilder()
    const b1 = b0.migrations({ allowDestructive: true })
    expect(b0).not.toBe(b1)
    expect(b0._getPartialConfig().migrations).toBeUndefined()
  })
})

describe("MiraBuilder.cache()", () => {
  it("stores cache config on builder config", () => {
    const b = fullBuilder().cache({ enabled: false })
    expect(b._getPartialConfig().cache).toEqual({ enabled: false })
  })

  it("defaults to the cache enabled when .cache() is not called", () => {
    const app = fullBuilder().build()
    expect(app._getConfig().cache).toEqual({ enabled: true })
  })

  it("enabled: false is preserved through build", () => {
    const app = fullBuilder().cache({ enabled: false }).build()
    expect(app._getConfig().cache?.enabled).toBe(false)
  })

  it("tuning values are preserved through build", () => {
    const app = fullBuilder()
      .cache({ recordTtlMs: 1_000, listTtlMs: 500, maxRecords: 10, maxLists: 5 })
      .build()
    expect(app._getConfig().cache).toEqual({
      recordTtlMs: 1_000,
      listTtlMs: 500,
      maxRecords: 10,
      maxLists: 5
    })
  })

  it("returns a new builder (immutable)", () => {
    const b0 = fullBuilder()
    const b1 = b0.cache({ enabled: false })
    expect(b0).not.toBe(b1)
    expect(b0._getPartialConfig().cache).toBeUndefined()
  })
})

describe("MiraApp.collections", () => {
  const notesDef = BaseCollection.define("app_notes", { title: Field.text() })
  const widgetsDef = BaseCollection.define("plugin_widgets", { title: Field.text() })
  const sessionsDef = AuthCollection.define("_admin_sessions", {})

  it("includes app, plugin, and admin collections with app rules applied", () => {
    const app = fullBuilder()
      .collections([notesDef])
      .rules([defineRule(notesDef, (R) => ({ list: R.public() }))])
      .build()
      .extend(
        MiraPlugin.define({
          collections: [widgetsDef],
          adminCollections: [sessionsDef]
        })
      )

    expect(app.collections.map((collection) => collection.name)).toEqual([
      "app_notes",
      "plugin_widgets",
      "_admin_sessions"
    ])
    expect(
      app.collections.find((collection) => collection.name === "app_notes")?.schema[
        "x-rules"
      ]
    ).toBeDefined()
  })
})

describe("MiraPlugin.adminCollections", () => {
  const adminDef = AuthCollection.define("_admin", {})

  it("auto-adds plugin admin collections to the app collection set", () => {
    const plugin = MiraPlugin.define({ adminCollections: [adminDef] })
    const app = fullBuilder().build().extend(plugin)
    expect(app._resolveAdminCollections()).toEqual([adminDef])
  })

  it("merges admin collections from multiple plugins", () => {
    const otherDef = AuthCollection.define("_otheradmin", {})
    const app = fullBuilder()
      .build()
      .extend(MiraPlugin.define({ adminCollections: [adminDef] }))
      .extend(MiraPlugin.define({ adminCollections: [otherDef] }))
    expect(app._resolveAdminCollections()).toEqual([adminDef, otherDef])
  })

  it("there is no admin bypass when no plugin declares one", () => {
    const app = fullBuilder().build()
    expect(app._resolveAdminCollections()).toEqual([])
  })
})
