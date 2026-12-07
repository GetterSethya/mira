# Design: #109 PGlite cross-tab guard and split-store recovery

- **Status:** Approved for implementation
- **Date:** 2026-12-06
- **Issue:** [#109](https://github.com/GetterSethya/mira/issues/109)
- **Parent:** [#39](https://github.com/GetterSethya/mira/issues/39)
- **Related:** [#108](https://github.com/GetterSethya/mira/issues/108), [#111](https://github.com/GetterSethya/mira/issues/111), [#112](https://github.com/GetterSethya/mira/issues/112)
- **Evidence:** `.egm/browser-109-cross-tab-2026-12-06/`

> **Superseded lock default (#111).** `browserPglite` no longer sets an origin-wide lock by default; the plan derives `mira-browser-db-<databaseName>` for `pglite-idb`. See [`docs/designs/browser-multi-app-origin.md`](./browser-multi-app-origin.md).

## Goal

Make the PGlite browser preset's cross-tab and split-store behavior explicit:

1. Two tabs using the default descriptor's lock name cannot both boot. A
   caller-supplied different lock name can still bypass the guard; #111 owns the
   per-app and per-database defaults.
2. A store whose rows survive but whose app files are gone produces a warning
   with a non-destructive action. The reverse split is already an eviction with
   Reset.
3. A quota failure reaches the page as a typed error, not a raw driver error.

## Non-goals

- Pre-migration version probe and cross-tab generation invalidation. They were
  deferred from #108; the owner kept #109 to the issue body.
- Multiple apps or databases per origin, including a Reset that targets only one
  app's store (#111). #109 keeps the one-database-per-origin limit and documents
  the reset scope.
- In-tab threat model and storage isolation (#112).
- A general marker-disagreement merge. #109 merges only a difference in
  `filesWritten`; any other disagreement still fails closed.

## Current behavior

- `createBrowserClient` acquires `navigator.locks.request(plan.lockName,
  { ifAvailable: true })` before it creates any worker. A second tab receives
  `null` and throws `BrowserLockUnavailableError`.
- `browserPglite({ mode: "idb" })` sets `lockName: "mira-browser-db"` and an
  eviction adapter. The default is the same for SQLite.
- The worker posts `{ type: "database-kind", kind }` before it waits for
  `proceed`. The page uses the kind for the handshake, runs the eviction probe,
  then sends `proceed`.
- `decideBrowserBoot` receives `databasePresent` (IndexedDB rows for PGlite)
  and `filesPresent` (`files/<appId>/` in OPFS). It returns `proceed`,
  `evicted`, or `check-error`, with an optional warning.
- `isQuotaError` already classifies quota failures for file storage and
  telemetry. A route-level quota is a `SqlError` that `catchCollectionErrors`
  mapped to a generic 500; #109 maps it to 507. The browser client does not
  classify a 507 response today.

## Design

### 1. Web Lock proof

The production guard already exists. #109 adds the missing proof and keeps the
behavior:

- A new Chrome journey uses one `BrowserContext` and two pages. Page A boots
  `?preset=pglite&db=<two-tab-name>` and writes a post. Page B opens the same
  URL and must fail boot with the lock message before it writes anything.
- Page A is disposed and the lock is released. Page B reloads, reads page A's
  row, and writes a distinct row. The list then contains both rows.
- No production change is needed for the lock itself. The two-tab test is the
  acceptance that the default descriptor requires the handshake.

Limit: a caller that passes a different `lockName` but the same database name
can still open the same IndexedDB store in two tabs. Per-app and per-database
lock defaults are #111.

### 2. Split-store warning

The page already has both presence signals. The missing fact is whether the app
expects files on this boot. An app without file fields, a fresh app that has not
uploaded, and an app that deliberately deleted its last file all have no
`files/<appId>/` entries, and none of them is an eviction.

- The eviction marker gains an optional `filesWritten?: boolean`.
- `BrowserApp` gains an optional `hasFiles?: boolean`. `makeBrowserApp` fills it
  from the existing browser descriptor (`descriptor.hasFiles`).
- The worker adds `hasFiles` to the `database-kind` message.
- `createBrowserClient` records the descriptor as `{ kind, hasFiles }`.
- After `clearFiles`, the page probes only `files/<appId>/` and sets
  `filesWritten = filesPresent`. The worker's revision signal covers DELETE,
  multipart, and JSON file mutations; a JSON login or text post does not change
  the revision, so it cannot hide a real split.
- The file store exposes a revision counter that increments on upload, delete,
  and a non-empty clear. The worker reads the revision before and after a
  request and includes the current file presence in the response only when the
  request changed the store. The client writes the marker before the request
  resolves. An ambient eviction while the page is open does not change the
  revision, so a login or text post cannot hide the split.
- On adoption and on a legacy-marker upgrade, the marker write uses
  `filesWritten: previousMarker?.filesWritten ?? filesPresent`, so an adopted
  app with files records true and a later file loss still warns.
- On boot, the page passes
  `warnOnMissingFiles: worker.hasFiles && marker.filesWritten === true` to
  `decideBrowserBoot`.
- `BrowserBootInputs` gains `warnOnMissingFiles: boolean`. The name is the final
  condition; passing only `hasFiles` would warn on a fresh app.
- `decideBrowserBoot` returns the split warning when all hold:
  - the action would be `proceed`;
  - the decision is `existing` (marker present, row store present);
  - `warnOnMissingFiles` is true;
  - the row store is present and the app files are absent.
- The action also carries `warningKind` (`split`, `version`, `marker`). The
  oracle observes it directly, so a wording change cannot change the kind.
- If both the split warning and the PGlite version warning apply, the split
  warning wins. It is the one with a data consequence.
- When localStorage and sessionStorage disagree only in
  `filesWritten`/`filesChangedAt`, the marker reader picks the latest
  `filesChangedAt`; a tie ORs the flag to true. A partial write cannot re-arm a
  warning that a newer Clear files already cleared. Any other disagreement
  still fails closed. This keeps a transient one-storage write failure from
  turning the next boot into a check-error.

The warning text:

> The database rows are present but the app's OPFS files are missing. Restore
> the files, or use Clear files to keep the rows and accept the missing
> attachments.

The page already has a Clear files control. It deletes any remaining files and
records `filesWritten: false`, so a reload boots without the warning and keeps
the rows. That is the non-destructive acknowledgement path.

The reverse split (files present, rows absent) is already `evicted` and offers
Reset. A first boot, an adoption, an eviction, an app with no file fields, and
an app that has never written a file produce no split warning.

### 3. Typed quota error

A browser database write that hits the origin quota must surface as a typed
error on the real route path, not only on a synthetic throw.

- `catchCollectionErrors` maps a quota-shaped `SqlError` to a 507
  `insufficient_storage` response, next to the existing `FileStorageError`
  quota arm. A generic SQL I/O error still maps to 500.
- `createBrowserClient.fetchThroughBridge` maps a 507 response to
  `BrowserStorageQuotaError` before `decodeResponse`.
- Add `BrowserStorageQuotaError` to `src/browser/host.ts` with `message`, and
  `isBrowserStorageQuotaError` as the guard. Export both from the browser
  barrel and `browser/client`.
- Add `quotaMessageOf(tag, message)` in the same module. It wraps the stricter
  `isDriverQuotaError`, but only for driver and transport tags
  (`QuotaExceededError`, `SqlError`, `FileStorageError`, `BrowserBootError`,
  `UnknownError`, or no tag). A constraint message such as
  `UNIQUE constraint failed: posts.quota`, and an application message such as
  "no space in the title", are not storage quota failures. The stricter
  predicate keeps the `QuotaExceededError` name, `SQLITE_FULL`, and the
  disk-full phrases, and drops the bare "quota" word.
- Add the pure `mapWorkerError(tag, message, status)` helper. It runs the
  telemetry mapping first, then `quotaMessageOf`, then returns `undefined` for
  the caller to raise a generic `BridgeWorkerError`. Telemetry quota keeps
  `BrowserTelemetryQuotaError`; a driver quota becomes
  `BrowserStorageQuotaError`.
- `createBrowserClient` uses `mapWorkerError` for per-request and boot-time
  worker envelopes.
- The example page adds a distinct `Storage quota exceeded.` state with Reload
  and no Reset, and disposes the client so the Web Lock is released. A file
  upload that hits the file budget keeps its file-status message
  (`Upload failed (507 insufficient_storage)`), because the page can clear files
  and retry; the terminal state is for a database write the action cannot
  recover from.
- The example worker gets a test-only `?quotaFail=1` hook that answers a post
  create with the same 507 `insufficient_storage` body the route produces, so
  the Chrome smoke proves the response path and the client mapping.

The quota classifier stays `isQuotaError` in `src/storage/quota.ts`. It already
walks `cause` and `reason`, recognizes `QuotaExceededError`, `SQLITE_FULL`, and
disk-full messages, and deliberately ignores generic `SQLITE_IOERR`. The unit
matrix in `tests/telemetry/quota.test.ts` covers the real envelope shapes.

### 4. Oracle laws

- **M2b (extended):** for every marker read, presence, database name, store
  kind, marker version presence, version-required flag, and
  `warnOnMissingFiles` flag, `decideBrowserBoot` returns the documented action
  and the structured `warningKind` (`split`, `version`, `marker`, `none`). The
  model uses independent warning and version-warning tables. The split warning
  wins over the version warning when both apply. The version table keeps six
  reachable rows: `adopt` uses `none`, and `existing` uses `has` or `legacy`,
  each with version-required true and false. Calibrations: `foreign-store-proceeds`,
  `foreign-kind-adopted`, `unreadable-pglite-adopted`, `split-warning-suppressed`,
  `split-warning-as-version`, `files-present-warned`, `evicted-warned`,
  `version-warning-as-split`, `files-present-version-as-split`,
  `files-present-version-as-none`, `adopt-warned-split`,
  `first-boot-warned-split`, `adopt-files-present-version-as-split`,
  `adopt-files-present-version-as-none`,
  `adopt-files-present-version-no-warn-as-split`,
  `adopt-files-present-version-no-warn-as-none`,
  `adopt-files-present-no-version-warned`, `adopt-no-files-no-warn-warned`,
  `existing-version-not-required-warned`, `existing-legacy-not-required-warned`.
  The oracle compares the exact split, version, and marker text and the warning
  presence; the client and page wiring are unit and Chrome limits.

The quota classifier is an explicit unit limit. `isQuotaError` is covered by
`tests/telemetry/quota.test.ts` with the real envelope matrix, and
`quotaMessageOf`, `mapWorkerError`, and the guard are covered by
`tests/browser/quota-mapping.test.ts`. `quota.ts` is not oracle-owned in #109; a
gap-hardening pass is a separate change. The route 507 mapping is covered by a
new `catchCollectionErrors` test.

The marker codec, storage reads, probe composition, reset executor, client
mapping, and example UI remain unit and Chrome limits.

## Files

- `packages/mira/src/browser/app.ts`: `BrowserApp.hasFiles` and
  `filesPresent`.
- `packages/mira/src/storage/file-store.ts`: the file-store revision counter.
- `packages/mira/src/app/app.ts` and `src/app/types.ts`: the storage
  `filesPresent` and `filesRevision` descriptors.
- `packages/mira/src/browser/storage.ts`: `filesPresent` from the file store.
- `packages/mira/src/browser/worker.ts`: `hasFiles` in `database-kind` and the
  changed file presence in the response.
- `packages/mira/src/browser/client.ts`: descriptor capture, split input,
  files-written reconciliation after mutations and `clearFiles`, 507 mapping,
  quota mapping.
- `packages/mira/src/browser/host.ts`: quota error, guard, `quotaMessageOf`.
- `packages/mira/src/browser/worker-error.ts`: pure telemetry/storage mapping.
- `packages/mira/src/browser/eviction-adapter.ts`: `probeFileNamespace`.
- `packages/mira/src/browser/eviction.ts`: `probeFiles` on both built-in adapters
  (optional on a custom adapter; the client falls back to `probe`).
- `packages/mira/src/browser/index.ts`: exports.
- `packages/mira/src/storage/eviction-adapter-types.ts`: `probeFiles`.
- `packages/mira/src/storage/eviction-policy.ts`: `warnOnMissingFiles`,
  `filesWritten`, `filesChangedAt`, split warning, latest-writer merge.
- `packages/mira/src/storage/quota.ts`: stricter `isDriverQuotaError`.
- `packages/mira/src/http/errors.ts`: quota-shaped `SqlError` to 507.
- `packages/mira/tests/storage/eviction-pglite.oracle.ts`: M2b extension.
- `packages/mira/tests/storage/eviction-boot.test.ts`: split and precedence.
- `packages/mira/tests/storage/eviction-policy.test.ts`: codec and merge.
- `packages/mira/tests/storage/file-store.test.ts`: revision increments.
- `packages/mira/tests/browser/quota-mapping.test.ts`: envelope mapping.
- `packages/mira/tests/telemetry/quota.test.ts`: real envelope matrix.
- `packages/mira/tests/http/collection-errors.test.ts`: 507 route mapping.
- `apps/example-browser/src/page.ts`: quota state.
- `apps/example-browser/src/example-app.ts`: `quotaFail` 507 hook.
- `apps/example-browser/scripts/eviction.ts`: split, clear, delete, adoption,
  two-tab, quota.

## Acceptance

1. `pnpm --filter @gettersethya/mira typecheck`, `pnpm lint`, and
   `pnpm lint:oracles` pass.
2. `pnpm --filter @gettersethya/mira exec vitest run tests/storage tests/browser tests/http tests/telemetry`
   passes.
3. The eviction gap check over `src/storage/eviction-policy.ts` is `0 gaps`.
4. `pnpm --filter mira-example-browser eviction` passes, including:
   - a fresh PGlite app with file fields and no upload shows no warning;
   - page B cannot boot while page A holds the lock, and tab A's rows are
     unchanged after tab B fails;
   - after page A is disposed, page B boots and the two distinct rows are both
     listed;
   - clearing only OPFS files over PGlite rows shows the split warning with the
     "Restore the files, or use Clear files" text;
   - Clear files keeps the rows and clears the warning on reload;
   - deleting the last file-bearing post then reloading shows no warning;
   - a JSON PATCH that clears the last attachment removes the file and does not
     warn on reload;
   - a JSON login or text post after a real split leaves the warning visible;
   - an ambient OPFS eviction while the page is open is not hidden by a later
     JSON text post;
   - adoption with existing files records `filesWritten: true` and warns after
     the files are removed;
   - a quota 507 shows `Storage quota exceeded.` with Reload and no Reset, and
     releases the Web Lock.
5. Goldfish safety, oracle, and operator reviews are at least 90, and the
   council mean is at least 90.

## Risks and limits

- **Lock scope is by lock name.** The two-tab proof uses the default
  `mira-browser-db`. A caller-supplied different lock name for the same database
  name can still race. #111 owns per-app and per-database lock defaults.
- **Split warning is a reconciled presence heuristic.** The client updates
  `filesWritten` after a DELETE, a multipart upload, and `clearFiles`, records
  the presence on adoption, and writes the response-carried presence only when
  the file-store revision changed. A JSON PATCH that removes the last attachment
  is therefore reconciled, while an ambient eviction is not hidden by a login or
  text post. A file write outside the app's file store is not observed. A
  latest-writer merge resolves a partial `filesWritten` write; a storage that
  keeps rejecting writes can still leave a stale flag, but the newer accepted
  write wins. The warning is an aid, not a data guarantee.
- **Marker merge is narrow.** Only a `filesWritten`/`filesChangedAt` difference
  is merged, by latest timestamp. `version`, `databaseName`, `kind`,
  `serverVersion`, and `instanceId` still fail closed.
- **Quota classification is duck-typed.** The route maps a quota-shaped
  `SqlError` to 507, and the client maps 507 to the typed error. A driver that
  hides the quota signal behind a generic message can still arrive as a bridge
  error. Application tags are excluded from the message fallback.
- **The typed quota error is on `fetch`.** `httpClient` wraps it in an
  `HttpClientError` with the typed cause. A caller that needs the tag should use
  `fetch` or inspect the cause.
- **Reset scope is the origin database store.** One database per origin is the
  v1 limit. Two apps that share a database name are unsupported, and a Reset is
  not per-app safe in that case. #111 owns multiple apps and databases per
  origin.
- **Quota state is terminal in the demo.** The page offers Reload rather than a
  selective delete.
- **The two-tab test shares one BrowserContext.** That is required to share
  IndexedDB, OPFS, localStorage, and Web Locks.
- **Deferred #108 items remain limits.** The two-tab guard narrows the stale
  version-mismatch Reset but does not eliminate it.
- **The quota classifier is not oracle-owned.** `tests/telemetry/quota.test.ts`
  is the real-envelope unit matrix; hardening `quota.ts` with a gap-checked
  oracle is a separate change.

## Council rubric

| Dimension | Points | What earns the points |
|---|---|---|
| Seam | 20 | Changes sit at the existing boot decision, barrier, and error map. |
| Technical | 25 | Uses the existing probe, marker, and quota predicate; no new storage path. |
| Risk | 20 | Named limits; no silent data loss; reverse split keeps Reset. |
| Decision | 20 | One typed error, one warning, one lock proof; no speculative API. |
| Acceptance | 15 | Each item names a command, an oracle law, and a Chrome assertion. |

## Detailed Implementation Plan

The work is split into small steps. Each step has a verification that can run
alone.

### Step 1: Extend M2b with the split input and warning kind

Files:

- `packages/mira/tests/storage/eviction-pglite.oracle.ts`

Work:

1. Add `warnOnMissingFiles` to `BootHistory` and `bootArb`.
2. Replace the boolean warning model with an independent warning table and a
   `warningKind` (`split`, `version`, `marker`, `none`).
3. Add every `warningTable` row and the six reachable `versionWarningTable`
   rows as constructed histories: split, no-warning, evicted, the adopt rows,
   files-present-version, first-boot-warn, and the version-not-required rows.
   The six version rows are `adopt|none|true/false` and
   `existing|has|true/false`, `existing|legacy|true/false`.
4. Add calibrations for every distinct outcome, including both
   `adopt-files-present-version-no-warn` outcomes.

Verify:

```powershell
pnpm exec oracle-gaps --package packages/mira --source src/storage/eviction-policy.ts --config vitest.oracle.config.ts --test-timeout 150000 --seed 20261206
```

Red: the split history fails with no mutant active. Green after Step 3.

### Step 2: Add the split input, the marker flag, and the merge

Files:

- `packages/mira/src/storage/eviction-policy.ts`

Work:

1. Add `warnOnMissingFiles: boolean` to `BrowserBootInputs`.
2. Add the split warning and its precedence over the version warning.
3. Add optional `filesWritten?: boolean` to `EvictionMarker` and its Schema.
4. Merge a `filesWritten`-only disagreement in `readEvictionMarker`; keep the
   other identity fields strict.
5. Keep the files-only split as `evicted` with Reset.

Verify: Step 1 gap check is green.

### Step 3: Carry `hasFiles` and reconcile `filesWritten`

Files:

- `packages/mira/src/browser/app.ts`
- `packages/mira/src/app/app.ts`
- `packages/mira/src/app/types.ts`
- `packages/mira/src/browser/storage.ts`
- `packages/mira/src/browser/worker.ts`
- `packages/mira/src/browser/client.ts`
- `packages/mira/src/browser/eviction-adapter.ts`
- `packages/mira/src/browser/eviction.ts`
- `packages/mira/src/storage/eviction-adapter-types.ts`

Work:

1. Add optional `BrowserApp.hasFiles` and `filesPresent`, filled from the
   descriptor.
2. Post `hasFiles` in the worker `database-kind` message.
3. Resolve a `{ kind, hasFiles }` descriptor in the client.
4. Set the marker `filesWritten` from `previous.filesWritten ?? filesPresent` on
   first boot, adoption, and legacy upgrade.
5. After `clearFiles`, probe only `files/<appId>/` and set
   `filesWritten = filesPresent`. The worker revision signal covers DELETE,
   multipart, and JSON file mutations.
6. After any non-GET request, the worker compares the file store revision with
   the value before the request and includes the current presence in the
   response only when the revision changed. The client writes the marker before
   `fetch` resolves. An ambient eviction does not change the revision, so a
   login or text post cannot hide the split.
7. Pass `warnOnMissingFiles: hasFiles && marker.filesWritten === true` to
   `decideBrowserBoot`.
8. Surface a marker write warning when both storages fail.

Verify: `pnpm --filter @gettersethya/mira typecheck`.

### Step 4: Map the real quota path

Files:

- `packages/mira/src/http/errors.ts`
- `packages/mira/src/browser/host.ts`
- `packages/mira/src/browser/worker-error.ts`
- `packages/mira/src/browser/client.ts`
- `packages/mira/src/browser/index.ts`

Work:

1. `catchCollectionErrors` maps a quota-shaped `SqlError` to 507.
2. `fetchThroughBridge` maps a 507 response to `BrowserStorageQuotaError`.
3. Add `BrowserStorageQuotaError`, `isBrowserStorageQuotaError`,
   `quotaMessageOf` (driver tags only), and `mapWorkerError` (telemetry first,
   then storage quota, then generic bridge).
4. Export the error and guard from the barrel and `browser/client`.

Verify: `pnpm --filter @gettersethya/mira typecheck`.

### Step 5: Add unit tests

Files:

- `packages/mira/tests/storage/eviction-boot.test.ts`
- `packages/mira/tests/storage/eviction-policy.test.ts`
- `packages/mira/tests/browser/quota-mapping.test.ts`
- `packages/mira/tests/telemetry/quota.test.ts`
- `packages/mira/tests/http/collection-errors.test.ts`

Work:

1. Every warning table row, the six reachable version rows, every adopt row,
   the version-not-required rows, and all calibrations, including both no-warn
   adopt outcomes.
2. `filesWritten` codec, merge, and instance-id disagreement.
3. Quota tag, message, telemetry priority, application-tag false positives, and
   the real envelope matrix.
4. Quota-shaped `SqlError` to 507 and generic IO to 500.

Verify:

```powershell
pnpm --filter @gettersethya/mira exec vitest run tests/storage tests/browser tests/http tests/telemetry
```

### Step 6: Extend the Chrome journey

Files:

- `apps/example-browser/src/page.ts`
- `apps/example-browser/src/example-app.ts`
- `apps/example-browser/scripts/eviction.ts`

Work:

1. Add the `Storage quota exceeded.` page state with Reload and no Reset, and
   the `?quotaFail=1` 507 hook.
2. Assert a fresh PGlite app with file fields and no upload has no warning.
3. Add the split-warning assertion and the Clear files acknowledgement.
4. Add the delete case: upload, delete the post, reload, no warning.
5. Add the adoption case: upload, clear markers, adopt, remove files, split
   warning.
6. Add the two-tab no-write assertion, then dispose A, boot B, and keep both
   distinct rows.
7. Add the quota 507 journey.

Verify:

```powershell
pnpm --filter mira-example-browser build
pnpm --filter mira-example-browser eviction
```

### Step 7: Run the gates and review

Work:

1. `pnpm -r typecheck`, `pnpm lint`, `pnpm lint:oracles`, `pnpm -r test`.
2. The eviction gap check is `0 gaps`.
3. Goldfish review and council score at least 90.
4. Open the PR and wait for CI.

Verify: the PR checks are all green.

## Revision Record

### Goldfish rounds 1-4

- Safety 64 -> 76 -> 88 -> 89. Oracle 78 -> 85 -> 89 -> 89. Operator 70 -> 86
  -> 95 -> 95.
- The first round found the false split after a delete, the partial marker
  write, adoption writing false, the synthetic quota proof, the broad quota
  regex, and oracle rows without histories.
- Repairs: `filesWritten` reconciliation, the latest-writer merge, adoption
  from presence, the real 507 route, `mapWorkerError`, driver-only quota tags,
  structured warning kinds, every warning/version row, the JSON PATCH and live
  split Chrome cases, and the strict code predicate.

### Goldfish rounds 5-9

- Oracle 89 -> 89 -> 89 -> 100 after the exact 20-calibration list and the
  direct revision test (upload, delete, clear, empty clear, failed upload,
  missing delete).
- Safety 92, operator 95.

### Council

- Round 1: safety 92, oracle 89, operator 91.
- Round 2: safety 93, oracle 91, operator 93; mean 92.3, minimum 91.
- The council required the latest-writer `filesChangedAt` merge and the
  page-error gate; both were added before the final score.

### Final gates

Chrome PASS (lock, split, Clear files, delete, adoption, JSON PATCH, live split,
quota 507). Eviction gap 601/199/0. File-store gap 700/62/0. Mira 1855 passed,
138 skipped. Dashboard 65. Benchmarks 3. Typecheck, lint, oracle lint, presets,
and docs clean.

