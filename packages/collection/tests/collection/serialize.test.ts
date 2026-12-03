import { describe, expect, it } from "vitest"

import { Field } from "@/collection/field.js"
import { Index } from "@/collection/index-builder.js"
import { toJSONSchema } from "@/collection/serialize.js"
import type { AnyCollectionDef, FieldDef } from "@/collection/types.js"

const ID_PROPERTY = { type: "string", "x-system": true, "x-generated": true }
const SEQID_PROPERTY = { type: "integer", "x-kind": "seqId", "x-system": true, "x-hidden": true, "x-generated": true }

describe("serialize", () => {
  it("auto-injects id as system primary key before seqId", () => {
    const schema = toJSONSchema("base", "posts", { title: Field.text() }, {})
    const keys = Object.keys(schema.properties)
    expect(schema.properties.id).toEqual(ID_PROPERTY)
    expect(schema.properties.seqId).toEqual(SEQID_PROPERTY)
    expect(keys.indexOf("id")).toBe(0)
    expect(keys.indexOf("seqId")).toBe(1)
    expect(schema.required).not.toContain("id")
    expect(schema.required).not.toContain("seqId")
  })

  it("system fields id and seqId are not indexed", () => {
    const schema = toJSONSchema("base", "posts", { title: Field.text() }, {})

    expect(schema.required).toEqual(["title"])
    expect(schema).not.toHaveProperty("x-indexes")
  })

  it("text field with maxLength", () => {
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        title: Field.text({ maxLength: 200 })
      },
      {}
    )

    expect(schema.properties.title).toEqual({ type: "string", maxLength: 200 })
    expect(schema.required).toContain("title")
  })

  it("field with default is not required", () => {
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        published: Field.boolean({ default: false })
      },
      {}
    )

    expect(schema.required).toBeUndefined()
  })

  it("serializes defaults for every literal-capable field kind", () => {
    const Users: AnyCollectionDef = {
      name: "users",
      fields: {},
      schema: {
        "x-collection-kind": "base",
        type: "object",
        properties: {}
      }
    }
    const schema = toJSONSchema(
      "base",
      "defaults",
      {
        title: Field.text({ default: "untitled" }),
        status: Field.literalText({ literal: ["draft", "published"], default: "draft" }),
        rating: Field.number({ default: 1.5 }),
        views: Field.integer({ default: 0 }),
        published: Field.boolean({ default: false }),
        author: Field.email({ default: "a@b.co" }),
        day: Field.date({ default: "2026-01-01" }),
        cover: Field.file({ default: "cover.png" }),
        owner: Field.relation(Users, { default: "u1" })
      },
      {}
    )

    expect(schema.properties.title.default).toBe("untitled")
    expect(schema.properties.status.default).toBe("draft")
    expect(schema.properties.rating.default).toBe(1.5)
    expect(schema.properties.views.default).toBe(0)
    expect(schema.properties.published.default).toBe(false)
    expect(schema.properties.author.default).toBe("a@b.co")
    expect(schema.properties.day.default).toBe("2026-01-01")
    expect(schema.properties.cover.default).toBe("cover.png")
    expect(schema.properties.owner.default).toBe("u1")
    expect(schema.required).toBeUndefined()
  })

  it("keeps falsy and null defaults", () => {
    const schema = toJSONSchema(
      "base",
      "falsy",
      {
        empty: Field.text({ default: "" }),
        count: Field.integer({ default: 0 }),
        enabled: Field.boolean({ default: false }),
        cleared: Field.text({ default: null })
      },
      {}
    )

    expect(schema.properties.empty.default).toBe("")
    expect(schema.properties.count.default).toBe(0)
    expect(schema.properties.enabled.default).toBe(false)
    expect(schema.properties.cleared.default).toBeNull()
  })

  it("does not serialize defaults for json or seqId", () => {
    // Serializer-only fixtures; this schema is never migrated.
    const schema = toJSONSchema(
      "base",
      "unsupported",
      {
        payload: Field.json({ default: { a: 1 } }),
        ordinal: Field.seqId({ default: 7 })
      },
      {}
    )

    expect(schema.properties.payload).not.toHaveProperty("default")
    expect(schema.properties.ordinal).not.toHaveProperty("default")
  })

  it("keeps the boolean 0/1 and recognized string runtime forms", () => {
    const zero: FieldDef = { _tag: "FieldDef", kind: "boolean", default: 0 }
    const one: FieldDef = { _tag: "FieldDef", kind: "boolean", default: 1 }
    const stringTrue: FieldDef = { _tag: "FieldDef", kind: "boolean", default: "true" }
    const stringZero: FieldDef = { _tag: "FieldDef", kind: "boolean", default: "0" }
    const invalid: FieldDef = { _tag: "FieldDef", kind: "boolean", default: "yes" }
    const schema = toJSONSchema(
      "base",
      "boolean-coercion",
      { zero, one, stringTrue, stringZero, invalid },
      {}
    )

    expect(schema.properties.zero.default).toBe(0)
    expect(schema.properties.one.default).toBe(1)
    expect(schema.properties.stringTrue.default).toBe("true")
    expect(schema.properties.stringZero.default).toBe("0")
    expect(schema.properties.invalid).not.toHaveProperty("default")
  })

  it("drops defaults that do not match the field kind", () => {
    const Users: AnyCollectionDef = {
      name: "users",
      fields: {},
      schema: {
        "x-collection-kind": "base",
        type: "object",
        properties: {}
      }
    }
    const schema = toJSONSchema(
      "base",
      "invalid-defaults",
      {
        text: Field.text({ default: { a: 1 } }),
        email: Field.email({ default: 42 }),
        date: Field.date({ default: 0 }),
        relation: Field.relation(Users, { default: 42 }),
        file: Field.file({ default: 42 }),
        count: Field.integer({ default: 1.5 }),
        rating: Field.number({ default: "1.5" })
      },
      {}
    )

    for (const name of ["text", "email", "date", "relation", "file", "count", "rating"]) {
      expect(schema.properties[name]).not.toHaveProperty("default")
    }
  })

  it("keeps a default on a view-only property", () => {
    const schema = toJSONSchema(
      "view",
      "v",
      {
        id: Field.text().view(),
        seqId: Field.integer().view(),
        note: Field.text({ default: "x" }).view()
      },
      { viewQuery: "SELECT id, seqId, note FROM items" }
    )

    expect(schema.properties.note).toMatchObject({ default: "x", "x-view-only": true })
  })

  it("field with required:false is not required", () => {
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        title: Field.text(),
        content: Field.text({ required: false })
      },
      {}
    )

    expect(schema.required).toEqual(["title"])
    expect(schema.required).not.toContain("content")
  })

  it("unique field produces x-indexes entry, not property annotation", () => {
    const schema = toJSONSchema(
      "base",
      "users",
      {
        email: Field.email({ unique: true })
      },
      {}
    )

    expect(schema["x-indexes"]).toEqual([{ fields: ["email"], unique: true }])
    expect(schema.properties.email).not.toHaveProperty("x-unique")
  })

  it("indexed field produces x-indexes entry", () => {
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        status: Field.text({ indexed: true })
      },
      {}
    )

    expect(schema["x-indexes"]).toEqual([{ fields: ["status"], unique: false }])
  })

  it("collection-level indexes merged after field-level", () => {
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        status: Field.text({ indexed: true }),
        userId: Field.text()
      },
      {
        indexes: [Index.unique("userId", "status")]
      }
    )

    expect(schema["x-indexes"]).toEqual([
      { fields: ["status"], unique: false },
      { fields: ["userId", "status"], unique: true }
    ])
  })

  it("name inferred from object key", () => {
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        myTitle: Field.text()
      },
      {}
    )

    expect(schema.properties).toHaveProperty("myTitle")
  })

  it("relation field", () => {
    const Users: AnyCollectionDef = {
      name: "users",
      fields: {},
      schema: {
        "x-collection-kind": "base",
        type: "object",
        properties: {}
      }
    }
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        userId: Field.relation(Users)
      },
      {}
    )

    expect(schema.properties.userId).toEqual({
      type: "string",
      "x-kind": "relation",
      maxLength: 320,
      "x-collection": "users",
      "x-field": "id"
    })
  })

  it("json field has no type", () => {
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        tags: Field.json()
      },
      {}
    )

    expect(schema.properties.tags).toEqual({ "x-kind": "json" })
    expect(schema.properties.tags).not.toHaveProperty("type")
  })

  it("literalText field serializes x-kind and x-literal", () => {
    const schema = toJSONSchema(
      "base",
      "users",
      {
        role: Field.literalText({ literal: ["admin", "agent"] })
      },
      {}
    )

    expect(schema.properties.role).toEqual({
      type: "string",
      "x-kind": "literalText",
      "x-literal": ["admin", "agent"]
    })
  })

  it("literalText field with .view() adds x-view-only", () => {
    const schema = toJSONSchema("view", "v", {
      id: Field.text().view(),
      seqId: Field.integer().view(),
      role: Field.literalText({ literal: ["a", "b"] }).view()
    }, { viewQuery: "SELECT id, seqId, role FROM users" })

    expect(schema.properties.role["x-view-only"]).toBe(true)
    expect(schema.properties.role["x-kind"]).toBe("literalText")
    expect(schema.properties.role["x-literal"]).toEqual(["a", "b"])
  })

  it("round-trip through toJSONSchema preserves x-literal", () => {
    const schema = toJSONSchema("base", "t", {
      status: Field.literalText({ literal: ["draft", "published", "archived"] })
    }, {})

    expect(schema.properties.status["x-literal"]).toEqual(["draft", "published", "archived"])
    expect(schema.properties.status["x-kind"]).toBe("literalText")
    expect(schema.properties.status.type).toBe("string")
  })

  it("date field produces x-kind date", () => {
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        createdAt: Field.date()
      },
      {}
    )

    expect(schema.properties.createdAt).toEqual({ type: "string", "x-kind": "date", maxLength: 64 })
  })

  it("email field produces format email", () => {
    const schema = toJSONSchema(
      "base",
      "posts",
      {
        author: Field.email()
      },
      {}
    )

    expect(schema.properties.author).toEqual({ type: "string", format: "email", maxLength: 320 })
  })

  it("no x-rules key when no rules", () => {
    const schema = toJSONSchema("base", "posts", {}, {})
    expect(schema).not.toHaveProperty("x-rules")
  })

  it("viewOnly field produces x-view-only in serialized property", () => {
    const usersColl: AnyCollectionDef = { name: "users", fields: {}, schema: { "x-collection-kind": "base", type: "object", properties: {} } }
    const schema = toJSONSchema("view", "active_posts", {
      id:       Field.text().view(),
      seqId:    Field.integer().view(),
      title:    Field.text().view(),
      authorId: Field.relation(usersColl).view()
    }, { viewQuery: "SELECT * FROM posts" })

    expect(schema.properties.id["x-view-only"]).toBe(true)
    expect(schema.properties.seqId["x-view-only"]).toBe(true)
    expect(schema.properties.title["x-view-only"]).toBe(true)
    expect(schema.properties.authorId["x-view-only"]).toBe(true)
  })

  it("view collection does not inject system id/seqId when not declared", () => {
    const schema = toJSONSchema("view", "active_posts", {
      title: Field.text().view()
    }, { viewQuery: "SELECT title FROM posts" })

    expect(schema.properties).not.toHaveProperty("id")
    expect(schema.properties).not.toHaveProperty("seqId")
    expect(schema.properties.title["x-view-only"]).toBe(true)
  })

  it("base collection system id/seqId do not have x-view-only", () => {
    const schema = toJSONSchema("base", "posts", {
      title: Field.text()
    }, {})

    expect(schema.properties.title).not.toHaveProperty("x-view-only")
    expect(schema.properties.id).not.toHaveProperty("x-view-only")
    expect(schema.properties.seqId).not.toHaveProperty("x-view-only")
  })

  it("hidden field produces x-hidden in serialized property", () => {
    const schema = toJSONSchema("base", "posts", {
      title: Field.text(),
      secret: Field.text({ hidden: true })
    }, {})

    expect(schema.properties.secret).toEqual({ type: "string", "x-hidden": true })
    expect(schema.properties.title).not.toHaveProperty("x-hidden")
  })

  it("hidden flag survives .view() alongside x-view-only", () => {
    const schema = toJSONSchema("view", "v", {
      id: Field.text().view(),
      seqId: Field.integer().view(),
      secret: Field.text({ hidden: true }).view()
    }, { viewQuery: "SELECT id, seqId, secret FROM posts" })

    expect(schema.properties.secret["x-hidden"]).toBe(true)
    expect(schema.properties.secret["x-view-only"]).toBe(true)
  })
})
