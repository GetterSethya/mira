import type { ApiCollectionSchema } from "@gettersethya/mira-client"

export const users: ApiCollectionSchema = {
  name: "users",
  kind: "auth",
  required: ["email", "password", "displayName"],
  indexes: [{ fields: ["email"], unique: true }],
  fields: {
    id: { type: "string", "x-system": true, "x-generated": true },
    seqId: { type: "integer", "x-kind": "seqId", "x-system": true, "x-hidden": true, "x-generated": true },
    email: { type: "string", format: "email", "x-system": true },
    password: { type: "string", "x-system": true, "x-hidden": true, "x-kind": "password" },
    emailVerified: { type: "boolean", "x-system": true, default: false },
    displayName: { type: "string", maxLength: 100 },
    created: { type: "string", "x-system": true, "x-generated": true },
    updated: { type: "string", "x-system": true, "x-generated": true }
  }
}

export const posts: ApiCollectionSchema = {
  name: "posts",
  kind: "base",
  required: ["title", "authorId"],
  indexes: [{ fields: ["published"], unique: false }],
  fields: {
    id: { type: "string", "x-system": true, "x-generated": true },
    seqId: { type: "integer", "x-kind": "seqId", "x-system": true, "x-hidden": true, "x-generated": true },
    title: { type: "string", maxLength: 200 },
    body: { type: "string" },
    published: { type: "boolean", default: false },
    authorId: { type: "string", "x-kind": "relation", "x-collection": "users", "x-field": "id" },
    cover: { type: "string", "x-kind": "file", "x-maxSize": 5242880, "x-mimeTypes": ["image/*"] },
    created: { type: "string", "x-system": true, "x-generated": true },
    updated: { type: "string", "x-system": true, "x-generated": true }
  }
}

export const publishedPosts: ApiCollectionSchema = {
  name: "published_posts",
  kind: "view",
  viewQuery:
    "SELECT p.id, CAST(ROW_NUMBER() OVER (ORDER BY p.seqId) AS INTEGER) AS seqId, p.title FROM posts p WHERE p.published = 1",
  fields: {
    id: { type: "string", "x-view-only": true },
    seqId: { type: "integer", "x-kind": "seqId", "x-view-only": true },
    title: { type: "string", "x-view-only": true }
  }
}
