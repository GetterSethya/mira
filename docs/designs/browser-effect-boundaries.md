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

A pure, DOM-free module. The schemas live in `worker-protocol-schemas.ts` and
are built once; the decoders in `worker-protocol.ts` are hoisted, so a page
message pays one decode, not one schema construction. The inbound decoders are
strict. The outbound decoder extracts the discriminant and keeps the enrichment
fields raw, so a numeric `databaseVersion`, a string boot error, or a wrong-typed
`hasFiles` still reaches the page and fails fast. It exports:

- `decodeWorkerInit`: `{ type: "init", appId: string, databaseName?, databaseKind?, locked?, maxUploadBytes?, maxStoreBytes?, port?: unknown }`.
- `decodeWorkerProceed`: `{ type: "proceed" }`.
- `decodeWorkerCancel`: `{ type: "cancel", id: number }`.
- `decodeWorkerDrain`: `{ type: "drain" }`.
- `decodeWorkerId`: `{ id: number }`, for the error paths that only need an id.
- `decodeWorkerAppId`: `{ appId: string }`, to tell "Missing appId" from "Malformed init message".
- `decodeWorkerType`: `{ type?: string }`, for routing a non-control message.
- `decodeSqliteWorkerInit`: `{ databaseName?, port? }`, for the OPFS SQLite worker.
- `decodeWorkerOutbound`: the `database-kind`, `ready`, `closed`, and `error` union, with raw fields.
- `decodeWorkerErrorField`: the raw `tag` / `message` / `status` of an error envelope.
- `readPort(value: unknown)`: the one remaining `instanceof MessagePort` brand
  check, guarded by `typeof MessagePort`, fed a decoded `unknown` field.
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

- Replace the reflection block in `handleMessage` with `coerceWorkerEvent(data)`
  from `worker-events.ts`, which calls `decodeWorkerOutbound` and applies the
  old coercions. Handle `database-kind`, `invalid-kind`, `ready`, `closed`, boot
  `error`, and request `error` from the typed event.
- Keep `decodeMessage` (`decodeOutbound`) for request responses.
- The coercion keeps the old rules: `kind` must be a string (else an
  `invalid-kind` event, which fails boot only before it settles); `hasFiles ===
  true`; `databaseVersion` must be a non-empty string; `id` is any number (a
  non-finite id stays a request id, as before); the error `tag`/`message`/`status`
  are read when they have the right type, and a primitive boot message is
  stringified.
- Remove the two unreachable `lockName` branches. `plan` is narrowed before the
  reset lock is derived, so the reset uses `acquireDatabaseLock(plan.lockName)`.
- Remove redundant return annotations on internal async helpers.

### `bridge.ts`

- Replace the `Reflect.get` / `instanceof Error` body of `toBridgeError` with
  the shared Schema helpers. The envelope shape is unchanged:
  `{ type: "error", id, error: { tag, message, status? } }`.
- One narrow delta: a tagged object with a string `_tag` but a non-string
  `message` keeps its `_tag` where the old reader reported `Error`. It is a
  malformed envelope, documented and unit-tested in `tests/http/bridge.test.ts`.
- Keep `isBinaryBody` (`instanceof Uint8Array`) with a comment: Schema would
  lose the byte view.

### Shared cause text: `packages/mira/src/errors/cause.ts`

- `errorTag(error)`: `_tag`, then the name of a real `Error`, then `"Error"`.
  It reads only `_tag` (`TagOnlySchema`), so a sibling `message` is never
  touched. `tagFields` reads `_tag` and `message` (`TagSchema`) for the oracle
  and diagnostics, so a field drop is observable and a prototype `_tag` is read.
- `deepestMessage(error)`: the deepest non-empty `message` on the `cause`
  chain, within five nodes. Each field is read independently, so a wrong-typed
  `message` or `cause` on one link is skipped and the walk continues.
- `errorMessage(error)`: an `Error` message, otherwise a no-throw `String(error)` (`stringOf`).
- `isError(error)`: `Schema.instanceOf(Error)`, the Schema-native brand.

The nine dialect/migrator/CLI files swap only their `instanceof Error` check for
`isError(value)`. They keep their own `Object.prototype.toString` or JSON
fallback, because those differ per call site. `worker-protocol.ts` composes
`deepestMessage` and `errorMessage` for the worker's text.

### Oracle-owned code

- `src/browser/worker-protocol.ts` (decoders, port brand, outbound control, error text).
- `src/browser/worker-events.ts` (`coerceWorkerEvent`, the page-side coercion):
  driven and observed by L5, unit-tested, and a written gap-check unit limit.
