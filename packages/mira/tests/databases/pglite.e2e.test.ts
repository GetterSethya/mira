import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NodeHttpServer } from "@effect/platform-node"
import { describe, it } from "@effect/vitest"
import { AuthCollection, BaseCollection, Field, Rule, ViewCollection } from "@gettersethya/mira-client"
import { Effect, Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpIncomingMessage, HttpRouter, HttpServer } from "effect/http"
import { SqlClient } from "effect/sql"
import { expect } from "vitest"

import { applyRulesToCollections, defineRule, Mira, type RuleBinding } from "@/app/index.js"
import { CollectionService } from "@/collection-service/collection-service.js"
import type { RequestCtx } from "@/collection-service/context.js"
import { PgliteDatabase } from "@/databases/pglite.js"
import { makeCollectionRouter } from "@/http/router.js"
import { NodePlatform } from "@/platforms/node.js"
import { LocalFileStorage } from "@/storage/local-preset.js"

const UsersDef = AuthCollection.define("pglite_e2e_users", {})
const usersRules = defineRule(UsersDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.field("id").eq(R.selfId()),
  delete: R.field("id").eq(R.selfId())
}))

const PostsDef = BaseCollection.define("pglite_e2e_posts", {
  title: Field.text({ required: true }),
  published: Field.boolean({ default: false }),
  views: Field.integer({ default: 0 }),
  age: Field.integer({ required: false }),
  author: Field.relation(UsersDef, { required: false }),
  secret: Field.text({ required: false, hidden: true })
})
const postsRules = defineRule(PostsDef, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public()
}))

const LockedDef = BaseCollection.define("pglite_e2e_locked", { title: Field.text({ required: true }) })
const lockedRules = defineRule(LockedDef, (R) => ({ list: R.public(), view: R.public() }))

const ViewDef = ViewCollection.define(
  "pglite_e2e_view",
  `SELECT id, "seqId", title, COUNT(*) AS total, COALESCE(SUM(views), 0) AS total_views, json_build_object('a', 1) AS meta
   FROM pglite_e2e_posts GROUP BY id, "seqId", title`,
  {
    id: Field.text().view(),
    seqId: Field.integer().view(),
    title: Field.text().view(),
    total: Field.integer().view(),
    total_views: Field.integer().view(),
    meta: Field.json().view()
  }
)
const viewRules = defineRule(ViewDef, (R) => ({ list: R.public(), view: R.public() }))

const [Posts, Locked, Users, PostsView] = applyRulesToCollections(
  [PostsDef, LockedDef, UsersDef, ViewDef],
  [postsRules, lockedRules, usersRules, viewRules]
)
const collections = [Posts, Locked, Users, PostsView]

const ageRule: RuleBinding = {
  _tag: "RuleBinding",
  collectionName: "pglite_e2e_posts",
  ruleMap: {
    list: Rule.field("age").gte(Rule.literal("18")),
    view: Rule.public(),
    create: Rule.public(),
    update: Rule.public(),
    delete: Rule.public()
  }
}
const [AgePosts] = applyRulesToCollections([PostsDef], [ageRule])

const IdResponse = Schema.Struct({ id: Schema.String })
const PostItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  published: Schema.Boolean,
  views: Schema.Finite,
  age: Schema.NullOr(Schema.Finite),
  secret: Schema.optional(Schema.String)
})
const PostList = Schema.Struct({ items: Schema.Array(PostItem), nextCursor: Schema.NullOr(Schema.String) })
const AuthRecord = Schema.Struct({ id: Schema.String, email: Schema.String, password: Schema.optional(Schema.Unknown) })
const LoginBody = Schema.Struct({ token: Schema.String })
const MeBody = Schema.Struct({ collection: Schema.String, record: Schema.Struct({ id: Schema.String, email: Schema.String }) })
const BulkBody = Schema.Struct({ records: Schema.Array(Schema.Unknown) })
const ViewRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  total: Schema.Finite,
  total_views: Schema.Finite,
  meta: Schema.String
})
const ViewList = Schema.Struct({ items: Schema.Array(ViewRow), nextCursor: Schema.NullOr(Schema.String) })

const encodeFilter = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ op: Schema.String, field: Schema.String, value: Schema.Unknown }))
)
const filterQuery = (op: string, field: string, value: unknown, extra = "") =>
  `/api/collections/pglite_e2e_posts?filter=${encodeURIComponent(encodeFilter({ op, field, value }))}${extra}`

const json = <S extends Schema.ConstraintCodec<unknown>, E>(
  res: HttpIncomingMessage.HttpIncomingMessage<E>,
  schema: S
) => HttpIncomingMessage.schemaBodyJson(schema)(res)

const noCtx: RequestCtx = { headers: {}, query: {} }
const adminCtx: RequestCtx = { headers: {}, query: {}, admin: true }

const app = () =>
  Mira.builder()
    .platform(NodePlatform)
    .database(PgliteDatabase({ dataDir: "memory://" }))
    .storage(LocalFileStorage({ directory: mkdtempSync(join(tmpdir(), "mira-pglite-e2e-")) }))
    .collections(collections)
    .migrations({ schemaTable: "pglite_e2e_collections", migrationsTable: "pglite_e2e_migrations" })
    .build()

