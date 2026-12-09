Create a typed client for the collections a frontend talks to. Every operation runs as a Promise through `.raw()` or as an Effect through `.toEffect()`, so the same client works in a browser app, an SSR loader, and a background job.

## Install and create a client

```install
pnpm add @gettersethya/mira-client effect@^4
pnpm add @gettersethya/mira-tanstack-adapter
```

```ts
import { createMiraClient } from "@gettersethya/mira-client"

const client = createMiraClient("http://localhost:8080")
```

`effect` is a peer dependency of the client package, so install it explicitly. The TanStack adapter is optional, and the client works without it.

`createMiraClient(baseUrl)` prefixes every request with the base URL. The default is `"/"` for a same-origin browser app. Pass `{ type: "server" }` in SSR or a server process, where you manage the JWT yourself.

## Attach collections

`collection(def)` creates one accessor:

```ts
const posts = client.collection(Posts)
```

`withCollections(map)` creates several at once:

```ts
const mira = createMiraClient("/").withCollections({
  posts: Posts,
  users: Users
})

const page = await mira.posts.getList().raw()
```

The base client exposes `auth`, `telemetry`, `collection`, and `withCollections`. The map keys become property names on the client. TanStack keys use the collection's `def.name`, so they match the server route.

## Handlers and raw calls

| Method | Call site | Resolves to |
|---|---|---|
| `getList` | `getList(options?)` | `{ items, nextCursor }` |
| `getOne` | `getOne(id, options?)` | one record |
| `getFirstOrNone` | `getFirstOrNone(filter, options?)` | `Option<record>` |
| `getFullList` | `getFullList(options?)` | flat array |
| `create` | `create()` then `.raw(input)` | created record |
| `update` | `update()` then `.raw({ id, data })` | updated record |
| `delete` | `delete()` then `.raw(id)` | `void` |

Queries take their arguments at the call site and their terminal call is zero-argument. Mutations take no arguments until the payload is supplied:

```ts
const page = await mira.posts.getList({ limit: 20 }).raw()
// Promise<{ items: PostsRecord[]; nextCursor: number | string | null }>

const one = mira.posts.getOne("abc123").toEffect()
// Effect<PostsRecord, MiraError, HttpClient.HttpClient>
```

`.raw()` supplies the fetch-based HTTP client and rejects with the unwrapped `MiraError`, which carries `status`, `body`, and `retryAfterSeconds` when the server supplied one. `.toEffect()` leaves the `HttpClient` requirement to you, so a test client or a different transport can be provided.

Use `isRateLimited(error)` or `error.status === 429` to detect a backoff response. A generic retry schedule does not retry `429` or `500`, so honor `error.retryAfterSeconds` instead. Write errors and retries are covered on [Writes and files](/docs/client-sdk/writes/).

## Worked example

```ts
import { createMiraClient } from "@gettersethya/mira-client"
import { collectionAdapter } from "@gettersethya/mira-tanstack-adapter"
import { Posts, Users } from "./collections.js"

const mira = createMiraClient("https://api.example.com").withCollections(
  { posts: Posts, users: Users },
  { adapter: collectionAdapter }
)

// Log in.
await mira.users.authWithPassword().raw({
  email: "user@example.com",
  password: "secret123"
})

// List published posts by title.
const page = await mira.posts.getList({
  filter: (f) => f.field("status").eq("published"),
  sort: "title",
  order: "asc",
  limit: 20
}).raw()

// Create a post with a file field.
const created = await mira.posts.create().raw({
  title: "Hello",
  cover: new File(["binary"], "cover.png", { type: "image/png" })
})
```

## Common mistakes

- **`Cannot find module` on a collection import.** A relative import is missing its `.js` extension. Write `./collections.js` even when the file on disk is `.ts`.
- **`mira.posts` is undefined.** `withCollections` and `collection` are the only ways to attach an accessor. The base client has `auth` and `telemetry` from the start.
- **`403` on a read or write.** The collection has no rule for that action. Add the rule on the server before you retry.

## Continue

- [Queries](/docs/client-sdk/queries/): read calls, filters, projections, and cursor pagination.
- [Writes and files](/docs/client-sdk/writes/): create, update, delete, errors, retries, and uploads.
- [Auth](/docs/client-sdk/auth/): register, log in, and carry a browser or server session.
- [TanStack Query](/docs/client-sdk/tanstack/): query keys, mutation options, and invalidation.
