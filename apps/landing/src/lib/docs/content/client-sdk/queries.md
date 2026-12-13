Ask a list route for exactly the rows you want, and walk a whole collection without skipping one. Four read calls cover every client query, and the cursor is the only page state you carry.

## Read calls

```ts
const page = await mira.posts.getList({ limit: 20 }).raw()
const one = await mira.posts.getOne("abc123", { select: ["id", "title"] }).raw()
const first = await mira.posts.getFirstOrNone((f) => f.field("status").eq("published")).raw()
const all = await mira.posts.getFullList({ sort: "title" }).raw()
```

| Call | Signature | Resolves to |
|---|---|---|
| `getList` | `getList(options?)` | `{ items, nextCursor }` |
| `getOne` | `getOne(id, options?)` | one record |
| `getFirstOrNone` | `getFirstOrNone(filter, options?)` | `Option<record>` |
| `getFullList` | `getFullList(options?)` | flat array |

`getFirstOrNone` requires a filter and forces `limit: 1`. It resolves to `None` when no item comes back. `getFullList` issues one request and returns a flat array. Its default requested limit is `1000`, but the server clamps the page to `100`, so it returns at most 100 records and does not follow `nextCursor`.

Every read also has an Effect path. `mira.posts.getList().toEffect()` leaves the `HttpClient` requirement to you.

## Filters and query options

`getList` accepts `filter`, `sort`, `order`, `cursor`, `limit`, `select`, `expand`, and `retryOptions`. The filter is a callback that receives the typed builder, not a prebuilt node:

```ts
const page = await mira.posts.getList({
  filter: (f) => f.and(
    f.field("status").eq("published"),
    f.field("viewCount").gte(100)
  ),
  sort: "created",
  order: "desc",
  limit: 20,
  select: ["id", "title", "viewCount"],
  expand: ["author"]
}).raw()
```

`select` and `expand` accept literal arrays, and the returned type narrows to the keys you named. A page envelope looks like this:

```json
{
  "items": [{ "id": "post_1", "title": "Hello", "viewCount": 120 }],
  "nextCursor": 42
}
```

`getOne` takes the same `select`, `expand`, and `retryOptions`. See [Querying and pagination](/docs/core/querying/) for the shared filter, sort, and projection model.

## Cursor pagination

```ts
let cursor: number | string | null = null

do {
  const page = await mira.posts.getList({
    sort: "created",
    order: "desc",
    cursor,
    limit: 20
  }).raw()

  cursor = page.nextCursor
} while (cursor !== null)
```

The `cursor` option is whatever the previous page returned as `nextCursor`, and the client sends it as the `after` parameter. The value is opaque: SQLite and libSQL return a number, PostgreSQL and PGlite return a decimal string for `BIGINT`, and MySQL and MariaDB return a decimal string above 2^53.

Pass it back unchanged, and do not convert a string cursor to a number.

Sorted pagination is supported for non-nullable sort fields. A sorted cursor on a nullable field, or a cursor whose row was deleted, returns a `422` validation error. A final page with exactly `limit` rows returns `null`, and a numeric cursor is exact only below 2^53. Text sort order follows the database collation.

## Continue

- [Writes and files](/docs/client-sdk/writes/): create, update, delete, and upload a file field.
- [Querying and pagination](/docs/core/querying/): the full filter language and cursor semantics on the server.
- [TanStack Query](/docs/client-sdk/tanstack/): put these options into query keys and cache results.
