# @gettersethya/mira-collection

[![npm](https://img.shields.io/npm/v/@gettersethya/mira-collection)](https://www.npmjs.com/package/@gettersethya/mira-collection)

> **Early pre-alpha.** Breaking changes may occur without notice.

Collection definitions, filter DSL, and access rule builder for [Mira](https://github.com/gettersethya/mira). Shared between server and client — isomorphic, no runtime dependencies beyond `effect`.

**Documentation:** https://gettersethya.github.io/mira/docs/core/collections/

## Installation

```bash
npm install @gettersethya/mira-collection effect
# or
pnpm add @gettersethya/mira-collection effect
```

## Collection types

### Base collection

Standard CRUD collection. System fields `id`, `seqId`, `created`, and `updated` are added automatically.

```typescript
import { BaseCollection, Bytes, Field } from "@gettersethya/mira-collection"

export const Posts = BaseCollection.define("posts", {
  title:     Field.text({ maxLength: 200 }),
  slug:      Field.text({ unique: true }),
  content:   Field.text(),
  published: Field.boolean({ default: false }),
  authorId:  Field.relation(Users),
  thumbnail: Field.file({ maxSize: Bytes.fromMB(5), mimeTypes: ["image/*"] }),
})
.indexes((I) => [
  I.on("authorId"),
  I.unique("slug"),
])
```

### Auth collection

Adds `email`, `password` (hashed with scrypt on create/update), and `emailVerified` system fields. Exposes an `authWithPassword` endpoint.

```typescript
import { AuthCollection, Field } from "@gettersethya/mira-collection"

export const Users = AuthCollection.define("users", {
  displayName: Field.text(),
  username:    Field.text({ unique: true }),
  role:        Field.text({ default: "user" }),
})
```

The Mira collection service rejects a zero-length `password` on create with `422` and the issue `password: must not be empty`, and it requires a matching `passwordConfirm` for non-admin, non-internal creates. An empty `password` on update is dropped so a blank edit form keeps the stored hash. These checks live in the collection service; `@gettersethya/mira-collection` only defines the collection and its fields.

### View collection

Read-only, backed by a SQL `VIEW`. Supports `list` and `view` access rules. Every field must be marked `.view()`.

```typescript
import { Field, ViewCollection } from "@gettersethya/mira-collection"

export const PostsWithAuthors = ViewCollection.define(
  "posts_with_authors",
  `SELECT p.id, p.seqId, p.title, u.displayName AS authorName
   FROM posts p LEFT JOIN users u ON p.authorId = u.id`,
  {
    id:         Field.text().view(),
    seqId:      Field.integer().view(),
    title:      Field.text().view(),
    authorName: Field.text().view(),
  }
)
```

Rules for collections are defined server-side using `defineRule()` from `@gettersethya/mira`.

## Type inference

The record and input inference types are exported from `@gettersethya/mira-collection`, so no
server or client package is required to derive TypeScript types from a collection definition.

```typescript
import type { InferRecord, InferCreateInput, InferMutationInput } from "@gettersethya/mira-collection"
import { Posts } from "./collections.js"

type Post    = InferRecord<typeof Posts>         // full record incl. system fields
type NewPost = InferCreateInput<typeof Posts>    // create input, no system fields
type Edit    = InferMutationInput<typeof Posts>  // mutation input; file fields are File | Blob
```

Also exported: `RelationKeys`, `FileKeys`, `WithExpand`, `CollectionKind`, `CreateInput`,
`UpdateInput`, `AuthCreateInput`, `AuthUpdateInput`, `RegisterInput`, and `AnyAuthCollectionDef`.

## Field types

```typescript
Field.text({ minLength?, maxLength?, unique?, indexed?, required?, default? })
Field.literalText({ literal: ["a", "b"], default? })
Field.email()
Field.integer({ min?, max?, unique?, indexed?, default? })
Field.number({ min?, max? })
Field.boolean({ default? })
Field.date()
Field.json()
Field.file({ maxSize?, mimeTypes?, protected? })
Field.relation(Collection)

// File size helpers
Bytes.fromKB(n)
Bytes.fromMB(n)
Bytes.fromGB(n)
Bytes.fromTB(n)
```

Every field also accepts `name` (override the column name), `required`, `default`,
`hidden` (strip from non-admin responses and reject in `select`), `unique`, `indexed`,
and `error` (a callback that maps a constraint kind to a custom validation message).
A field is required unless `required: false` or a `default` is set. `Field.date` stores
the provided string as-is; it does not parse or validate ISO 8601. `Field.file({ protected: true })`
requires a short-lived file token to download.

## Relations

`Field.relation(Target, { field })` stores another collection's field value, defaulting to
the target's `id`. Only the target collection name and target field are serialized. `expand`
joins the target's `id`; a relation declared with a different target field stores and
validates that value, but is not expanded by the current join.

```typescript
author: Field.relation(Users)                     // stores users.id
ownerEmail: Field.relation(Users, { field: "email" })
```

## Indexes

```typescript
// Field-level (single column)
Field.text({ unique: true })   // unique index
Field.text({ indexed: true })  // non-unique index

// Callback (composite or explicit)
.indexes((I) => [
  I.on("authorId"),                 // non-unique
  I.on("authorId", "published"),    // composite
  I.unique("slug"),                 // unique constraint
  I.unique("teamId", "userId"),     // composite unique
])
```

## Rules

Rules are evaluated server-side on every request. A missing key means **deny all** for that action.

`manage` is available on auth collections only and is additive: it never bypasses the
base create/update rule, but a matching manager may set `email`/`emailVerified` and
change a password without `oldPassword`. It has no effect on `list`, `view`, or `delete`.

```typescript
Rule.public()                                        // allow all
R.authId(Users).neq(R.literal(""))                  // logged-in users only
R.field("ownerId").eq(R.authId(Users))              // owner-only
R.field("role").in(R.literal(["admin", "mod"]))     // role check
R.auth(Users, "role").eq(R.literal("admin"))        // check a field on the auth record
Rule.not(R.field("archived").eq(R.literal(true)))   // negation
Rule.or(R.field("isPublic").eq(R.literal(true)), R.field("ownerId").eq(R.authId(Users)))
Rule.and(R.field("published").eq(R.literal(true)), R.field("ownerId").eq(R.authId(Users)))

// Date arithmetic
R.field("created").gte(Rule.dateAdd(Rule.now(), -30, "day"))

// Request values (header, query param, or body field)
Rule.request("header", "x-api-key").eq(R.literal("secret"))

// Subquery membership check
Rule.subquery(Members, "teamId").where(R.field("userId").eq(R.authId(Users)))
```

## Filters

Used in client queries. Type-checked against the collection's field types.

```typescript
f.field("published").eq(true)
f.field("viewCount").gte(100)
f.field("status").in(["draft", "published"])
f.field("title").like("%effect%")
f.field("deletedAt").null()
f.field("price").between(10, 100)

f.and(f.field("published").eq(true), f.field("viewCount").gte(100))
f.or(f.field("category").eq("tech"), f.field("category").eq("science"))
f.not(f.field("archived").eq(true))
```

## More

See the [Mira root README](https://github.com/gettersethya/mira) for full documentation.
