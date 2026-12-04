import { NodeHttpServer } from "@effect/platform-node"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, describe, it } from "@effect/vitest"
import { AuthCollection } from "@gettersethya/mira-client"
import { BaseCollection } from "@gettersethya/mira-client"
import { Field } from "@gettersethya/mira-client"
import { Effect, Layer, Option, Redacted, Schema } from "effect"
import { HttpClient, HttpRouter, HttpServer } from "effect/http"
import { SqlClient } from "effect/sql"

import { applyRulesToCollections,defineRule } from "@/app/index.js"
import { makeCollectionServiceLayer } from "@/collection-service/collection-service.js"
import { AppConfig } from "@/config/index.js"
import { NodeCryptoLayer } from "@/crypto/node.js"
import { Dialect } from "@/dialect/dialect.js"
import { sqliteDialect } from "@/dialect/dialect-sqlite.js"
import type { AuthService} from "@/http/auth.js";
import {hashPassword, signFileToken } from "@/http/auth.js"
import { NodeAuthServiceLayer } from "@/http/auth-node.js"
import { makeCollectionRouter } from "@/http/router.js"
import { rateLimitTestLayer } from "@tests/_rate-limit.js"
import { Repository, RepositoryLive } from "@/repository/repository.js"
import { FileStorage, FileStorageError, FileStorageNotFound } from "@/storage/storage.js"
import { ThumbnailServiceNoopLive } from "@/thumbnail/index.js"

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

const usersDef = AuthCollection.define("users", {})
const usersRules = defineRule(usersDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public(),
}))

const publicDocsDef = BaseCollection.define("public_docs", {
  title: Field.text(),
  attachment: Field.file({ required: false }),
})
const publicDocsRules = defineRule(publicDocsDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public(),
}))

// Protected file — view rule is public so any authenticated token holder may access
const protectedDocsDef = BaseCollection.define("protected_docs", {
  title: Field.text(),
  attachment: Field.file({ protected: true, required: false }),
})
const protectedDocsRules = defineRule(protectedDocsDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public(),
}))

// Protected file — no rules at all (default deny)
const SecretDocs = BaseCollection.define("secret_docs", {
  title: Field.text(),
  attachment: Field.file({ protected: true, required: false }),
})

// The same key in a public and a protected field on one record.
const mixedDocsDef = BaseCollection.define("mixed_docs", {
  title: Field.text(),
  publicAttachment: Field.file({ required: false }),
  secretAttachment: Field.file({ protected: true, required: false }),
})
const mixedDocsRules = defineRule(mixedDocsDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public(),
}))

const [Users, PublicDocs, ProtectedDocs, MixedDocs] = applyRulesToCollections(
  [usersDef, publicDocsDef, protectedDocsDef, mixedDocsDef],
  [usersRules, publicDocsRules, protectedDocsRules, mixedDocsRules]
)

const JWT_SECRET = "test-file-serve-secret"
const ALL_COLLECTIONS = [Users, PublicDocs, ProtectedDocs, SecretDocs, MixedDocs]

const AppConfigTest = Layer.succeed(AppConfig, AppConfig.of({
  appName: "test",
  port: 8080,
  applicationUrl: "http://localhost:8080",
  jwtSecret: Redacted.make(JWT_SECRET),
  useS3: false,
  s3Config: Option.none(),
  logRetentionDays: 30,
}))

// ---------------------------------------------------------------------------
// Static file fixture
// ---------------------------------------------------------------------------

const TEST_FILE_KEY = "test-abc123.jpg"
const TEST_FILE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) // fake JPEG header
const QUOTA_FILE_KEY = "quota.png"
const IO_FILE_KEY = "io.png"
const HTML_FILE_KEY = "page.html"
const MISSING_FILE_KEY = "missing.png"
const HTML_FILE_BYTES = new Uint8Array([0x3c, 0x68, 0x31, 0x3e, 0x68, 0x69, 0x3c, 0x2f, 0x68, 0x31, 0x3e])

// ---------------------------------------------------------------------------
// Test layer
// ---------------------------------------------------------------------------

