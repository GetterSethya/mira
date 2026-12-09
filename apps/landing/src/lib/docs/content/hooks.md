A hook runs at a named point in a request or a background job, and every hook is optional. Blocking stages can rewrite the context before the service continues, while success and error stages are detached observers that never delay the response.

## Lifecycle hooks

```ts
import { Effect } from "effect"
import { MiraPlugin } from "@gettersethya/mira"

const BootPlugin = MiraPlugin.define({
  onBootstrap: () => Effect.log("[boot] ready")
})
```

`onBootstrap` runs during layer startup, after the socket binds and before requests are handled. It may use `AppConfig` and `CollectionService`.

The interface also declares `onServe` and `onTerminate`, but the current `serve()` parks in `Layer.launch` before reaching them. Put required startup work in `onBootstrap` and required cleanup on your platform's shutdown signal.

## Record hooks

Each action has four stages. For create they are `onRecordCreate` (pre), `onRecordCreateExecute`, `onRecordCreateSuccess`, and `onRecordCreateError`. Update and delete use the same four names with `Update` and `Delete` in place of `Create`.

Every record hook accepts an optional `collections` allowlist, and cron hooks use a `crons` allowlist. Omit it to run for all collections or crons. `onCollection(collections, handler)` and `onCollectionSuccess(collections, handler)` build the same record objects.

The contexts are `RecordHookContext` (`{ collection, data, record, auth }`), `RecordResultContext` (the same plus `result`), and `HookErrorContext` (`{ collection, action, error, auth }`).

For create, `record` is `undefined` and `data` is the payload. For update and delete, the decorator loads the row through the collection's `view` path, so `record` is view-rule-gated and hidden-field-stripped rather than a raw stored row. Update's `data` carries the incoming patch, and delete passes that loaded row as both `record` and `data`.

Pre and execute hooks return the next context. Return `{ ...ctx, data: { ...ctx.data, ... } }` to patch the write before the service sees it. Execute runs after the pre stage, and the inner service call receives the execute stage's rewritten `data`.

## List and view hooks

`onRecordList` receives `ListHookContext`: `{ collection, filter, sort, select, expand, cursor, limit, auth }`. `cursor` and the success hook's `nextCursor` are opaque `number | string` values; do not parse or compare them. Its success hook adds `items` and `nextCursor`, and its error hook receives `HookErrorContext`.

`onRecordView` receives `ViewHookContext`: `{ collection, id, select, expand, auth }`. Its success hook adds `result`. Use these hooks to inject tenant filters or force a select list. The success stage is an observer and cannot change a record.

## Ordering and forwarding

Blocking stages run serially in plugin declaration order, and each handler returns the context the next plugin receives, so a later plugin sees earlier rewrites. These stages block the request, so avoid slow I/O there.

Success and error stages are observers. They are detached with `Effect.forkDetach`, wrapped so a defect stays in that fiber, and the decorator catches their failures. The request never waits on them, and an observer cannot change the result. On failure the decorator re-raises the original `CollectionError` immediately; the detached error observer runs independently.

The decorator forwards rewrites selectively. A list hook may change `limit`, `filter`, `sort`, `select`, and `expand`; the original `cursor` and request context still reach the service. A view hook may change `select` and `expand`; the original `id` and context still reach the service. Create and update forward the execute stage's `data`, and delete forwards the original `id` and context.

Rewrites to `cursor`, `id`, and `auth` are not forwarded, so a hook cannot repaginate a list, redirect a read, or swap the caller identity.

## Email hooks

Plugins can use the `EmailService` directly and observe outgoing mail. `onEmailSend` runs serially and may rewrite the message or set `skip: true`. `onEmailSent` and `onEmailError` are detached observers. The serial chain has a 2-second fail-open timeout, and error hooks never fire for a missing transport.

```ts
MiraPlugin.define({
  onEmailSend: {
    collections: ["users"],
    handler: (ctx) =>
      Effect.succeed({ ...ctx, message: { ...ctx.message, subject: `[Mira] ${ctx.message.subject}` } })
  },
  onEmailSent: {
    handler: (ctx) => Effect.log(`sent ${ctx.purpose}`)
  },
  onEmailError: {
    handler: (ctx) => Effect.logWarning(`email failed: ${ctx.error.code}`)
  }
})
```

The contexts carry `message`, `purpose`, `collection`, `userId`, and `originalTo`; `onEmailSend` also has `skip`. The built-in transport is SMTP. When no transport is configured the service still exists with `enabled: false`, so a plugin can check before sending. See [Email](/docs/operations/email/) for transport setup and auth flows.

## Continue

- [Cron](/docs/cron/): schedule jobs and observe their runs with the cron stages.
- [Plugins](/docs/plugins/): compose these hooks with routes, layers, and collections.
- [Email](/docs/operations/email/): configure the transport that the email hooks observe.
