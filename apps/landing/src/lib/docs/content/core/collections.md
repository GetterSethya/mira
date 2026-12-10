Declare a collection once in TypeScript and Mira derives its table, routes, and validation from that definition. The serialized JSON Schema is the source of truth on the server, so the same definition drives storage, access checks, and responses. This page covers the three collection kinds, their options, indexes, and relations; every field builder and its annotations live on [Fields](/docs/core/fields/).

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

`BaseCollection.define(name, fields)` returns a builder for a physical table with full create, read, update, and delete support. Use it for the records your app owns. You supply only your own fields, because `id` and `seqId` are rejected in the field map and the system set is injected for you.

`AuthCollection.define(name, extraFields)` adds `email`, `emailVerified`, and a hidden, write-only `password` to that same base shape, plus a unique index on `email`. Only the extra fields are yours, and every system field name is rejected in `extraFields`. Auth collections are base collections at runtime, so full CRUD, rules, and indexes apply. See [Auth](/docs/core/auth/) for passwords, login, and sessions.

### View collections

`ViewCollection.define(name, query, fields)` returns a read-only collection backed by a raw SQL query. Use it to expose a join or projection without duplicating rows. It has no physical table of its own and no `.indexes()` call, and the migrator turns the query into a SQL `VIEW`. Writes fail with `405`, and its rule map accepts only `list` and `view`.

A view collection requires `id` and `seqId` in its field map, both declared with `.view()`. `define()` throws if either is missing or declared without it, so list exactly the columns your query returns. `id` must be unique per row, and `seqId` must be a monotonic integer per row because it drives cursor pagination. Filters, sort, `select`, and `expand` work as they do for a physical table.

## Collection options

Base and auth builders chain `.indexes((I) => [...])` to add collection-level indexes, and the callback is typed to the field names the collection defines. Auth collections add their own unique index on `email` on top of what you pass. View collections have no indexes.

`AuthCollection.define` takes an optional third argument whose `email` key opts into the email flows: `verification`, `loginAlerts`, `loginOtp`, `passwordless`, and `emailChange`. Every flag defaults to off. The flags, the routes, and the transport are on [Auth](/docs/core/auth/) and [Email](/docs/operations/email/).

Rules are not a definition option. `defineRule` returns a binding that you pass to `.rules([...])` on `Mira.builder()`, and the builder merges each binding into the collection schema as `x-rules` at build time. The builder rejects a second binding for the same collection and throws when a binding names a collection that is not in `.collections([...])`. The expressions themselves are on [Access rules](/docs/core/rules/).

## Indexes

There are two ways to declare an index. Field-level flags are shorthand for a single-column index:

```ts
slug: Field.text({ unique: true }),
author: Field.relation(Users, { indexed: true }),
```

Collection-level indexes use the typed `I` callback, for example `.indexes((I) => [I.on("status"), I.unique("author", "slug")])`. The callback accepts only field names that exist on the collection. `Index.on(...fields)` makes a non-unique index and `Index.unique(...fields)` makes a unique one, and composite column order matters.

The flags and the callback both end up in the same serialized index list, so `unique` and `indexed` never appear on a property. They are TypeScript-only options that normalize into `x-indexes` during serialization. Field-level details are on [Fields](/docs/core/fields/#index-flags); to confirm an index, check the collection's index list, not the property. Auth collections already carry a unique index on `email`, and view collections have no indexes.

## Relations

`Field.relation(Target, { field })` stores another collection's field value, defaulting to the target's `id`. At call time it resolves the target collection by name, and only the target collection name and target field survive into the serialized form. The collection object itself is a compile-time phantom used to type `expand` results. Relation values are validated as strings on write, and `expand` joins the target record at read time, subject to the target's `view` rule.

```ts
author: Field.relation(Users), // stores users.id
ownerEmail: Field.relation(Users, { field: "email" }),
```

Expansion joins the target's `id` column. A relation declared with a different target field stores and validates that value but is not expanded by the current join, so use the related record's `id` when you need `expand`.

## The generated table

At boot Mira serializes each collection definition, stores it in the `_collections` table, and the migrator creates or updates the physical table or SQL view from the field map. A base or auth table always has `id`, `seqId`, `created`, and `updated` columns without you declaring them; a view is the query you supplied. Field annotations, defaults, and required rules are on [Fields](/docs/core/fields/).

Serialization writes the collection-level annotations for you: `x-collection-kind` (`"base"`, `"auth"`, or `"view"`), `x-indexes`, `x-rules`, `x-auth`, and `x-view-query`. You never write `x-*` keys yourself. `GET /api/_schema` is admin-gated and returns a normalized view of each collection (top-level `kind`, `fields`, `indexes`, `rules`, `viewQuery`), so do not assume the raw `x-*` names appear there unchanged. Inspect the endpoint's response instead. The [HTTP API reference](/docs/reference/http-api/) lists that route and the generated collection routes.

Keep collection definitions in a module that both the server and the client import, and keep rules in a module that only the server imports. A definition carries only data (names, fields, options), so a frontend can import it to type its client calls. `defineRule` ships in `@gettersethya/mira`, which is server-only (Node and Bun) and must never reach a browser bundle.

## Continue

- [Fields](/docs/core/fields/): every builder, option, and serialized annotation in detail.
- [Access rules](/docs/core/rules/): decide which callers may read or write a row.
- [Auth](/docs/core/auth/): cover the credential lifecycle of an auth collection.
- [Querying and pagination](/docs/core/querying/): filter, sort, and page records with the `seqId` cursor.
- [Migrations](/docs/database/migrations/): apply definition changes to a live database without hand-written migration files.
