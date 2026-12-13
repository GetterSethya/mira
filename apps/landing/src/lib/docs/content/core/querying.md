Every list route shares one query model: a filter expression, one sort field, a field projection, optional relation expansion, and cursor pagination. Every response is a `{ items, nextCursor }` envelope, and following the cursor reads each row once.

## Filters

```ts
import { createMiraClient } from "@gettersethya/mira-client"
import { Posts } from "./collections.js"

const mira = createMiraClient("http://localhost:8080")
  .withCollections({ posts: Posts })

const page = await mira.posts
  .getList({
    filter: (f) =>
      f.and(
        f.field("status").eq("published"),
        f.field("title").like("%effect%")
      ),
    limit: 10
  })
  .raw()

console.log(page.items, page.nextCursor)
```

`getList` takes a filter callback narrowed to the collection's field names and value types. The client serializes the callback to a `FilterNode`, and the server ANDs it with the collection's `list` rule.

The comparison surface is `.eq`, `.neq`, `.gt`, `.gte`, `.lt`, `.lte`, `.in`, `.like`, `.null`, `.notNull`, and `.between`. `.between(lo, hi)` is shorthand for `.gte(lo)` and `.lte(hi)`. There is no `contains` or `startsWith` helper: `.like` passes your pattern through as written, so add the `%` wildcards yourself.

A comparison value must be a string, a number, a boolean, or `null`. A string sent to an integer, number, boolean, or bigint field is validated, and a malformed value returns `422` before the driver.

A bigint number must be a safe integer; send a larger value as a decimal string. An empty `.in([])` compiles to `1 = 0` and matches nothing. Unknown fields, and hidden fields for an ordinary caller, return `422`.

Pattern matching is case-insensitive per dialect: SQLite folds ASCII, PostgreSQL uses `ILIKE`, and MySQL and MariaDB lowercase both sides. `%` and `_` stay the caller's responsibility, and a backslash escapes them.

::: details Raw HTTP

The `filter` query parameter is one URL-encoded JSON `FilterNode`. Let the builder or the client SDK encode it; a hand-written string is easy to get wrong.

| Node | Shape |
|---|---|
| comparison | `{ "op": "eq", "field": "status", "value": "published" }`, with `op` also `neq`, `gt`, `gte`, `lt`, `lte` |
| membership | `{ "op": "in", "field": "status", "values": ["draft", "review"] }` |
| pattern | `{ "op": "like", "field": "title", "value": "%effect%" }` |
| null check | `{ "op": "null", "field": "deletedAt" }`, or `not_null` for the inverse |
| combinator | `{ "op": "and", "left": node, "right": node }`, the same for `or`, or `{ "op": "not", "node": node }` |

```json
{
  "op": "and",
  "left": { "op": "eq", "field": "status", "value": "published" },
  "right": { "op": "like", "field": "title", "value": "%effect%" }
}
```

A node that does not decode returns `422`. The full route and parameter list is in [HTTP API](/docs/reference/http-api/).

:::

## Query parameters

| Parameter | Shape | Notes |
|---|---|---|
| `filter` | JSON `FilterNode` | ANDed with the collection's `list` rule |
| `sort` | one field name | allowlist; an unknown name is ignored |
| `order` | `asc` or `desc` | defaults to `asc`, and applies only with `sort` |
| `select` | comma-separated fields | allowlist; unknown or hidden names are dropped |
| `expand` | comma-separated relations | one `LEFT JOIN` per relation |
| `after` | `seqId` cursor | pass the previous `nextCursor` unchanged |
| `limit` | integer | defaults to 30, clamped to 100 |

`sort` uses the schema as an allowlist. A hidden field returns `422`; an unknown name is ignored and the default order stays.

Base and auth collections return `id`, `created`, and `updated` whether or not you name them. A view collection returns only the columns its query exposes.

Text sort order follows the database collation. ASCII values sort the same on SQLite and PostgreSQL, while mixed case and non-ASCII values follow the deployment's locale.

`expand` fills related records under `expand.<field>`. The target collection's `view` rule applies to the join, so expanding a record you cannot read yields nothing, and a missing relation returns nothing. [Relations](/docs/core/indexes-relations/#relations) owns the join field.

## Cursor pagination

`after` is a cursor. The default order is `seqId` ascending, and you pass the opaque value from the previous `nextCursor`. Sorted pagination continues with a `(sortField, seqId)` keyset and uses `seqId` as a stable tie-breaker.

The sort field must be non-nullable: a cursor request on a nullable field returns `422`, and a deleted cursor row also returns `422`, so restart from the first page.

`nextCursor` is the last returned row's `seqId` when another page exists and `null` when it does not. A final page with exactly `limit` rows returns `null`.

It can be a number or a decimal string: SQLite and libSQL return a number, PostgreSQL and PGlite return a string for a `BIGINT`, and MySQL and MariaDB switch to a string above 2^53. Pass it back unchanged and keep requesting until it is `null`.

The client read loop is documented in [Queries](/docs/client-sdk/queries/).

## Authorization and cache

### Authorization

Filters cannot read rows outside the rule. A direct view of a record the caller cannot see is a `404`. A missing `view` rule, or a rule that references an absent session, is a `403`. Hidden fields are stripped from responses and refused in `filter` and `sort` for ordinary callers.

### Cache

List and record reads use an in-memory cache: 10 seconds for lists and 30 seconds for records. Every key includes the auth, query, header, and body values that the compiled rule references, so two callers with different authorization cannot share a page.

Writes clear the affected list entries and record, and an `expand` read bypasses the cache.

## Common mistakes

- Converting `nextCursor` to a number, or treating `after` as an offset: pass the value back unchanged.
- Hand-writing filter JSON: a malformed node returns `422`, so build it with the builder or the client SDK.
- Paging with a sort on a nullable field: the request returns `422`, so sort by a non-nullable field.

## Continue

- [Queries](/docs/client-sdk/queries/): the client read loop, `getFirstOrNone`, and `getFullList`.
- [HTTP API](/docs/reference/http-api/): every list parameter and status code.
