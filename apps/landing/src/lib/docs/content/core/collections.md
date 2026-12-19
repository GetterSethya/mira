Declare a collection once in TypeScript and Mira derives its table, routes, and validation from that definition. The serialized JSON Schema is authoritative on the server, so the same definition sets storage, access checks, and responses.

This page covers the three collection kinds, their options, and the table each one generates. Field builders are on [Fields](/docs/core/fields/), and indexes and relations are on [Indexes and relations](/docs/core/indexes-relations/).

## Collection kinds

```ts
import { BaseCollection, Field } from "@gettersethya/mira"

const Articles = BaseCollection.define("articles", {
  title: Field.text({ minLength: 1, maxLength: 200 }),
  status: Field.literalText({
    literal: ["draft", "published"],
    default: "draft",
  }),
  published: Field.boolean({ default: false }),
})
```

The three kinds:

| Kind | Use | Shape |
|---|---|---|
| Base | Records your app owns | Full CRUD; system fields injected. |
| Auth | Users | Base plus `email`, `password`, and `emailVerified`; unique `email` index. |
| View | Read-only query | No table or indexes; requires `id` and `seqId` with `.view()`. |

`BaseCollection.define(name, fields)` is the base builder. You supply only your own fields, because `id` and `seqId` are rejected in the field map and the system set is injected for you.

`AuthCollection.define(name, extraFields)` adds a hidden, write-only `password` and a unique index on `email`. Only the extra fields are yours, and every system field name is rejected in `extraFields`. Auth collections are base collections at runtime, so full CRUD, rules, and indexes apply. See [Auth](/docs/core/auth/) for passwords, login, and sessions.

### View collections

`ViewCollection.define(name, query, fields)` returns a read-only collection backed by a raw SQL query. Use it to expose a join or projection without duplicating rows.

The migrator turns the query into a SQL `VIEW`. Writes fail with `405`, and its rule map accepts only `list` and `view`.

A view collection requires `id` and `seqId` in its field map, both declared with `.view()`. `define()` throws if either is missing or declared without it, so list exactly the columns your query returns.

`id` must be unique per row. `seqId` must be a monotonic integer per row because it sets the cursor order. Filters, sort, `select`, and `expand` work as they do for a physical table.

## Collection options

Base and auth builders chain `.indexes(...)`; [Indexes and relations](/docs/core/indexes-relations/) owns the flags, callback, and composite order.

`AuthCollection.define` takes an optional third argument for email flows. [Email](/docs/email/) owns the flags, routes, and transport.

Rules attach outside the definition. [Access rules](/docs/core/rules/) owns `.rules([...])`, the schema merge, and the duplicate and unknown-collection errors.

## The generated table

At boot Mira serializes each collection definition, stores it in the `_collections` table, and the migrator creates or updates the physical table or SQL view from the field map.

A base or auth table always has `id`, `seqId`, `created`, and `updated` columns without you declaring them; a view is the query you supplied. Field annotations, defaults, and required rules are on [Fields](/docs/core/fields/).

Serialization writes the collection-level annotations for you: `x-collection-kind` (`"base"`, `"auth"`, or `"view"`), `x-indexes`, `x-auth`, and `x-view-query`. A rule binding adds `x-rules` when the app assembles the collection set. Mira writes every `x-*` key.

### Schema endpoint

`GET /api/_schema` is admin-gated and returns a normalized view of each collection with top-level `kind`, `fields`, `indexes`, `rules`, and `viewQuery`. The [HTTP API reference](/docs/reference/http-api/) lists that route and the generated collection routes.

## Module placement

Keep collection definitions in a module that both the server and the client import, and keep rules in a module that only the server imports.

A definition contains only data (names, fields, options), so a frontend can import it to type its client calls. `defineRule` ships in `@gettersethya/mira` and `@gettersethya/mira/browser`. Keep the server package out of page bundles; workers import the browser subpath.

## Continue

- [Fields](/docs/core/fields/): every builder, option, and serialized annotation in detail.
- [Indexes and relations](/docs/core/indexes-relations/): single-column, composite, and unique indexes, plus relation expansion.
- [Access rules](/docs/core/rules/): decide which callers may read or write a row.
- [Auth](/docs/core/auth/): cover the credential lifecycle of an auth collection.
- [Querying and pagination](/docs/core/querying/): filter, sort, and page records with the `seqId` cursor.
- [Migrations](/docs/database/migrations/): apply definition changes to a live database without hand-written migration files.
