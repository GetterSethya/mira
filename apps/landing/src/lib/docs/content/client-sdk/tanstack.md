Wire Mira handlers into TanStack Query through plain option objects. The adapter adds query keys and invalidation helpers without importing a framework, so React, Solid, and Svelte bindings consume the same object.

## Set up the adapter

```ts
import { createMiraClient } from "@gettersethya/mira-client"
import { collectionAdapter } from "@gettersethya/mira-tanstack-adapter"
import { Posts, Users } from "./collections.js"

const mira = createMiraClient("/").withCollections(
  { posts: Posts, users: Users },
  { adapter: collectionAdapter }
)
```

```install
pnpm add @gettersethya/mira-tanstack-adapter
```

Pass `collectionAdapter` as the second argument to `withCollections`. It enriches the handlers with `queryKey`, `queryOptions`, and `mutationOptions` in place, and `raw()` and `toEffect()` keep working.

The adapter package has no TanStack runtime dependency. React, Solid, and Svelte bindings all receive the same plain objects.

## Query keys and query options

```ts
const listOptions = mira.posts.getList({ limit: 10 }).queryOptions
const oneOptions = mira.posts.getOne("abc123").queryOptions
const meOptions = mira.users.me().queryOptions

// Pass these plain objects to useQuery (React), createQuery (Svelte),
// or the equivalent binding.
```

Query keys follow `[collectionName, action, ...params]`:

| Handler | Key |
|---|---|
| `getList(options?)` | `[name, "getList", options ?? {}]` |
| `getOne(id, options?)` | `[name, "getOne", id, options ?? {}]` |
| `getFirstOrNone(filter, options?)` | `[name, "getFirstOrNone", options ?? {}]` |
| `getFullList(options?)` | `[name, "getFullList", options ?? {}]` |
| `me()` | `[name, "me"]` |
| `authConfig()` | `[name, "authConfig"]` |

For `getList`, a non-null `cursor` is stringified in the key options, so a numeric cursor and its decimal string form share one entry. Omitted options normalize to `{}`, so `getList()` and `getList({})` produce the same key. `getFirstOrNone` omits its filter from the key, so two different filters share one cache entry. Use `getList` with a filter when the filter must be part of the cache identity.

## Mutations and invalidation

```ts
const createOptions = mira.posts.create().mutationOptions

await createOptions.mutationFn({ title: "Hello" })

await mira.posts.invalidateAll(queryClient)            // [name] prefix
await mira.posts.invalidateOne(queryClient, "abc123")  // [name, "getOne", id]
```

Every mutation handler exposes `mutationOptions` with `mutationFn`, including `authWithPassword()`, `register()`, and the email flow calls. Pass it to `useMutation` or the equivalent binding.

After a successful write, invalidate the affected entries. `invalidateAll(queryClient)` matches every key under the collection name. `invalidateOne(queryClient, id)` targets the single `getOne` entry for that id.

## Continue

- [Client SDK](/docs/client-sdk/): install, attach collections, and run handlers with `.raw()` or `.toEffect()`.
- [Queries](/docs/client-sdk/queries/): the handlers these query options wrap.
- [Writes and files](/docs/client-sdk/writes/): the mutations to invalidate after.
- [Auth](/docs/client-sdk/auth/): session helpers and auth mutation options.
