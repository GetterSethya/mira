Declare a collection once in TypeScript and Mira derives its table, routes, and validation from that definition. The serialized JSON Schema is the source of truth on the server, so the same definition drives storage, access checks, and responses.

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

## Fields, indexes, and relations

### Fields

`Field.*` builders return a `FieldDef`. Every builder except `Field.seqId` also exposes `.view()`, which marks a field a view query produces rather than a table column. `Field.seqId` has no `.view()` because it is always a system-managed physical column.

| Builder | Value | Kind-specific options |
|---|---|---|
| `Field.text` | string | `minLength`, `maxLength` |
| `Field.literalText` | string union | `literal` (required) |
| `Field.number` | number | `min`, `max` |
| `Field.integer` | integer | `min`, `max` |
| `Field.boolean` | boolean | none |
| `Field.date` | string | none. Stored as provided, not parsed as a date |
| `Field.email` | email string | none. Format validated |
| `Field.json` | arbitrary JSON | none. Serialized by the server |
| `Field.file` | filename string | `maxSize`, `mimeTypes`, `protected` |
| `Field.relation` | target record value | `field` (defaults to `"id"`) |
| `Field.seqId` | integer | system-managed, no `.view()` |

The shared options are `name` (override the column name), `required`, `default`, `hidden`, `unique`, `indexed`, and `error` (a callback that maps a constraint kind to your own validation message). A field is required unless `required: false` or a `default` is set. `hidden: true` keeps the field out of non-admin responses and out of `select` at the type level. Do not combine `required: true` with a `default`, because the default makes the field optional and the pair is contradictory.

A default is written into the collection JSON Schema and becomes the column default when its value matches the field kind. It applies when a create or bulk-create omits the field, and the response contains the value because the server writes it into the inserted row. An explicit value or `null` is not replaced. A hidden field's default is written but stripped from non-admin responses, and a value that a trigger or an external writer changes after insert appears only on a later view. A default does not rewrite existing rows. Adding or changing only a default on an existing collection is a non-destructive migration. See [Migrations](/docs/database/migrations/) for how definition changes reach a live database.

`Field.json` and `Field.seqId` do not serialize a default. A JSON field that sets one is still optional on create, but the database does not apply the value, and a default whose value does not match the field kind is ignored the same way. A default on a view field is only an annotation and does not create a column. Removing a default without `required: false` makes the field required, which is a destructive change.

A create or bulk-create response returns the fields you submitted, the declared defaults that are visible to the caller, `id`, `created`, and `updated`. It does not re-read the row, so a value changed by a trigger or an external writer appears on the next view or list.

Use `Bytes.fromKB`, `fromMB`, `fromGB`, or `fromTB` for `maxSize`. They resolve to plain byte numbers. A file field stores the filename only, with the bytes in your configured storage backend, and `protected: true` requires a short-lived file token when the file is served. See [Files](/docs/core/files/) for the upload and serving rules.

### Indexes

There are two ways to declare an index. Field-level flags are shorthand for a single-column index:

```ts
slug: Field.text({ unique: true }),
author: Field.relation(Users, { indexed: true }),
```

Collection-level indexes use the typed `I` callback, for example `.indexes((I) => [I.on("status"), I.unique("author", "slug")])`. The callback accepts only field names that exist on the collection. `Index.on(...fields)` makes a non-unique index and `Index.unique(...fields)` makes a unique one, and composite column order matters.

The flags and the callback both end up in the same serialized index list, so `unique` and `indexed` never appear on a property. They are TypeScript-only options that normalize into `x-indexes` during serialization, so check the index list, not the property, to confirm an index. Auth collections already carry a unique index on `email`, and view collections have no indexes.

### Relations

`Field.relation(Target, { field })` stores another collection's field value, defaulting to the target's `id`. At call time it resolves the target collection by name, and only the target collection name and target field survive into the serialized form. The collection object itself is a compile-time phantom used to type `expand` results. Relation values are validated as strings on write, and `expand` joins the target record at read time, subject to the target's `view` rule.

```ts
author: Field.relation(Users), // stores users.id
ownerEmail: Field.relation(Users, { field: "email" }),
```

Expansion joins the target's `id` column. A relation declared with a different target field stores and validates that value but is not expanded by the current join, so use the related record's `id` when you need `expand`.

## System fields

Base and auth collections gain `id`, `seqId`, `created`, and `updated`. All four carry `x-generated`, so the server rejects them in create and update payloads. `seqId` is the cursor column: hidden from ordinary list responses and monotonic, which is what makes cursor pagination stable. `Field.seqId` is the one builder with no `.view()` method, because `seqId` is never a view-only field you declare by hand on a physical collection.

View collections inherit none of these system fields. Their `id` and `seqId` values come from the query columns you declare with `.view()`, not from injection.

## What gets serialized

Serialization adds the annotations for you. You never write `x-*` keys yourself. The internal serialized schema uses these `x-*` properties:

- `x-collection-kind`: `"base"`, `"auth"`, or `"view"`.
- `x-system` and `x-generated`: server-managed fields.
- `x-hidden`: stripped from non-admin responses (auth `password`).
- `x-view-only`: a field produced by a view query rather than a physical column.
- `x-kind`: per-field discriminator such as `"json"`, `"date"`, `"file"`, `"relation"`, `"literalText"`, `"seqId"`, `"password"`.
- `x-literal`: allowed values for `literalText`.
- `x-collection` / `x-field`: relation target and target field.
- `x-maxSize` / `x-mimeTypes` / `x-protected`: file constraints.
- `x-indexes`: normalized unique and non-unique indexes. `unique` and `indexed` never appear as property flags.
- `x-view-query`: the raw SQL for a view collection.
- `x-rules`: the per-action rules merged into the schema at build time.

Keep collection definitions in a module that both the server and the client import, and keep rules in a module that only the server imports. A definition carries only data (names, fields, options), so a frontend can import it to type its client calls. `defineRule` ships in `@gettersethya/mira`, which is server-only (Node and Bun) and must never reach a browser bundle. Attach the returned bindings with `.rules([...])` on the app builder, and the builder merges them into the collection schema as `x-rules` at build time.

`GET /api/_schema` is admin-gated and returns a normalized view of each collection (top-level `kind`, `fields`, `indexes`, `rules`, `viewQuery`), so do not assume the raw `x-*` names appear there unchanged. Inspect the endpoint's response instead. The [HTTP API reference](/docs/reference/http-api/) lists that route and the generated collection routes.

## Continue

- [Access rules](/docs/core/rules/): decide which callers may read or write a row.
- [Auth](/docs/core/auth/): cover the credential lifecycle of an auth collection.
- [Querying and pagination](/docs/core/querying/): filter, sort, and page records with the `seqId` cursor.
- [Migrations](/docs/database/migrations/): apply definition changes to a live database without hand-written migration files.
