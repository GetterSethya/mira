A field is one value on a record. A `Field.*` builder describes that value once, and Mira serializes it into the collection JSON Schema, which sets the column type, validation, defaults, and the response a caller sees.

## Builders and kinds

Five families cover the builders. Every builder also takes the [common options](#common-options).

| Builder | Stores |
|---|---|
| [`Field.text`](#fieldtextopts) | `string` |
| [`Field.literalText`](#fieldliteraltextopts) | one of the `literal` values |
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

`Field.*` builders return a `FieldDef`. Every builder except `Field.seqId` also exposes `.view()`, which marks a field as a view result. Use the builders to describe fields.

### Strings

::: fields
::: field Field.text(opts?)
Stores: a UTF-8 `string`
Options: `minLength`, `maxLength`
Example: `title: Field.text({ minLength: 1, maxLength: 200 })`
:::

::: field Field.literalText(opts)
Stores: one of the `literal` values, a `string` in JSON
Options: `literal` (required); the value type narrows, and a `default` must be one of the values
Example: `status: Field.literalText({ literal: ["draft", "published"], default: "draft" })`
:::

::: field Field.email(opts?)
Stores: a `string` whose format is validated on write
Options: `maxLength` (default 320)
Example: `email: Field.email({ maxLength: 320 })`
:::

::: field Field.date(opts?)
Stores: the ISO 8601 `string` you send, verbatim; the server does not parse it as a date
Options: `maxLength` (default 64)
Example: `publishedAt: Field.date()`
:::

::: field Field.file(opts?)
Stores: a generated storage key, `<uuid>.<extension>`; the bytes live in your storage backend
Options: `maxSize`, `mimeTypes`, `protected`, `maxLength` (default 255)
Example: `cover: Field.file({ maxSize: Bytes.fromMB(2), mimeTypes: ["image/png"] })`
Note: `Bytes.*` helpers resolve to byte numbers; `protected: true` serves the file through a short-lived token. See [Files](/docs/core/files/).
:::
:::

### Numbers

::: fields
::: field Field.number(opts?)
Stores: a floating-point `number`
Options: `min`, `max` (inclusive)
Example: `rating: Field.number({ min: 0, max: 5 })`
:::

::: field Field.integer(opts?)
Stores: a whole number (`integer`)
Options: `min`, `max` (inclusive)
Example: `views: Field.integer({ min: 0, default: 0 })`
:::
:::

### Boolean and JSON

::: fields
::: field Field.boolean(opts?)
Stores: `true` or `false`
Options: `default`, and nothing beyond the common options; set it so new records start from a known value
Example: `published: Field.boolean({ default: false })`
:::

::: field Field.json(opts?)
Stores: arbitrary JSON, serialized by the server
Options: `default` (see [Defaults](#defaults))
Example: `meta: Field.json({ required: false })`
:::
:::

### Relations

::: fields
::: field Field.relation(Collection, opts?)
Stores: the target field's value, `id` by default; a `string` in JSON
Options: `field` (any target key, `id`, `created`, or `updated`), `maxLength` (default 320)
Example: `author: Field.relation(Users)` or `ownerEmail: Field.relation(Users, { field: "email" })`
Note: See [Relations](/docs/core/indexes-relations/#relations) for the expand join.
:::
:::

### Sequence ID

::: fields
::: field Field.seqId(opts?)
Stores: an auto-incrementing `integer`, hidden from ordinary responses
Options: see [common options](#common-options)
Example: `Field.seqId()`
Note: A view collection maps the cursor column with `Field.integer().view()`; `Field.seqId()` has no `.view()`.
:::
:::

## Common options

These options apply to every builder. `Field.seqId` serializes `name`, `hidden`, `required`, `unique`, and `indexed`; it does not serialize a default and has no `error` callback.

| Option | Effect |
|---|---|
| `name` | Override the column name. |
| `required` | Required unless `required: false` or a `default` is set. Treat `required: true` with a `default` as contradictory; the default makes the field optional. |
| `default` | Schema default; see [Defaults](#defaults). |
| `hidden` | Keeps the field out of non-admin responses and out of `select` at the type level. |
| `unique` | Single-column unique index. TypeScript-only; normalizes into `x-indexes`. |
| `indexed` | Single-column non-unique index. TypeScript-only; normalizes into `x-indexes`. |
| `error` | Callback for a failed constraint; the kinds that fire depend on the builder. |

### Defaults

A default is written into the collection JSON Schema and becomes the column default when its value matches the field kind. It applies when a create or bulk-create omits the field, and the response contains the value because the server writes it into the inserted row.

An explicit value or `null` is not replaced. A hidden field's default is written but stripped from non-admin responses. A default does not rewrite existing rows.

Adding or changing only a default on an existing collection is a non-destructive migration. See [Migrations](/docs/database/migrations/) for how definition changes reach a live database.

Defaults per builder:

| Builder | Default behavior |
|---|---|
| `Field.json` | No default is serialized. The field is optional on create, but the database does not apply the value. |
| Mismatched kind | The field is optional, but no default is written. |
| `Field.literalText` | The default must be one of the `literal` values. |
| View field | Annotation only; no column is created. |
| Removing a default | Without `required: false`, the field becomes required and the change is destructive. |

### Error callback

The `error` callback only receives the kinds that can fire for that builder:

| Builder | Error kinds |
|---|---|
| `Field.text` | `type`, `required`, `minLength`, `maxLength` |
| `Field.email` | `type`, `required`, `email` |
| `Field.number` | `type`, `required`, `minimum`, `maximum` |
| `Field.integer` | adds `int` |
| `Field.literalText` | `type`, `required`, `literal` |
| `Field.seqId` | none |
| Other builders | `type`, `required` |

Return the message to show, or `undefined` to keep the built-in message.

## System fields

| Field | Annotations | Behavior |
|---|---|---|
| `id`, `seqId`, `created`, `updated` | `x-generated`, `x-system` | Rejected in input. `seqId` is hidden and monotonic, and sets the cursor order. |
| `email`, `password`, `emailVerified` | `x-system` | Added by auth. `password` is hidden; `emailVerified` defaults to false. |

`x-generated` excludes a property from input schemas and triggers rejection, so the server does not rely on a hardcoded name list. `x-hidden` strips a property from non-admin responses.

View collections inherit none of these fields. Their `id` and `seqId` come from the query columns you declare with `.view()`.

## View fields

`Field.text(...).view()` returns a copy of the definition with `viewOnly: true`, and serialization writes `x-view-only` on that property. Use it in a view collection for every column the query returns: a view field annotates a query result and does not ask the migrator to create a column.

`ViewCollection.define()` requires `id` and `seqId` in the field map, both declared with `.view()`. `Field.seqId` cannot fill that role because it has no `.view()` method.

Declare the columns with the builder that matches the query value, for example `id: Field.text().view()` and `seqId: Field.integer().view()`. See [View collections](/docs/core/collections/#view-collections) for the query, the read-only routes, and the cursor rules.

## Serialized annotations

Serialization adds the annotations for you. Mira writes every `x-*` key. The internal serialized schema uses these per-field properties:

- `x-view-only`: a field produced by a view query.
- `x-kind`: per-field discriminator such as `"json"`, `"date"`, `"file"`, `"relation"`, `"literalText"`, `"seqId"`, `"password"`.
- `format: "email"` on email fields; `Field.json` serializes `x-kind` without a `type`.
- `x-literal`: allowed values for `literalText`.
- `x-collection` / `x-field`: relation target and target field.
- `x-maxSize` / `x-mimeTypes` / `x-protected`: file constraints.

Collection-level annotations (`x-collection-kind`, `x-auth`, `x-view-query`, `x-rules`, and `x-indexes`) are covered on [Collections](/docs/core/collections/#the-generated-table).

Related:

- [Collections](/docs/core/collections/): the kinds and options that hold these fields.
- [Indexes and relations](/docs/core/indexes-relations/): indexes and relation targets.
- [Access rules](/docs/core/rules/): which callers may read or write a row.
- [Files](/docs/core/files/): uploads for a file field.
- [Querying and pagination](/docs/core/querying/): the `seqId` cursor.
- [Migrations](/docs/database/migrations/): live field changes.
