# Browser telemetry persistence (issue #88)

- **Status:** Implementation-ready draft
- **Author:** GetterSethya
- **Date:** 2026-12-02
- **Issue:** [#88](https://github.com/GetterSethya/mira/issues/88)
- **Parent:** [#32](https://github.com/GetterSethya/mira/issues/32), closed by PR #91
- **Related:** [#89](https://github.com/GetterSethya/mira/issues/89), [#90](https://github.com/GetterSethya/mira/issues/90)

## The problem

The browser base slice ships console telemetry only. `BrowserApp.telemetry.logs()` and
`.spans()` reject, and the shared telemetry store has never run on OPFS. A browser app
that wants request traces after a reload has no supported path.

The missing pieces are coupled:

1. The app layer must opt into `makeTelemetryLayer({ storage: { mode: "shared" } })`.
2. The page must read the store without an admin session or a second SQLite connection.
3. A read must see rows that the telemetry core still holds in its queue.
4. The OPFS database must survive quota failures without taking the worker down.
5. Telemetry must stay bounded without the daily server cron.

S6 proved append, read, and retention against a WASM memory client. This design adds the
missing lifecycle, transport, quota, and eviction behavior.

## Overview

Add opt-in persisted telemetry to `createBrowserApp`:

```ts
createBrowserApp({
  appId: "example-browser",
  database: { mode: "opfs", worker: port }, // port: page-transferred MessagePort
  collections: [Users, Posts],
  rules: [userRules, postRules],
  telemetry: { mode: "shared" }
})
```

"OPFS" is the Origin Private File System. When `mode` is `"shared"`, the app builds
`.telemetry(makeTelemetryLayer({ storage: { mode: "shared", caps: { logs: 10_000, spans: 5_000 } } }))`.
The store creates `logs` and `spans` in the same OPFS database as application data.

The page reads through `BrowserClient.telemetry`; the worker exposes the same handle on
`BrowserApp.telemetry` for tests and worker-internal code.

Three invariants:

1. **One build, one connection.** The telemetry read runs inside the same Fetch handler
   and app layer as collection routes. No second SQLite client or database is created.
2. **A quota failure is data, not a crash.** The store maps quota-shaped failures to
   `TelemetryQuotaExceededError`. The core drops the batch and keeps serving. A quota
   failure during layer construction degrades to console telemetry instead of killing
   the app.
3. **Reads are ordered after writes.** The telemetry core provides a
   `TelemetryFlush` service. Every read and every retention call flushes first; if the
   flush cannot finish within five seconds the read fails with a 504 instead of returning
   a stale page.

## Goals

- Persist telemetry logs and spans in the app's OPFS database.
- Read both tables after a reload through `BrowserClient.telemetry`.
- Return a tagged quota error from the store and keep the worker alive.
- Enforce 10,000 log rows and 5,000 span rows at write time.
- Provide a manual retention call that deletes rows older than a cutoff.
- Keep console telemetry as the default and keep the page bundle free of the SQLite driver.

## Non-goals

- No automatic background retention timer. Callers run `maintain()` when they want it.
- No telemetry HTTP routes on a real server without the existing admin gate.
- No separate telemetry database. OPFS is single-writer; a second database is unsafe.
- No log shipping, export, or dashboard SPA.
- No security boundary against same-origin code or the device user.
- No cap adjustment through `createBrowserApp`. Caps are fixed for the browser.

## Technical plan

### Transport: a typed bridge message, a private handler route

The parent scope mandates a typed bridge message:

```text
{ id, type: "telemetry", target: "logs" | "spans", query }
```

The page never calls `/api/_telemetry/*` and never imports the SQL store. The worker
owns the store and answers the message:

```text
BrowserClient.telemetry.logs(query)
  → requestWorker.postMessage({ type: "telemetry", id, target: "logs", query })
  → request worker decodes the message with BridgeTelemetryRequestSchema
  → BrowserApp.telemetry.logs(query)
  → webHandler.handler(new Request("https://mira.local/__mira/telemetry/logs?...",
        { headers: { "x-mira-telemetry-token": token } }))
  → private telemetry route (token checked from the header)
  → private telemetry route
  → TelemetryFlush.flush()
  → TelemetryStore.read.listLogs()
  → JSON page
  → worker posts { type: "telemetry-logs", id, page }
  → page resolves the pending promise
```

The private route is mounted by `WebHandlerOptions.internalTelemetryToken`, not by
`RouterFeatures`. `serve()` and `buildLayer()` never mount it. The token is a per-build
`crypto.randomUUID()` generated in the worker and sent as the `x-mira-telemetry-token`
header; a host that forwards HTTP cannot guess it, and the browser handler sets
`disableLogger: true` so the header value is not written to an access log. A host that
opts into exposing the handler explicitly accepts the risk. The server's
`/api/_telemetry/*` group stays admin-gated and is not mounted in the browser.

The private paths reuse the existing route handlers
(`telemetryLogsRoute`, `telemetrySpansRoute`, `telemetryMaintainRoute`). That keeps one
limit clamp, one filter parser, one cursor rule, and one error shape. The page message
carries the query as structured-cloned data; the worker's private request encodes the
filter with `FilterNodeSchema` and the route parses it with the same schema.

The bridge carries a second message for retention:

```text
{ id, type: "telemetry-maintain", olderThanDays }
→ { type: "telemetry-maintain-result", id, result: { logs, spans } }
```

Bridge result and error shapes:

```ts
{ type: "telemetry-logs", id, page: TelemetryLogPage }
{ type: "telemetry-spans", id, page: TelemetrySpanPage }
{ type: "telemetry-maintain-result", id, result: TelemetryDeleteResult }
{ type: "error", id, error: { tag: string, message: string } } // one request
{ type: "error", error: { tag: string, message: string } }     // boot only, no id
```

The client keeps one id counter and one pending table. Each entry records the expected
result discriminator; a reply with a different discriminator rejects that entry instead of
resolving it. An id-bearing error rejects one entry; only an id-less error is a boot
failure. The client maps `BrowserTelemetryQuotaError` and `TelemetryQuotaExceededError`
tags to `BrowserTelemetryQuotaError`, `BrowserTelemetryUnavailableError` to the same page
error, and any other telemetry route failure to `BrowserTelemetryRequestError` with the
HTTP status, so callers branch on a tag instead of parsing a string.

### Read contract

The exported type is one interface, used by both `BrowserApp.telemetry` and
`BrowserClient.telemetry`. The page-safe query is `BrowserTelemetryQuery`; it is
structurally identical to the store's `TelemetryListQuery` and to the bridge schema, and
the duplication keeps the page entry from importing the store module.

```ts
interface BrowserTelemetry {
  logs(query?: Partial<BrowserTelemetryQuery>): Promise<TelemetryLogPage>
  spans(query?: Partial<BrowserTelemetryQuery>): Promise<TelemetrySpanPage>
  maintain(options?: { readonly olderThanDays?: number }): Promise<TelemetryDeleteResult>
}

interface BrowserTelemetryQuery {
  readonly limit: number          // logs default 100; spans default 50
  readonly after: number | null   // exclusive seqId cursor; null starts at the newest row
  readonly filter: FilterNode | null
  readonly traceId: string | null // spans only; ignored for logs
}

interface TelemetryLogPage {
  readonly items: ReadonlyArray<TelemetryLogRow>
  readonly total: number          // matching rows
  readonly nextCursor: number | null
}

interface TelemetrySpanPage {
  readonly items: ReadonlyArray<TelemetrySpanRow>
  readonly total: number          // unfiltered: distinct trace count; filtered: matching rows
  readonly nextCursor: number | null
}

interface TelemetryDeleteResult { readonly logs: number; readonly spans: number }
```

`TelemetryLogRow` carries `seqId`, `id`, `level`, `message`, `created`, `updated`,
`traceId`, and `spanId`. `TelemetrySpanRow` carries `id`, `name`, `traceId`, `spanId`,
`parentSpanId`, `kind`, `durationMs`, `status`, `error`, `attributes`, and `created`.

The unfiltered span page selects up to `limit` newest traces and returns a flat `items`
array of their spans ordered by `created` ascending, sliced to at most `limit` rows. Spans
from different traces are not nested. `total` is the number of distinct traces in that
mode, and `items` is hard-capped at 2,000 rows as a safety net. A filtered or `traceId`
query is a flat span page: `total` counts matching rows, not traces. The example label says
"span traces" for the unfiltered page.

`src/telemetry/wire.ts` holds the page-safe schemas for rows, pages, queries, and delete
results. The row and page interfaces remain in `store.ts` and are type-imported by the
bridge, page client, and worker. The defaults live in `src/browser/telemetry.ts`
(`LOG_QUERY`, `SPAN_QUERY`, `resolveTelemetryQuery`, `DEFAULT_RETENTION_DAYS`).

`TelemetryFlush` is provided only by `makeTelemetryLayer` (the shared/dedicated SQL
layer). The console builder default has no store and no flush; its private route is not
mounted. The degraded layer uses the console logger/tracer and a refusing store, so it
also has no flush and its reads return 503.

`after` is an exclusive `seqId` cursor: a page returns rows with `seqId < after`, so paging
walks from newest to oldest. `nextCursor` is the `seqId` of the last returned row (the
lowest in the page) and is passed back as `after`; `null` means there are no more rows. A
non-integer or negative value is ignored and falls back to the newest page. `traceId` is
a span shortcut and is ignored for logs, matching the current server route. `limit` is
clamped by the route to 1..1,000 logs and 1..200 spans.

### Store states

| State | Store service | `read` | Read route | Browser API |
|---|---|---|---|---|
| Console (default) | absent | - | not mounted in the browser; `200` disabled body on the server | `BrowserApp` rejects with `BrowserTelemetryUnavailableError` before it sends |
| Degraded (shared boot failed) | present, refusing | `null` | `503 telemetry_read_unavailable` | rejects with `BrowserTelemetryUnavailableError` |
| Healthy shared | present | `TelemetryReadShape` | `200` page | resolves with the page |

The server's "disabled body" remains
`{ logs: [], total: 0, limit: 0, nextCursor: null, error: "..." }` (or the span
equivalent) so existing server clients keep working.

### Migrations and ordering

The telemetry store builds its own `Migrator` inside `makeSqlTelemetryStoreLayer`. It uses
`_telemetry_collections` and `_telemetry_migrations` and creates `logs` and `spans`; it
never touches `_collections` or `_migrations`. The app's auto-migration runs later from
`buildServiceLayer`. Both use the same `SqlClient`, so the client serializes them.

The browser facade rejects reserved collection names case-insensitively (`Logs` and
`SPANS` collide with the physical tables), because SQLite table names are ASCII
case-insensitive. The server shared store does not add a new guard; a server app that uses
a lowercase `logs` collection with shared telemetry is already a collision and is out of
scope for this issue.

The ready probe resolves only after the whole foundation layer, including the telemetry
store, has built. The first real collection request cannot race the telemetry tables.

### Readiness

`createBrowserApp` starts the handler build with a probe request to
`https://mira.local/__mira/ready`. `buildWebHandler` always mounts that private path and it
returns 200; `serve()` never mounts it. The probe forces `toWebHandler` to finish the layer
build and migrations. `BrowserApp.ready` resolves only on that exact 200 and rejects on any
other status or a thrown build error.

`startRequestWorker` awaits `ready` before it posts `"ready"`, so `BrowserClient.ready`
keeps its documented meaning: the layer and migrations finished. A degraded telemetry
layer still counts as ready, because the app is serving; telemetry reads report their own
503. `drain` is the existing `{ type: "drain" }` message; the worker waits for an
in-flight boot before it disposes.

### Flush

The telemetry core buffers rows. Add `TelemetryFlush`, a core-owned service:

```ts
class TelemetryFlush extends Context.Service<
  TelemetryFlush,
  { readonly flush: Effect.Effect<void> }
>()("TelemetryFlush") {}
```

The core counts queued and in-flight rows for logs and spans and also counts settled rows.
`flush` snapshots `settled + pending` at entry and waits until the settled count reaches
that snapshot, with a five-second deadline. It therefore waits only for work that existed
when the read began, not for rows produced later. It uses a real timer (not
`Effect.sleep`, which would never advance under the `it.effect` TestClock). If the
deadline expires it logs `[telemetry] flush timed out ...` with `console.error` and fails
with `TelemetryFlushTimeoutError`; the route maps that to HTTP 504. A read therefore
either sees the rows that existed at entry or fails, never silently returns a stale page.

The browser shared layer uses `flushBatchSize: 100` and no flush interval, so the consumer
takes whatever is queued and the explicit flush is the read boundary. The server defaults
remain the core defaults (batch 1, no interval) unless configured. The read latency tail
is the five-second timeout, and it is paid only when the store is not making progress.

`telemetryLogsRoute`, `telemetrySpansRoute`, and `telemetryMaintainRoute` call
`flushTelemetry` before they touch the store.

### Caps

Browser caps are fixed at 10,000 logs and 5,000 spans. The shared storage config accepts
`caps` so the store can be tested and reused; the app cannot override the browser values.
Row caps bound rows, not bytes, so the core also truncates a log message, a span name, a
span error, and each string span attribute to 4,000 characters at ingest. Span attributes
are limited to 64 keys and 16,000 characters in total. A single row therefore cannot
exhaust the origin on its own, and a 200-row span page stays under the bridge cap.

`makeSqlTelemetryStoreLayer` validates caps as positive safe integers and throws
`TelemetryCapsError` during construction.

After a successful append, the store keeps the newest cap rows with one range delete:

```sql
DELETE FROM <table>
WHERE <seqId> < (
  SELECT <seqId> FROM <table> ORDER BY <seqId> DESC LIMIT 1 OFFSET ?
)
```

`seqId` is a monotonically increasing row sequence, so the highest values are the newest
rows. The subquery asks for the cap-th newest row; the delete removes everything older.
When the table is below the cap, the subquery returns the highest row and the comparison
deletes nothing; at exactly the cap, it returns the cap-th newest row and also deletes
nothing. The statement is idempotent, so a retry is safe.

Trimming is amortised. Each table has a counter of rows appended since its last trim. The
store trims when that counter reaches `max(1, floor(cap / 100))`; the counter resets when
a trim is attempted, whether or not the delete succeeds. The first append after a process
starts with an empty counter may therefore overshoot by at most that threshold. That
bounds the overshoot to about one percent of the cap while keeping the hot path from
running the delete on every log line. Trim failure is best effort: the store logs with
`console.warn`, never the telemetry logger, and leaves the rows for the next append. A
caller transaction that joins the append is unsupported with caps, because a failed trim
can poison the transaction; this is documented in the store config comment.

### Quota

S12 recorded the real Chrome 158 shape. The SQLite worker posts a plain
`{ message, code }` cause; the Effect SQL client wraps it in `SqlError` with an
`UnknownError` reason:

```text
TelemetryStoreError
  cause: SqlError "Failed to execute statement"
    reason: UnknownError
      cause: { message: "Failed to execute 'write' on 'FileSystemSyncAccessHandle':
                        No space available for this operation", code: 22 }
```

`src/telemetry/quota.ts` walks both `reason` and `cause` edges (a queue bounded to 12
visited nodes) and returns true for:

- `name === "QuotaExceededError"`
- a numeric `code` of 22 (DOMException `QUOTA_EXCEEDED_ERR`)
- a numeric `code` whose low byte is 13 (`SQLITE_FULL`) **and** a message that matches the
  quota message set below
- a string `code` starting with `SQLITE_FULL`
- a message containing `quota`, `database or disk is full`, `sqlite_full`, or `no space`

A bare `code: 13` with a non-quota message is not enough: DOMException code 13 is
`INVALID_MODIFICATION_ERR`. `SQLITE_IOERR` and generic `disk I/O error` stay normal store
errors.

`sql-store.ts` maps append and retention failures through this predicate. Reads use a
non-quota mapper; a SELECT can fail a temp b-tree at the quota edge, but it is reported as
`TelemetryStoreError` and HTTP 500, not 507.

The telemetry core catches a quota error and treats it as terminal for the current batch:
it drops the rows, logs `[telemetry] quota exceeded; dropping N rows` with
`console.error`, and does not split and retry. The error is handled inside the core, so it
never becomes an unhandled rejection and the worker keeps serving. S12 confirms a later
request succeeded after the quota was hit.

The typed error is observable in three places: `mapStoreError` returns
`TelemetryQuotaExceededError` (unit-tested), the core logs the drop (S12), and
`maintain()` returns 507 that the page maps to `BrowserTelemetryQuotaError`. A normal
request does not receive the error because the core owns the append.

### Boot degradation

`makeTelemetryLayer` wraps the store in `Layer.orDie`, which turns a typed build failure
into a layer defect. A full origin during table creation would otherwise fail the whole
app.

The browser wraps the shared layer:

```ts
makeTelemetryLayer(...).pipe(
  Layer.catchCause(makeDegradedTelemetryLayerWithWarning)
)
```

`makeDegradedTelemetryLayer` provides the real console layer (logger and tracer) plus a
store whose appends and retention fail with `TelemetryStoreError` and whose `read` is
`null`. Console output does not depend on a successful append, so application logs stay
visible. The warning uses `console.warn` outside the merged logger. A telemetry read
returns 503 and the page reports `BrowserTelemetryUnavailableError`.

`Layer.catchCause` recovers any cause, including the `orDie` defect;
`Layer.provideMerge` gives the console layer the refusing store and still exports it. The
recovery is intentionally broad: a browser app must still serve collection routes even if
the telemetry layer has a programming error. The warning prints the cause, so the defect
is visible rather than silent.

### Retention

`POST /__mira/telemetry/maintain?olderThanDays=N` (with the
`x-mira-telemetry-token` header). `olderThanDays` is optional,
defaults to 30 (an empty value also defaults to 30), allows fractions, and must be between
0 and 36,500 inclusive; a non-finite or out-of-range value returns 400. `0` means "older
than now" and is the demo/test path. The route:

1. rejects a degraded store with 503,
2. flushes the core (504 on timeout),
3. computes the cutoff,
4. calls `deleteOlderThan(cutoff, { maxBatches: 1 })`.

One call deletes at most one `RETENTION_BATCH_SIZE` (1,000) batch per table, so at most
1,000 logs and 1,000 spans. `maxBatches` is fixed to 1 by the private route; the page
cannot ask for an unbounded delete. The server cron keeps the default of up to 1,000
batches (1,000,000 rows) per table per run. The store validates `maxBatches` as a positive
safe integer for direct callers.

### Eviction

Telemetry shares the app's OPFS database and therefore the app's eviction behavior.
`createBrowserClient` (the page, where `StorageManager.persist()` exists) requests
`navigator.storage.persist()` when OPFS is in use. A denial is ignored; the database is
still usable and only eviction is more likely.

S12 found that `navigator.storage.estimate()` does not reflect a DevTools quota override,
so it is not a quota gate. Writes are the source of truth.

The marker, warning, and Reset ship in
[#92](https://github.com/GetterSethya/mira/issues/92); see
`docs/designs/browser-opfs-eviction.md`. An evicted origin starts no worker, so telemetry
reads and writes have no client to run through. The page shows the warning, disables the
telemetry controls with the other data controls, and offers Reset. Reset deletes `opfs/`,
`files/<appId>/`, and the marker, reloads, and creates a fresh schema that includes the
shared telemetry tables. Telemetry keeps its own write caps; a quota-limited write is still
a dropped batch, not an eviction.

## Terms

- `TelemetryStore` and `TelemetryReadShape`: the SQL-free store interface in
  `packages/mira/src/telemetry/store.ts`.
- `makeSqlTelemetryStoreLayer` and `RETENTION_BATCH_SIZE`: the SQL store in
  `packages/mira/src/telemetry/sql-store.ts`.
- `makeTelemetryLayer`: composes the store with the core logger/tracer in
  `packages/mira/src/telemetry/layer.ts`.
- `FilterNode` and `FilterNodeSchema`: the recursive filter type and codec exported by
  `@gettersethya/mira-client`.
- `RouterFeatures`, `serve()`, and `buildLayer()`: the server route assembly in
  `packages/mira/src/http/router.ts` and `packages/mira/src/app/app.ts`.
- `buildWebHandler()`: the Fetch-handler entry in `packages/mira/src/app/app.ts`.
- `.telemetry(...)`: the app builder step that installs a telemetry layer.

## Alternatives considered

### Context capture in `buildWebHandler`

Rejected. It required rebuilding the router layer around a captured context and made
`ready`, dispose ordering, and build failure harder to define. A private route reuses the
handler that `buildWebHandler()` already returns.

### Unauthenticated public `/api/_telemetry/*` routes

Rejected. `RouterFeatures` is public and `serve()` forwards it, so a server caller could
expose reads and a delete endpoint. The private `__mira` route is mounted only by
`WebHandlerOptions.internalTelemetryToken`, which `serve()` never sets.

### Reading through the admin telemetry routes

Rejected. They require an admin session, and the browser app has no admin collection. The
private route reuses the same handlers without weakening the server's gate.

### A second SQLite connection for telemetry

Rejected. OPFS access handles are exclusive. A second connection would need a second
SQLite worker and a second port, and the app would have two writers and two migration
owners.

### Automatic retention on boot

Rejected for the default path. A boot-time delete adds latency to every cold start and can
fail on a full disk. `maintain()` is explicit and testable. An app can call it after boot
or on a timer.

### A cap check in the telemetry core

Rejected. The core is SQL-free by design. Caps are a storage concern and belong next to
the insert and delete statements.

## Detailed implementation plan

### `packages/mira/src/http/router.ts`

- Keep `RouterFeatures.telemetryRoutes: boolean`; the server keeps the admin-gated reads.
- Do not mount any browser-only route here.
- Update the feature comment: the browser reads through a private handler route.

### `packages/mira/src/app/app.ts`

- Add `WebHandlerOptions.internalTelemetryToken?: string`.
- In `buildWebHandler`, mount
  `/__mira/telemetry/logs`, `/spans`, and `/maintain` only when the token is set.
- `buildLayer`/`serve` never see the option.

### `packages/mira/src/http/telemetry-routes.ts`

- Add `flushTelemetry` using `TelemetryFlush`.
- Return 503 when the store exists but `read` is null.
- Clamp logs to 1..1,000 and spans to 1..200; validate `after` as a non-negative integer
  (invalid values fall back to the newest page).
- Add `telemetryMaintainRoute` with day validation, a flush, one retention batch, a
  degraded-store 503, quota-to-507, and store-error-to-500.
- Slice trace-span responses to the limit.

### `packages/mira/src/telemetry/core.ts`

- Add `TelemetryFlush` and pending counters.
- Increment on queue offer; decrement after the append path settles.
- Flush with a real five-second timer and a `console.error` diagnostic on timeout.
- Treat quota as terminal and log the count.
- Wrap each consumer batch in `catchCause` so a defect does not kill the fiber.
- Keep the existing drain finalizer.

### `packages/mira/src/telemetry/tracer.ts`

- Report an accepted span so the core can count it.

### `packages/mira/src/telemetry/store.ts`

- Add `TelemetryCapsConfig`, `TelemetryDeleteOptions`, `TelemetryCapsError`.
- Re-export `TelemetryQuotaExceededError`.
- Widen append and delete error channels to include quota.
- Keep reads on `TelemetryStoreError | ValidationError`.

### `packages/mira/src/telemetry/quota.ts` (new)

- `TelemetryQuotaExceededError` tagged error.
- `isQuotaError` with the S12-verified shapes and both-edge walk.

### `packages/mira/src/telemetry/sql-store.ts`

- Accept `caps`; validate with `TelemetryCapsError`.
- Trim with the range delete, amortised by a per-table counter.
- Trim failure uses `console.warn`, never the telemetry logger.
- Map append and delete failures through `isQuotaError`; reads use a non-quota mapper.
- Pass and validate `maxBatches`.
- Retention warnings use `console.warn` and the effective batch count.

### `packages/mira/src/telemetry/layer.ts`

- Add `caps` to the shared variant.
- Return `TelemetryStore | TelemetryFlush` from `makeTelemetryLayer`.
- Add the quota error to `logCleanupCronDef`'s error type.
- Use conditional spread for `caps`.

### `packages/mira/src/telemetry/degraded.ts` (new)

- Real console layer plus a refusing store.
- Warning helper using `console.warn`.

### `packages/mira/src/browser/app.ts`

- Add `BrowserTelemetryOptions { mode?: "console" | "shared" }`.
- Export one `BrowserTelemetry` interface with `logs`, `spans`, and `maintain`.
- Add `BrowserApp.ready`.
- Build the shared layer with fixed caps and `flushBatchSize: 100`.
- Wrap the shared layer in `Layer.catchCause` with the degraded layer.
- Generate the private token with `crypto.randomUUID()`.
- Build the ready probe.
- Implement `telemetry` by calling the handler with private URLs.

### `packages/mira/src/browser/telemetry.ts` (new)

- Page-safe query defaults, private URL building, response decoding, and error mapping.
- No SQL, migrator, or driver import.

### `packages/mira/src/telemetry/wire.ts` (new)

- Page-safe row, page, query, and delete-result schemas.
- Used by the bridge, the page client, and the worker.

### `packages/mira/src/http/bridge.ts`

- Add `BridgeTelemetryRequestSchema`, `BridgeTelemetryMaintainSchema`, and the three
  result schemas.
- Add them to the inbound and outbound unions.
- `toBridgeError` prefers `_tag` over `name`.

### `packages/mira/src/browser/client.ts`

- Use the shared `BrowserTelemetry` type.
- Send typed telemetry messages and resolve the matching result.
- Use one id space and one pending table; reject a mismatched result.
- Treat an error with a numeric `id` as a one-request rejection; only an id-less error is
  a boot failure.
- Clear the ready timer in `failBoot`, reject `ready` on dispose, and wire the SQLite
  worker error.
- Request `navigator.storage.persist()` on the page for OPFS.

### `packages/mira/src/browser/worker.ts`

- Decode and dispatch telemetry messages before the HTTP request decode.
- Await `BrowserApp.ready` before posting `"ready"`.
- Await an in-flight boot before draining.
- Use `_tag` for boot errors.

### Barrels and exports

- Add `TelemetryCapsConfig`, `TelemetryDeleteOptions`, `TelemetryCapsError`, and
  `TelemetryQuotaExceededError` to the four server entries.
- Export `BrowserTelemetry`, `BrowserTelemetryOptions`, `BrowserTelemetryQuotaError`,
  `BrowserTelemetryRequestError`, and `TelemetryQuotaExceededError` from
  `@gettersethya/mira/browser`.

### `apps/example-browser`

- Enable `telemetry: { mode: "shared" }`.
- Add "Read telemetry" and "Run retention" buttons and a `#telemetry` element.
- Show log count, span trace count, newest message, and the oldest log id.
- Smoke: read, capture the oldest id, reload, read again, and assert the same id and a
  non-decreasing count.

### Docs and changelog

- `apps/landing/src/lib/docs/content/browser.md`: replace the rejection row, add the
  shared-mode API and quota behavior, link issue #88.
- `apps/landing/src/lib/docs/support-matrix.ts`: update the Browser note and regenerate
  `support-matrix.md`.
- `apps/example-browser/README.md`: replace the console-only limitation.
- `CHANGELOG.md`: add an Unreleased entry.

## Spikes and evidence

References:

- S6: `.egm/browser-32-scope-2026-12-01/spikes/S6.md` on the authoring workstation.
- S2b: the OPFS boot/rebuild spike in the same directory.
- Parent scope: [browser-runtime-scope.md](./browser-runtime-scope.md).

### S10: private telemetry route through the existing handler (complete)

`tests/app/web-handler.test.ts` builds an app with shared telemetry and a private token,
calls the private logs and maintain routes with no admin token, and verifies that the
default `/api/_telemetry/*` routes still return 401. `tests/telemetry/telemetry-routes.test.ts`
also provides a `TelemetryFlush` service and asserts the logs route calls it before the
read. The example reads the same private route through the bridge.

Result: **PASS**. Four web-handler tests plus `tests/telemetry/flush.test.ts`; private calls
200, default calls 401, and the flush test reads the marker log immediately after
`TelemetryFlush.flush`.

### S11: OPFS telemetry persistence across reload (complete)

`apps/example-browser` runs OPFS + shared telemetry. The smoke creates a post, reads
telemetry, captures the oldest log id, reloads, logs in, reads again, and asserts the
oldest id is unchanged and the count did not drop.

Result: **PASS**. The smoke reported
`PASS: browser example persisted ... across reload`. The oldest-id assertion makes an
empty or reset store fail.

### S12: quota shape and worker survival (complete)

A Playwright spike used CDP `Storage.overrideQuotaForOrigin` at 1.5 MB, then created posts
with 700 KB bodies until writes failed.

Result: **PASS**. The chain was
`Failed to execute 'write' on 'FileSystemSyncAccessHandle': No space available for this
operation, code=22`. The predicate matches `no space` and code 22. The console showed
`[telemetry] quota exceeded; dropping N rows`; a later create succeeded and a list
request returned rows. `estimate()` reported a 10.7 GB quota during the override, so it is
not a gate.

### S13: cap enforcement (complete)

`tests/telemetry/caps.test.ts` appends five logs and four spans with caps of three and
two. It reads back the newest rows, checks a below-cap append, and checks a zero cap.

Result: **PASS**. Newest rows kept; below-cap unaffected; zero cap throws.

## Acceptance mapping

| Acceptance | Design |
|---|---|
| OPFS app enables shared telemetry, writes, reloads, reads through `BrowserApp.telemetry` and `BrowserClient.telemetry` | shared mode, typed bridge message, private route, `TelemetryFlush`, S11 oldest-id check |
| A read immediately after a request sees that request's rows | flush before every read; no browser flush interval; S10 route test |
| Quota-limited write returns a typed error and does not crash the worker | store returns `TelemetryQuotaExceededError`; core drops the batch; `maintain` returns 507; S12 |
| Retention deletes old rows manually | private maintain route, one bounded batch per call |
| Caps enforced at write time | range trim after append, amortised, S13 |
| A shared-store boot failure still serves the app | `Layer.catchCause` to the real console layer plus a refusing store |
| Console mode rejects instead of silently returning empty pages | `BrowserApp` rejects before it sends; `BrowserClient` maps a missing store error |
| Internal telemetry cannot be mounted by `serve()` | `WebHandlerOptions.internalTelemetryToken`, never `RouterFeatures` |

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Private route exposed by a forwarding host | Per-build UUID token; no `RouterFeatures` switch; `serve()` cannot mount it |
| Reads miss buffered rows | `TelemetryFlush` before every read; real timer; oldest-id smoke |
| Cap trim fails after a committed insert | Trim is best effort; append succeeds; `console.warn` avoids a telemetry feedback loop |
| Cap trim runs on every log line | Amortised counter, range delete, no full-table anti-join |
| Quota shape differs in another browser | Name, DOM code 22, SQLite full code plus message, and S12 message text; other I/O stays non-terminal |
| A consumer defect kills the fiber | `catchCause` per batch; pending counters settle |
| A full origin kills boot | `Layer.catchCause` to console + refusing store; app still serves |
| Page bundle pulls SQLite | Page sends data; SQL and migrator stay in the worker; the example build fails if the page bundle contains a SQLite token |
| Maintain blocks requests | One 1,000-row batch per call; documented; caller repeats |
| Eviction removes app and telemetry | Same origin-wide policy; `persist()` on the page; estimate is not a gate |
| S6 cold-boot delta is not separately measured | The OPFS smoke boots and reads within the existing 20 s budget; a cold-boot timing comparison remains a follow-up |

## Implementation state

The working tree contains the implementation described here: the shared store, caps,
quota mapping, degraded layer, private routes, typed bridge messages, example controls,
smoke assertions, docs, and tests. The plan above is the delta checklist; the S10-S13
reports under `.egm/browser-88-telemetry-2026-12-02/spikes/` hold the evidence.

Bundle sizes after the change (Chrome build, gzip):

| Asset | Raw | Gzip |
|---|---|---|
| `page.js` | 703 KB | 144 KB |
| `request-worker.js` | 4.39 MB | 1.29 MB |
| `sqlite-worker.js` | 3.78 MB | 1.17 MB |
| `wa-sqlite.wasm` | 593 KB | 290 KB |

The page grows by about 5 KB gzip because it now carries the bridge schemas and the
telemetry handle. The SQLite driver, migrator, and SQL store stay in the worker.

## Accepted gaps and waivers

- **S6 cold-boot delta.** The parent scope asks for a cold boot with telemetry no more
  than 500 ms slower than without it. This change does not measure that delta; the OPFS
  smoke boots and reads within the existing 20 s budget. A timing comparison is a
  follow-up.
- **Non-SQLite cap trim.** The trim statement is covered on SQLite only. Its shape uses the
  same derived-table form as the existing retention delete, but MySQL, MariaDB, and
  PostgreSQL cap coverage remains a follow-up.
- **Eviction marker and Reset.** Ship in #92; see `docs/designs/browser-opfs-eviction.md`.
  Usage display remains a follow-up.
- **Boot-degradation integration test.** The recovery test uses a synthetic dying layer;
  a full failing-migration test is a follow-up. The `Layer.catchCause` primitive is
  exercised.
- **Trace-grouped pagination.** The unfiltered span page slices rows to `limit`, but the
  cursor is the last trace's `maxSeqId`; a trace with more than `limit` spans is truncated
  and its remainder is skipped on the next page. Use a larger `limit` or a `traceId`
  query for such traces. This is a known trade-off of keeping the existing server cursor.

## Rollout

- Default remains console telemetry, so existing apps do not change.
- Shared mode is opt-in and documented as browser-only.
- No package version bump in this change; the changelog entry goes under Unreleased.
- Follow-ups stay separate: #89 (table rebuild), #90 (file storage), #39 (public preset).
