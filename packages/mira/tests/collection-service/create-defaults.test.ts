import { SqliteClient } from "@effect/sql-sqlite-node"
import { describe, it } from "@effect/vitest"
import { AuthCollection, BaseCollection, Field } from "@gettersethya/mira-client"
import type { CollectionSchema } from "@gettersethya/mira-client"
import { Effect, Layer, Result } from "effect"
import { SqlClient } from "effect/sql"
import { expect } from "vitest"

import { applyRulesToCollections, defineRule } from "@/app/index.js"
import {
  CollectionService,
  makeCollectionServiceLayer
} from "@/collection-service/collection-service.js"
import {
  applyCreateDefaults,
  collectCreateDefaults
} from "@/collection-service/create-defaults.js"
import type { RequestCtx } from "@/collection-service/context.js"
import { NodeCryptoLayer } from "@/crypto/node.js"
import { Dialect } from "@/dialect/dialect.js"
import { sqliteDialect } from "@/dialect/dialect-sqlite.js"
import { NodeAuthServiceLayer } from "@/http/auth-node.js"
import { RepositoryLive } from "@/repository/repository.js"
import { FileStorage, FileStorageNotFound } from "@/storage/storage.js"

const FileStorageTest = Layer.succeed(
  FileStorage,
  FileStorage.of({
    upload: (key) => Effect.succeed(key),
    delete: () => Effect.void,
    url: (key) => `/files/${key}`,
    read: (key) => Effect.fail(new FileStorageNotFound({ key })),
    exists: () => Effect.succeed(false),
    list: () => Effect.succeed([])
  })
)

const sqliteLayer = SqliteClient.layer({ filename: ":memory:" })
const noCtx: RequestCtx = { headers: {}, query: {} }
const adminCtx: RequestCtx = { headers: {}, query: {}, admin: true }

const defaultedDef = BaseCollection.define("defaulted", {
  title: Field.text(),
  note: Field.text({ default: "untitled" }),
  rating: Field.number({ default: 1.5 }),
  priority: Field.integer({ default: 3 }),
  published: Field.boolean({ default: false }),
  due: Field.date({ default: "2026-01-01" }),
  status: Field.literalText({ literal: ["draft", "published"], default: "draft" }),
  deletedAt: Field.text({ default: null }),
  secret: Field.text({ default: "hidden-default", hidden: true }),
  optional: Field.text({ required: false })
})
const defaultedRules = defineRule(defaultedDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public()
}))

// The create rule reads `note`; the field also has a default. If defaults were
// applied before rule evaluation, an omitted note would satisfy this rule.
const guardedDefaultsDef = BaseCollection.define("guarded_defaults", {
  title: Field.text(),
  note: Field.text({ default: "untitled" })
})
const guardedDefaultsRules = defineRule(guardedDefaultsDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.field("note").eq(R.literal("untitled")),
  update: R.public(),
  delete: R.public()
}))

const [Defaulted, GuardedDefaults] = applyRulesToCollections(
  [defaultedDef, guardedDefaultsDef],
  [defaultedRules, guardedDefaultsRules]
)

const usersDef = AuthCollection.define("users", {})
const usersRules = defineRule(usersDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.field("id").eq(R.selfId()),
  delete: R.field("id").eq(R.selfId())
}))
const Users = applyRulesToCollections([usersDef], [usersRules])[0]

const collectionServiceWithDeps = makeCollectionServiceLayer([Defaulted, GuardedDefaults, Users]).pipe(
  Layer.provide(RepositoryLive),
  Layer.provide(sqliteLayer),
  Layer.provide(FileStorageTest),
  Layer.provide(NodeCryptoLayer),
  Layer.provide(Layer.succeed(Dialect, sqliteDialect)),
  Layer.provide(NodeAuthServiceLayer)
)

const testLayer = Layer.mergeAll(collectionServiceWithDeps, sqliteLayer, FileStorageTest, NodeCryptoLayer)

const setupTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS "defaulted" (
      "seqId"     INTEGER PRIMARY KEY AUTOINCREMENT,
      "id"        TEXT NOT NULL UNIQUE,
      "title"     TEXT NOT NULL,
      "note"      TEXT DEFAULT 'untitled',
      "rating"    REAL NOT NULL DEFAULT 1.5,
      "priority"  INTEGER NOT NULL DEFAULT 3,
      "published" INTEGER DEFAULT 0,
      "due"       TEXT DEFAULT '2026-01-01',
      "status"    TEXT DEFAULT 'draft',
      "deletedAt" TEXT DEFAULT NULL,
      "secret"    TEXT DEFAULT 'hidden-default',
      "optional"  TEXT,
      "created"   TEXT NOT NULL,
      "updated"   TEXT NOT NULL
    )
  `)
  yield* sql.unsafe(`DELETE FROM "defaulted"`)
  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS "guarded_defaults" (
      "seqId"   INTEGER PRIMARY KEY AUTOINCREMENT,
      "id"      TEXT NOT NULL UNIQUE,
      "title"   TEXT NOT NULL,
      "note"    TEXT NOT NULL DEFAULT 'untitled',
      "created" TEXT NOT NULL,
      "updated" TEXT NOT NULL
    )
  `)
  yield* sql.unsafe(`DELETE FROM "guarded_defaults"`)
  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS "users" (
      "seqId"          INTEGER PRIMARY KEY AUTOINCREMENT,
      "id"             TEXT NOT NULL UNIQUE,
      "email"          TEXT NOT NULL UNIQUE,
      "password"       TEXT NOT NULL,
      "emailVerified"  INTEGER NOT NULL DEFAULT 0,
      "created"        TEXT NOT NULL,
      "updated"        TEXT NOT NULL
    )
  `)
  yield* sql.unsafe(`DELETE FROM "users"`)
})

const idOf = (record: Record<string, unknown>) => {
  const id = record["id"]
  if (typeof id !== "string") throw new Error("expected string id")
  return id
}

describe("create defaults helper", () => {
  it("only keeps materializable defaults", () => {
    const schema: CollectionSchema = {
      "x-collection-kind": "base",
      type: "object",
      properties: {
        id: { type: "string", "x-generated": true, default: "generated" },
        payload: { "x-kind": "json", default: { a: 1 } },
        seqId: { type: "integer", "x-kind": "seqId", "x-generated": true, default: 1 },
        none: { type: "string" },
        note: { type: "string", default: "untitled" },
        flag: { type: "boolean", default: "1" },
        zero: { type: "boolean", default: 0 },
        invalid: { type: "boolean", default: "yes" },
        badText: { type: "string", default: 42 },
        badNumber: { type: "number", default: "1.5" },
        badInteger: { type: "integer", default: 1.5 },
        badLiteral: {
          type: "string",
          "x-kind": "literalText",
          "x-literal": ["draft", "published"],
          default: "archived"
        },
        goodLiteral: {
          type: "string",
          "x-kind": "literalText",
          "x-literal": ["draft", "published"],
          default: "draft"
        },
        password: { type: "string", "x-kind": "password", default: "plaintext" },
        ["__proto__"]: { type: "string", default: "polluted" },
        systemNull: { type: "string", "x-system": true, default: null },
        nil: { type: "string", default: null },
        viewed: { type: "string", "x-view-only": true, default: "viewed" }
      }
    }

    const collected = collectCreateDefaults(schema)
    const defaults = collected.values

    expect(defaults.has("id")).toBe(false)
    expect(defaults.has("payload")).toBe(false)
    expect(defaults.has("seqId")).toBe(false)
    expect(defaults.has("none")).toBe(false)
    expect(defaults.has("invalid")).toBe(false)
    expect(defaults.has("badText")).toBe(false)
    expect(defaults.has("badNumber")).toBe(false)
    expect(defaults.has("badInteger")).toBe(false)
    expect(defaults.has("badLiteral")).toBe(false)
    expect(defaults.has("password")).toBe(false)
    expect(defaults.has("__proto__")).toBe(false)
    expect(defaults.has("systemNull")).toBe(false)
    expect(defaults.has("viewed")).toBe(false)
    expect(defaults.get("note")).toBe("untitled")
    expect(defaults.get("flag")).toBe(true)
    expect(defaults.get("zero")).toBe(false)
    expect(defaults.get("goodLiteral")).toBe("draft")
    expect(defaults.get("nil")).toBeNull()
    expect(collected.skipped).toEqual([
      "invalid",
      "badText",
      "badNumber",
      "badInteger",
      "badLiteral",
      "__proto__"
    ])
  })

  it("does not replace explicit values or null", () => {
    const defaults = new Map<string, unknown>([
      ["note", "untitled"],
      ["published", false]
    ])

    expect(applyCreateDefaults(defaults, { note: "custom", published: null })).toEqual({
      note: "custom",
      published: null
    })
  })

  it("treats an explicit undefined as absent", () => {
    const defaults = new Map<string, unknown>([["note", "untitled"]])
    expect(applyCreateDefaults(defaults, { note: undefined })).toEqual({ note: "untitled" })
  })

  it("returns the same record when no key is missing", () => {
    const record = { note: "custom" }
    expect(applyCreateDefaults(new Map([["note", "untitled"]]), record)).toBe(record)
  })
})

describe("create default materialization", () => {
  it.effect("writes and returns text, numeric, and boolean defaults", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService
      const sql = yield* SqlClient.SqlClient

      const created = yield* svc.create(Defaulted, { title: "Hello" }, noCtx)

      expect(created["note"]).toBe("untitled")
      expect(created["rating"]).toBe(1.5)
      expect(created["priority"]).toBe(3)
      expect(created["published"]).toBe(false)
      expect(created["due"]).toBe("2026-01-01")
      expect(created["status"]).toBe("draft")
      expect("optional" in created).toBe(false)
      expect("secret" in created).toBe(false)

      const rows = yield* sql.unsafe<Record<string, unknown>>(
        `SELECT "note", "rating", "priority", "published", "due", "status", "secret" FROM "defaulted" WHERE "id" = ?`,
        [idOf(created)]
      )
      expect(rows[0]).toEqual({
        note: "untitled",
        rating: 1.5,
        priority: 3,
        published: 0,
        due: "2026-01-01",
        status: "draft",
        secret: "hidden-default"
      })
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("keeps explicit values and explicit null", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService
      const sql = yield* SqlClient.SqlClient

      const created = yield* svc.create(
        Defaulted,
        {
          title: "Explicit",
          note: null,
          rating: 9.5,
          priority: 7,
          published: true,
          optional: "kept"
        },
        noCtx
      )

      expect(created["note"]).toBeNull()
      expect(created["rating"]).toBe(9.5)
      expect(created["priority"]).toBe(7)
      expect(created["published"]).toBe(true)
      expect(created["optional"]).toBe("kept")

      const rows = yield* sql.unsafe<Record<string, unknown>>(
        `SELECT "note", "published" FROM "defaulted" WHERE "id" = ?`,
        [idOf(created)]
      )
      expect(rows[0]).toEqual({ note: null, published: 1 })
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("keeps an explicit null for a defaulted boolean", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService
      const sql = yield* SqlClient.SqlClient

      const created = yield* svc.create(Defaulted, { title: "Null boolean", published: null }, noCtx)
      expect(created["published"]).toBeNull()

      const rows = yield* sql.unsafe<Record<string, unknown>>(
        `SELECT "published" FROM "defaulted" WHERE "id" = ?`,
        [idOf(created)]
      )
      expect(rows[0]).toEqual({ published: null })
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("preserves an explicit empty string", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService
      const sql = yield* SqlClient.SqlClient

      const created = yield* svc.create(Defaulted, { title: "Empty", note: "" }, noCtx)
      expect(created["note"]).toBe("")

      const rows = yield* sql.unsafe<Record<string, unknown>>(
        `SELECT "note" FROM "defaulted" WHERE "id" = ?`,
        [idOf(created)]
      )
      expect(rows[0]).toEqual({ note: "" })
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("materializes an omitted null default", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService
      const sql = yield* SqlClient.SqlClient

      const created = yield* svc.create(Defaulted, { title: "Null default" }, noCtx)
      expect(created["deletedAt"]).toBeNull()

      const rows = yield* sql.unsafe<Record<string, unknown>>(
        `SELECT "deletedAt" FROM "defaulted" WHERE "id" = ?`,
        [idOf(created)]
      )
      expect(rows[0]).toEqual({ deletedAt: null })
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("keeps a hidden default out of the non-admin response and shows it to an admin", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService

      const nonAdmin = yield* svc.create(Defaulted, { title: "User" }, noCtx)
      expect("secret" in nonAdmin).toBe(false)

      const admin = yield* svc.create(Defaulted, { title: "Admin" }, adminCtx)
      expect(admin["secret"]).toBe("hidden-default")
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("materializes defaults for every bulk record", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService

      const created = yield* svc.createMany(
        Defaulted,
        [{ title: "A" }, { title: "B", note: "custom" }],
        noCtx
      )

      expect(created.length).toBe(2)
      expect(created[0]?.["note"]).toBe("untitled")
      expect(created[0]?.["published"]).toBe(false)
      expect(created[1]?.["note"]).toBe("custom")
      expect(created[1]?.["published"]).toBe(false)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("treats an explicit undefined as absent", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService
      const payload: Record<string, unknown> = { title: "Undefined", note: undefined }

      const created = yield* svc.create(Defaulted, payload, noCtx)
      expect(created["note"]).toBe("untitled")
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("materializes auth system defaults and still strips the password", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService
      const sql = yield* SqlClient.SqlClient

      const created = yield* svc.create(
        Users,
        { email: "auth@example.com", password: "secret", passwordConfirm: "secret" },
        noCtx
      )

      expect(created["emailVerified"]).toBe(false)
      expect("password" in created).toBe(false)

      const rows = yield* sql.unsafe<Record<string, unknown>>(
        `SELECT "emailVerified", "password" FROM "users" WHERE "id" = ?`,
        [idOf(created)]
      )
      expect(rows[0]?.["emailVerified"]).toBe(0)
      expect(typeof rows[0]?.["password"]).toBe("string")
      expect(rows[0]?.["password"]).not.toBe("secret")
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("evaluates the create rule against the caller payload, not the default", () =>
    Effect.gen(function* () {
      yield* setupTables
      const svc = yield* CollectionService

      const denied = yield* svc.create(GuardedDefaults, { title: "No note" }, noCtx).pipe(Effect.result)
      expect(Result.isFailure(denied)).toBe(true)
      if (Result.isFailure(denied)) {
        expect(denied.failure._tag).toBe("ForbiddenError")
      }

      const allowed = yield* svc.create(
        GuardedDefaults,
        { title: "With note", note: "untitled" },
        noCtx
      )
      expect(allowed["note"]).toBe("untitled")
    }).pipe(Effect.provide(testLayer))
  )
})