const enabled = process.env["MIRA_PGLITE_E2E"] === "1"
const describeE2E = enabled ? describe : describe.skip

describeE2E("PGlite HTTP behavior", () => {
  it.live(
    "serves CRUD, filters, rules, auth, views, bulk, and cursor",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const ctx = yield* Layer.build(app().buildServiceLayer().pipe(Layer.provideMerge(NodeHttpServer.layerTest)))
          yield* Effect.gen(function* () {
            yield* Effect.flatMap(
              HttpRouter.toHttpEffect(HttpRouter.addAll(makeCollectionRouter(collections))),
              HttpServer.serveEffect()
            )

            const registered = yield* HttpClient.execute(
              HttpClientRequest.post("/api/collections/pglite_e2e_users").pipe(
                HttpClientRequest.bodyJsonUnsafe({
                  email: "pglite-e2e@example.com",
                  password: "correct-password",
                  passwordConfirm: "correct-password"
                })
              )
            )
            expect(registered.status).toBe(201)
            const user = yield* json(registered, AuthRecord)
            expect(user.password).toBeUndefined()

            const login = yield* HttpClient.execute(
              HttpClientRequest.post("/api/collections/pglite_e2e_users/auth-with-password").pipe(
                HttpClientRequest.bodyJsonUnsafe({ email: "pglite-e2e@example.com", password: "correct-password" })
              )
            )
            const loginBody = yield* json(login, LoginBody)
            const me = yield* HttpClient.execute(
              HttpClientRequest.get("/api/auth/me").pipe(
                HttpClientRequest.setHeader("Authorization", `Bearer ${loginBody.token}`)
              )
            )
            const meBody = yield* json(me, MeBody)
            expect(meBody.record.id).toBe(user.id)

            const createPost = (payload: Record<string, unknown>) =>
              HttpClient.execute(
                HttpClientRequest.post("/api/collections/pglite_e2e_posts").pipe(HttpClientRequest.bodyJsonUnsafe(payload))
              )

            const one = yield* createPost({ title: "one", published: true, views: 10, age: 18, author: user.id, secret: "hidden" })
            expect(one.status).toBe(201)
            const first = yield* json(one, PostItem)
            expect(first.secret).toBeUndefined()
            yield* createPost({ title: "two", published: false, views: 0, age: 9, author: user.id })
            yield* createPost({ title: "5", published: false, views: 5, age: 18 })

            const listed = yield* HttpClient.get("/api/collections/pglite_e2e_posts")
            const listBody = yield* json(listed, PostList)
            expect(listBody.items).toHaveLength(3)

            const filtered = yield* HttpClient.get(filterQuery("eq", "title", "one"))
            expect((yield* json(filtered, PostList)).items).toHaveLength(1)

            const sorted = yield* HttpClient.get("/api/collections/pglite_e2e_posts?sort=title&limit=1")
            const sortedBody = yield* json(sorted, PostList)
            expect(sortedBody.items[0]?.title).toBe("5")

            const bulk = yield* HttpClient.execute(
              HttpClientRequest.post("/api/collections/pglite_e2e_posts/bulk").pipe(
                HttpClientRequest.bodyJsonUnsafe({
                  records: [{ title: "bulk-a" }, { title: "bulk-b" }]
                })
              )
            )
            const bulkBody = yield* json(bulk, BulkBody)
            expect(bulkBody.records).toHaveLength(2)

            const locked = yield* HttpClient.execute(
              HttpClientRequest.post("/api/collections/pglite_e2e_locked").pipe(
                HttpClientRequest.bodyJsonUnsafe({ title: "denied" })
              )
            )
            expect([403, 422]).toContain(locked.status)

            const view = yield* HttpClient.get("/api/collections/pglite_e2e_view")
            const viewBody = yield* json(view, ViewList)
            expect(viewBody.items.length).toBeGreaterThan(0)
            expect(typeof viewBody.items[0]?.meta).toBe("string")

            const service = yield* CollectionService
            const ageRestricted = yield* service.list(AgePosts, null, 20, noCtx)
            expect(ageRestricted.items.some((row) => row["title"] === "two")).toBe(false)

            const sql = yield* SqlClient.SqlClient
            yield* sql.unsafe(`ALTER TABLE "pglite_e2e_posts" ALTER COLUMN "seqId" RESTART WITH 9007199254740993`)
            const big = yield* createPost({ title: "big", age: 18 })
            const bigBody = yield* json(big, IdResponse)
            const admin = yield* service.view(Posts, bigBody.id, adminCtx)
            expect(typeof admin["seqId"]).toBe("string")
            expect(admin["seqId"]).toBe("9007199254740993")

            const updated = yield* HttpClient.execute(
              HttpClientRequest.patch(`/api/collections/pglite_e2e_posts/${first.id}`).pipe(
                HttpClientRequest.bodyJsonUnsafe({ title: "one-updated" })
              )
            )
            expect(updated.status).toBe(200)
            const removed = yield* HttpClient.execute(
              HttpClientRequest.delete(`/api/collections/pglite_e2e_posts/${first.id}`)
            )
            expect(removed.status).toBe(204)
          }).pipe(Effect.provide(ctx))
        })
      ),
    240_000
  )
})
