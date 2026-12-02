import { describe, it } from "@effect/vitest"
import { BaseCollection, Field } from "@gettersethya/mira-client"
import { Effect, Schema } from "effect"
import { expect } from "vitest"

import { defineRule, Mira } from "@/app/index.js"
import { SqliteDatabase } from "@/databases/sqlite.js"
import { NodePlatform } from "@/platforms/node.js"
import { LocalFileStorage } from "@/storage/index.js"

const Posts = BaseCollection.define("posts", {
  title: Field.text({ required: true })
})

const postsRules = defineRule(Posts, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public()
}))

const makeApp = () =>
  Mira.builder()
    .platform(NodePlatform)
    .database(SqliteDatabase({ filename: ":memory:" }))
    .storage(LocalFileStorage({ directory: "./tmp/test-web-handler" }))
    .collections([Posts])
    .rules([postsRules])
    .build()

const CreatedSchema = Schema.Struct({ id: Schema.String, title: Schema.String })
const decodeCreated = Schema.decodeUnknownSync(Schema.fromJsonString(CreatedSchema))

describe("MiraApp.buildWebHandler", () => {
  it.live("serves collection routes through a Request to Response handler", () =>
    Effect.gen(function* () {
      const { handler, dispose } = makeApp().buildWebHandler({
        routerFeatures: {
          auth: false,
          files: false,
          emailAuth: false,
          adminRoutes: false,
          telemetryRoutes: false
        }
      })

      const empty = yield* Effect.promise(() =>
        handler(new Request("https://app.local/api/collections/posts"))
      )
      expect(empty.status).toBe(200)

      const created = yield* Effect.promise(() =>
        handler(
          new Request("https://app.local/api/collections/posts", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: '{"title":"from the web handler"}'
          })
        )
      )
      expect(created.status).toBe(201)
      const record = decodeCreated(yield* Effect.promise(() => created.text()))
      expect(record.title).toBe("from the web handler")

      const list = yield* Effect.promise(() =>
        handler(new Request("https://app.local/api/collections/posts"))
      )
      const listBody = yield* Effect.promise(() => list.text())
      expect(listBody).toContain("from the web handler")

      const schema = yield* Effect.promise(() =>
        handler(new Request("https://app.local/api/_schema"))
      )
      expect(schema.status).toBe(404)

      const files = yield* Effect.promise(() =>
        handler(new Request("https://app.local/api/files/token", { method: "POST" }))
      )
      expect(files.status).toBe(404)

      const me = yield* Effect.promise(() =>
        handler(new Request("https://app.local/api/auth/me"))
      )
      expect(me.status).toBe(404)

      yield* Effect.promise(() => dispose())
    })
  )

  it.live("mounts admin and auth routes by default", () =>
    Effect.gen(function* () {
      const { handler, dispose } = makeApp().buildWebHandler()

      const schema = yield* Effect.promise(() =>
        handler(new Request("https://app.local/api/_schema"))
      )
      expect(schema.status).toBe(401)

      const me = yield* Effect.promise(() =>
        handler(new Request("https://app.local/api/auth/me"))
      )
      expect(me.status).toBe(401)

      yield* Effect.promise(() => dispose())
    })
  )
})