- `src/errors/cause.ts` (`errorTag`, `tagFields`, `deepestMessage`, `errorMessage`, `isError`, `MAX_CAUSE_DEPTH`).
- `src/browser/worker-protocol-schemas.ts` and `src/errors/cause-schemas.ts` are
  outside the oracle's `--source`; the authored schema mutants and the histories
  cover their field constraints.

The worker runtime (`worker.ts`, `client.ts`, `sqlite-wasm-worker.ts`) is a
driver, not an oracle target, because it posts and awaits messages. Unit tests
and a Chrome smoke cover the page's coercions and the transport.

### Laws

1. **Total control decode.** For every input value, each decoder returns an
   `Option` and never throws; each error helper or guard returns a value and
   never throws. A malformed value returns `None`.
2. **Control round trip.** Init/proceed/cancel/drain require `type` and reject a
   wrong-typed or missing required field. An id message needs a finite id and
   rejects a non-finite or non-number id. The type-routing view returns `Some`
   for a string or absent type and `None` for a non-string type. The port is
   raw; L3 judges the brand.
3. **Port brand.** `readPort` returns the value only when it is a real
   `MessagePort`; a shape-alike object, a string, `null`, or an absent value
   returns `undefined`.
4. **Error text.** For every tagged error, `Error`, string, nested-cause object,
   deep chain, five-node chain, empty tail, and non-string intermediate,
   `errorTag`, `errorText`, `errorMessage`, and `isError` match the independent
   model.
5. **Outbound control.** The outbound decoder extracts the discriminant and
   preserves every enrichment field raw, so a wrong-typed `databaseVersion`,
   `hasFiles`, `id`, or error payload does not drop the message; a missing
   `type` returns `None`.

Each law gets a calibration that the check must reject. The authored mutants
`max-cause-depth`, `read-port-accepts-anything`, and `old-wrong-type-init` prove
the check rejects the depth cap, the port brand, and the old silent drop.

### Acceptance

- The oracle is written before the production behavior is frozen, and the first
  run on the new module exposed real gaps (44), which were closed to 0. The
  authored `old-wrong-type-init` mutant reproduces the old behavior and L2
  rejects it.
- Gap check on the owned files ends with `oracle-gaps: done` and `0 gaps`.
- `pnpm --filter @gettersethya/mira typecheck`, `pnpm -r typecheck`, `pnpm lint`,
  and `pnpm lint:oracles` clean.
- Mira unit tests pass (1886 passed / 138 skipped).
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
| `packages/mira/src/browser/worker-protocol-schemas.ts` | **New.** The control schemas, built once. | One decode per message, not one schema construction. |
| `packages/mira/src/browser/worker-events.ts` | **New.** `coerceWorkerEvent`, the page-side coercion. | Pure, tested, and oracle-owned. |
| `packages/mira/src/errors/cause-schemas.ts` | **New.** The hoisted error schemas. | One decode, and the field drops are observable. |
| `packages/mira/src/browser/worker-protocol.ts` | **New.** Hoisted decoders, tolerant outbound, port brand, worker error text. | One typed contract for the control channel. |
| `packages/mira/src/browser/worker-messages.ts` | **Deleted.** | The hand parsers are gone; `readPort` moved to `worker-protocol.ts`. |
| `packages/mira/src/browser/worker.ts` | Decode control messages; delete readers; remove annotations; missing-vs-malformed init. | The worker is the inbound boundary. |
| `packages/mira/src/browser/client.ts` | Tolerant outbound coercions; remove the dead lock-name branches; remove annotations. | The page is the outbound boundary. |
| `packages/mira/src/databases/sqlite-wasm-worker.ts` | Decode `{ databaseName, port }` with Schema. | The OPFS SQLite worker is the same boundary. |
| `packages/mira/src/http/bridge.ts` | Schema-based `toBridgeError`; comment the `Uint8Array` brand. | One error envelope for page and worker. |
| `packages/mira/src/errors/cause.ts` | **New.** Tolerant per-field reads, `Schema.instanceOf(Error)`, `Schema.Struct` tag. | One Schema-based cause formatter. |
| `packages/mira/src/migrator/lock.ts` | Swap `instanceof Error` for `isError(value)`. | Typed check, same fallback. |
| `packages/mira/src/migrator/migrator.ts` | Schema-decode `message` / `cause`, then `isError`. | Remove the `typeof`/`in` hand parse. |
| `packages/mira/src/dialect/dialect-sqlite.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/dialect/dialect-postgres.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/dialect/dialect-mysql-migrations.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/dialect/dialect-mysql-core.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/cron/persistence.ts` | Swap `instanceof Error` for `isError(value)`. | Same. |
| `packages/mira/src/databases/pglite-backup.ts` | Swap `instanceof Error` for `isError(error)`. | Same. |
| `packages/mira/src/bin/pglite-unlock.ts` | Swap `instanceof Error` for `isError(error)`. | Same. |
| `packages/mira/src/http/port-retry.ts` | Independent `code`/`message` reads, `Schema.instanceOf(ServeError)`, keep the original instance. | Remove `instanceof ServeError` and `Reflect.get`; keep the numeric-code message fallback. |
| `packages/mira/src/storage/quota.ts` | Remove `: boolean` annotations. | Inferred. |
| `packages/mira/src/browser/host.ts` | Remove redundant annotations; keep the predicate. | Inferred. |
| `packages/mira/tests/browser/worker-protocol.oracle.ts` | **New.** Five laws, 261 tests, 0 gaps, 27 authored mutants. | Oracle owns the decoders, outbound decoder, and error helpers; the page coercion is driven and observed as a written unit limit. |
| `packages/mira/tests/browser/worker-protocol.test.ts` | **New.** Tolerant outbound reads and the non-string cause walk. | Unit coverage for the decoders. |
| `packages/mira/tests/browser/worker-events.test.ts` | **New.** Every `coerceWorkerEvent` branch. | Unit coverage for the page's coercions. |
| `packages/mira/tests/browser/worker-dispatch.test.ts` | **New.** Missing and malformed init, wrong-typed cancel, telemetry-before-boot. | Unit coverage for the routing the oracle does not drive. |
| `packages/mira/vitest.oracle.config.ts` | Include `tests/browser/*.oracle.ts`. | Run the new oracle. |
| `packages/mira/tsconfig.browser.json`, `tsconfig.browser.worker.json` | Include `src/errors/cause.ts`, `worker-protocol.ts`, and `worker-protocol-schemas.ts`. | The browser build needs the shared helper and schemas. |
| `package.json` | Add the new source files to `lint:oracles`. | Lint the oracle owned code. |
| `.egm/effect-boundaries-2026-12-06/` | Spike, draft, oracle evidence, reviews. | Artifact trail. |
| `docs/designs/browser-effect-boundaries.md` | Final design after the council. | Durable record. |

