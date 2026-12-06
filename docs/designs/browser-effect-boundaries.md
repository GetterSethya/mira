# Effect-idiomatic boundaries and inferred types

- Author: Getter Sethya
- Date: 2026-12-06
- Status: approved
- Spike: `.egm/effect-boundaries-2026-12-06/spikes/inventory.md` (local artifact)

## The problem

The browser worker boundary parses `unknown` messages by hand. `worker.ts` has
`readString`, `readNumber`, and `readBoolean`; `client.ts` and `bridge.ts` read
fields with `Reflect.get`. A wrong-typed field is silently dropped, so protocol
drift looks like a missing value instead of a rejected message. The same code
also carries `instanceof Error` and a few plain `new Error` calls on paths that
are not startup validation.

The repository already bans `any`, assertions, non-null assertions, and
`JSON.parse` in Effect code. The lint gate proves that. What it does not prove is
that every remaining `typeof`, `instanceof`, `Reflect.get`, and `try/catch` has a
reason. This change makes that reasoning explicit for the browser boundary and
removes the avoidable ones.

## Overview

This PR covers one tightly scoped slice: the page-to-worker control protocol
plus the shared cause-formatting helpers it depends on. It replaces the
hand-written field readers with Effect Schemas, routes malformed control
messages to `None`, keeps the two genuine host brand checks (`MessagePort` and
`Uint8Array`), converts the one plain-`Error` path on the async boot to a tagged
error, and removes redundant return annotations in the touched files.

The broad inventory (107 `try`, 307 `typeof`, 91 `Reflect.get`, 56 `new Error`
in `packages/mira/src`) is recorded in the spike. Most of it is a real platform
or capability boundary and stays. The deferred clusters are named as limits, not
silently ignored.

## Goals

- A page or worker control message is decoded once, with Effect Schema, into a
  typed value or `None`. No field is read with `Reflect.get` in the control
  path.
- The decoded value preserves every behavior the current code has: init fields,
  `proceed`, `cancel`, `drain`, `database-kind`, `ready`, `closed`, request
  error, telemetry request, telemetry maintain, clear-files.
- A malformed control message never throws. It either reaches the existing
  tagged error reply or is ignored, exactly as today, but the reason is a typed
  `None` instead of a silent drop.
- The `MessagePort` brand check stays, narrowed to one helper, because Schema
  cannot express the host brand portably.
- The `Uint8Array` byte-carrier checks stay, because Schema would decode a
  `Uint8Array` into a plain array and lose the byte view.
- Error tag and cause text come from Schema decoders, not `typeof` +
  `Reflect.get` + `instanceof Error`, in the browser and the shared helpers.
- Redundant return annotations in the touched files are removed. Kept
  annotations carry a one-line reason.
- The work ships with an oracle that owns the protocol decoders, plus the
  existing unit and Chrome smokes.

## Non-goals

- No migration of the worker transport to `@effect/platform-browser`
  `BrowserWorker`. That is a spike with a written parity report, not a change in
  this PR.
- No Schema rewrite of `collection/filter/compiler.ts`,
  `collection-service/decode.ts`, `http/router.ts`, or `http/auth.ts`.
- No change to the duck-typed quota classifier in `storage/quota.ts`.
- No change to the OPFS/IDB capability probes.
- No dashboard UI work.
- No behavior change to the #108/#109 eviction marker, lock, or quota paths.

## Technical plan

### New module: `packages/mira/src/browser/worker-protocol.ts`

A pure, DOM-free module that owns the control-message contract. Each decoder
builds its schema inside the function, so a broken schema is a call-time failure
the oracle can see, not a module-load failure. It exports:

