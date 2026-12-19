/**
 * Uploaded-key cleanup on the route path.
 *
 * A multipart create/update that fails before the row is written must delete the
 * keys the parser uploaded. A failure after the write (batcher error, SQL error,
 * defect, interruption) must keep them: an orphan is recoverable, a committed
 * record with missing bytes is not.
 *
 * The recording `FileStorage` keeps every key in a map and records deletes so a
 * test can assert both "the key is gone" and "the key was never deleted".
 */
import { NodeHttpServer } from "@effect/platform-node"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, describe, it } from "@effect/vitest"
import { BaseCollection, Field } from "@gettersethya/mira-client"
import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { Effect, Layer, Option, Redacted, Schema, Stream } from "effect"
import type { HttpClientResponse } from "effect/http"
import { HttpClient, HttpClientRequest, HttpRouter, HttpServer } from "effect/http"
import { SqlClient } from "effect/sql"

import { applyRulesToCollections, defineRule } from "@/app/index.js"
import { BatchMutationConflictError } from "@/collection-service/errors.js"
import type { CollectionError } from "@/collection-service/errors.js"
import type { RequestCtx } from "@/collection-service/context.js"
import { CollectionService, makeCollectionServiceLayer } from "@/collection-service/collection-service.js"
import { AppConfig } from "@/config/index.js"
import { NodeCryptoLayer } from "@/crypto/node.js"
import { Dialect } from "@/dialect/dialect.js"
import { sqliteDialect } from "@/dialect/dialect-sqlite.js"
import { NodeAuthServiceLayer } from "@/http/auth-node.js"
import { makeCollectionRouter } from "@/http/router.js"
import type { RepoRecord } from "@/repository/types.js"
import { Repository, RepositoryLive } from "@/repository/repository.js"
import { FileStorage, FileStorageNotFound } from "@/storage/storage.js"
import { ThumbnailServiceNoopLive } from "@/thumbnail/index.js"
import { rateLimitTestLayer } from "@tests/_rate-limit.js"

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

const docsDef = BaseCollection.define("docs", {
  title: Field.text(),
  attachment: Field.file({ required: false })
})
const docsRules = defineRule(docsDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public()
}))

// No `create` rule: the service rejects a create with ForbiddenError before it
// writes, after the parser has already stored the uploaded key.
const lockedDocsDef = BaseCollection.define("locked_docs", {
  title: Field.text(),
  attachment: Field.file({ required: false })
})
const lockedDocsRules = defineRule(lockedDocsDef, (R) => ({
  list: R.public(),
  view: R.public(),
  update: R.public(),
  delete: R.public()
}))

// No `update` rule: an update is rejected pre-write after the new key is stored.
const frozenDocsDef = BaseCollection.define("frozen_docs", {
  title: Field.text(),
  attachment: Field.file({ required: false })
})
const frozenDocsRules = defineRule(frozenDocsDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  delete: R.public()
}))

const [Docs, LockedDocs, FrozenDocs] = applyRulesToCollections(
  [docsDef, lockedDocsDef, frozenDocsDef],
  [docsRules, lockedDocsRules, frozenDocsRules]
)
const ALL_COLLECTIONS = [Docs, LockedDocs, FrozenDocs]

const JWT_SECRET = "test-file-cleanup-secret"

const AppConfigTest = Layer.succeed(
  AppConfig,
  AppConfig.of({
    appName: "test",
    port: 8080,
    applicationUrl: "http://localhost:8080",
    jwtSecret: Redacted.make(JWT_SECRET),
    useS3: false,
    s3Config: Option.none(),
    logRetentionDays: 30
  })
)

// ---------------------------------------------------------------------------
// Recording file storage
// ---------------------------------------------------------------------------

const storedFiles = new Map<string, Uint8Array>()
const uploadedKeys: Array<string> = []
const deletedKeys: Array<string> = []