### Slices

- **S1 (this PR):** the table above. The protocol, the shared cause formatter,
  the removed dead lock-name branches, and the annotation cleanup.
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
- The oracle covers the pure decoders, not the `postMessage` driver. Unit tests
  and the Chrome smoke cover the driver.
- The schema constants live in `worker-protocol-schemas.ts`, outside the oracle's
  `--source`; a load-time schema mutation is covered by typecheck and the module
  import, not the gap check.
- A cause chain deeper than five nodes is not walked.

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
- 2026-12-06: Schemas were first built inside each decoder; they are now hoisted
  into `*-schemas.ts` modules, and authored schema mutants cover their fields.
- 2026-12-06: The first oracle run on the intermediate implementation found 44
  gaps (schema load failures, dropped type and port, and missing cause-chain
  boundaries). The final run is 0 gaps over 110 mutants.
- 2026-12-06: errors/cause.ts exports isError; the dialect formatters keep
  their site-specific fallbacks instead of sharing one string.
- 2026-12-06: worker-dispatch.test.ts covers the malformed init, the
  wrong-typed cancel, and the telemetry-before-boot reply.
- 2026-12-06: Goldfish round 1 (oracle 67, safety 84, operator 72) found
  all-or-nothing Structs, a strict outbound decode that could hang boot, per-call
  schema cost, and oracle coverage gaps. The fix moved the schemas to
  worker-protocol-schemas.ts, made the outbound enrichment fields raw, read the
  error and cause fields independently, made isError a Schema.instanceOf
  brand, added the outbound and real-port histories, and added three authored
  mutants. The revised oracle is 192 tests, 55 mutants, 54 killed, 0 gaps.
- 2026-12-06: Goldfish round 2 (safety 91, oracle 80, operator 87) found the
  page coercion untested, the appId and discriminant wrong-type promises
  unenforced, the schema constraints outside the gap check, Schema.Record lost
  the inherited _tag, and cause.ts rebuilt schemas. The fix extracted
  coerceWorkerEvent, added the appId/discriminant histories, added 16
  authored schema mutants, hoisted the cause schemas, restored Schema.Struct,
  and made the SQLite worker fall back to its configured name. The revised
  oracle is 240 tests, 65 mutants, 64 killed, 0 gaps.
- 2026-12-07: Council closed at safety 93, oracle 93, operator 91 (mean 92.3,
  minimum 91). Final oracle: 261 tests, 77 mutants, 76 killed, 0 gaps, 27
  authored mutants. The preceding 240/65 entry is superseded.