- `decodeWorkerInit`: `{ type: "init", appId: string, databaseName?, databaseKind?, locked?, maxUploadBytes?, maxStoreBytes?, port?: unknown }`.
- `decodeWorkerProceed`: `{ type: "proceed" }`.
- `decodeWorkerCancel`: `{ type: "cancel", id: number }`.
- `decodeWorkerDrain`: `{ type: "drain" }`.
- `decodeWorkerId`: `{ id: number }`, for the error paths that only need an id.
- `decodeWorkerType`: `{ type?: string }`, for routing a non-control message.
- `decodeSqliteWorkerInit`: `{ databaseName?, port? }`, for the OPFS SQLite worker.
- `decodeWorkerOutbound`: the `database-kind`, `ready`, `closed`, and `error` union.
- `readPort(value: unknown)`: the one remaining `instanceof MessagePort` brand
  check, fed a decoded `unknown` field.
- `errorText`: the deepest cause message, then the error message.

The module has no `Request`, `Worker`, or `MessagePort` constructor call, so the
oracle can own it without a DOM.

### `worker.ts`

- Delete `readString`, `readNumber`, `readBoolean`.
- In `scope.onmessage`, decode the control message with the new decoders. Switch
  on the decoded variant. The existing `handleRequest` and `handleTelemetry`
  keep their `BridgeRequestSchema` / `BridgeTelemetry*` decode.
- Error paths use `decodeWorkerId(data)` instead of `readNumber(data, "id")`.
- The init path builds `BrowserWorkerInit` from the decoded struct, then calls
  `readPort` on `init.port`.
- Remove redundant `: void`, `: Promise<BrowserApp>`, `: Promise<void>`
  annotations.

### `client.ts`

- Replace the reflection block in `handleMessage` with
  `decodeWorkerOutbound(data)`. Handle `database-kind`, `ready`, `closed`, boot
  `error`, and request `error` from the typed variants.
- Keep `decodeMessage` (`decodeOutbound`) for request responses.
- Replace the two `new Error("A browser database eviction adapter requires a
  lockName.")` throws with a tagged error. If the branded plan type already
  guarantees `lockName`, make the branch unreachable instead.
- Remove redundant return annotations on internal async helpers.

### `bridge.ts`

- Replace the `Reflect.get` / `instanceof Error` body of `toBridgeError` with
  the shared Schema helpers. The envelope shape is unchanged:
  `{ type: "error", id, error: { tag, message, status? } }`.
- Keep `isBinaryBody` (`instanceof Uint8Array`) with a comment: Schema would
  lose the byte view.

### Shared cause text: `packages/mira/src/errors/cause.ts`

- `errorTag(error)`: `_tag`, then `name`, then `"Error"`.
- `deepestMessage(error)`: the deepest non-empty `message` on the `cause`
  chain, up to five links.
- `errorMessage(error)`: an `Error` message, otherwise `String(error)`.
- `isError(error)`: the `Schema.declare` brand.

The nine dialect/migrator/CLI files swap only their `instanceof Error` check for
`isError(value)`. They keep their own `Object.prototype.toString` or JSON
fallback, because those differ per call site. `worker-protocol.ts` composes
`deepestMessage` and `errorMessage` for the worker's text.

### Oracle-owned code

- `src/browser/worker-protocol.ts` (decoders, port brand, worker error text).
- `src/errors/cause.ts` (`errorTag`, `deepestMessage`, `errorMessage`, `isError`).

The worker runtime (`worker.ts`, `client.ts`, `sqlite-wasm-worker.ts`) is a
driver, not an oracle target, because it posts and awaits messages. A Chrome
smoke covers it end to end. `decodeWorkerOutbound` and `decodeSqliteWorkerInit`
are unowned unit/Chrome limits.

### Potential laws (need approval)

1. **Total control decode.** For every input value, each decoder returns an
   `Option` and never throws; each error helper returns a value and never throws.
   A malformed value returns `None`.
2. **Valid control round trip.** For every valid init / proceed / cancel /
   drain / type value, the decoder returns `Some` with the same `appId`,
   `databaseName`, `databaseKind`, `locked`, `maxUploadBytes`, `maxStoreBytes`,
   `port`, or `id` / `type`. For every value that is missing a required or
   `type` field, or has a wrong-typed field, the decoder returns `None`.
