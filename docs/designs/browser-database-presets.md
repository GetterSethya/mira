# Design: Browser database presets and a database-agnostic runtime (#39)

- **Issue:** [#39](https://github.com/GetterSethya/mira/issues/39)
- **Epic:** [#28](https://github.com/GetterSethya/mira/issues/28)
- **Sub-issues:** [#102](https://github.com/GetterSethya/mira/issues/102) seam, [#103](https://github.com/GetterSethya/mira/issues/103) eviction, [#104](https://github.com/GetterSethya/mira/issues/104) SQLite WASM, [#105](https://github.com/GetterSethya/mira/issues/105) PGlite, [#106](https://github.com/GetterSethya/mira/issues/106) acceptance, [#107](https://github.com/GetterSethya/mira/issues/107) docs
- **Author:** Getter Sethya
- **Date:** 2026-12-05
- **Status:** Proposed
- **Reviews:** Seven Goldfish reports (builder, skeptic, operator, oracle, safety, red team, DX) in `.egm/browser-39-agnostic-2026-12-05/reviews/`; the council record is in `.egm/browser-39-agnostic-2026-12-05/council/`.
- **Predecessors:** [#32](https://github.com/GetterSethya/mira/issues/32) browser scope, [#88](https://github.com/GetterSethya/mira/issues/88)/[#89](https://github.com/GetterSethya/mira/issues/89) telemetry and rebuild, [#90](https://github.com/GetterSethya/mira/issues/90) files, [#92](https://github.com/GetterSethya/mira/issues/92) eviction

> **Superseded for multiple apps per origin (#111).** Lines below that keep one app/database per origin or an origin-wide PGlite lock are replaced by [`docs/designs/browser-multi-app-origin.md`](./browser-multi-app-origin.md).

## Revision: DX council (2026-12-05)

The first draft kept a `createBrowserApp(config)` wrapper around the builder. The DX council
rejected it as a second composition model and double maintenance. The shipped shape is:

```ts
const database = SqliteWasmDatabase.fromWorker(init)

startRequestWorker(self, {
  build: (init) =>
    makeBrowserApp(
      Mira.builder()
        .platform(BrowserPlatform)
        .database(database)
        .storage(browserStorage({ appId: init.appId, durable: database.browser.durable }))
        .collections([Posts])
        .rules([postRules])
        .build(),
      { appId: init.appId }
    )
})
```

The page composes nothing; it creates the bridge (`createBrowserClient`) and passes
`bridge.httpClient` to `createMiraClient(location.origin, { type: "server", transport })`.
`MiraPlatform<S>` and `MiraStorage<R>` are generic, so `BrowserPlatform` no longer needs a
`FileSystem.layerNoop`. `.platform()` must precede `.storage()`. The rest of this document is the
original design record; where it says `createBrowserApp`, read the builder-first shape above.

## Overview

The browser runtime shipped in #32/#91 is not database-agnostic: `createBrowserApp` accepts a
`SqliteWasmDatabaseConfig`, `createBrowserClient` accepts `sqliteWorkerUrl`, the page creates a
SQLite worker, and the request worker receives a SQLite-specific `port`. Every other Mira runtime
selects a `MiraDatabase` with `Mira.builder().database(preset)`; the browser should do the same.

This design makes the browser runtime preset-agnostic, promotes `SqliteWasmDatabase` to a public
browser preset, and adds a second real preset, `PgliteBrowserDatabase`, so the seam is proven by
more than one database. The page-side descriptor keeps the pieces that truly belong to a database
(an optional dedicated worker, a Web Lock, and eviction recovery) with that database. The runtime
core owns workers, the bridge, the lock lifecycle, and the marker lifecycle; it imports no SQLite
or PGlite module.

## Goals

1. `createBrowserApp({ database: BrowserMiraDatabase })` accepts any browser-capable preset.
2. `createBrowserClient({ database?: BrowserDatabaseOptions })` describes the page-side database
   worker, lock, kind, and eviction adapter; `sqliteWorkerUrl` is removed. Every descriptor requires
   a lock, and the request worker checks the descriptor kind against the preset before boot.
3. `SqliteWasmDatabase` is a documented public preset with its dialect and worker limits recorded.
4. `PgliteBrowserDatabase` runs in the request worker with `idb://` or memory, reuses
   `postgresDialect`, and contains no Node file-system or lock code.
5. The #92 eviction marker, warning, and Reset keep working through a pluggable adapter; a preset
   with no adapter performs no marker, probe, or Reset work, and a page/preset kind mismatch fails
   boot before a marker is written.
6. Both presets pass the same headless-Chrome acceptance suite, including reload persistence.
7. The browser runtime core has no `SqliteWasm` import, and a SQLite-only page does not download the
   PGlite payload.

## Non-Goals

- PostgreSQL, MySQL, MariaDB, or libSQL in the browser. They are blocked below.
- PGlite OPFS persistence in v1. `idb://` is the persistent mode; OPFS is a follow-up.
- PGlite eviction detection or Reset. A preset without an eviction adapter is documented as a limit.
- PGlite file locks or version markers. The page Web Lock is the only cross-tab guard.
- Multi-app or multi-database origins. One app and one logical database per origin stays.
- A background sweeper, usage display, or automatic reclamation.
- Changing the Node/Bun presets or the `MiraDatabase` contract they already implement.

## Current coupling

Verified against `main` at `e867ec2`:

- `src/browser/app.ts:81-87` types `database` as `SqliteWasmDatabaseConfig`; line 253 calls
  `SqliteWasmDatabase(config.database)` inside `createBrowserApp`. Lines 237-249 choose the file tree
  and `storageAvailable` from `config.database.mode`.
- `src/browser/client.ts:64-90` types `sqliteWorkerUrl`; lines 203-208 choose OPFS and the lock from
  its presence; lines 226-280 run SQLite-specific `probeOpfs`, `decideOpfsBoot`, and
  `resetBrowserStorage`; lines 283-301 create the SQLite worker and post `{ type: "init", port }`.
- `src/browser/worker.ts:23-31` gives `createApp` a raw `port`; `startSqliteWorker` at lines 294-317
  runs `OpfsWorker.run`. The request worker itself is otherwise preset-agnostic.
- `src/browser/index.ts:64-69` already exports `SqliteWasmDatabase`, but it is an internal preset
  with no public contract, no support-matrix row, and no documented limits.
- `src/browser/eviction-adapter.ts` and `src/storage/eviction-policy.ts` are SQLite/OPFS-shaped: the probe reads the `opfs/` directory and the reset plan deletes `opfs/`, `files/<appId>/`, and the marker.

## Decision

### A. Presets implement `BrowserMiraDatabase`

```ts
export const BROWSER_DATABASE_KINDS = [
  "sqlite-wasm-memory",
  "sqlite-wasm-opfs",
  "pglite-memory",
  "pglite-idb"
] as const

export type BuiltinBrowserDatabaseKind = (typeof BROWSER_DATABASE_KINDS)[number]
export type BrowserDatabaseKind = BuiltinBrowserDatabaseKind | (string & {})

export interface BrowserMiraDatabase extends MiraDatabase {
  /**
   * Whether the preset keeps data across reloads. A durable preset also makes
   * the app use OPFS for `Field.file()` storage and requires the page Web Lock.
   */
  readonly browser: {
    readonly durable: boolean
    readonly kind: BrowserDatabaseKind
    /** The preset's logical store name, when it has one. */
    readonly name?: string
  }
}
```

`SqliteWasmDatabase` returns `BrowserMiraDatabase` with `durable: config.mode === "opfs"`,
`kind: "sqlite-wasm-opfs" | "sqlite-wasm-memory"`, and `name` when the OPFS config supplies one.
`PgliteBrowserDatabase` returns it with `durable: config.mode === "idb"`,
`kind: "pglite-idb" | "pglite-memory"`, and the `idb` name.
A custom preset can implement the same shape; the core `MiraDatabase` type is unchanged.

`createBrowserApp` reads `config.database.browser.durable` to choose
`makeOpfsFileTree()`/`makeMemoryFileTree()` and to decide whether OPFS is required. It no longer
branches on a SQLite config. A durable preset without `lockHeld: true` fails with
`BrowserDatabaseLockRequiredError`; the page descriptor is what takes the lock.

### B. The page descriptor describes only page-side database concerns

```ts
export interface BrowserDatabaseOptions {
  /** The store this descriptor describes. Sent to the request worker. */
  readonly kind: BrowserDatabaseKind
  /** A dedicated worker for a database that needs one. Omit for PGlite. */
  readonly workerUrl?: string | URL
  /** Posted to the database worker after the page creates the channel. */
  readonly init?: Readonly<Record<string, unknown>>
  /** Web Lock name. Required for every descriptor. */
  readonly lockName: string
  /** Eviction adapter. Omit to disable detection. */
  readonly eviction?: BrowserEvictionAdapter
}
```

`createBrowserClient`:

1. validates `appId` and `databaseName`;
2. requires `lockName` for any descriptor and acquires it;
3. creates the database and request workers; the SQLite worker receives no port yet;
4. posts the request worker init and awaits `database-kind`;
5. compares the worker kind with the descriptor; a mismatch terminates both workers and throws
   before any probe or marker read;
6. runs the eviction adapter's marker/probe/decision when present; an eviction terminates both
   workers and throws;
7. sends `proceed` and the SQLite worker's port;
8. writes the marker after `ready`, then resolves the client's `ready`.

The database worker receives the page's `databaseName`. `startSqliteWorker` opens that name, so the
request worker's preset name and the actual OPFS store cannot diverge; the worker URL's `db` value
is only a fallback. The `type: "init"` field is set after the custom `init` payload, so a custom
payload cannot override the control message.

`createBrowserApp` compares `databaseKind` with `config.database.browser.kind` and, when the preset
names a store, `databaseName` with `config.database.browser.name`. A mismatch fails with
`BrowserDatabaseKindMismatchError` or `BrowserDatabaseNameMismatchError` before the worker posts
`database-kind`, so the page never probes or writes a marker for a store it did not boot.

The request worker builds the app, posts `database-kind` from `BrowserApp.databaseKind`, and waits for
a `proceed` message before it builds the layer or posts `ready`. The page runs the eviction probe
only after the kind matches, then sends `proceed` and the SQLite worker's port. An eviction therefore
opens no database; the request worker is terminated before boot. This closes the pre-probe mismatch
that could false-evict a populated `files/<appId>/` namespace.

A missing `database` means memory-only: no worker, no lock, no eviction, and `storageWarning` stays
`undefined`. A durable preset without a descriptor fails boot with
`BrowserDatabaseLockRequiredError`; the app never opens OPFS files or a PGlite `idb` store without
the page Web Lock. The docs show the matching descriptor for each preset.

The request worker also compares the page's `databaseName` with the preset's `browser.name`
(`PgliteBrowserDatabase` `idb` and `SqliteWasmDatabase` `opfs`). A mismatch fails with
`BrowserDatabaseNameMismatchError` before `ready`, so a matching-kind, wrong-name boot cannot open a
different store while the lock and marker describe another one.

Helpers:

```ts
export const browserSqliteWasm = (options: {
  readonly workerUrl: string | URL
  readonly lockName?: string
}): BrowserDatabaseOptions => ({
  kind: "sqlite-wasm-opfs",
  workerUrl: options.workerUrl,
  lockName: options.lockName ?? "mira-browser-db",
  eviction: sqliteWasmEviction()
})

export const browserPglite = (options?: {
  readonly mode?: "idb" | "memory"
  readonly lockName?: string
}): BrowserDatabaseOptions => ({
  kind: options?.mode === "memory" ? "pglite-memory" : "pglite-idb",
  lockName: options?.lockName ?? "mira-browser-db"
})
```

### C. Eviction is a pluggable adapter

```ts
export interface BrowserEvictionAdapter {
  readonly readMarker: (storages: ReadonlyArray<StorageLike>, appId: string) => MarkerRead
  readonly writeMarker: (storages: ReadonlyArray<StorageLike>, appId: string, databaseName: string) => MarkerWrite
  readonly probe: (appId: string, databaseName: string) => Promise<EvictionPresence>
  readonly decide: (input: EvictionInputs) => EvictionDecision
  readonly shouldWrite: (decision: EvictionDecision) => boolean
  readonly matchesDatabase: (value: string | null, databaseName: string) => boolean
  readonly reset: (options: BrowserEvictionResetOptions) => Promise<void>
}
```

`sqliteWasmEviction()` closes over `makeOpfsFileTree()` and composes the existing
`storage/paths.ts`, `storage/eviction-policy.ts`, and `browser/eviction-adapter.ts` functions. The
five-row decision, marker binding, Reset order, and error tags are unchanged. The runtime core only
calls the interface.

`BrowserEvictionDetectedError.reset` calls `adapter.reset`. The built-in adapter reacquires the Web
Lock, re-probes, and refuses to delete a populated database, so #92's safety property is preserved.
A custom adapter owns that contract; the docs state it and the built-in adapter's unit tests cover
the re-probe. A preset with no adapter never reads, writes, probes, or resets a marker. PGlite
ships with no adapter in v1; its eviction limit is explicit.

The marker is written only after the request worker posts `ready`, and `ready` requires the
descriptor kind and, when named, the database name to match the preset. A page using the SQLite
adapter with a memory or PGlite worker therefore fails boot before any marker exists, so it cannot
false-evict a populated `files/<appId>/` namespace on the next reload.

### D. SQLite WASM is a public preset

`SqliteWasmDatabase` stays the same shape:

```ts
SqliteWasmDatabase({ mode: "memory" })
SqliteWasmDatabase({ mode: "opfs", worker: port, databaseName: "example" })
```

The public contract records what #32/#95 already proved:

- `DELETE ... RETURNING` uses the delete-result strategy; the surviving row is returned.
- `ALTER TABLE ... DROP COLUMN` / `RENAME COLUMN` and the `translatePlan` rebuild path work.
- `sqlite_sequence` keeps the high-water mark across a rebuild.
- Booleans round-trip as integers.
- The worker client cannot stream rows; Mira's list/cursor paths do not depend on `stream`.
- The worker client exposes `updateValues: never`; the repository and bulk paths do not use it.
- The OPFS VFS reports `journal_mode = delete`, not WAL. `withBrowserSqlitePragmas` does not run
  `wal_checkpoint`, and the docs say so.
- `@effect/sql-sqlite-wasm@4.0.0` stays an optional peer; its `@effect/wa-sqlite` peer is installed
  with the adapter, and the app copies `wa-sqlite.wasm` next to the worker.

The preset is exported from `@gettersethya/mira/browser/sqlite-wasm`, never from the driver-free
`@gettersethya/mira/browser` barrel, the Node entry, or the Bun entry. A PGlite-only app therefore
does not import SQLite WASM. The support matrix moves SQLite WASM to a browser-supported row.

### E. PGlite is a browser preset

```ts
PgliteBrowserDatabase({ mode: "memory" })
PgliteBrowserDatabase({ mode: "idb", name: "example" })
```

Both return `BrowserMiraDatabase` with `Dialect = postgresDialect`, `durable` true only for `idb`,
`kind: "pglite-idb" | "pglite-memory"`, and `name` for `idb`. The `idb` mode maps to PGlite's
`dataDir: "idb://<name>"`; the memory mode maps to `"memory://"`. The preset:

- lives on `@gettersethya/mira/browser/pglite`, so a SQLite-only app never imports it; the driver is
  a static part of that subpath, and the barrel stays driver-free;
- uses `PgliteClient.layer({ dataDir, parsers })` from `@effect/sql-pglite`; the engine is the adapter's dependency, so the app installs only the adapter;
- validates `name` with the database-name pattern;
- has no `node:fs`, `node:os`, file lock, or version marker;
- accepts the page Web Lock as its only cross-tab guard.

The app must serve `pglite.wasm`, `pglite.data`, and `initdb.wasm` next to the emitted preset
chunk, and must mark `node:module` external in the bundler (PGlite's import is behind
`ENVIRONMENT_IS_NODE`). The host recipe in #110 precompresses these files, moves them into a
versioned immutable directory, and keeps the entry document revalidated; see
[`browser-pglite-assets.md`](./browser-pglite-assets.md).

Superseded for the PGlite timeouts (#110). The preset plan now supplies 60 000 ms ready and
15 000 ms dispose for the PGlite kinds, and 20 000 / 5 000 for every other kind. The client uses the
plan unless the caller passes `readyTimeoutMs` or `disposeTimeoutMs`; the example no longer passes
either.

S1 proved the boot, `idb://` reload persistence, `DELETE ... RETURNING`, booleans, and int8 with
`postgresDialect`: see `.egm/browser-39-agnostic-2026-12-05/spikes/S1-pglite.md`. S2 passed the full
Mira app: SQLite OPFS, SQLite memory, PGlite `idb`, and PGlite memory each ran auth, create, list,
shared telemetry, and a reload-persistence check in Chrome.

PGlite `idb` keeps rows in IndexedDB while `Field.file()` bytes live in OPFS. The two stores can be
evicted independently, and v1 has no PGlite eviction marker. An eviction therefore starts an empty
database with no warning, and the docs state that limit. The page Web Lock still prevents two tabs
from opening the same origin database at once.

## Driver blockers

| Driver | Browser blocker | Disposition |
|---|---|---|
| PostgreSQL | `@effect/sql-pg` uses `pg`, which needs a TCP/TLS socket. A browser has no raw socket API. | Not supported. A server or a WebSocket proxy is a separate project. |
| MySQL / MariaDB | `@effect/sql-mysql2` uses `mysql2`, which needs `net`/`tls`. | Not supported. Same reason. |
| libSQL | `@libsql/client` has a web build for remote `http(s)`/`ws(s)` URLs, but no local OPFS database; a remote URL needs a server. `@effect/sql-libsql` is Node-oriented. | Not shipped. A remote-only preset is a follow-up if a server exists. |
| PGlite | The Node preset imports `node:fs`, `node:os`, uses `realpathSync`, a file lock, and a version marker. | Shipped as `PgliteBrowserDatabase` with `idb://`/memory, no lock or marker. |
| SQLite WASM | The worker client cannot stream and exposes `updateValues: never`; OPFS is rollback-journal. | Shipped as `SqliteWasmDatabase`; limits documented and tested. |

The rule from #28 holds: a driver is claimed only when its runtime has a test. Browser SQLite WASM
and PGlite get Chrome tests; PostgreSQL, MySQL, and libSQL explicitly do not.

## Spikes

| ID | Question | Pass condition | Status |
|---|---|---|---|
| S1 | Does PGlite boot in a browser worker with `postgresDialect`, no Node imports, and `idb://` reload persistence? | Worker bundle has no `node:fs/path/os`; `idb://` row survives reload; delete-returning, boolean, int8 pass. | PASS (1.44 MB JS, ~5.9 MB gzip assets, 1→2 rows) |
| S2 | Does the full Mira app (migrations, CRUD, rules, cursor, bulk, telemetry) run on PGlite in the request worker and survive reload? | The acceptance suite passes for PGlite, including shared telemetry. | PASS (`verify:presets`: 4 presets, auth, create/update/delete, list/cursor, bulk, boolean, telemetry, reload) |
| S3 | Does the SQLite WASM full app still pass with the agnostic seam, and does any path need `stream`/`updateValues`? | Existing #95 rebuild, CRUD, cursor, and reload tests pass; a type-level probe shows `updateValues` is `never` and no `stream` call exists. | PASS (#95 evidence + `verify:presets` + smoke/rebuild) |
| S4 | Is PGlite isolated from a SQLite-only app, and is the PGlite payload lazy? | The page and SQLite request-worker entry import no PGlite; the PGlite entry imports no SQLite; the PGlite driver is a separate chunk. | PASS (subpaths + lazy chunk; page 52.9 KB, SQLite request-worker entry 1.0 KB, PGlite entry 512 KB; page/sqlite-worker/request-worker graphs checked) |
| S5 | Do both presets respect the page Web Lock, and what happens on a second tab? | A second tab rejects with `BrowserLockUnavailableError`; a durable preset without a descriptor fails with `BrowserDatabaseLockRequiredError`; an eviction opens no database; PGlite eviction is not detected (documented). | PASS (lock guard + #92 smoke; the SQLite worker gets no port on an eviction; a Chrome kind-mismatch regression proves the probe does not run first) |

## Oracle

Add `src/browser/database-plan.ts` as a DOM-free leaf:

```ts
export interface BrowserDatabasePlan {
  readonly kind: BrowserDatabaseKind
  readonly workerUrl: string | URL | undefined
  readonly init: Readonly<Record<string, unknown>> | undefined
  readonly lockName: string
  readonly eviction?: BrowserEvictionAdapter
}

export const planBrowserDatabase = (options: BrowserDatabaseOptions): BrowserDatabasePlan
export const pgliteDataDir = (config: PgliteBrowserConfig): string
export const pgliteBrowserMetadata = (config: PgliteBrowserConfig): BrowserMiraDatabase["browser"]
export const checkDatabaseBinding = (
  preset: { readonly kind: string; readonly name?: string },
  init: { readonly kind?: string; readonly name?: string }
): DatabaseBindingError | undefined
```

Laws:

- **L1:** For every descriptor, the plan copies the kind, worker URL, init payload, lock name, and
  eviction adapter exactly. A missing field stays missing.
- **L2:** For every PGlite config, `pgliteDataDir` is `memory://` for memory and `idb://<name>` for
  idb; the name must match `[a-z0-9._-]{1,64}`.
- **L2b:** For every invalid PGlite `idb` name, `pgliteDataDir` rejects it.
- **L3:** For every PGlite browser mode, `pgliteBrowserMetadata` names the matching `kind`, `durable`,
  and `name` (`pglite-memory` is ephemeral and unnamed; `pglite-idb` is durable and named).
- **L4:** For every preset kind/name and page kind/name, `checkDatabaseBinding` reports a kind
  mismatch first, then a name mismatch, otherwise no error; the returned expected/received values are
  exact.

Each law has a calibration that a wrong implementation must fail. The identifiers, storage reads,
adapter, page client, PGlite layer bootstrap, and Reset failure paths stay unit and Chrome limits.
The existing eviction oracle is unchanged. The plan gap check reports 38 mutants, 38 killed, 0 gaps;
the separate eviction gap check reports 0 gaps with 64 unowned warnings on the broader policy. The
SQLite adapter's delegation to the existing probe/Reset functions is covered by the unit test in
`tests/storage/eviction-adapter.test.ts`.

## Acceptance criteria

1. `createBrowserApp` accepts `BrowserMiraDatabase`; `src/browser/app.ts`, `client.ts`, and `worker.ts`
   contain no `SqliteWasm` import.
2. `createBrowserClient` takes `BrowserDatabaseOptions`; `sqliteWorkerUrl` is gone from the browser
   entry, docs, and example.
3. `SqliteWasmDatabase` and `PgliteBrowserDatabase` each boot in Chrome, run migrations, auth,
   create/update/delete, list/cursor, bulk, boolean, reload persistence, and shared telemetry. The
   delete-result row is a package-level dialect test; the browser HTTP delete route returns 204.
4. The #92 eviction oracle, unit tests, and Chrome eviction smoke pass unchanged; an in-process
   preset performs zero marker/probe/reset work.
5. The page bundle imports no preset; the SQLite request-worker entry imports no PGlite; the PGlite
   request-worker entry imports no SQLite WASM. The PGlite driver is a separate chunk, and any
   Node-only Emscripten branch is behind `ENVIRONMENT_IS_NODE`.
6. The new oracle passes, `pnpm lint:oracles` passes, and the gap check reports 0 gaps for the owned
   sources.
7. Docs, support matrix, example README, and changelog record both presets, the packaging, and the
   accepted limits. The support matrix gains a per-runtime Browser column and a browser source file;
   the gate no longer forces SQLite WASM to "Not supported". `databaseFeatures` gains SQLite WASM and
   PGlite (browser) columns.
8. `pnpm -r typecheck`, `pnpm build`, `pnpm lint`, package tests, oracles, and the browser smokes
   pass.
9. Node and Bun are explicitly not supported for either browser preset; they use the existing
   `SqliteDatabase`, `PgliteDatabase`, and other server presets. The docs state this, and the
   support-matrix `node`/`bun` cells stay "Not supported" for SQLite WASM and "Supported" for the
   existing PGlite server row.
10. `verify:presets` includes the kind-mismatch regression: a SQLite page descriptor paired with the
    PGlite worker fails before the eviction probe and preserves `files/<appId>/`.

## Risks and follow-ups

S6 (`.egm/browser-39-agnostic-2026-12-05/spikes/S6-pglite-idb.md`) found that PGlite
`idb://<name>` creates IndexedDB `/pglite/<name>` with a `FILE_DATA` store, reports
`server_version` 18.7, and that IndexedDB and OPFS are independently evictable. Two unlocked tabs
both opened and wrote the same store, and two SQLite OPFS databases with different names and locks
coexisted. The remaining work is tracked, not accepted forever:

- [#108](https://github.com/GetterSethya/mira/issues/108) PGlite eviction and version marker: probe
  `/pglite/<name>`/`FILE_DATA`, bind `server_version`, warn, and extend Reset. Implemented by
  `docs/designs/browser-pglite-eviction.md`.
- [#109](https://github.com/GetterSethya/mira/issues/109) PGlite cross-tab guard and split-store
  recovery: enforce the Web Lock, warn when rows and files disagree, map quota errors, and test
  distinct concurrent writes.
- [#110](https://github.com/GetterSethya/mira/issues/110) PGlite asset delivery and first-boot
  budget: compression/cache recipe and measured cold/warm boot.
- [#111](https://github.com/GetterSethya/mira/issues/111) multiple apps or databases per origin:
  per-app marker/lock defaults and a two-`appId` test.
- [#112](https://github.com/GetterSethya/mira/issues/112) in-tab threat model and storage
  isolation: the same-origin boundary is fundamental; document it and evaluate Storage Buckets or a
  separate origin.

The v1 limits:

- **Payload and cache (#110).** PGlite is ~17 MB raw / ~5.9 MB gzip for the driver assets, plus the
  app graph. Subpath isolation is mandatory, and a real host must compress and cache the assets with
  versioned URLs. `pglite.data` is fetched on each cold load, not only the first boot; a stale cached
  bundle after an engine bump throws PGlite's FS bundle size error.
- **Bundler setup.** PGlite needs `node:module` external and its three assets served next to the
  chunk. Its Emscripten bundle contains Node-only `require("node:fs")` branches behind
  `ENVIRONMENT_IS_NODE`; the browser never executes them. This is a documented host requirement, not
  a hidden Mira feature.
- **PGlite eviction and version marker (#108).** IndexedDB can be evicted; the PGlite adapter in
  `docs/designs/browser-pglite-eviction.md` detects it, binds `server_version`, and extends Reset.
  PGlite rows live in IndexedDB while `Field.file()` bytes live in OPFS, so the two stores can be
  evicted independently.
- **PGlite quota mapping (#109).** A quota failure surfaces as a PGlite error rather than a Mira typed
  error. The Node preset's marker and lock do not apply.
- **Persistence is requested, not granted.** `navigator.storage.persist()` is called, but a denial
  only makes eviction more likely and is not surfaced as a warning in v1.
- **One database per origin (#111).** The Web Lock is still `mira-browser-db`; two apps or two
  databases on one origin remain unsupported by default. Switching a durable app to a different
  database name fails the marker check or the name handshake rather than silently opening a different
  store.
- **PGlite cross-tab guard (#109).** The browser preset is single-tab by Web Lock, not by a
  filesystem lock; v1 relies on the page descriptor. A second tab is rejected when the lock is used.
- **PGlite OPFS is out of scope.** `idb://` is the proven persistent mode. OPFS needs its own spike.
- **No security boundary (#112).** The page, workers, database, and signing secret share one origin.
  The marker/kind/name checks are heuristics and guards, not a boundary.
- **The gate stays in `createBrowserClient`.** A caller that builds the request worker directly
  bypasses the lock and eviction checks, exactly as in #92. The kind/name handshake catches a
  mismatch only when the page sends its descriptor.

## Council rubric

| Dimension | Points | What earns the points |
|---|---|---|
| Seam clarity | 20 | `BrowserMiraDatabase`, the descriptor, and the adapter are unambiguous; a reader can add a preset without reading SQLite code. |
| Technical feasibility | 25 | PGlite and SQLite WASM claims match the spikes, the shipped code, and the browser facts. |
| Risk and blocker coverage | 20 | Every driver has a blocker, every unknown has a spike, and packaging/limits are explicit. |
| Decision completeness | 20 | No hidden "or" lists; memory vs idb, worker vs in-process, eviction vs no eviction are decided. |
| Acceptance and testability | 15 | Oracle laws, Chrome acceptance, bundle checks, and docs gates are observable. |

Mean score >= 90, zero blocker findings. A blocker finding fails the round regardless of the mean.
