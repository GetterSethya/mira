# Browser PGlite Eviction and Version Marker (#108)

- **Author:** Getter Sethya
- **Status:** Approved for implementation
- **Date:** 2026-12-05
- **Issue:** [#108](https://github.com/GetterSethya/mira/issues/108)
- **Parent:** [#39](https://github.com/GetterSethya/mira/issues/39)
- **Related:** [#92](https://github.com/GetterSethya/mira/issues/92), [#109](https://github.com/GetterSethya/mira/issues/109), [#111](https://github.com/GetterSethya/mira/issues/111), [#112](https://github.com/GetterSethya/mira/issues/112)
- **Evidence:** `.egm/browser-108-pglite-eviction-2026-12-05/` holds this draft, the S7/S8/S9 spikes, the Goldfish reports, and the council record.

> **Superseded for multiple apps per origin (#111).** Lines below that keep one app per origin or an origin-wide PGlite lock are replaced by [`docs/designs/browser-multi-app-origin.md`](./browser-multi-app-origin.md).

--------------------------------------------------------------------------------

## Overview

PGlite persists rows in IndexedDB and `Field.file()` bytes in OPFS. The browser
can remove either store on its own. Today an evicted IndexedDB store looks like
a first boot, and a PGlite engine change on an existing store is silent.

This design gives PGlite the same protection #92 gave SQLite WASM:

1. A versioned marker records the logical database name, the store kind, and the
   PostgreSQL `server_version` that wrote the store.
2. A PGlite eviction adapter probes `indexedDB.databases()` and the
   `/pglite/<name>`/`FILE_DATA` object store without opening PGlite.
3. A version mismatch fails boot with a typed error that carries `reset()`.
4. Reset deletes the PGlite IndexedDB database, the app file namespace, and the
   marker, in that order.
5. The existing Chrome eviction smoke runs the PGlite preset through first boot,
   IndexedDB eviction, version tamper, and Reset.

The scope is detection and recovery. It does not add automatic recovery,
cross-tab reconciliation, or a security boundary. Those remain #109 and #112.

## The Problem

A PGlite `idb://<name>` store lives at IndexedDB `/pglite/<name>` with an object
store named `FILE_DATA`. The page cannot currently tell:

- a first boot from an IndexedDB eviction, or
- the engine that wrote the store from the engine now running.

Both failures are silent. After an eviction, PGlite creates an empty database
and the page says "Ready". After a PGlite bump, a newer engine opens and may
upgrade the on-disk catalog before any user request. The user sees a successful
boot, not a decision.

#92 solved the first problem for SQLite WASM: a marker outside OPFS, a probe of
the driver directory and the app file namespace, and a typed Reset. #108 applies
that pattern to a second store without inventing a second page lifecycle.

## Goals

- Write one marker per app at `mira:opfs-initialized:<appId>` with a versioned
  Schema value: `{ version: 1, databaseName, kind, serverVersion? }`.
- Decode a legacy plain value as `{ version: 1, databaseName: value,
  kind: "unknown" }`, so an existing #92 marker is adopted, not rejected.
- Probe PGlite presence from `indexedDB.databases()` and a `FILE_DATA` key count.
  The probe must not construct or open PGlite.
- Make app start lazy: no PGlite client is constructed until the page has
  accepted the eviction state and sent `proceed`.
- Report the runtime `server_version` through the app's existing SQL service,
  after `ready` and before the page's `ready` resolves.
- A stored version that differs from the runtime version fails boot with
  `BrowserDatabaseVersionMismatchError`; its `reset()` deletes the store.
- A missing stored version (legacy marker or adoption) writes the current
  version after a successful boot instead of failing.
- Reset for PGlite deletes `/pglite/<name>`, `files/<appId>`, and the marker, in
  that order. It reacquires the Web Lock and rechecks the authorized state.
- Keep SQLite WASM behavior: same marker key, same OPFS probe, same reset order.
- Prove the PGlite path in Chrome with an IndexedDB clear, an OPFS split, a
  version tamper, and a Reset that starts an empty database.

## Non-Goals

- Automatic deletion or repair of an evicted or version-mismatched store.
- A pre-migration version probe that opens PGlite without running migrations.
- Cross-tab reconciliation, split-store warnings, or quota mapping (#109).
- Per-app lock or marker defaults for multiple apps per origin (#111).
- A security boundary between apps on one origin (#112).
- PGlite OPFS storage. `idb://` remains the only durable browser mode.
- A reusable warning component. The library exposes typed errors and Reset; the
  example owns the page UI.

## Decisions

### D1: Hard fail on a version mismatch

A stored `serverVersion` that differs from the runtime `server_version` rejects
boot with `BrowserDatabaseVersionMismatchError`, which carries `reset()`. The
library does not serve collection or telemetry requests from a store written by
a different engine. A warning-only boot would let an incompatible engine read or
write data, and would make "reported" indistinguishable from "accepted".

### D2: One versioned marker, same key

The marker key stays `mira:opfs-initialized:<appId>`. The value becomes a
Schema-encoded JSON record. The key name is historical; changing it would orphan
every #92 marker and add a migration that #108 does not need. The `kind` field
makes the record self-describing for #111. A legacy plain value is accepted.

### D3: Version check after boot, before `ready`

The worker reports `server_version` in its `ready` message. The page compares it
with the marker and rejects its own `ready` before any caller request can run.
This is the smallest change that satisfies "reported, not silently accepted".
The limit is explicit: PGlite has already opened the store, and migrations may
have run. A pre-migration probe would need a second connection or a new database
surface, and would belong to #109 if it is needed.

### D4: A narrow IndexedDB port

The probe and Reset use a `PgliteIdbPort`:

```ts
interface PgliteIdbPort {
  list(): Promise<ReadonlyArray<string>>
  count(databaseName: string, storeName: string): Promise<number>
  delete(databaseName: string): Promise<void>
}
```

The default port uses `indexedDB.databases()`, a raw `indexedDB.open()` with a
`FILE_DATA` count, and `indexedDB.deleteDatabase()`. The oracle and Node tests
inject a fake port. The raw IndexedDB code is a Chrome limit.

### D5: Reset authorization

Reset is destructive, so it rechecks the state under the lock. The caller passes
one of two authorizations:

- `{ kind: "evicted", instanceId? }`: the same state check as #92, requiring an
  evicted database; when the marker exists, its `instanceId` must match. A
  supplied `instanceId` with no marker refuses.
- `{ kind: "version-mismatch", serverVersion, instanceId? }`: require the marker
  to still carry that stored version and, when supplied, that `instanceId`. A
  database that is already absent is a partial reset, so the retry may continue
  with the file and marker cleanup.
- A known foreign marker `kind` or a foreign store family refuses with `state`
  before any deletion.

If the state changed, Reset fails with `BrowserStorageResetError` and the page
offers Reload instead. A foreign store family on the origin also refuses Reset,
even for a version-mismatch authorization, because deleting the shared files
and marker would touch a SQLite store that Reset did not create. This prevents a
stale version-mismatch error from deleting a store that another tab already
recovered or replaced, and it lets a reset that failed after the IndexedDB
delete finish on retry.

## Marker Contract

```ts
interface EvictionMarker {
  readonly version: 1
  readonly databaseName: string
  readonly kind: string
  readonly serverVersion?: string
  readonly instanceId?: string
}

type MarkerRead =
  | { readonly ok: true; readonly value: EvictionMarker | null }
  | { readonly ok: false; readonly message: string }
```

- `readEvictionMarker(storages, appId)` walks localStorage then sessionStorage.
  A single present value wins. If both storages hold different values, the read
  fails closed instead of letting a stale localStorage marker win. A legacy
  value decodes to `kind: "unknown"` and no `serverVersion`. A value that starts
  with `{` but fails Schema decode is a read failure, not a legacy name.
- `writeEvictionMarker(storages, appId, marker)` writes the encoded value to
  every storage, best effort. One success is enough; all failures return a
  warning and the page keeps serving.
- `markerMatchesDatabase(marker, databaseName)` is true only for the same
  `databaseName`.
- `decideVersion(marker, runtimeVersion, versionRequired)` returns:
  - `"unknown"` when `versionRequired` is true and the runtime version is absent
    or empty,
  - `"adopt"` when the marker is absent or has no `serverVersion`,
  - `"unknown"` when the marker has a version and the runtime version is absent,
  - `"match"` when both are present and equal,
  - `"mismatch"` otherwise.

  `versionRequired` is true for the PGlite kinds. A PGlite app that cannot
  report its version must fail closed rather than write a marker that can never
  detect a version change.
- `shouldWriteMarker(decision, marker, kind)` is true for `first-boot` and
  `adopt`; for an `existing` marker it is true only when the marker lacks
  `kind` or, for PGlite, lacks `serverVersion`. A healthy SQLite marker is never
  rewritten on reload, so the #92 no-rewrite assertion still holds. An
  `evicted` decision never writes.
- `instanceId` is a random identifier written on the first boot and kept on
  adoption. Reset authorization carries the `instanceId` the error saw, so a
  stale error cannot delete a store that another tab has since reset and
  recreated. A partial reset keeps the same `instanceId` until the marker is
  removed, so the retry can finish the cleanup.

## Boot Sequence

1. The page validates the host, app id, database name, and descriptor.
2. The page acquires the Web Lock and starts the request worker. The store probe
   is bounded by the ready timeout; a probe that never settles becomes a
   `BrowserEvictionCheckError` with Reload.
3. The worker builds the app, reports `database-kind`, and waits for `proceed`.
4. The page reads the marker, probes the store, and decides:
   - A known marker `kind` that differs from the adapter's kind fails with
     `BrowserEvictionCheckError`, not an eviction. A SQLite store and a PGlite
     store on one app key must never look like an eviction, because Reset would
     delete the shared files and marker while leaving the other database in
     place.
   - A foreign store family on the origin also fails with
     `BrowserEvictionCheckError`: PGlite sees the SQLite `opfs/` directory, and
     SQLite sees any `/pglite/` IndexedDB store, regardless of its name. The
     SQLite Reset re-probe uses the same origin-wide check. This covers a legacy
     plain marker that has no `kind`.
   - `first-boot`: proceed.
   - `adopt`: proceed and write the marker after `ready`.
   - `existing`: proceed; compare the version after `ready`.
   - `evicted`: stop the workers and throw `BrowserEvictionDetectedError`
     before `proceed`. PGlite is never opened.
   - A marker that cannot be read is an adoption with a warning for SQLite
     only, and only over a present database. For PGlite, or for a marker read
     that failed because two storages disagree, it is a
     `BrowserEvictionCheckError` with no Reset, because the stored version is
     unknown and D1 cannot be honored.
5. The page sends `proceed`. Only then does the worker call `start()` on the
   app; that call builds the service layer, runs migrations, and answers the
   internal ready request.

   The current `makeBrowserApp` starts its internal ready request during
   construction. That is harmless for SQLite WASM because the database worker
   has no port until `proceed`, but it is wrong for PGlite, which runs in the
   request worker. #108 makes the start explicit: `makeBrowserApp` exposes
   `start(): Promise<void>`, `fetch` calls it on demand, and the worker calls it
   only after `proceed`. An evicted boot therefore never constructs a PGlite
   client, not merely "does not open it through the probe".
6. For a PGlite app the worker calls the internal database-version route through
   the app's existing SQL service and includes `serverVersion` in its `ready`
   message.
7. The page compares the version before resolving its `ready`:
   - `match` or `adopt`: write the marker if needed, then resolve.
   - `unknown`: stop the workers and throw `BrowserEvictionCheckError`; no Reset,
     because the page cannot prove what changed.
   - `mismatch`: stop the workers and throw
     `BrowserDatabaseVersionMismatchError` with `reset()`.

The eviction check happens before `proceed`, so an evicted store still never
opens PGlite. The version check necessarily happens after `ready`. The design
records that limit rather than hiding it.

### Version Transport

- `buildWebHandler` mounts `GET /__mira/database-version`, which yields the
  app's existing `SqlClient` and returns
  `SELECT current_setting('server_version') AS version`. It runs after `ready`,
  so migrations have already completed; it opens no second connection.
- `makeBrowserApp` exposes `start(): Promise<string | undefined>`. It runs the
  internal ready request, then the version request for a descriptor whose kind
  starts with `pglite-`, and resolves with the runtime version. A failed or
  empty response resolves `undefined`, which the page treats as a closed
  failure for PGlite. The existing `ready` property remains a lazy getter over
  `start()` for callers that used it.
- `fetch` awaits `start()` before invoking the handler, so a direct caller
  never serves a request from an unstarted app.
- The request worker awaits `created.start()` after `proceed` and includes the
  resolved version in the `ready` message as `databaseVersion`.
- The page stores the value when it handles `ready` and compares it in its
  `ready` chain. The comparison happens before `fetchThroughBridge` can send the
  first request.

## PGlite Probe

`probePglite(port, tree, appId, databaseName)`:

1. `filesPresent` comes from the existing OPFS probe of `files/<appId>/`.
2. `foreignDatabasePresent` is true when the SQLite `opfs/` directory has an
   entry. It is a different store family, not this PGlite store's data.
3. `databasePresent` is false when `port.list()` does not contain
   `/pglite/<databaseName>`.
4. Otherwise open the raw IndexedDB database and count keys in `FILE_DATA`.
   `databasePresent` is true only when the count is greater than zero.

The raw open aborts on `onupgradeneeded`, so a race that removes the database
between `list()` and `open()` cannot create a new one. A missing `FILE_DATA`
store is not present. The probe closes the raw connection in a `finally`, so it
never holds the database it just counted. A failure to list, open, or count,
including a `blocked` open, throws `BrowserEvictionCheckError`; the page falls
back to Reload, not Reset. The only `blocked`-to-absent case is the
`onupgradeneeded` race after `list()` said the database existed.

The SQLite adapter uses the reverse helper `probeAnyPgliteStore(port)`: any
listed `/pglite/` database with a `FILE_DATA` key is a foreign store, regardless
of its name. The same helper is the SQLite Reset's `foreignProbe`, so a SQLite
Reset cannot delete the shared files or marker while a differently named PGlite
store survives. A listed non-PGlite name and an empty `/pglite/` store are not
foreign.

`indexedDB.databases()` is Chromium-only. The browser runtime already requires a
Chromium-based browser for Web Locks and OPFS. The probe fails closed when the
API is absent.

## Reset

`pgliteResetPlan(appId, databaseName)` returns:

```ts
[
  { kind: "indexeddb", name: `/pglite/${databaseName}` },
  { kind: "files", path: `files/${appId}` },
  { kind: "marker", key: `mira:opfs-initialized:${appId}` }
]
```

The executor reacquires the lock and rechecks the authorization. The IndexedDB
delete waits for `onsuccess`; `onblocked` rejects with an `indexeddb` step error,
because another connection still holds the store. The file deletion uses the
same `FileTree` as #92. The marker is removed last, so a partial failure leaves
the retry signal in place.

## Errors

- `BrowserEvictionDetectedError` (existing): evicted store, `reset()` with
  `{ kind: "evicted" }`.
- `BrowserEvictionCheckError` (existing): probe, marker read, or unknown version.
- `BrowserDatabaseVersionMismatchError` (new):
  `{ appId, databaseName, storedVersion, runtimeVersion, message, reset }`.
- `BrowserStorageResetError` (existing): a reset step failed.

A page handles version mismatch like an eviction: disable data controls, show
the stored and runtime versions, and offer Reset. It must not offer Reset for
`BrowserEvictionCheckError`. The example page stores a single `pendingReset`
callback set by either typed error, so it never assumes the reset belongs to an
eviction. The eviction message becomes store-neutral ("the database store,
files under files/<appId>, and the marker") because the same error serves SQLite
and PGlite.

The page's eviction, check-failure, and version-mismatch states are distinct
statuses. A version mismatch says "Storage version mismatch." and shows both
versions. Reset reloads into a fresh empty database, exactly as the eviction
path does. If Reset fails, the page shows the failing step, keeps the marker,
and offers Reload instead of leaving a disabled Reset button as the only
control.

## Module Ownership

- `src/storage/paths.ts`: `PGLITE_IDB_PREFIX`, `pgliteIdbName`,
  `pgliteResetPlan`, `resetPlan` (OPFS).
- `src/storage/eviction-policy.ts`: `EvictionMarker` Schema, encode/decode,
  `markerMatchesDatabase`, `decideVersion`, `shouldWriteMarker`, marker
  read/write, `decideOpfsBoot`, and `decideBrowserBoot` (the page's pre-worker
  gate, oracle M2b and fixed examples in `eviction-boot.test.ts`).
- `src/storage/eviction-adapter-types.ts`: the adapter interface with the new
  marker type, a required `kind`, and reset authorization. `shouldWrite` takes
  the current marker so an adapter can upgrade a legacy marker.
- `src/storage/pglite-idb.ts`: the DOM-free `PgliteIdbPort`, `probePgliteStore`,
  and `probeAnyPgliteStore` (the origin-wide foreign store check, unit-tested).
- `src/browser/pglite-idb.ts`: the default port over the page's raw
  `indexedDB`, with structural types so the Node project can pull it in.
- `src/browser/eviction-adapter.ts`: `probePglite`, the reset executor with an
  `indexeddb` step, the authorization check, and `resetPgliteStorage`.
- `src/browser/eviction.ts`: `sqliteWasmEviction` and `pgliteEviction`.
- `src/browser/database.ts`: `browserPglite()` installs `pgliteEviction()`.
- `src/browser/client.ts`: version comparison, the new error, marker writes, and
  the `databaseVersion` diagnostic.
- `src/browser/worker.ts`: call `start()` only after `proceed`, then include
  `databaseVersion` in the `ready` message.
- `src/browser/app.ts`: lazy `start()`, the internal database-version request,
  and the `BrowserApp.start()` version result.
- `src/http/database-version-route.ts`: the trusted
  `current_setting('server_version')` query.
- `apps/example-browser/scripts/eviction.ts`: the extended Chrome journey.
- `apps/example-browser/src/page.ts`: version-mismatch state and Reset control.

## Proposed Laws

These are proposed for owner approval before the oracle is written. The `M`
prefix avoids a collision with the `L` laws that `database-plan.oracle.ts`
already owns.

The marker codec, `readEvictionMarker`, and `writeEvictionMarker` are unit
tests (`eviction-policy.test.ts`), not oracle laws. The gap check mutates the
Schema declaration and the shared `errorMessage` helper, and those mutants are
not observable through a public decision. The Chrome smoke proves write, read,
legacy fallback, and disagreement; the codec unit tests prove the corrupt-marker
decode.

**M2 boot decision and marker upgrade.** For every marker presence, database
presence, app-file presence, marker kind, marker-version presence, and adapter
kind, `decideOpfsBoot` returns the documented table decision and
`shouldWriteMarker` returns the documented write table: true on first boot and
adoption, false on eviction, and on an existing marker true only for a missing
kind or a missing PGlite version.

**M2b page gate.** For every marker read, presence, database name, store kind,
and version requirement, `decideBrowserBoot` returns the documented action: a
foreign store, a foreign known kind, a different database, a disagreeing marker,
or an unreadable marker over a PGlite store is a check error; an unreadable
marker over a present SQLite store is an adoption with the read warning;
otherwise the boot table decides, with a PGlite version warning for an adoption
or a versionless PGlite marker.

**M3 version decision.** For every marker state (absent, legacy, versioned),
runtime version (absent, empty, or a string), and `versionRequired` flag,
`decideVersion` returns the documented total function, with this precedence:
required runtime absent -> `unknown`; marker absent or versionless -> `adopt`;
runtime absent -> `unknown`; equal -> `match`; otherwise `mismatch`.

**M4 PGlite identity and reset order.** For every valid app id and database name,
`pgliteIdbName` is `/pglite/<name>`, and `pgliteResetPlan` returns the IndexedDB
database, `files/<appId>`, and the marker in that order; the marker is last.

**M5 PGlite IndexedDB presence.** For every port state and database name,
`probePgliteStore` reports present exactly when the port lists
`/pglite/<name>` and `FILE_DATA` has at least one key, and throws with the port
error otherwise. The `probePglite` composition (app files and the foreign SQLite
directory) is a unit and Chrome limit.

**M6 Reset authorization.** For every authorization kind (evicted, version
mismatch), marker state, marker kind, store kind, version, `instanceId`, and
presence, `authorizeReset` returns no refusal exactly when the authorization
still describes the store, and otherwise names `version`, `instance`, or
`state`. A foreign store or a known foreign marker kind is `state`. The
executor order and the deletion steps are unit and Chrome limits.

Each law gets a model, constructed histories for the boundary cases, a driver
over the real function, and at least one calibration. The adapter factories and
the raw IndexedDB port implementation stay unit and Chrome limits.

## Oracle Plan

- Files:
  - `packages/mira/tests/storage/eviction-pglite.oracle.ts` (new): M2b, M3, M4,
    M5, M6.
  - `packages/mira/tests/storage/eviction.oracle.ts`: M2 and the strengthened
    #92 histories. The boot law is `M2`; the other #92 laws stay `E2`/`E3`.
- Config: `packages/mira/vitest.oracle.config.ts` already includes
  `tests/storage/*.oracle.ts`.
- Owned files:
  - `src/storage/eviction-policy.ts#markerMatchesDatabase`
  - `src/storage/eviction-policy.ts#decideBrowserBoot`
  - `src/storage/eviction-policy.ts#decideVersion`
  - `src/storage/eviction-policy.ts#shouldWriteMarker`
  - `src/storage/eviction-policy.ts#decideOpfsBoot`
  - `src/storage/paths.ts#pgliteIdbName`
  - `src/storage/paths.ts#pgliteResetPlan`
  - `src/storage/pglite-idb.ts#probePgliteStore`
  - `src/browser/eviction-adapter.ts#authorizeReset`
- Lint: add `src/storage/pglite-idb.ts`, `src/browser/eviction-adapter.ts`, and
  `src/browser/eviction.ts` to the `lint:oracles` source list.
- Gap checks:
  - `src/storage/paths.ts,src/storage/eviction-policy.ts,src/storage/pglite-idb.ts,src/browser/eviction-adapter.ts`
  - `src/browser/database-plan.ts` (existing command)
- Histories widen the #92 grammar to the full 1 to 32 and 1 to 64 bounds. M2
  constructs all eight decision rows across the marker-kind and version axes.
  M3 constructs every marker/runtime/required combination, including the empty
  runtime string. M4 constructs the 32 and 64 character boundaries. M5
  constructs listed/unlisted, store present/missing, keys 0/positive, and a port
  failure. M6 constructs allowed, evicted-allowed, partial-reset, stale
  version, stale instance, missing marker, foreign store, foreign kind, and
  present-store refusals.
- Calibrations: a version mismatch accepted, a reset plan with the marker first,
  a probe that treats a listed empty store as present, a stale instance allowed,
  and a present store allowed to reset.

The marker codec, storage read/write, `probeAnyPgliteStore`, the `probePglite`
composition, and the reset executor are unit tests: `eviction-policy.test.ts`,
`eviction-boot.test.ts`, `eviction-adapter.test.ts`, and the Chrome smoke. The
gap check mutates the Schema declaration and the shared `errorMessage` helpers,
which no public decision observes; those are unit limits, not oracle laws.

## Acceptance and Test Plan

1. `pnpm --filter @gettersethya/mira typecheck`, including the browser and
   browser-worker projects.
2. Build the prerequisites in order: `pnpm --filter
   @gettersethya/mira-collection build`, `pnpm --filter
   @gettersethya/mira-client build`, `pnpm --filter @gettersethya/mira build`,
   `pnpm --filter @gettersethya/mira-tanstack-adapter build`, then `pnpm
   --filter mira-example-browser typecheck` and `pnpm --filter
   mira-example-browser build`.
3. `pnpm --filter @gettersethya/mira exec vitest run` for the new unit tests and
   the updated eviction tests, including `eviction-boot.test.ts` for the
   `decideBrowserBoot` gate.
4. `pnpm test:oracles` and `pnpm lint:oracles`.
5. The gap checks print `oracle-gaps: done` with zero open gaps:
   - `pnpm exec oracle-gaps --package packages/mira --source
     src/storage/paths.ts,src/storage/eviction-policy.ts,src/storage/pglite-idb.ts,src/browser/eviction-adapter.ts
     --config vitest.oracle.config.ts --test-timeout 150000 --seed 20261204`
   - `pnpm exec oracle-gaps --package packages/mira --source
     src/browser/database-plan.ts --config vitest.oracle.config.ts
     --test-timeout 150000 --seed 20261205`
6. `pnpm --filter mira-example-browser verify:presets` still passes 4/4 plus the
   kind mismatch.
7. The extended `pnpm --filter mira-example-browser eviction` Chrome smoke
   passes the SQLite and PGlite journeys:
   - first PGlite boot writes a marker with `kind: "pglite-idb"` and a
     `serverVersion` equal to `BrowserClient.databaseVersion`; the session
     marker carries the same value;
   - a reload does not rewrite the marker;
   - clearing IndexedDB only produces `BrowserEvictionDetectedError`, leaves
     OPFS files intact, and creates no `/pglite/<name>` database and no PGlite
     client (the `proceed` gate is not crossed);
   - Reset deletes `/pglite/<name>`, `files/<appId>`, and the marker, then boots
     an empty database; the test asserts the app files are gone after Reset;
   - clearing OPFS only leaves the rows and removes the files;
   - rewriting the marker's `serverVersion` produces
     `BrowserDatabaseVersionMismatchError` with Reset, and Reset starts empty;
   - a marker with no version is adopted, shows the storage warning, and is
     upgraded with the runtime version after boot; a row created before the
     adoption survives;
   - a blocked Reset shows "Reset failed" and Reload, and the retry succeeds
     after the blocker is closed;
   - the reverse SQLite boot creates `/pglite/other-name` and refuses with a
     message that names the PGlite store, not the SQLite one.
8. `pnpm lint`.
9. Goldfish design and implementation-readiness reviews score at least 90, and
   the council mean is at least 90.

## Risks and Limits

- **Version check after open.** PGlite opens and may migrate before the page
  rejects a mismatch. The page still never serves a request from the store. A
  pre-migration probe is deferred to #109 if the owner wants it.
- **Lazy start changes the existing contract.** `BrowserApp` gains
  `start(): Promise<string | undefined>`; `ready` becomes a lazy getter over it,
  and `fetch` starts on demand. The worker is the only production caller of the
  gate, and the change is what makes the eviction gate real for PGlite.
- **Marker format change.** The #92 Chrome smoke and oracle assertions change
  from a plain name to JSON. The design accepts that break because no browser
  package has been released.
- **`server_version` is not a PGlite engine version.** The marker binds the
  runtime PostgreSQL version the issue names. A PGlite patch release that keeps
  the same `server_version` is not detected. The Node preset's separate engine
  version marker is not available in the browser without a second metadata
  source.
- **`indexedDB.databases()` is Chromium-only.** The runtime already requires
  Chromium. The probe fails closed when the API is absent.
- **Raw IndexedDB open.** The probe opens the database object itself, not
  PGlite. It counts `FILE_DATA` keys. It cannot prove the store is a valid
  PGlite database, only that it has data.
- **A fully cleared origin has no signal.** If IndexedDB, OPFS, localStorage,
  and sessionStorage are cleared together, the next boot is a first boot. #92
  documents the same limit.
- **Cross-tab race.** The Web Lock serializes tabs, but a tab that bypasses the
  page client can still hold the IndexedDB connection. `onblocked` fails Reset
  instead of claiming success. The authorized delete can still complete after
  the UI reports the failure; the next boot sees an eviction or an empty store,
  never an unauthorized loss.
- **Memory preset and the lock.** `browserPglite({ mode: "memory" })` still
  carries the durable lock name and can block a durable tab on the same origin.
  #111 owns the lock-scope policy.
- **Marker disagreement.** If localStorage and sessionStorage hold different
  markers, the page fails closed rather than guessing which is current. The
  user recovers by clearing site data; Reset is not offered because the true
  state is unknown.
- **Boot failure recovery.** A ready timeout or migration failure is a boot
  error, not an eviction. The example page shows Reload for it, so the user is
  not stuck on a console message.
- **Partial marker write.** If one storage write fails and the other succeeds
  after a marker change, the next boot sees disagreeing markers and fails
  closed. The marker warning only fires when both writes fail. The user clears
  site data to recover. A merge-on-read policy is deferred to #109.
- **Stale version-mismatch Reset.** The `instanceId` changes on first boot and
  Reset, not on every write. A matching-version tab can write rows while a
  mismatched tab still holds the error, and that stale Reset can delete them.
  The Web Lock makes this narrow, but it is not eliminated. #109 owns the
  cross-tab generation policy.
- **Version-unknown branch.** `decideVersion` covers the decision and M3 has a
  witness. The client's `BrowserEvictionCheckError` path for an empty or failed
  runtime version is a Chrome limit, because the example has no broken version
  route.
- **One app per origin.** Marker and lock names are still app-scoped only by
  `appId`; #111 owns the multi-app policy.
- **No security boundary.** The marker and versions are heuristics, not a
  boundary. #112 owns the threat model.

## Council Rubric

| Dimension | Points | What earns the points |
|---|---|---|
| Seam clarity | 20 | The marker, adapter, port, and version decision are separate; a reader can add a store without reading the PGlite driver. |
| Technical feasibility | 25 | The IndexedDB shape, `server_version`, reset order, and boot timing match the spike and the shipped code. |
| Risk and blocker coverage | 20 | Eviction, version mismatch, split stores, blocked delete, legacy markers, and fully cleared origins are covered or explicitly limited. |
| Decision completeness | 20 | The five decisions are made, with the cost of each and no hidden default. |
| Acceptance and testability | 15 | Each acceptance item names a command, an oracle law, and a Chrome assertion. |

## Revision Record

### Round 1 (2026-12-05)

Goldfish safety 57, oracle 67, operator 61; council safety 70, oracle not ready,
operator 76. Findings and repairs: `.egm/browser-108-pglite-eviction-2026-12-05/reviews/actions.md`.

### Round 2 (2026-12-05)

- Lazy `start()`; the worker calls it only after `proceed`.
- Marker `kind`, `serverVersion`, and `instanceId`.
- PGlite IndexedDB probe and reset plan; generation-bound, resumable Reset.
- Disagreeing or unreadable PGlite markers fail closed.
- Version mismatch fails boot with `BrowserDatabaseVersionMismatchError` and
  Reset; a versionless PGlite marker is adopted, warned, and rewritten.
- `decideBrowserBoot` is oracle M2b.
- The Chrome smoke covers both runtimes, Reset file deletion, OPFS split,
  disagreement, cross-kind, versionless adoption, blocked Reset, and the reverse
  foreign-store check.
- Laws: M2, M2b, M3, M4, M5, M6. Codec, storage, `probeAnyPgliteStore`, probe
  composition, and reset executor are unit/Chrome limits.

### Round 3 (2026-12-05)

- The reverse foreign check is origin-wide: any `/pglite/` IndexedDB store,
  regardless of name, refuses SQLite boot and SQLite Reset.
- The store probe is bounded by the ready timeout.
- `BrowserClient.databaseVersion` exposes the runtime `server_version`, and the
  Chrome smoke asserts the marker value against it on first boot, after Reset,
  and after adoption.
- Versionless adoption asserts row survival; the OPFS split asserts the app
  files are gone; the SQLite Reset step is shown on failure.
- Final Goldfish: safety 95 READY, oracle 91 READY, operator 91 READY.
- Council round 2: safety 93, oracle 91, operator 93; mean 92.3, minimum 91.
- Final gap check: 528 mutants, 189 killed, `0 gaps`, 339 unowned warnings for
  the stated unit limits.
- Final tests: Mira 1820 passed, 138 skipped; dashboard 65; benchmarks 3.
