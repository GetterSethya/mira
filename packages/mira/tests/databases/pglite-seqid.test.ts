import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import { BaseCollection, Field } from "@gettersethya/mira-client"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { expect } from "vitest"

import { applyRulesToCollections, defineRule, Mira } from "@/app/index.js"
import { CollectionService } from "@/collection-service/collection-service.js"
import type { RequestCtx } from "@/collection-service/context.js"
import { PgliteDatabase } from "@/databases/pglite.js"
import { NodePlatform } from "@/platforms/node.js"
import { LocalFileStorage } from "@/storage/local-preset.js"

const noCtx: RequestCtx = { headers: {}, query: {} }
const adminCtx: RequestCtx = { headers: {}, query: {}, admin: true }

const Item = BaseCollection.define("pglite_seqid_items", {
  title: Field.text({ required: true })
})
const [Items] = applyRulesToCollections(
  [Item],
  [
    defineRule(Item, (R) => ({
      list: R.public(),
      view: R.public(),
      create: R.public(),
      update: R.public(),
      delete: R.public()
    }))
  ]
)

const makeApp = () =>
  Mira.builder()
    .platform(NodePlatform)
    .database(PgliteDatabase({ dataDir: "memory://" }))
    .storage(LocalFileStorage({ directory: mkdtempSync(join(tmpdir(), "mira-pglite-seqid-")) }))
    .collections([Items])
    .build()

describe("PGlite int8 contract", () => {
  it.live(
    "matches the PostgreSQL driver bigint boundary",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const rows = yield* sql<{ value: unknown }>`SELECT 1::bigint AS value`
          expect(typeof rows[0]?.value).toBe("bigint")
          expect(rows[0]?.value).toBe(1n)
        }).pipe(Effect.provide(PgliteDatabase({ dataDir: "memory://" }).layer))
      ),
    60_000
  )

  it.live(
    "keeps the default parsers for int4, boolean, numeric, and json",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const rows = yield* sql<{
            int4: unknown
            bool: unknown
            numeric: unknown
            json: unknown
          }>`SELECT 4::int4 AS int4, true AS bool, 12.34::numeric AS numeric, '{"a":1}'::json AS json`
          expect(typeof rows[0]?.int4).toBe("number")
          expect(typeof rows[0]?.bool).toBe("boolean")
          expect(typeof rows[0]?.numeric === "string" || typeof rows[0]?.numeric === "number").toBe(true)
          expect(typeof rows[0]?.json).toBe("object")
        }).pipe(Effect.provide(PgliteDatabase({ dataDir: "memory://" }).layer))
      ),
    60_000
  )

  it.live(
    "keeps the seqId and cursor contract above 2^53",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const ctx = yield* Layer.build(makeApp().buildServiceLayer())
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            yield* sql.unsafe(
              `ALTER TABLE "pglite_seqid_items" ALTER COLUMN "seqId" RESTART WITH 9007199254740993`
            )
            const service = yield* CollectionService
            const created = yield* service.create(Items, { title: "big" }, noCtx)
            const id = created["id"]
            if (typeof id !== "string") return yield* Effect.die("expected a created id")
            yield* service.create(Items, { title: "next" }, noCtx)
            const admin = yield* service.view(Items, id, adminCtx)
            expect(typeof admin["seqId"]).toBe("string")
            expect(admin["seqId"]).toBe("9007199254740993")

            const first = yield* service.list(Items, null, 1, adminCtx)
            expect(first.nextCursor).toBe("9007199254740993")
            const second = yield* service.list(Items, first.nextCursor, 1, adminCtx)
            expect(second.items).toHaveLength(1)
          }).pipe(Effect.provide(ctx))
        })
      ),
    120_000
  )
})