const concatChunks = (chunks: ReadonlyArray<Uint8Array>) => {
  let total = 0
  for (const chunk of chunks) total += chunk.byteLength
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

const FileStorageRecording = Layer.succeed(
  FileStorage,
  FileStorage.of({
    upload: (key, stream) =>
      Effect.gen(function* () {
        const chunks = yield* Stream.runCollect(stream)
        storedFiles.set(key, concatChunks(chunks))
        uploadedKeys.push(key)
        return key
      }),
    delete: (key) =>
      Effect.sync(() => {
        deletedKeys.push(key)
        storedFiles.delete(key)
      }),
    url: (key) => key,
    read: (key) => {
      const bytes = storedFiles.get(key)
      return bytes === undefined
        ? Effect.fail(new FileStorageNotFound({ key }))
        : Effect.succeed(bytes)
    },
    exists: (key) => Effect.succeed(storedFiles.has(key)),
    list: (prefix) =>
      Effect.succeed(
        [...storedFiles.keys()].filter((key) => key.startsWith(prefix))
      )
  })
)

const resetStorage = Effect.sync(() => {
  storedFiles.clear()
  uploadedKeys.length = 0
  deletedKeys.length = 0
})

// ---------------------------------------------------------------------------
// Layers and router
// ---------------------------------------------------------------------------

const sqliteLayer = SqliteClient.layer({ filename: ":memory:" })
const repoWithSql = RepositoryLive.pipe(
  Layer.provide(
    Layer.mergeAll(sqliteLayer, NodeCryptoLayer, Layer.succeed(Dialect, sqliteDialect))
  )
)
const DialectTest = Layer.succeed(Dialect, sqliteDialect)

const collectionServiceWithDeps = makeCollectionServiceLayer(ALL_COLLECTIONS).pipe(
  Layer.provide(repoWithSql),
  Layer.provide(FileStorageRecording),
  Layer.provide(sqliteLayer),
  Layer.provide(DialectTest),
  Layer.provide(NodeAuthServiceLayer)
)

const sharedLayer = Layer.mergeAll(
  repoWithSql,
  FileStorageRecording,
  sqliteLayer,
  ThumbnailServiceNoopLive,
  NodeHttpServer.layerTest,
  AppConfigTest,
  NodeCryptoLayer,
  NodeAuthServiceLayer,
  DialectTest,
  rateLimitTestLayer
)

const testLayer = Layer.mergeAll(collectionServiceWithDeps, sharedLayer)

const testLayerWithService = (serviceLayer: Layer.Layer<CollectionService>) =>
  Layer.mergeAll(serviceLayer, sharedLayer)

/** A real collection service with only `create` replaced by `create`. */
const makeCreateOverrideLayer = (
  create: (
    collection: AnyCollectionDef,
    data: RepoRecord,
    ctx: RequestCtx
  ) => Effect.Effect<RepoRecord, CollectionError>
) =>
  Layer.effect(
    CollectionService,
    Effect.map(CollectionService, (inner) => CollectionService.of({ ...inner, create }))
  ).pipe(Layer.provide(collectionServiceWithDeps))

const serveRouter = Effect.flatMap(
  HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(ALL_COLLECTIONS))),
  HttpServer.serveEffect()
)

const serveStrictRouter = Effect.flatMap(
  HttpRouter.toHttpEffect(
    HttpRouter.addAll(
      makeCollectionRouter(ALL_COLLECTIONS, [], undefined, { rejectFileStrings: true })
    )
  ),
  HttpServer.serveEffect()
)

// ---------------------------------------------------------------------------
// Setup helpers
// ---------------------------------------------------------------------------

const setupTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  for (const table of ["docs", "locked_docs", "frozen_docs"]) {
    yield* sql.unsafe(`
      CREATE TABLE IF NOT EXISTS "${table}" (
        "seqId"      INTEGER PRIMARY KEY AUTOINCREMENT,
        "id"         TEXT NOT NULL UNIQUE,
        "title"      TEXT NOT NULL DEFAULT '',
        "attachment" TEXT,
        "created"    TEXT NOT NULL,
        "updated"    TEXT NOT NULL
      )
    `)
    yield* sql`DELETE FROM ${sql(table)}`
  }
})

const IdSchema = Schema.Struct({ id: Schema.String })

const seedRecord = (
  collection: string,
  title: string,
  fileKey: string
): Effect.Effect<string, never, Repository> =>
  Effect.gen(function* () {
    const repo = yield* Repository
    const raw = yield* repo
      .create(collection, { title, attachment: fileKey })
      .pipe(Effect.orDie)
    const { id } = yield* Schema.decodeUnknownEffect(IdSchema)(raw).pipe(Effect.orDie)
    return id
  })

const responseText = (res: HttpClientResponse.HttpClientResponse) =>
  res.text.pipe(Effect.orElseSucceed(() => ""))