const FileStorageTest = Layer.succeed(FileStorage, FileStorage.of({
  upload: (key) => Effect.succeed(key),
  delete: () => Effect.void,
  url: (key) => key,
  read: (key) => {
    if (key === TEST_FILE_KEY) return Effect.succeed(TEST_FILE_BYTES)
    if (key === HTML_FILE_KEY) return Effect.succeed(HTML_FILE_BYTES)
    if (key === QUOTA_FILE_KEY) {
      return Effect.fail(new FileStorageError({ reason: "origin quota exceeded", quota: true }))
    }
    if (key === IO_FILE_KEY) {
      return Effect.fail(new FileStorageError({ reason: "storage read failed" }))
    }
    return Effect.fail(new FileStorageNotFound({ key }))
  },
  exists: (key) => Effect.succeed(key === TEST_FILE_KEY || key === HTML_FILE_KEY),
  list: (_prefix) => Effect.succeed([])
}))

const sqliteLayer = SqliteClient.layer({ filename: ":memory:" })
const repoWithSql = RepositoryLive.pipe(Layer.provide(Layer.mergeAll(sqliteLayer, NodeCryptoLayer, Layer.succeed(Dialect, sqliteDialect))))
const DialectTest = Layer.succeed(Dialect, sqliteDialect)

const collectionServiceWithDeps = makeCollectionServiceLayer(ALL_COLLECTIONS).pipe(
  Layer.provide(repoWithSql),
  Layer.provide(FileStorageTest),
  Layer.provide(sqliteLayer),
  Layer.provide(DialectTest),
  Layer.provide(NodeAuthServiceLayer)
)

const testLayer = Layer.mergeAll(
  collectionServiceWithDeps,
  repoWithSql,
  FileStorageTest,
  sqliteLayer,
  ThumbnailServiceNoopLive,
  NodeHttpServer.layerTest,
  AppConfigTest,
  NodeCryptoLayer,
  NodeAuthServiceLayer,
  DialectTest,
  rateLimitTestLayer
)

// ---------------------------------------------------------------------------
// Setup helpers
// ---------------------------------------------------------------------------

const setupTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS "users" (
      "seqId"         INTEGER PRIMARY KEY AUTOINCREMENT,
      "id"            TEXT NOT NULL UNIQUE,
      "email"         TEXT NOT NULL UNIQUE,
      "password"      TEXT NOT NULL,
      "emailVerified" INTEGER NOT NULL DEFAULT 0,
      "created"       TEXT NOT NULL,
      "updated"       TEXT NOT NULL
    )
  `)
  yield* sql`DELETE FROM ${sql("users")}`
  for (const tbl of ["public_docs", "protected_docs", "secret_docs"]) {
    yield* sql.unsafe(`
      CREATE TABLE IF NOT EXISTS "${tbl}" (
        "seqId"      INTEGER PRIMARY KEY AUTOINCREMENT,
        "id"         TEXT NOT NULL UNIQUE,
        "title"      TEXT NOT NULL DEFAULT '',
        "attachment" TEXT,
        "created"    TEXT NOT NULL,
        "updated"    TEXT NOT NULL
      )
    `)
    yield* sql`DELETE FROM ${sql(tbl)}`
  }
  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS "mixed_docs" (
      "seqId"            INTEGER PRIMARY KEY AUTOINCREMENT,
      "id"               TEXT NOT NULL UNIQUE,
      "title"            TEXT NOT NULL DEFAULT '',
      "publicAttachment" TEXT,
      "secretAttachment" TEXT,
      "created"          TEXT NOT NULL,
      "updated"          TEXT NOT NULL
    )
  `)
  yield* sql`DELETE FROM ${sql("mixed_docs")}`
})

const IdSchema = Schema.Struct({ id: Schema.String })

function seedUser(email: string, plain: string): Effect.Effect<string, never, Repository | AuthService> {
  return Effect.gen(function* () {
    const repo = yield* Repository
    const hash = yield* hashPassword(plain)
    const raw = yield* repo.create("users", { email, password: hash }).pipe(Effect.orDie)
    const { id } = yield* Schema.decodeUnknownEffect(IdSchema)(raw).pipe(Effect.orDie)
    return id
  })
}

