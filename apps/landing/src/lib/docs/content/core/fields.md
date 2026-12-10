A field is one value on a record. A `Field.*` builder describes that value once, and Mira serializes the description into the collection JSON Schema, which drives the column type, validation, defaults, and the response a caller sees. This page owns the builders, their options, the fields Mira adds for you, and the annotations each field emits.

## Builders and kinds

Five families cover the builders. Every builder also takes the [common options](#common-options) except `Field.seqId`. The index shows what each one stores; the entries below give the signature, the options, and one example.

| Builder | Stores |
|---|---|
| [`Field.text`](#fieldtextopts) | `string` |
| [`Field.literalText`](#fieldliteraltextopts) | one of `literal` |
| [`Field.email`](#fieldemailopts) | `string`, format validated |
| [`Field.date`](#fielddateopts) | `string`, stored verbatim |
| [`Field.file`](#fieldfileopts) | storage key, `<uuid>.<extension>` |
| [`Field.number`](#fieldnumberopts) | `number` |
| [`Field.integer`](#fieldintegeropts) | whole number (`integer`) |
| [`Field.boolean`](#fieldbooleanopts) | `boolean` |
| [`Field.json`](#fieldjsonopts) | arbitrary JSON |
| [`Field.relation`](#fieldrelationcollection-opts) | target field value, default `id` |
| [`Field.seqId`](#fieldseqidopts) | `integer`, monotonic |

```ts
const Articles = BaseCollection.define("articles", {
  title: Field.text({ maxLength: 200 }),
  status: Field.literalText({ literal: ["draft", "published"] }),
  views: Field.integer({ min: 0, default: 0 }),
  author: Field.relation(Users),
})
```

`Field.*` builders return a `FieldDef`. Every builder except `Field.seqId` also exposes `.view()`, which marks a field a view query produces rather than a table column. Never construct a `FieldDef` yourself; the builders are the only supported way to describe a field.

### Strings

#### `Field.text(opts?)`

::: field
Stores: a UTF-8 `string`
Adds: `minLength`, `maxLength`
Example: `title: Field.text({ minLength: 1, maxLength: 200 })`
:::

#### `Field.literalText(opts)`

::: field
Stores: one of the `literal` values
Adds: `literal` (required); the value type narrows to the union
Example: `status: Field.literalText({ literal: ["draft", "published"], default: "draft" })`
:::

#### `Field.email(opts?)`

::: field
Stores: a `string` whose format is validated on write
Adds: `maxLength` (default 320)
Example: `email: Field.email({ required: true })`
:::

#### `Field.date(opts?)`

::: field
Stores: the `string` you send, verbatim; the server does not parse it as a date
Adds: `maxLength` (default 64)
Example: `publishedAt: Field.date()`
:::

#### `Field.file(opts?)`

::: field
Stores: a generated storage key, `<uuid>.<extension>`; the bytes live in your storage backend
Adds: `maxSize`, `mimeTypes`, `protected`, `maxLength` (default 255)
Example: `cover: Field.file({ maxSize: Bytes.fromMB(2), mimeTypes: ["image/png"] })`
Note: Use `Bytes.fromKB`, `fromMB`, `fromGB`, or `fromTB` for `maxSize`; they resolve to plain byte numbers. `protected: true` requires a short-lived file token when the file is served. See [Files](/docs/core/files/) for the upload and serving rules.
:::

### Numbers

#### `Field.number(opts?)`

::: field
Stores: a floating-point `number`
Adds: `min`, `max` (inclusive)
Example: `rating: Field.number({ min: 0, max: 5 })`
:::

#### `Field.integer(opts?)`

::: field
Stores: a whole `number`
Adds: `min`, `max` (inclusive)
Example: `views: Field.integer({ min: 0, default: 0 })`
:::

### Boolean and JSON

#### `Field.boolean(opts?)`

::: field
Stores: `true` or `false`
Adds: nothing; set `default` so new records start from a known value
Example: `published: Field.boolean({ default: false })`
:::

#### `Field.json(opts?)`

::: field
Stores: arbitrary JSON, serialized by the server
Adds: nothing; a `default` is not serialized for this kind
Example: `meta: Field.json({ required: false })`
:::

### Relations

#### `Field.relation(Collection, opts?)`

::: field
Stores: the target field's value, `id` by default
Adds: `field` (any target key, `id`, `created`, or `updated`), `maxLength` (default 320)
Example: `author: Field.relation(Users)` or `ownerEmail: Field.relation(Users, { field: "email" })`
Note: The first argument is another collection definition. The collection object is a compile-time phantom used to type `expand` results; only the collection name and target field survive into the schema. Expansion joins the target's `id` column, so use `id` when you need `expand`. See [Relations](/docs/core/collections/#relations) for the join rules.
:::

### System

#### `Field.seqId(opts?)`

::: field
Stores: an auto-incrementing `integer`, hidden from ordinary responses
Adds: nothing; the builder is system-managed
Example: `seqId: Field.seqId()`
Note: Base and auth collections receive `seqId` automatically, and TypeScript rejects declaring it there. This builder has no `.view()`, so a view maps the cursor column with `Field.integer().view()`.
:::

## Common options

These options apply to every builder. `Field.seqId` is system-managed, so most have no effect.

| Option | Effect |
|---|---|
| `name` | Override the column name. |
| `required` | Required unless `required: false` or a `default` is set. Treat `required: true` with a `default` as contradictory; the default makes the field optional. |
| `default` | Written into the JSON Schema and applied when a create omits the field. Not serialized for `json` or `seqId`. |
| `hidden` | Keeps the field out of non-admin responses and out of `select` at the type level. |
| `unique` | Single-column unique index. |
| `indexed` | Single-column non-unique index. |
| `error` | Callback for a failed constraint; the kinds that fire depend on the builder. |

A default is written into the collection JSON Schema and becomes the column default when its value matches the field kind. It applies when a create or bulk-create omits the field, and the response contains the value because the server writes it into the inserted row. An explicit value or `null` is not replaced. A hidden field's default is written but stripped from non-admin responses, and a value that a trigger or an external writer changes after insert appears only on a later view. A default does not rewrite existing rows. Adding or changing only a default on an existing collection is a non-destructive migration. See [Migrations](/docs/database/migrations/) for how definition changes reach a live database.

`Field.json` and `Field.seqId` do not serialize a default. A JSON field that sets one is still optional on create, but the database does not apply the value, and a default whose value does not match the field kind is ignored the same way. `Field.literalText` requires its default to be one of the `literal` values. A default on a view field is only an annotation and does not create a column. Removing a default without `required: false` makes the field required, which is a destructive change.

The `error` callback only receives the kinds that can fire for that builder. `Field.text` gets `type`, `required`, `minLength`, `maxLength`; `Field.integer` adds `int` and `minimum`/`maximum`; `Field.number` gets `minimum`/`maximum`; `Field.email` gets `email`; `Field.literalText` gets `literal`; the rest get `type` and `required`. Return the message to show, or `undefined` to keep the built-in message.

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

Base and auth collections gain `id`, `seqId`, `created`, and `updated`. All four carry `x-generated`, so the server rejects them in create and update payloads. `seqId` is the cursor column: hidden from ordinary list responses and monotonic, which is what makes cursor pagination stable.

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
- `format: "email"` on email fields; `Field.json` serializes `x-kind` without a `type`.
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