const uploadForm = (title: string, fileBytes: ReadonlyArray<number>, filename: string) => {
  const fd = new FormData()
  fd.append("title", title)
  fd.append(
    "attachment",
    new Blob([new Uint8Array(fileBytes)], { type: "application/octet-stream" }),
    filename
  )
  return fd
}

const firstStoredKey = () => uploadedKeys[0] ?? ""

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("uploaded-key cleanup", () => {
  it.live("deletes the uploaded key when a create is denied by a rule", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveRouter

      const fd = uploadForm("denied", [1, 2, 3, 4], "denied.bin")
      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyFormData(
          HttpClientRequest.post("/api/collections/locked_docs"),
          fd
        )
      )
      assert.strictEqual(res.status, 403)
      assert.strictEqual(uploadedKeys.length, 1)
      assert.strictEqual(deletedKeys.length, 1)
      assert.strictEqual(storedFiles.size, 0)
    }).pipe(Effect.provide(testLayer))
  )

  it.live("deletes the uploaded key when a create fails validation", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveRouter

      const fd = new FormData()
      fd.append(
        "attachment",
        new Blob([new Uint8Array([1, 2, 3, 4])], { type: "application/octet-stream" }),
        "untitled.bin"
      )
      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyFormData(HttpClientRequest.post("/api/collections/docs"), fd)
      )
      assert.strictEqual(res.status, 422)
      assert.strictEqual(uploadedKeys.length, 1)
      assert.strictEqual(deletedKeys.length, 1)
      assert.strictEqual(deletedKeys[0], firstStoredKey())
      assert.strictEqual(storedFiles.size, 0)
    }).pipe(Effect.provide(testLayer))
  )

  it.live("deletes the new key and keeps the old one when an update is denied", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveRouter

      const oldKey = "old-attachment.png"
      storedFiles.set(oldKey, new Uint8Array([9, 9, 9]))
      const id = yield* seedRecord("frozen_docs", "frozen", oldKey)

      const fd = uploadForm("frozen", [1, 2, 3, 4], "replacement.bin")
      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyFormData(
          HttpClientRequest.patch(`/api/collections/frozen_docs/${id}`),
          fd
        )
      )
      assert.strictEqual(res.status, 403)
      assert.strictEqual(uploadedKeys.length, 1)
      assert.strictEqual(deletedKeys.length, 1)
      assert.strictEqual(deletedKeys[0], firstStoredKey())
      assert.ok(storedFiles.has(oldKey), "the old key must survive a denied update")
      assert.strictEqual(storedFiles.size, 1)
    }).pipe(Effect.provide(testLayer))
  )

  it.live("keeps the uploaded key when the service fails with a post-write batcher error", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveRouter

      const fd = uploadForm("conflict", [1, 2, 3, 4], "conflict.bin")
      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyFormData(HttpClientRequest.post("/api/collections/docs"), fd)
      )
      assert.strictEqual(res.status, 409)
      assert.strictEqual(uploadedKeys.length, 1)
      assert.strictEqual(deletedKeys.length, 0)
      assert.ok(storedFiles.has(firstStoredKey()))
    }).pipe(
      Effect.provide(
        testLayerWithService(
          makeCreateOverrideLayer(() => Effect.fail(new BatchMutationConflictError({ operation: "create" })))
        )
      )
    )
  )

  it.live("keeps the uploaded key when the service dies with a defect", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveRouter

      const fd = uploadForm("defect", [1, 2, 3, 4], "defect.bin")
      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyFormData(HttpClientRequest.post("/api/collections/docs"), fd)
      )
      assert.strictEqual(res.status, 500)
      assert.strictEqual(uploadedKeys.length, 1)
      assert.strictEqual(deletedKeys.length, 0)
      assert.ok(storedFiles.has(firstStoredKey()))
    }).pipe(
      Effect.provide(
        testLayerWithService(makeCreateOverrideLayer(() => Effect.die(new Error("boom"))))
      )
    )
  )

  it.live("keeps the uploaded key when the service call is interrupted", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveRouter

      const fd = uploadForm("interrupted", [1, 2, 3, 4], "interrupted.bin")
      yield* HttpClient.execute(
        HttpClientRequest.bodyFormData(HttpClientRequest.post("/api/collections/docs"), fd)
      ).pipe(Effect.timeout("500 millis"), Effect.ignore)

      assert.strictEqual(uploadedKeys.length, 1)
      assert.strictEqual(deletedKeys.length, 0)
      assert.ok(storedFiles.has(firstStoredKey()))
    }).pipe(
      Effect.provide(
        testLayerWithService(makeCreateOverrideLayer(() => Effect.interrupt))
      )
    )
  )

  it.live("rejects a JSON create that sets a file field with 422", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveStrictRouter

      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.post("/api/collections/docs"),
          { title: "json", attachment: "borrowed.png" }
        )
      )
      const text = yield* responseText(res)
      assert.strictEqual(res.status, 422)
      assert.ok(text.includes("file field"), `unexpected body: ${text}`)
      assert.strictEqual(uploadedKeys.length, 0)
    }).pipe(Effect.provide(testLayer))
  )

  it.live("rejects a multipart text part named for a file field with 422 and stores nothing", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveStrictRouter

      const fd = new FormData()
      fd.append("title", "text-part")
      fd.append("attachment", "borrowed.png")

      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyFormData(HttpClientRequest.post("/api/collections/docs"), fd)
      )
      const text = yield* responseText(res)
      assert.strictEqual(res.status, 422)
      assert.ok(text.includes("file field"), `unexpected body: ${text}`)
      assert.strictEqual(uploadedKeys.length, 0)
      assert.strictEqual(storedFiles.size, 0)
    }).pipe(Effect.provide(testLayer))
  )

  it.live("rejects a bulk JSON create whose record sets a file field with 422", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveStrictRouter

      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.post("/api/collections/docs/bulk"),
          { records: [{ title: "bulk", attachment: "borrowed.png" }] }
        )
      )
      const text = yield* responseText(res)
      assert.strictEqual(res.status, 422)
      assert.ok(text.includes("file field"), `unexpected body: ${text}`)
    }).pipe(Effect.provide(testLayer))
  )

  it.live("rejects a bulk JSON update whose patch sets a file field with 422", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveStrictRouter

      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.patch("/api/collections/docs/bulk"),
          { records: [{ id: "any-id", data: { attachment: "borrowed.png" } }] }
        )
      )
      const text = yield* responseText(res)
      assert.strictEqual(res.status, 422)
      assert.ok(text.includes("file field"), `unexpected body: ${text}`)
    }).pipe(Effect.provide(testLayer))
  )

  it.live("leaves the first record's bytes readable when a bulk update rolls back", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveRouter

      const firstOldKey = "bulk-old-1.png"
      const secondOldKey = "bulk-old-2.png"
      storedFiles.set(firstOldKey, new Uint8Array([1, 1, 1]))
      storedFiles.set(secondOldKey, new Uint8Array([2, 2, 2]))
      const firstId = yield* seedRecord("docs", "first", firstOldKey)
      yield* seedRecord("docs", "second", secondOldKey)

      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.patch("/api/collections/docs/bulk"),
          {
            records: [
              { id: firstId, data: { attachment: "bulk-new-1.png" } },
              { id: "missing-id", data: { attachment: "bulk-new-2.png" } }
            ]
          }
        )
      )
      assert.strictEqual(res.status, 404)
      assert.strictEqual(deletedKeys.length, 0)
      assert.ok(storedFiles.has(firstOldKey), "a rolled-back entry must keep its bytes")
      assert.ok(storedFiles.has(secondOldKey))
    }).pipe(Effect.provide(testLayer))
  )

  it.live("deletes the replaced keys after a successful bulk update commits", () =>
    Effect.gen(function* () {
      yield* resetStorage
      yield* setupTables
      yield* serveRouter

      const firstOldKey = "commit-old-1.png"
      const secondOldKey = "commit-old-2.png"
      storedFiles.set(firstOldKey, new Uint8Array([1, 1, 1]))
      storedFiles.set(secondOldKey, new Uint8Array([2, 2, 2]))
      const firstId = yield* seedRecord("docs", "first", firstOldKey)
      const secondId = yield* seedRecord("docs", "second", secondOldKey)

      const res = yield* HttpClient.execute(
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.patch("/api/collections/docs/bulk"),
          {
            records: [
              { id: firstId, data: { attachment: "commit-new-1.png" } },
              { id: secondId, data: { attachment: "commit-new-2.png" } }
            ]
          }
        )
      )
      assert.strictEqual(res.status, 200)
      assert.ok(deletedKeys.includes(firstOldKey), `deleted keys: ${deletedKeys.join(", ")}`)
      assert.ok(deletedKeys.includes(secondOldKey), `deleted keys: ${deletedKeys.join(", ")}`)
    }).pipe(Effect.provide(testLayer))
  )
})