function seedRecord(
  collection: string,
  title: string,
  fileKey: string
): Effect.Effect<string, never, Repository> {
  return Effect.gen(function* () {
    const repo = yield* Repository
    const raw = yield* repo.create(collection, { title, attachment: fileKey }).pipe(Effect.orDie)
    const { id } = yield* Schema.decodeUnknownEffect(IdSchema)(raw).pipe(Effect.orDie)
    return id
  })
}

function seedMixedRecord(
  title: string,
  publicKey: string,
  secretKey: string
): Effect.Effect<string, never, Repository> {
  return Effect.gen(function* () {
    const repo = yield* Repository
    const raw = yield* repo
      .create("mixed_docs", {
        title,
        publicAttachment: publicKey,
        secretAttachment: secretKey
      })
      .pipe(Effect.orDie)
    const { id } = yield* Schema.decodeUnknownEffect(IdSchema)(raw).pipe(Effect.orDie)
    return id
  })
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GET /api/files/:collection/:id/:filename", () => {
  it.effect("returns 404 for unknown collection", () =>
    Effect.gen(function* () {
      yield* setupTables
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get("/api/files/no_such_collection/some-id/file.jpg")
      assert.strictEqual(res.status, 404)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("returns 404 when record does not exist", () =>
    Effect.gen(function* () {
      yield* setupTables
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get("/api/files/public_docs/nonexistent-id/file.jpg")
      assert.strictEqual(res.status, 404)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("returns 404 when filename does not match the stored key", () =>
    Effect.gen(function* () {
      yield* setupTables
      const id = yield* seedRecord("public_docs", "Doc", TEST_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get(`/api/files/public_docs/${id}/wrong-file.jpg`)
      assert.strictEqual(res.status, 404)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("serves an unprotected file with the correct content-type", () =>
    Effect.gen(function* () {
      yield* setupTables
      const id = yield* seedRecord("public_docs", "Doc", TEST_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get(`/api/files/public_docs/${id}/${TEST_FILE_KEY}`)
      assert.strictEqual(res.status, 200)
      assert.ok(res.headers["content-type"]?.includes("image/jpeg"))
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("returns 403 for a protected file with no token", () =>
    Effect.gen(function* () {
      yield* setupTables
      const id = yield* seedRecord("protected_docs", "Protected Doc", TEST_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get(`/api/files/protected_docs/${id}/${TEST_FILE_KEY}`)
      assert.strictEqual(res.status, 403)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("returns 403 for a protected file with an invalid token", () =>
    Effect.gen(function* () {
      yield* setupTables
      const id = yield* seedRecord("protected_docs", "Protected Doc", TEST_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get(
        `/api/files/protected_docs/${id}/${TEST_FILE_KEY}?token=not-a-jwt`
      )
      assert.strictEqual(res.status, 403)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("returns 403 when file token targets a different collection", () =>
    Effect.gen(function* () {
      yield* setupTables
      const userId = yield* seedUser("dave@example.com", "pass")
      const id = yield* seedRecord("protected_docs", "Protected Doc", TEST_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const wrongToken = yield* signFileToken(
        { sub: userId, col: "users", filecol: "public_docs" },
        JWT_SECRET
      ).pipe(Effect.orDie)
      const res = yield* HttpClient.get(
        `/api/files/protected_docs/${id}/${TEST_FILE_KEY}?token=${wrongToken}`
      )
      assert.strictEqual(res.status, 403)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("serves a protected file when token is valid and view rule allows access", () =>
    Effect.gen(function* () {
      yield* setupTables
      const userId = yield* seedUser("eve@example.com", "pass")
      const id = yield* seedRecord("protected_docs", "Protected Doc", TEST_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const fileToken = yield* signFileToken(
        { sub: userId, col: "users", filecol: "protected_docs" },
        JWT_SECRET
      ).pipe(Effect.orDie)
      const res = yield* HttpClient.get(
        `/api/files/protected_docs/${id}/${TEST_FILE_KEY}?token=${fileToken}`
      )
      assert.strictEqual(res.status, 200)
      assert.ok(res.headers["content-type"]?.includes("image/jpeg"))
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("returns 403 when collection has no view rule (default deny)", () =>
    Effect.gen(function* () {
      yield* setupTables
      const userId = yield* seedUser("frank@example.com", "pass")
      const id = yield* seedRecord("secret_docs", "Top Secret", TEST_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const fileToken = yield* signFileToken(
        { sub: userId, col: "users", filecol: "secret_docs" },
        JWT_SECRET
      ).pipe(Effect.orDie)
      const res = yield* HttpClient.get(
        `/api/files/secret_docs/${id}/${TEST_FILE_KEY}?token=${fileToken}`
      )
      assert.strictEqual(res.status, 403)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("maps a storage I/O read failure to 502", () =>
    Effect.gen(function* () {
      yield* setupTables
      const id = yield* seedRecord("public_docs", "Doc", IO_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get(`/api/files/public_docs/${id}/${IO_FILE_KEY}`)
      const text = yield* res.text
      assert.strictEqual(res.status, 502)
      assert.ok(text.includes("storage_error"), `unexpected body: ${text}`)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("maps a quota-marked storage failure to 507 insufficient_storage", () =>
    Effect.gen(function* () {
      yield* setupTables
      const id = yield* seedRecord("public_docs", "Doc", QUOTA_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get(`/api/files/public_docs/${id}/${QUOTA_FILE_KEY}`)
      const text = yield* res.text
      assert.strictEqual(res.status, 507)
      assert.ok(text.includes("insufficient_storage"), `unexpected body: ${text}`)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("returns 404 for a matching record whose file key is missing", () =>
    Effect.gen(function* () {
      yield* setupTables
      const id = yield* seedRecord("public_docs", "Doc", MISSING_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get(`/api/files/public_docs/${id}/${MISSING_FILE_KEY}`)
      assert.strictEqual(res.status, 404)
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("serves an active type as text/html when safeFileTypes is unset", () =>
    Effect.gen(function* () {
      yield* setupTables
      const id = yield* seedRecord("public_docs", "Doc", HTML_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())
      const res = yield* HttpClient.get(`/api/files/public_docs/${id}/${HTML_FILE_KEY}`)
      assert.strictEqual(res.status, 200)
      assert.ok(res.headers["content-type"]?.includes("text/html"))
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("serves an active type as application/octet-stream when safeFileTypes is set", () =>
    Effect.gen(function* () {
      yield* setupTables
      const id = yield* seedRecord("public_docs", "Doc", HTML_FILE_KEY)
      yield* Effect.flatMap(
        HttpRouter.toHttpEffect(
          HttpRouter.addAll(
            makeCollectionRouter(ALL_COLLECTIONS, [], undefined, { safeFileTypes: true })
          )
        ),
        HttpServer.serveEffect()
      )
      const res = yield* HttpClient.get(`/api/files/public_docs/${id}/${HTML_FILE_KEY}`)
      assert.strictEqual(res.status, 200)
      assert.ok(res.headers["content-type"]?.includes("application/octet-stream"))
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("requires a token when the same key appears in a public and a protected field", () =>
    Effect.gen(function* () {
      yield* setupTables
      const userId = yield* seedUser("grace@example.com", "pass")
      const id = yield* seedMixedRecord("Mixed Doc", TEST_FILE_KEY, TEST_FILE_KEY)
      yield* Effect.flatMap(HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))), HttpServer.serveEffect())

      const withoutToken = yield* HttpClient.get(`/api/files/mixed_docs/${id}/${TEST_FILE_KEY}`)
      assert.strictEqual(withoutToken.status, 403)

      const fileToken = yield* signFileToken(
        { sub: userId, col: "users", filecol: "mixed_docs" },
        JWT_SECRET
      ).pipe(Effect.orDie)
      const withToken = yield* HttpClient.get(
        `/api/files/mixed_docs/${id}/${TEST_FILE_KEY}?token=${fileToken}`
      )
      assert.strictEqual(withToken.status, 200)
      assert.ok(withToken.headers["content-type"]?.includes("image/jpeg"))
    }).pipe(Effect.provide(testLayer))
  )
})
