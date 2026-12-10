Create, update, and delete records from the client, read the error contract, and upload a file field. Mutations are JSON unless a payload contains a `Blob` or `File`, and then the client switches to multipart.

## At a glance

- Multipart drops `null` and `undefined`, so clear other fields with a separate JSON update. [File fields](#files)
- A mutation is JSON by default. Only a `Blob` or `File` value in the payload changes the encoding.
- `update()` takes `{ id, data }` and patches only the fields present in `data`.

## Create, update, and delete

```ts
const created = await mira.posts.create().raw({ title: "Hello" })

const updated = await mira.posts.update().raw({
  id: created.id,
  data: { title: "Hello again" }
})

await mira.posts.delete().raw(created.id)
```

| Call | Terminal payload | Resolves to |
|---|---|---|
| `create()` | `.raw(input)` | created record |
| `update()` | `.raw({ id, data })` | updated record |
| `delete()` | `.raw(id)` | `void` |

`create()` validates the input against the collection's create schema. `update()` uses patch semantics, so an omitted field keeps its stored value. `delete()` rejects with a `404` `MiraError` when the record does not exist.

::: details Bulk writes

| Call | Terminal payload | Resolves to |
|---|---|---|
| `createMany()` | `.raw(inputs)` | created records |
| `updateMany()` | `.raw(entries)` | updated records |
| `deleteMany()` | `.raw(ids)` | deleted ids |

Bulk methods write one batch in a single transaction and are JSON-only. A missing id, an invalid patch, or a denied rule rolls the whole batch back.

:::

## Errors and retries

`.raw()` rejects with the unwrapped `MiraError`. It carries `status`, `body`, and `retryAfterSeconds` when the server supplied one. Use `isRateLimited(error)` or `error.status === 429` to detect a backoff response, then honor `error.retryAfterSeconds` before the next attempt.

A configured retry schedule does not retry `429` or `500`. Pass `retryOptions` per call, or set a default on the client:

::: details Retry defaults

`createMiraClient(baseUrl, { defaultRetryOptions: { schedule } })` sets one schedule for every operation. A per-call `retryOptions.schedule` wins over the default. With neither, the operation is not retried.

:::

`error.rateLimitScope` says whether the request, a cooldown, or the mail budget blocked. `error.restart` is true for `too_many_attempts`, meaning the client must request a new code. Email mutations are not idempotent, so do not retry a reset or OTP request without user intent.

## Files

```ts
const cover = new File(["binary"], "cover.png", { type: "image/png" })

const created = await mira.posts.create().raw({
  title: "Hello",
  cover
})

// The server stores a generated key; use the value on the record.
const url = mira.posts.fields.cover.url(created.id, created.cover)
```

Every `x-kind: "file"` property gets a client in the `fields` map. A public field exposes `url(id, filename, { thumb? })`. A protected field exposes `asyncUrl(id, filename)` and `getToken()`, both handlers that you call with `.raw()`, and its `url` requires an explicit `{ token }`.

Multipart drops `null` and `undefined` values. When you upload a file and also need to clear another field, send the file first and then clear the field with a separate JSON update.

See [Files and uploads](/docs/core/files/) for storage keys and limits, and [HTTP API and files](/docs/reference/http-api/) for the routes.

## Continue

- [Auth](/docs/client-sdk/auth/): register, log in, and carry a session.
- [TanStack Query](/docs/client-sdk/tanstack/): invalidate caches after a write.
- [Files and uploads](/docs/core/files/): the file model behind multipart fields.
- [HTTP API and files](/docs/reference/http-api/): the write routes and status codes.
