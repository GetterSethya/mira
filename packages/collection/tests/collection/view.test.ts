import { describe, expect, it } from "vitest"

import { ViewCollectionConfigError } from "@/collection/errors.js"
import { Field } from "@/collection/field.js"
import type { AnyCollectionDef } from "@/collection/types.js"
import { validateViewFields, viewCollectionConfigError, ViewCollection } from "@/collection/view.js"

const capturedError = (run: () => void): unknown => {
  try {
    run()
    return undefined
  } catch (error) {
    return error
  }
}

describe("ViewCollection", () => {
  it("view collection schema", () => {
    const View = ViewCollection.define(
      "posts_with_author",
      "SELECT p.id, p.seqId, p.title, u.email as author_email FROM posts p JOIN users u ON p.user_id = u.id",
      {
        id: Field.text().view(),
        seqId: Field.integer().view(),
        title: Field.text().view(),
        authorEmail: Field.email().view()
      }
    )

    expect(View.schema).toEqual({
      "x-collection-kind": "view",
      "x-view-query": "SELECT p.id, p.seqId, p.title, u.email as author_email FROM posts p JOIN users u ON p.user_id = u.id",
      type: "object",
      properties: {
        id: { type: "string", "x-view-only": true },
        seqId: { type: "integer", "x-view-only": true },
        title: { type: "string", "x-view-only": true },
        authorEmail: { type: "string", format: "email", maxLength: 320, "x-view-only": true }
      },
      required: ["id", "seqId", "title", "authorEmail"]
    })
  })

  it("view collection has no x-indexes", () => {
    const View = ViewCollection.define("simple_view", "SELECT id, seqId, title FROM posts", {
      id: Field.text().view(),
      seqId: Field.integer().view(),
      title: Field.text().view()
    })
    expect(View.schema).not.toHaveProperty("x-indexes")
  })
})

describe("validateViewFields guard (used by ViewCollection.define())", () => {
  it("throws ViewCollectionConfigError when id is missing", () => {
    const error = capturedError(() =>
      validateViewFields("v", {
        seqId: Field.integer().view(),
        title: Field.text().view()
      })
    )
    expect(error).toBeInstanceOf(ViewCollectionConfigError)
    if (error instanceof ViewCollectionConfigError) {
      expect(error._tag).toBe("ViewCollectionConfigError")
      expect(error.collection).toBe("v")
      expect(error.field).toBe("id")
      expect(error.message).toContain('"id" must be declared with .view()')
    }
  })

  it("throws ViewCollectionConfigError when seqId is missing", () => {
    const error = capturedError(() =>
      validateViewFields("v", {
        id:    Field.text().view(),
        title: Field.text().view()
      })
    )
    expect(error).toBeInstanceOf(ViewCollectionConfigError)
    if (error instanceof ViewCollectionConfigError) {
      expect(error._tag).toBe("ViewCollectionConfigError")
      expect(error.collection).toBe("v")
      expect(error.field).toBe("seqId")
      expect(error.message).toContain('"seqId" must be declared with .view()')
    }
  })

  it("throws ViewCollectionConfigError when id is present but not .view()", () => {
    const error = capturedError(() =>
      validateViewFields("v", {
        id:    Field.text(),
        seqId: Field.integer().view()
      })
    )
    expect(error).toBeInstanceOf(ViewCollectionConfigError)
    if (error instanceof ViewCollectionConfigError) {
      expect(error._tag).toBe("ViewCollectionConfigError")
      expect(error.collection).toBe("v")
      expect(error.field).toBe("id")
    }
  })

  it("throws ViewCollectionConfigError when seqId is present but not .view()", () => {
    const error = capturedError(() =>
      validateViewFields("v", {
        id:    Field.text().view(),
        seqId: Field.integer()
      })
    )
    expect(error).toBeInstanceOf(ViewCollectionConfigError)
    if (error instanceof ViewCollectionConfigError) {
      expect(error._tag).toBe("ViewCollectionConfigError")
      expect(error.collection).toBe("v")
      expect(error.field).toBe("seqId")
    }
  })

  it("succeeds with valid id and seqId", () => {
    expect(() =>
      validateViewFields("active_posts", {
        id:    Field.text().view(),
        seqId: Field.integer().view()
      })
    ).not.toThrow()
  })
})

describe("viewCollectionConfigError", () => {
  const validView = ViewCollection.define("simple_view", "SELECT id, seqId FROM posts", {
    id: Field.text().view(),
    seqId: Field.integer().view()
  })

  it("accepts a valid view and non-view collections", () => {
    expect(viewCollectionConfigError(validView)).toEqual({ ok: true, value: undefined })
    const base: AnyCollectionDef = {
      ...validView,
      name: "posts",
      schema: { ...validView.schema, "x-collection-kind": "base" }
    }
    expect(viewCollectionConfigError(base)).toEqual({ ok: true, value: undefined })
  })

  it("reports the invalid id field and available details", () => {
    const invalid: AnyCollectionDef = {
      ...validView,
      schema: {
        ...validView.schema,
        properties: {
          ...validView.schema.properties,
          id: { ...validView.schema.properties["id"], "x-view-only": false }
        }
      }
    }
    const check = viewCollectionConfigError(invalid)
    expect(check.ok).toBe(false)
    if (!check.ok) {
      expect(check.error).toBeInstanceOf(ViewCollectionConfigError)
      expect(check.error._tag).toBe("ViewCollectionConfigError")
      expect(check.error.collection).toBe("simple_view")
      expect(check.error.field).toBe("id")
    }
  })

  it("reports seqId only after id is valid, and both invalid reports id", () => {
    const invalidSeq: AnyCollectionDef = {
      ...validView,
      schema: {
        ...validView.schema,
        properties: {
          ...validView.schema.properties,
          seqId: { ...validView.schema.properties["seqId"], "x-view-only": false }
        }
      }
    }
    const seqCheck = viewCollectionConfigError(invalidSeq)
    expect(seqCheck.ok).toBe(false)
    if (!seqCheck.ok) expect(seqCheck.error.field).toBe("seqId")

    const bothInvalid: AnyCollectionDef = {
      ...validView,
      schema: {
        ...validView.schema,
        properties: {
          ...validView.schema.properties,
          id: { ...validView.schema.properties["id"], "x-view-only": false },
          seqId: { ...validView.schema.properties["seqId"], "x-view-only": false }
        }
      }
    }
    const idCheck = viewCollectionConfigError(bothInvalid)
    expect(idCheck.ok).toBe(false)
    if (!idCheck.ok) expect(idCheck.error.field).toBe("id")
  })
})