3. **Port brand.** `readPort` returns the value only when it is a real
   `MessagePort`; a shape-alike object, a string, `null`, or an absent value
   returns `undefined`.
4. **Error text.** For every tagged error, `Error`, string, nested-cause object,
   deep chain, and empty tail, `errorTag` and `errorText` match the independent
   model: tag is `_tag` then `name` then `Error`; text is the deepest non-empty
   message within five links.

Each law gets a calibration that the check must reject: a decoder that returns
`Some` for a wrong-typed field, a port check that accepts a shape-alike, and an
error-text model that returns the wrapper instead of the deepest cause.

### Acceptance

- Oracle written first, run through `oracle-gaps` on unchanged production. This
  is a refactor, so the oracle passes on old and new production with the same
  seed (per `oracles-design` section 7). A calibration and an authored mutant
  fail the intended law.
- Gap check on the owned files ends with `oracle-gaps: done` and `0 gaps`.
- `pnpm --filter @gettersethya/mira typecheck`, `pnpm lint`, and
  `pnpm lint:oracles` clean.
- Mira unit tests pass (1855 passed / 138 skipped baseline).
- Browser smoke and eviction smoke pass.
- A policy table lists every remaining `typeof` / `instanceof` / `try/catch` in
  the touched files and every kept return annotation, with its reason.

## Alternatives considered

1. **One repo-wide sweep.** Replace every `typeof`, `Reflect.get`, and
   `instanceof` in one PR. Rejected by author: the inventory shows most are
   real capability or driver boundaries; a single PR would mix protocol work,
   driver adapters, and request parsing, and no oracle would cover the whole
   surface. The written limits keep the rest visible.

2. **Keep the hand parsers and only fix `new Error`.** Rejected by author: it
   leaves the silent wrong-type drop, which is the actual defect class here. The
   Schema decode is the fix.

3. **Migrate the transport to `@effect/platform-browser` in this PR.**
   Rejected by author: the package is unstable and the current bridge has
   transferable ports, cancellation, and deterministic terminate. A spike must
   prove parity first.

4. **Use `Schema.instanceOf(MessagePort)`.** Not chosen: the host brand is not
   reliably expressible across Node, the browser, and a worker scope, and the
   task allows a narrow brand check. The check stays in one helper.

## Detailed implementation

