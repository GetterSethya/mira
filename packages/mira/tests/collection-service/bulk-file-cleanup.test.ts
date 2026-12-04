import { SqliteClient } from "@effect/sql-sqlite-node"
import { describe, it } from "@effect/vitest"
import { BaseCollection, Field } from "@gettersethya/mira-client"
import { Effect, Layer, Result } from "effect"
import { SqlClient } from "effect/sql"
import { expect } from "vitest"

import { applyRulesToCollections, defineRule } from "@/app/index.js"
import { CollectionService, makeCollectionServiceLayer } from "@/collection-service/collection-service.js"
import type { RequestCtx } from "@/collection-service/context.js"
import { NodeCryptoLayer } from "@/crypto/node.js"
import { Dialect } from "@/dialect/dialect.js"
import { sqliteDialect } from "@/dialect/dialect-sqlite.js"
import { NodeAuthServiceLayer } from "@/http/auth-node.js"
import { RepositoryLive } from "@/repository/repository.js"
import { FileStorage, FileStorageNotFound } from "@/storage/storage.js"

// ---------------------------------------------------------------------------
// Collection
// ---------------------------------------------------------------------------

const assetsDef = BaseCollection.define("assets", {
  title: Field.text({ required: true }),
  file: Field.file({ mimeTypes: ["image/png"] })
})
const assetsRules = defineRule(assetsDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public()
}))
const Assets = applyRulesToCollections([assetsDef], [assetsRules])[0]

// ---------------------------------------------------------------------------
// Test layer: a FileStorage that records every deleted key
// ---------------------------------------------------------------------------

const deletedKeys: Array<string> = []

const FileStorageRecording = Layer.succeed(
  FileStorage,
  FileStorage.of({
    upload: (key) => Effect.succeed(key),
    delete: (key) =>
      Effect.sync(() => {
        deletedKeys.push(key)
      }),
    url: (key) => `/files/${key}`,
    read: (key) => Effect.fail(new FileStorageNotFound({ key })),
    exists: () => Effect.succeed(false),
    list: () => Effect.succeed([])
  })
)

const sqliteLayer = SqliteClient.layer({ filename: ":memory:" })
const DialectTest = Layer.succeed(Dialect, sqliteDialect)
const repoWithSql = RepositoryLive.pipe(
  Layer.provide(Layer.mergeAll(sqliteLayer, NodeCryptoLayer, DialectTest))
)

const collectionServiceWithDeps = makeCollectionServiceLayer([Assets]).pipe(
  Layer.provide(repoWithSql),
  Layer.provide(FileStorageRecording),
  Layer.provide(sqliteLayer),
  Layer.provide(DialectTest),
  Layer.provide(NodeAuthServiceLayer)
)

const testLayer = Layer.mergeAll(
  collectionServiceWithDeps,
  repoWithSql,
  sqliteLayer,
  FileStorageRecording,
  NodeCryptoLayer,
  DialectTest,
  NodeAuthServiceLayer
)

const noCtx: RequestCtx = { headers: {}, query: {} }

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const setupAssetsTable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe(`
    CREATE TABLE IF NOT EXISTS "assets" (
      "seqId"   INTEGER PRIMARY KEY AUTOINCREMENT,
      "id"      TEXT NOT NULL UNIQUE,
      "title"   TEXT NOT NULL,
      "file"    TEXT,
      "created" TEXT NOT NULL,
      "updated" TEXT NOT NULL
    )
  `)
  yield* sql`DELETE FROM ${sql("assets")}`
  deletedKeys.length = 0
})

const seedAssets = (files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const svc = yield* CollectionService
    const rows = yield* Effect.forEach(
      files,
      (file) => svc.create(Assets, { title: "asset", file }, noCtx),
      { concurrency: 1 }
    )
    return rows.map((row) => {
      const id = row["id"]
      return typeof id === "string" ? id : ""
    })
  })

const fileById = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ file: string | null }>`SELECT file FROM ${sql("assets")} WHERE id = ${id}`
    return rows[0]?.file ?? null
  })

const countAssets = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ count: number }>`SELECT COUNT(*) AS count FROM ${sql("assets")}`
  return rows[0]?.count ?? 0
})

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("bulk file cleanup", () => {
  it.effect("does not delete replaced keys when a bulk update rolls back", () =>
    Effect.gen(function* () {
      yield* setupAssetsTable
      const [first, second] = yield* seedAssets(["first.png", "second.png"])
      const svc = yield* CollectionService

      const result = yield* svc
        .updateMany(
          Assets,
          [
            { id: first, data: { file: "first-new.png" } },
            { id: second, data: { title: 42 } }
          ],
          noCtx
        )
        .pipe(Effect.result)

      expect(Result.isFailure(result)).toBe(true)
      expect(deletedKeys).toEqual([])
      expect(yield* fileById(first)).toBe("first.png")
      expect(yield* fileById(second)).toBe("second.png")
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("deletes the replaced keys only after a successful bulk update commits", () =>
    Effect.gen(function* () {
      yield* setupAssetsTable
      const [first, second] = yield* seedAssets(["first.png", "second.png"])
      const svc = yield* CollectionService

      const updated = yield* svc.updateMany(
        Assets,
        [
          { id: first, data: { file: "first-new.png" } },
          { id: second, data: { file: "second-new.png" } }
        ],
        noCtx
      )

      expect(updated.map((row) => row["file"])).toEqual(["first-new.png", "second-new.png"])
      expect(deletedKeys).toEqual(["first.png", "second.png"])
      expect(yield* fileById(first)).toBe("first-new.png")
      expect(yield* fileById(second)).toBe("second-new.png")
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("does not delete any key when a bulk delete rolls back", () =>
    Effect.gen(function* () {
      yield* setupAssetsTable
      const [first, second] = yield* seedAssets(["first.png", "second.png"])
      const svc = yield* CollectionService

      const result = yield* svc.deleteMany(Assets, [first, "does-not-exist"], noCtx).pipe(Effect.result)

      expect(Result.isFailure(result)).toBe(true)
      expect(deletedKeys).toEqual([])
      expect(yield* countAssets).toBe(2)
      expect(yield* fileById(first)).toBe("first.png")
      expect(yield* fileById(second)).toBe("second.png")
    }).pipe(Effect.provide(testLayer))
  )

  it.effect("deletes every key only after a successful bulk delete commits", () =>
    Effect.gen(function* () {
      yield* setupAssetsTable
      const [first, second] = yield* seedAssets(["first.png", "second.png"])
      const svc = yield* CollectionService

      const ids = yield* svc.deleteMany(Assets, [first, second], noCtx)

      expect(ids).toEqual([first, second])
      expect(yield* countAssets).toBe(0)
      expect(deletedKeys).toEqual(["first.png", "second.png"])
    }).pipe(Effect.provide(testLayer))
  )
})
