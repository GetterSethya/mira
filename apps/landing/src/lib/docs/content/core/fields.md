A field is one value on a record. A `Field.*` builder describes that value once, and Mira serializes the description into the collection JSON Schema, which drives the column type, validation, defaults, and the response a caller sees. This page owns the builders, their options, the fields Mira adds for you, and the annotations each field emits.

## Builders and kinds

```ts
import { BaseCollection, Bytes, Field } from "@gettersethya/mira"

const Articles = BaseCollection.define("articles", {
  title: Field.text({ minLength: 1, maxLength: 200 }),
  status: Field.literalText({ literal: ["draft", "published"], default: "draft" }),
  views: Field.integer({ min: 0, default: 0 }),
  cover: Field.file({ maxSize: Bytes.fromMB(2), mimeTypes: ["image/png"] }),
  author: Field.relation(Users, { indexed: true }),
})
```

`Field.*` builders return a `FieldDef`. Every builder except `Field.seqId` also exposes `.view()`, which marks a field a view query produces rather than a table column. `Field.seqId` has no `.view()` because it is always a system-managed physical column. Never construct a `FieldDef` yourself; the builders are the only supported way to describe a field.

| Builder | Value | Kind-specific options |
|---|---|---|
| `Field.text` | string | `minLength`, `maxLength` |
| `Field.literalText` | string union | `literal` (required) |
| `Field.number` | number | `min`, `max` |
| `Field.integer` | integer | `min`, `max` |
| `Field.boolean` | boolean | none |
| `Field.date` | string | `maxLength` (default 64). Stored as provided, not parsed as a date |
| `Field.email` | email string | `maxLength` (default 320). Format validated |
| `Field.json` | arbitrary JSON | none. Serialized by the server |
| `Field.file` | filename string | `maxSize`, `mimeTypes`, `protected`, `maxLength` (default 255) |
| `Field.relation` | target record value | `field` (defaults to `"id"`), `maxLength` (default 320) |
| `Field.seqId` | integer | system-managed, no `.view()` |

Use `Bytes.fromKB`, `fromMB`, `fromGB`, or `fromTB` for `maxSize`. They resolve to plain byte numbers. A file field stores the filename only, with the bytes in your configured storage backend, and `protected: true` requires a short-lived file token when the file is served. See [Files](/docs/core/files/) for the upload and serving rules.

## Common options

The shared options are `name` (override the column name), `required`, `default`, `hidden`, `unique`, `indexed`, and `error` (a callback that maps a constraint kind to your own validation message). A field is required unless `required: false` or a `default` is set. `hidden: true` keeps the field out of non-admin responses and out of `select` at the type level. Do not combine `required: true` with a `default`, because the default makes the field optional and the pair is contradictory.

The `error` callback receives the constraint kind that failed, such as `minLength`, `maximum`, `email`, or `literal`, and returns the message to show. Return `undefined` to keep the built-in message.

A default is written into the collection JSON Schema and becomes the column default when its value matches the field kind. It applies when a create or bulk-create omits the field, and the response contains the value because the server writes it into the inserted row. An explicit value or `null` is not replaced. A hidden field's default is written but stripped from non-admin responses, and a value that a trigger or an external writer changes after insert appears only on a later view. A default does not rewrite existing rows. Adding or changing only a default on an existing collection is a non-destructive migration. See [Migrations](/docs/database/migrations/) for how definition changes reach a live database.

`Field.json` and `Field.seqId` do not serialize a default. A JSON field that sets one is still optional on create, but the database does not apply the value, and a default whose value does not match the field kind is ignored the same way. A default on a view field is only an annotation and does not create a column. Removing a default without `required: false` makes the field required, which is a destructive change.

A create or bulk-create response returns the fields you submitted, the declared defaults that are visible to the caller, `id`, `created`, and `updated`. It does not re-read the row, so a value changed by a trigger or an external writer appears on the next view or list.

## Index flags

Field-level `unique` and `indexed` are shorthand for a single-column index:

```ts
slug: Field.text({ unique: true }),
author: Field.relation(Users, { indexed: true }),
```

`unique: true` makes a unique index and `indexed: true` makes a non-unique one. Both are TypeScript-only options: serialization normalizes them into `x-indexes`, so `unique` and `indexed` never appear on a property. To confirm an index, read the index list, not the property. Auth collections already carry a unique index on `email`, and view collections have no indexes.

Composite indexes and the `Index.on(...fields)` / `Index.unique(...fields)` builders are declared with `.indexes()` on the collection. See [Indexes](/docs/core/collections/#indexes) for the callback and composite column order.

## System fields

Base and auth collections gain `id`, `seqId`, `created`, and `updated`. All four carry `x-generated`, so the server rejects them in create and update payloads. `seqId` is the cursor column: hidden from ordinary list responses and monotonic, which is what makes cursor pagination stable. `Field.seqId` is the one builder with no `.view()` method, because `seqId` is never a view-only field you declare by hand on a physical collection.

Every system field also carries `x-system: true`. `x-generated` is what excludes a property from the generated input schemas and triggers the rejection of a payload that sets it, so the server does not rely on a hardcoded name list. `x-hidden: true` marks a property that is stripped from non-admin responses, such as auth `password` and the injected `seqId`.

View collections inherit none of these system fields. Their `id` and `seqId` values come from the query columns you declare with `.view()`, not from injection.

## View fields

`Field.text(...).view()` returns a copy of the definition with `viewOnly: true`, and serialization writes `x-view-only` on that property. Use it in a view collection for every column the query returns: a view field annotates a query result and does not ask the migrator to create a column.

`ViewCollection.define()` requires `id` and `seqId` in the field map, both declared with `.view()`. `Field.seqId` cannot fill that role because it has no `.view()` method, so declare the columns with the builder that matches the query value, for example `id: Field.text().view()` and `seqId: Field.integer().view()`. See [View collections](/docs/core/collections/#view-collections) for the query, the read-only routes, and the cursor rules.

## Serialized annotations

Serialization adds the annotations for you. You never write `x-*` keys yourself. The internal serialized schema uses these per-field properties:

- `x-system` and `x-generated`: server-managed fields.
- `x-hidden`: stripped from non-admin responses (auth `password` and `seqId`).
- `x-view-only`: a field produced by a view query rather than a physical column.
- `x-kind`: per-field discriminator such as `"json"`, `"date"`, `"file"`, `"relation"`, `"literalText"`, `"seqId"`, `"password"`.
- `x-literal`: allowed values for `literalText`.
- `x-collection` / `x-field`: relation target and target field.
- `x-maxSize` / `x-mimeTypes` / `x-protected`: file constraints.
- `x-indexes`: normalized unique and non-unique indexes on the collection. `unique` and `indexed` never appear as property flags.

Collection-level annotations (`x-collection-kind`, `x-auth`, `x-view-query`, and `x-rules`) are covered on [Collections](/docs/core/collections/#the-generated-table).

## Continue

- [Collections](/docs/core/collections/): the kinds, options, indexes, and relations that hold these fields.
- [Access rules](/docs/core/rules/): decide which callers may read or write a row.
- [Files](/docs/core/files/): upload bytes for a file field and serve protected downloads.
- [Querying and pagination](/docs/core/querying/): filter, sort, and page records with the `seqId` cursor.
- [Migrations](/docs/database/migrations/): apply field changes to a live database without hand-written migration files.