| File | Change | Why |
|---|---|---|
| `packages/mira/src/browser/worker-protocol.ts` | **New.** Inline-Schema decoders, port brand, worker error text. | One typed contract for the control channel. |
| `packages/mira/src/browser/worker-messages.ts` | **Deleted.** | The hand parsers are gone; `readPort` moved to `worker-protocol.ts`. |
| `packages/mira/src/browser/worker.ts` | Decode control messages; delete readers; remove annotations. | The worker is the inbound boundary. |
| `packages/mira/src/browser/client.ts` | Decode outbound control; tagged lock-name error; remove annotations. | The page is the outbound boundary. |
| `packages/mira/src/databases/sqlite-wasm-worker.ts` | Decode `{ databaseName, port }` with Schema. | The OPFS SQLite worker is the same boundary. |
| `packages/mira/src/http/bridge.ts` | Schema-based `toBridgeError`; comment the `Uint8Array` brand. | One error envelope for page and worker. |
| `packages/mira/src/errors/cause.ts` | **New.** `errorTag`, `deepestMessage`, `errorMessage`, `isError`. | One Schema-based cause formatter. |
| `packages/mira/src/migrator/lock.ts` | Swap `instanceof Error` for `isError(value)`. | Typed check, same fallback. |
| `packages/mira/src/migrator/migrator.ts` | Schema-decode `message` / `cause`, then `isError`. | Remove the `typeof`/`in` hand parse. |
| `packages/mira/src/dialect/dialect-sqlite.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/dialect/dialect-postgres.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/dialect/dialect-mysql-migrations.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/dialect/dialect-mysql-core.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/cron/persistence.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/databases/pglite-backup.ts` | Swap `instanceof Error` for `isError(error)`. | Same. |
| `packages/mira/src/bin/pglite-unlock.ts` | Swap `instanceof Error` for `isError(error)`. | Same. |
| `packages/mira/src/http/port-retry.ts` | Schema-decode `ServeError` and the address-in-use chain. | Remove `instanceof ServeError` and `Reflect.get`. |
| `packages/mira/src/storage/quota.ts` | Remove `: boolean` annotations. | Inferred. |
| `packages/mira/src/browser/host.ts` | Remove redundant annotations; keep the predicate. | Inferred. |
| `packages/mira/tests/browser/worker-protocol.oracle.ts` | **New.** The four laws, 124 tests, 0 gaps. | Oracle owns the decoders and the error helpers. |
| `packages/mira/tests/browser/worker-dispatch.test.ts` | **New.** Malformed init, wrong-typed cancel, boot error envelope. | Unit coverage for the routing the oracle does not drive. |
| `packages/mira/vitest.oracle.config.ts` | Include `tests/browser/*.oracle.ts`. | Run the new oracle. |
| `packages/mira/tsconfig.browser.json`, `tsconfig.browser.worker.json` | Include `src/errors/cause.ts` and `worker-protocol.ts`. | The browser build needs the shared helper. |
| `package.json` | Add the new source files to `lint:oracles`. | Lint the oracle owned code. |
| `.egm/effect-boundaries-2026-12-06/` | Spike, draft, oracle evidence, reviews. | Artifact trail. |
| `docs/designs/browser-effect-boundaries.md` | Final design after the council. | Durable record. |

### Slices

- **S1 (this PR):** the table above. The protocol, the shared cause formatter,
  the tagged lock-name error, and the annotation cleanup.
- **S2 (follow-up):** Schema decode for `collection-service/decode.ts` and
  `filter/compiler.ts`.
- **S3 (follow-up):** Schema decode for `http/router.ts` and `http/auth.ts`.
- **S4 (spike):** `@effect/platform-browser` transport parity report.
- **S5:** `test-quality-audit` after the council reaches 90.

## Limits

- The transport stays Promise-based. `BrowserWorker` is a spike only.
- The quota classifier, OPFS/IDB capability probes, and driver boundaries stay.
- Plain `new Error` stays for startup/config validation and `Effect.die`, with a
  comment where it is not already obvious.
- The deferred clusters in the spike are not covered by the new oracle. They are
  written limits, not silent omissions.
- The oracle covers the pure decoders, not the `postMessage` driver. The Chrome
  smoke covers the driver.

## Exception list (approved by this draft)

- `instanceof MessagePort` in `worker-protocol.ts` (host brand).
- `instanceof Uint8Array` in `bridge.ts` and `mutation-batcher.ts` (wire brand).
- The duck-typed walk in `storage/quota.ts`.
- OPFS/IDB/`navigator` capability probes.
- `try/catch` at `postMessage`, `localStorage`, filesystem lock, and driver
  boundaries, each mapped to a tagged error or a commented best-effort.
- Plain `Error` for startup/config validation and `Effect.die`.
- Explicit return types for type predicates, public interfaces, recursive
  functions, and declarations.

## Revision record

- 2026-12-06: Draft approved by Getter Sethya.
- 2026-12-06: Schemas are built inside each decoder, so a broken schema is a
  call-time failure the oracle can see, not a module-load failure.
- 2026-12-06: The first oracle run on the intermediate implementation found 44
  gaps (schema load failures, dropped 	ype and port, and missing cause-chain
  boundaries). The final run is 0 gaps over 110 mutants.
- 2026-12-06: errors/cause.ts exports isError; the dialect formatters keep
  their site-specific fallbacks instead of sharing one string.
- 2026-12-06: worker-dispatch.test.ts covers the malformed init, the
  wrong-typed cancel, and the telemetry-before-boot reply.
