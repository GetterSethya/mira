Every list route shares one query model: a filter expression, one sort field, a field projection, optional relation expansion, and cursor pagination. Every answer is a `{ items, nextCursor }` envelope, and following the cursor visits each row once.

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

The comparison surface is `.eq`, `.neq`, `.gt`, `.gte`, `.lt`, `.lte`, `.in`, `.like`, `.null`, `.notNull`, and `.between`. `.between(lo, hi)` is sugar for `.gte(lo)` and `.lte(hi)`. There is no `contains` or `startsWith` helper: `.like` passes your pattern through untouched, so add the `%` wildcards yourself.

A comparison value must be a string, a number, a boolean, or `null`. A string sent to an integer, number, boolean, or bigint field is validated, and a malformed value returns `422` instead of a database error. A bigint number must be a safe integer; send a larger value as a decimal string. An empty `.in([])` compiles to `1 = 0` and matches nothing. Unknown fields, and hidden fields for an ordinary caller, return `422`.

Pattern matching is case-insensitive per dialect: SQLite folds ASCII, PostgreSQL uses `ILIKE`, and MySQL and MariaDB lowercase both sides. `%` and `_` stay the caller's responsibility, and a backslash escapes them.

::: details Raw HTTP

The `filter` query parameter is one URL-encoded JSON `FilterNode`. Let the builder or the client SDK encode it; a hand-written string is easy to get wrong.

| Node | Shape |
|---|---|
| comparison | `{ "op": "eq", "field": "status", "value": "published" }`, with `op` also `neq`, `gt`, `gte`, `lt`, `lte` |
| membership | `{ "op": "in", "field": "status", "values": ["draft", "review"] }` |
| pattern | `{ "op": "like", "field": "title", "value": "%effect%" }` |
| null check | `{ "op": "null", "field": "deletedAt" }`, or `not_null` instead of `null` |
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

`sort` uses the schema as an allowlist: an ordinary caller who sorts by a hidden field gets `422`, while an unknown name is ignored and the default order stays. For base and auth collections, `id`, `created`, and `updated` come back whether or not you name them; a view collection returns only the columns its query exposes.

`expand` fills related records under `expand.<field>`. The target collection's `view` rule applies to the join, so expanding a record you cannot read yields nothing rather than a leak, and a missing relation looks the same. Expansion joins the target's `id` column; a relation declared on another field stores its value but does not expand.

## Cursor pagination

`after` is a cursor, not an offset. The default order is `seqId` ascending, and you pass the opaque value from the previous `nextCursor`. Sorted pagination continues with a `(sortField, seqId)` keyset and uses `seqId` as a stable tie-breaker. The sort field must be non-nullable: a cursor request on a nullable field returns `422` instead of skipping rows, and a deleted cursor row also returns `422`, so restart from the first page.

`nextCursor` is the last returned row's `seqId` when another page exists and `null` when it does not. A final page with exactly `limit` rows returns `null`. It can be a number or a decimal string: SQLite and libSQL return a number, PostgreSQL and PGlite return a string for a `BIGINT`, and MySQL and MariaDB switch to a string above 2^53. Pass it back unchanged and keep requesting until it is `null`.

Text sort order follows the database collation. ASCII values sort the same on SQLite and PostgreSQL, while mixed case and non-ASCII values follow the deployment's locale. The client read loop lives in [Queries](/docs/client-sdk/queries/).

## Authorization and caching

Filters never widen access. The collection's `list` rule is ANDed with your filter, so records you may not see are omitted from the page, and a direct view of such a record is a `404`, not a `403`. Hidden fields are stripped from responses and refused in `filter` and `sort` for ordinary callers.

List and record reads pass through an in-memory cache: list entries live 10 seconds and record entries 30 seconds by default. Every key carries exactly the auth, query, header, and body values that the compiled rule references, so two callers with different authorization cannot share a page. Writes clear the collection's list entries and invalidate the affected record, and any read that asks for `expand` bypasses the cache.

## Common mistakes

- Converting `nextCursor` to a number, or treating `after` as an offset: pass the value back unchanged.
- Hand-writing filter JSON: a malformed node returns `422`, so build it with the builder or the client SDK.
- Paging with a sort on a nullable field: the request returns `422`, so sort by a non-nullable field.

## Continue

- [Queries](/docs/client-sdk/queries/): the client read loop, `getFirstOrNone`, and `getFullList`.
- [HTTP API](/docs/reference/http-api/): every list parameter and status code.
- [Files and uploads](/docs/core/files/): store bytes on a record and serve them back.
