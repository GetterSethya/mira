# Changelog

All notable changes to Mira are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Every package in the workspace is versioned in lockstep: `@gettersethya/mira-collection`,
`@gettersethya/mira-client`, `@gettersethya/mira`, `@gettersethya/mira-tanstack-adapter`
and `@gettersethya/mira-dashboard` always share one version.

Pre-releases are published under the `alpha` npm dist-tag; while the project is pre-1.0
the `latest` tag also tracks the newest alpha. Stable releases publish under `latest`.
Entries before `0.1.0-alpha.33` are not recorded here - that release is the first one
published by CI.

## [Unreleased]

### Added

### Changed

### Fixed

## [0.1.0-alpha.41] - 2026-12-22

### Fixed

- **Dashboard package resolves `@/` path aliases in published dist.** The
  `@gettersethya/mira-dashboard` build now cleans `dist`, rewrites TypeScript
  path aliases with `tsc-alias`, and fails if emitted JavaScript or
  declarations still contain `@/` imports. The packed-tarball smoke test now
  installs the dashboard tarball and boots a Mira app with `MiraDashboard` on
  Node and Bun, verifying anonymous `_superadmin` create returns `403`.

## [0.1.0-alpha.40] - 2026-12-22

### Changed

- **Admin collection startup warnings.** Mira core now logs one startup warning
  per effective auth-kind plugin-declared admin collection whose create rule is
  structurally `{ op: "public" }`. The warning names the collection, generic
  create and bulk create routes, the account-creation and admin-bypass risk,
  plugin-author remediation (remove the public create rule, for example
  `create: R.public()`, and create through a plugin route that calls
  `CollectionService` with an admin context), and operator remediation (shadow
  the collection through app config collections with a safe definition or
  disable the plugin). Non-auth entries in `adminCollections`
  are ignored. Public create on auth admin collections remains allowed for
  compatibility.

### Fixed

- **Dashboard superadmin generic create and registration token hardening.**
  `SuperAdminRules` no longer grants a public `create` rule, so anonymous and
  non-admin `POST /api/collections/_superadmin` and bulk create return `403`
  before and after bootstrap while `/_dashboard/api/register`,
  `auth-with-password`, and authenticated dashboard add-superadmin routes keep
  working. The registration token keeps its string API with `""` as the unarmed
  state and now rejects an empty stored token, an empty supplied token, or a
  mismatch with `403 invalid_token` before checking bootstrap state; a missing
  or non-string token field remains `400 bad_request`, and a bootstrap lookup
  failure propagates without creating a record. `serve()` arms the token
  through `onBootstrap`; embedders using `buildWebHandler()` must arm it with
  the exported helpers. The token stays stored after success so retries return
  `already_bootstrapped` while rows exist, and raw boot logs containing the
  token must be treated as sensitive. Upgrade note: audit existing `_superadmin`
  rows and remove any unrecognized accounts (removing a row invalidates its
  sessions); rolling back to a pre-fix dashboard build restores the vulnerable
  rule. Public update/delete/read/manage rules, per-app token isolation,
  automatic cleanup, and atomic concurrent or cross-process registration remain
  out of scope and are documented limits.

## [0.1.0-alpha.39] - 2026-12-21

### Added

- **PGlite asset delivery and first-boot budget (#110).** The browser database
  plan now carries preset timeouts: PGlite gets 60 000 ms ready and 15 000 ms
  dispose, every other kind keeps 20 000 / 5 000, and an explicit
  `readyTimeoutMs` / `disposeTimeoutMs` still wins. `BrowserClient.timeouts`
  reports the effective pair; `browserBootBudget`, `resolveBrowserBudget`, and
  `DEFAULT_BROWSER_TIMEOUTS` are exported from the browser entries. The browser
  end-to-end fixture build precompresses compressible files over 1 KiB with
  brotli and gzip, moves every subresource into a content-addressed
  `dist/v/<buildId>/`, keeps the entry document at `/` on `no-cache` with an
  ETag, and gains `postbuild`, `verify-host`, and `measure-host` steps
  (`test:browser:host` and `test:browser:measure`). The browser hosting docs
  record the build-output contract, raw, gzip, and brotli cost, and the measured
  cold and warm boot.
- **In-tab browser backend (#32).** `@gettersethya/mira/browser` runs a Mira
  app in a dedicated request worker with WASM SQLite in memory or OPFS, no
  network listener, and a `Fetch` handler built by the new
  `MiraApp.buildWebHandler()`. The slice includes `BrowserPlatform`,
  `BrowserStorage`, `SqliteWasmDatabase`, PBKDF2 bearer auth, a
  `MessageChannel` bridge with cancellation and disposal, and router feature
  flags that omit email auth, admin routes, and telemetry routes. File fields and
  the OPFS-backed file routes ship in #90 below. The page uses the
  `@gettersethya/mira/browser/client` entry so its bundle does not pull the
  service graph or the SQLite driver. The browser database is origin-local and
  browser-only, and there is no security boundary against same-origin code or the
  device user.
- **Database-agnostic browser runtime and PGlite preset (#39).** The in-tab
  runtime now accepts any `BrowserMiraDatabase`, and the request worker composes
  the app with `Mira.builder()` and `BrowserPlatform`. The page passes a
  `BrowserDatabaseOptions` descriptor from `browserSqliteWasm()` or
  `browserPglite()` with the database worker, Web Lock, kind, and eviction
  adapter. `SqliteWasmDatabase` is public on
  `@gettersethya/mira/browser/sqlite-wasm`, and `PgliteBrowserDatabase` is new
  on `@gettersethya/mira/browser/pglite` (memory or IndexedDB), each with a
  `fromWorker(init)` constructor that validates the page handshake. The two
  subpaths keep the drivers out of each other's bundles. A kind/name handshake,
  a two-phase worker-kind ack, and a durable-preset lock guard fail boot before
  an eviction marker can describe the wrong store. `verify:presets` runs SQLite
  WASM and PGlite in Chrome, and the support matrix gains a Browser column.
  PGlite needs `pglite.wasm`, `pglite.data`, and `initdb.wasm` served next to
  its chunk and `node:module` external; the ~17 MB raw / 5.9 MB gzip payload
  must be compressed and cached in production. The PGlite browser preset uses
  `PgliteClient.layer`; `@effect/sql-pglite` and `@electric-sql/pglite` are
  bundled dependencies of `@gettersethya/mira`, so no separate install is
  needed. PGlite eviction, version, quota, multi-app, and security follow-ups
  ship in #108-#112 in this release.
- **Browser OPFS file storage (#90).** A browser app with a `Field.file()`
  collection field now stores bytes in the Origin Private File System under
  `files/<appId>/` and serves them through the record-addressed
  `GET /api/files/:collection/:id/:filename` route and `POST /api/files/token`.
  `browserStorage` and `BrowserStorage` build a `MiraStorage` from an OPFS tree
  in OPFS mode or an in-memory tree in memory mode; `browserStorage.fromWorker`
  derives `appId`, durability, and `maxStoreBytes` from the page handshake. A
  record stores a bare generated key whose extension comes from the validated
  upload MIME. Protected fields keep the five-minute token plus the view rule,
  and the browser route serves active types as `application/octet-stream`. A
  per-app 32 MiB `maxStoreBytes` budget is measured by walking the app tree and
  capped at one quarter of the reported origin quota; `BrowserApp.clearFiles()`
  and the example's clear action reclaim it. A browser file field requires a
  non-empty `mimeTypes` allowlist, active types are rejected, and a JSON or
  multipart text file-field value returns `422`. The browser end-to-end fixture
  adds a protected `posts.attachment` with upload, read, delete, clear files, and
  quota journeys plus safe rendering branches; the Vite example keeps upload and
  protected read controls.
- **OPFS table rebuild verification (#89).** The browser end-to-end fixture now
  boots OPFS databases with three collection versions: a base shape, a shape
  whose column type change forces the SQLite scratch-table rebuild, and a shape
  whose unique index fails inside that rebuild. A Playwright script asserts that
  rows, indexes, views, the autoincrement high-water mark, and the stored schema
  survive the rebuild, that the connection still reports
  `PRAGMA journal_mode = delete`, and that a failed rebuild rolls back to the
  previous table. The check runs in the `Browser smoke` workflow as part of
  `pnpm --filter @gettersethya/mira test:browser`, or alone with
  `test:browser:rebuild`.
- **Browser persisted telemetry (#88).** `.telemetry(browserSharedTelemetry())`
  stores logs and spans in the app's database (OPFS for SQLite WASM, IndexedDB
  for PGlite), caps them at 10,000 and 5,000 rows at write time, and exposes
  reads and manual retention through `BrowserClient.telemetry`. Reads reuse the
  existing telemetry routes through an internal router mode and the existing
  Fetch bridge, and flush the telemetry queue first. Quota-shaped SQLite
  failures map to `TelemetryQuotaExceededError`, drop the batch, and leave the
  worker serving; a failed shared-store boot degrades to console telemetry
  instead of failing the app. The browser end-to-end fixture adds Read telemetry
  and Run retention controls, and the Chrome smoke covers telemetry persistence
  across reload. The OPFS eviction marker, warning, Reset, and telemetry gate
  ship in #92 below.
- **Browser OPFS eviction detection and Reset (#92).** The page client writes
  `mira:opfs-initialized:<appId>` to `localStorage` and `sessionStorage` after
  the first successful OPFS boot, with a versioned JSON marker recording the
  configured `databaseName` and kind. `databaseName` defaults to `appId` and a
  mismatch fails closed, so one logical database per app is enforced. Boot
  combines the marker with a presence probe of `opfs/` and `files/<appId>/`
  into a decision: existing, evicted, adopt, evicted from surviving files, or
  first boot. An evicted origin creates no database client: the request worker
  reports only the preset kind and is terminated, the SQLite worker receives no
  port, and `createBrowserClient` fails with a typed
  `BrowserEvictionDetectedError` that carries `reset()`;
  `BrowserEvictionCheckError` covers an unreadable marker with no database, a
  marker that names a different database, and a failed probe. The example page
  shows the warning, disables every data control and telemetry action, and offers
  Reset, which reacquires the Web Lock, re-probes, and deletes `opfs/`,
  `files/<appId>/`, and the marker in that order before reloading. File namespaces
  for other apps survive. A `BrowserStorageResetError` reports the failing Reset
  step. A marker write failure, or a marker read failure with a present
  database, serves with a visible `storageWarning`; an unreadable marker with no
  database and a failed probe offer Reload instead of Reset. The browser
  end-to-end suite adds a dedicated Chrome eviction smoke,
  `pnpm --filter @gettersethya/mira test:browser:eviction`.
- **PGlite eviction and version marker (#108).** `browserPglite({ mode: "idb" })`
  now installs a PGlite eviction adapter that probes
  `indexedDB.databases()`/`FILE_DATA` without opening PGlite, writes the store
  kind, `server_version`, and a boot `instanceId` into the versioned marker,
  fails boot with `BrowserDatabaseVersionMismatchError` on an engine change, and
  extends Reset to delete the IndexedDB database, the app files, and the marker.
  A legacy plain marker is adopted. The request worker starts the app only after
  the eviction probe accepts the store, so an evicted boot creates no PGlite
  client. The Chrome eviction smoke now covers SQLite and PGlite.
- **Browser PGlite split-store warning and quota handling (#109).** The eviction
  marker records `filesWritten` and `filesChangedAt`; when rows are present, the
  app declares file fields, and `files/<appId>/` is empty, boot serves with a
  split `storageWarning`, and Clear files is the non-destructive acknowledgement
  that keeps the rows. Marker reads merge a `filesWritten` disagreement by the
  latest `filesChangedAt` and still fail closed on other disagreements. A
  quota-shaped SQL failure now maps to `507 insufficient_storage` and reaches
  the page as `BrowserStorageQuotaError` (telemetry keeps
  `BrowserTelemetryQuotaError`), and the Chrome journeys cover split, delete,
  Clear files, adoption, JSON PATCH, live split, and quota.
- **Browser multiple PGlite databases per origin (#111).** PGlite IndexedDB
  derives a per-database Web Lock (`mira-browser-db-<databaseName>`), so
  distinct PGlite databases on one origin boot side by side, while SQLite OPFS
  keeps the origin-wide lock and refuses a second tab with
  `BrowserLockUnavailableError`. Every client also holds the app lock
  `mira-browser-app-<appId>` for its lifetime, refusing a second tab of the same
  app even under another database name. Boot refuses another app's marker that
  names the same database while a store is present, and Reset refuses while
  another app's marker blocks the shared store (`BrowserStorageResetError` step
  `state`) instead of deleting shared data; with no store present Reset
  proceeds. The Chrome multi-app check covers two PGlite apps side by side,
  marker ownership, app locks, and Reset refusal.
- **PGlite in-process PostgreSQL preset (#82, #83, #85).** `PgliteDatabase`
  runs PostgreSQL 18.7 inside Node or Bun through `@effect/sql-pglite` and
  `@electric-sql/pglite` (bundled dependencies, no server URL). It accepts
  `dataDir`, `username`, `database`, `relaxedDurability`, `statementTimeoutMs`,
  `closeTimeoutMs`, `lockTimeoutMs`, `pendingGraceMs`, `instanceId`,
  `recoverStaleLock`, `allowVersionMismatch`, `allowUnmarkedAdopt`,
  `allowUnsafeFilesystem`, `migrateAtStartup`, and the PostgreSQL dialect's
  migration and cursor behavior (a `BIGINT` `seqId` comes back as a decimal
  string). File-backed directories are local-only and take a sibling
  `<dataDir>.lock`; a second process or layer fails with
  `PgliteDataDirLockedError`, while an omitted `dataDir` or `memory://` is
  ephemeral. The `.mira-pglite-version` marker records engine, PostgreSQL,
  `PG_VERSION`, and Mira versions and fails closed on a mismatch or a pending
  marker. `mira-pglite-unlock <dataDir> [--force]` moves a stuck lock aside, and
  `mira-pglite-backup` provides offline `backup`, `verify`, `restore` (with
  `--resume` and `--cleanup-previous`), and `version` commands with a
  checksummed sidecar and staged journaled swap; both CLIs are published bins
  of `@gettersethya/mira`. Dedicated telemetry is refused on a file-backed
  `dataDir` because PGlite is single-writer, and the PostgreSQL parity and Bun
  smoke suites cover the preset.
- **MySQL 8.4 and MariaDB 11.4 support (#30).** `mysqlDialect` composes the
  merged migration, text, and transaction capabilities with the remaining
  `DialectType` surface. `MysqlDatabase` backs the preset with
  `@effect/sql-mysql2`, exposes `maxConnections`, `connectionTTL`, `ssl`,
  `connectTimeout`, `disablePreparedStatements`, and `migrateAtStartup`, and is
  exported from the main, Bun, and new `@gettersethya/mira/mysql` entries. The
  `@gettersethya/mira/mysql` subpath is driver-isolated so a MySQL-only app
  never loads the SQLite or libSQL presets.
  MySQL 8.4 is validated at 8.4.13; MariaDB 11.4 requires 11.4.6 or newer
  because earlier patches lack the `utf8mb4_0900_*` collations, and is validated
  at 11.4.13.
- **MySQL/MariaDB internal stores.** Config, cron, token, rate-limit, and auth
  challenge stores use the extended `StoreSqlCapabilities` seam. MySQL gets
  quoted reserved identifiers, `ON DUPLICATE KEY UPDATE` clauses, `LONGTEXT`
  values, a generated `live_key` column for the challenge live-row invariant, a
  locked `FOR UPDATE` rate-limit path with all-or-nothing rollback, and
  `SQL_CALC`-free batch retention. SQLite and PostgreSQL keep their existing
  schema and behavior.
- **MySQL/MariaDB telemetry.** The dialect hooks have no setup or cleanup
  statements, retry `1205`/`1213` on setup/migration, retry `1205` on appends
  and retention, and ignore duplicate telemetry ids with
  `ON DUPLICATE KEY UPDATE id = id`. Shared and dedicated modes are covered on
  both engines.
- **MySQL/MariaDB real-engine coverage.** Docker-backed suites cover HTTP CRUD,
  list/filter/sort/cursor, rules, auth, bulk endpoints, views, migrations,
  internal stores, concurrency, telemetry, retention, and batching on MySQL 8.4
  and MariaDB 11.4, plus a Bun smoke for both engines. CI pins `mysql:8.4.13`
  and `mariadb:11.4.13`.
- **MySQL/MariaDB transaction probe.** `TransactionProbeStrategy` gains an
  `error-classified` object form that carries a dialect-supplied
  `isTransactionFatal` predicate. The batcher runs the classifier on the failed
  entry's own error before the savepoint guard and before any probe SQL, so a
  real InnoDB deadlock (`1213` / `DeadlockError`) aborts the batch without
  issuing a statement. A duplicate key and a default `1205` lock wait timeout
  stay statement-level. `mysqlTransactionProbe` in
  `dialect-mysql-transactions.ts` is the ready-made strategy for #30.
  `batch.probeVerdict` records `alive`, `probe-failed`,
  `nested-begin-committed`, `classified-fatal`, or `classifier-failed`, while
  `batch.probeStrategy` stays a string. Classified fatal aborts are engine
  conflicts, not batcher defects, so three consecutive deadlocks no longer
  close the batcher; a throwing predicate still counts toward the three-strike
  close. A consumer that exhaustively switches on `TransactionProbeStrategy`
  must add the `error-classified` arm; a dialect that assigns a string is
  unaffected.
- **MySQL/MariaDB text length and collation strategy.** Indexed, unique, and
  primary-key text now carries `Field.text({ maxLength })` into the physical
  column as `VARCHAR(n)` (`1 <= n <= 768`); unindexed text stays `LONGTEXT`.
  Ordinary text uses the NO PAD `utf8mb4_0900_bin` collation, while the auth
  email identity keeps case-insensitive matching with
  `utf8mb4_0900_as_ci`. Composite indexes are checked against the 3072-byte
  key limit, and narrowing or adding a unique index runs a data preflight
  before any target-table DDL. A touched table's legacy text columns are
  reconciled with a batched `ALTER TABLE ... ALGORITHM=COPY, LOCK=SHARED`,
  and `status`/`plan` can run a read-only `auditTextShape` scan. Case-insensitive
  rule and filter `LIKE` renders with `LOWER`/`CONCAT`. This is a validation
  change on every dialect: email/date/relation/file values are now bounded by
  `maxLength` (320/64/320/255 by default, overridable), matching the physical
  MySQL/MariaDB column.
- **MySQL/MariaDB migration lock.** Statement-mode dialects can now declare a
  session-scoped `MigrationLock`. `migrate` serializes on a database-scoped,
  always-hashed ASCII name (`mira.migrations:<16 hex>` from stable FNV-1a), waits
  up to `MigrateOptions.migrationLockTimeoutSeconds` (default 60), and names the
  lock, timeout, and holder when the wait fails. `plan` and `status` take the same
  lock with timeout 0 and fail `MigrationBusyError`. A dedicated lock connection
  supplied by the database preset is held for the migration and destroyed on
  scope exit; the reserved-connection fallback verifies release with
  `IS_USED_LOCK(name) = CONNECTION_ID()` and kills the holder when needed. The
  migration session sets `wait_timeout = 600` so an idle half-open holder is
  reclaimed in about ten minutes. New public exports: `MigrationLock`,
  `LockExecutor`, `LockConnection`, `MigrationLockError`,
  `MigrationLockReleaseError`, and `MigrationError`.
- **PostgreSQL database support.** `PostgresDatabase({ url, maxConnections?,
idleTimeout?, prepare?, ssl?, migrateAtStartup? })` runs PostgreSQL 15+ on
  Node and Bun through `@effect/sql-pg`. The preset validates `maxConnections`,
  exposes pool and TLS options, defaults `prepare` to true with `prepare: false`
  for statement-mode poolers such as PgBouncer, and runs a `SELECT 1` readiness
  probe so an unreachable server, bad password, or refused TLS handshake fails
  before the app serves. The composed `postgresDialect` supplies `$n` placeholders,
  `ON CONFLICT` upserts, `DELETE ... RETURNING`, a `select-only` transaction probe,
  the PostgreSQL store and telemetry capabilities, and `BIGINT` `seqId`
  normalization. A driver-isolated `@gettersethya/mira/postgres` subpath exports
  the app builder, Node platform, local storage, preset, and `Migrator` without
  the SQLite/libSQL barrel; the main and Bun entries keep all three presets.
- **PostgreSQL CI and Bun smoke.** A `postgres-e2e` CI job runs a
  `postgres:17.12-alpine` service with `MIRA_TEST_POSTGRES_URL`, then runs the
  gated behavior, migration, cursor, batch, and shared-telemetry suites
  sequentially. `packages/mira/tests/databases/postgres-bun.e2e.ts`
  (`bun run packages/mira/tests/databases/postgres-bun.e2e.ts`) runs the Bun
  preset, migrates a collection, inserts, and asserts a native boolean and a
  restarted `BIGINT` sequence.
- **Final collection set on `MiraApp`.** `app.collections` exposes the final
  served collection set (app, plugin, and admin collections with rules applied),
  so a `migrateAtStartup: false` migration job can migrate exactly what the app
  serves without reaching into private config.
- **libSQL database support.** `LibsqlDatabase({ url, authToken?, syncUrl?, syncInterval?, synchronous? })` and the `TursoDatabase` alias run on Node and Bun through `@effect/sql-libsql`. Local `file:` and `:memory:` URLs use WAL, an optional synchronous mode, `busy_timeout=5000`, and `foreign_keys=OFF`. Remote `libsql:`, `http(s):`, and `ws(s):` URLs skip writable pragmas. A `syncUrl` embedded replica disables auto-migration so DDL is not sent through the replica. Telemetry works on local and remote databases; remote usage should set `flushBatchSize` and `flushInterval`.
- **libSQL e2e and packaging coverage.** A Docker-backed sqld test covers migrations, CRUD, list/filter/sort/cursor, rules, auth, bulk, table rebuilds with views, telemetry, and retention. The Node and Bun pack smokes prove the root entry does not eagerly load the native libSQL addon, and a Bun libSQL file/remote smoke runs in CI.
- **Opt-in Effect schema compiler.** `Mira.builder().schemaCompiler({ mode:
  "jit" })` registers collection create/update input schemas, request-body and
  filter schemas, and span attributes with Effect's JIT compiler before the
  first parser is created. Supported nodes use generated JavaScript; unsupported
  nodes and runtimes that block `new Function` stay interpreted. Decoded values
  and validation issues are unchanged. Off by default, process-wide once
  enabled. `BENCH_SCHEMA_JIT=on` exposes the switch in the benchmark harness.
  (#79)
- **Collection-aware auth email templates.** `.emailTemplates({ defaults, collections })`
  lets an app override any of the six built-in auth emails (verification, login
  OTP, passwordless OTP, password reset, email change, login alert) per collection
  or app-wide. Overrides are typed render functions, not string templates;
  resolution is collection -> global -> built-in. Subjects are CRLF-sanitised and
  `escapeHtml` is exported for custom bodies. The dashboard shows each auth
  collection's effective templates read-only at **Schema -> Email**, with source
  labels and sentinel preview data; the preview route is auth-wrapped and never
  returns recipients, live links or SMTP credentials.
- **Dashboard schema inspector for rules and indexes.** The collection schema
  dialog now has Fields / Indexes / Rules / Email / View query tabs. Rules show
  one row per action (including auth `manage`), a readable verdict, referenced
  fields, and collapsible raw JSON; missing rules are explicitly reported as
  deny-all. Indexes show single/composite coverage, unique/system flags, and
  decidable structural findings. `GET /api/_schema` now returns `rules`,
  server-computed `ruleSummary`, and normalized `indexes` including the injected
  auth email index's `system` marker.

### Changed

- **Stricter private return-type rule.** The `mira/no-unnecessary-return-type`
  rule now rejects explicit return annotations on every private function,
  including arrow functions, nested functions, and non-exported object and class
  members, and on functions marked `@internal` (propagated to nested
  functions). It also rejects primitive and `Promise` annotations on exported
  functions whose body makes the type obvious; type predicates and public
  exported named annotations stay allowed. Necessary annotations carry
  `// @explicit-return -- <reason>`, including places where inference would
  widen a literal union, and the cleanup removed hundreds of redundant
  annotations across packages, tests, and the landing app.
- **Typed startup errors.** Builder and startup configuration validation now
  uses `Schema.TaggedError` classes instead of plain `Error`. `BuilderOrderError`
  and `IncompleteBuilderError` form `MiraBuilderError` (with
  `isMiraBuilderError`), while `MiraStartupError` covers
  `EmailTemplateCollectionError`, `DuplicateCronNameError`,
  `DuplicateRuleBindingError`, `UnknownRuleCollectionError`, `CorsConfigError`,
  `RateLimitPolicyConfigError`, `BatchMutationConfigError`,
  `SmtpTemplateConfigError`, `BunRuntimeConfigError`, `ViewCollectionConfigError`,
  `PostgresConfigError`, `MysqlConfigError`, `LibsqlConfigError`,
  `PgliteConfigError`, `PgliteDataDirLockedError`, `TelemetryConfigError`, and
  `TelemetryCapsError`. `@gettersethya/mira` exports
  `MiraStartupErrorSchema`, `isMiraStartupError`, `MiraBuilderError`,
  `isMiraBuilderError`, and the `MiraBootError` alias (`MiraStartupError |
  SqlError.SqlError | Schema.SchemaError`). The fluent builder stays synchronous and throws these
  errors at the call site, and `@gettersethya/mira-collection` exports the pure
  `StartupCheck`, `runStartupCheck`, and `failStartupCheck` helpers.
- **Plugin layer and cron typing.** `MiraPlugin` now separates its `RouteR`,
  `CronR`, and `LayerR` parameters, and `MiraPlugin.fromLayer` accepts any
  infallible `Layer<never, never, LayerR>` whose requirements are satisfied by
  the app's plugin-layer services, returning a plugin with that `LayerR`.
  Plugin cron definitions and hooks are typed through distinct cron and runtime
  service unions, and `MiraApp.extend` checks the plugin's route, cron, and
  layer requirements. Explicit single-parameter `MiraPlugin<R>` annotations now
  apply `R` to routes only; the cron and layer parameters default to `never`.
- **Effect-first package surfaces and strict lint gates.** Package `src` and
  tests, root `scripts/**/*.ts`, and benchmark sources reject async functions,
  top-level await, Promise chaining, dynamic imports, sync/fork runtime bridges,
  global timers, deep nested ifs, manual tag literals, direct `Effect.runPromise`
  outside approved boundaries, `Effect.runPromise(effect.pipe(...))` wrappers,
  and empty `try`/`catch`/`finally` blocks through the strict oxlint rules,
  alongside the `@effect/tsgo` recommended preset in type-aware mode. Browser
  client, app, storage, bridge, and PGlite backup APIs return Effects instead of
  Promises; the PGlite backup CLI uses Effect `FileSystem`, `Path`, `Terminal`,
  and `Match` services, and only the client SDK's `.raw()` and browser auth
  Promise methods cross the boundary directly with `Effect.runPromise`.
  `@effect/sql-pglite` and `@electric-sql/pglite` are regular dependencies
  instead of optional peers, so PGlite, Photon, and libSQL load through static
  imports at module load. The obsolete missing-peer PGlite test is removed, the
  private `packages/bun-e2e` package is dissolved into
  `packages/mira/tests/bun`, and the browser API change requires Effect
  boundaries in callers. `pnpm lint` also runs a Svelte AST lint
  (`no-async-effect`, `no-manual-async-state`, and `no-empty-try-catch`) and the
  rule self-tests; the gate is clean with zero errors and zero warnings. Source
  findings were fixed rather than suppressed (Effect Schema for JSON, typed
  errors, `Effect.ignore`, `Effect.tapError`, `Schema.Finite`, and Effect v4
  scheduler and logging APIs). `effecttsgo/unstable-api-usage` is off because
  Mira intentionally builds on Effect's unstable SQL APIs,
  `effecttsgo/lazy-effect` is off because converting the exported zero-argument
  helpers and service members would break their public call shape, test HTTP
  helpers decode bodies with `HttpIncomingMessage.schemaBodyJson`, retry and cron
  helpers preserve concrete error channels, and `tsconfig` path mappings no
  longer use `baseUrl`.
- **Per-page support ledger.** The standalone Reference / Support matrix page
  is gone. Each runtime and database preset page now carries its own `## Support`
  block rendered from one source list as a status ledger: a verdict strip,
  computed common and exception groups, and a behavior section for databases.
  The generated tables and byte-parity check are replaced by a directive check
  and a renderer fixture. The database index links SQLite WASM to a
  browser-only page, and the old `/docs/reference/support-matrix/` URL is
  removed without a redirect.
- **Task-first docs tree.** The landing docs move from 16 flat pages to 51
  nested pages in 12 sections: Getting started, Core concepts, Runtime,
  Database, Storage, Client SDK, Plugins, Email, Hooks, Cron, Operations, and
  Reference. Each section has an overview, URLs mirror the tree, and the sidebar
  is a disclosure tree with brand marks and section icons. Long pages split by
  task, exhaustive detail moves to a reference page or a collapsed block, and
  every page is checked for its template, links, anchors, and disqualifier. The
  old flat `/docs/<slug>/` URLs are removed without redirects.
- **Landing docs and benchmark polish.** The Field reference is a card-grid
  entry index with builder signatures, stored values, options, and examples
  checked against collection source; Email is a top-level section; Storage and
  Node runtime pages are added; SQLite and libSQL/Turso and Collections and
  Fields are split into separate pages. Every At a glance block is rewritten to
  one to three single-sentence bullets, the 11 densest guides fall from 10,771
  to 5,541 prose words with eight new reference pages, install and run commands
  render for pnpm, npm, yarn, and Bun, and docs pages show the pre-alpha notice.
  A reconciliation pass aligns the guides with the current client SDK, HTTP API,
  core, storage, browser runtime, hooks, operations, and plugin APIs. Browser
  security and hosting docs record the local-first threat model, CSP,
  asset-delivery contract, and storage isolation options (Storage Buckets and
  partitioned origins are not security boundaries; a separate origin is the
  follow-up). The benchmark page and shared header are rebuilt with four primary
  links plus Quickstart, a filterable scoreboard, precise delta wording, and a
  light/dark method panel, and Tailwind v4 is wired into the landing app over
  the existing mono/paper tokens.
- **Browser example uses Vite React.** `apps/example-browser` now follows the
  `npm create vite@latest` React layout (`index.html`, `src/main.tsx`,
  `src/App.tsx`, `vite.config.ts`, `?worker&url`) and keeps only the demo
  scripts (`dev`, `build`, `preview`, plus `typecheck`). Its data layer is the
  typed Mira client with the TanStack adapter and `useQuery` / `useMutation`.
  The browser Playwright suite moved to a private fixture under
  `packages/mira/tests/browser/e2e`, which applies the #110 versioned host,
  compression, and guards; `scripts/build.ts`, the example harness, and the
  direct esbuild dependency are removed.
- **PGlite no longer needs a hand-passed timeout (#110).** `createBrowserClient`
  resolves the boot budget as the caller's override, then the preset plan, then
  20 000 / 5 000. The example page drops its PGlite-only
  `readyTimeoutMs: 60_000` / `disposeTimeoutMs: 15_000`. `BrowserDatabasePlan`
  now requires `readyTimeoutMs` and `disposeTimeoutMs`; use
  `planBrowserDatabase` or add both fields to a hand-built plan.
- **Breaking: browser composition is builder-first (#39).** The browser app is now a real
  `Mira.builder().platform(BrowserPlatform).database(...).storage(browserStorage(...)).build()`;
  `createBrowserApp` and `CreateBrowserAppConfig` are removed from the public
  browser entry. `startRequestWorker` takes a `{ build }` callback and
  `makeBrowserApp` adapts the built app. `BrowserPlatform` uses
  `@effect/platform-browser` for `CryptoService` and `runMain`, and no longer supplies a no-op
  `FileSystem`/`Path`: `MiraPlatform<S>` and `MiraStorage<R>` are generic, and `.platform()` must
  precede `.storage()`. `createMiraClient` gains a `transport` option and `BrowserClient` exposes
  `httpClient`, so the page uses the typed collection client instead of raw `fetch(Request)`.
  `SqliteWasmDatabase.fromWorker` and `PgliteBrowserDatabase.fromWorker` validate the page
  handshake; PGlite mode comes from `databaseKind`, never `locked`.
- **Breaking: browser client configuration (#39).** `createBrowserClient` no
  longer takes `sqliteWorkerUrl` or `lockName`; pass
  `database: browserSqliteWasm({ workerUrl })` or `database: browserPglite()`.
  The SQLite preset and worker helper moved from
  `@gettersethya/mira/browser` to `@gettersethya/mira/browser/sqlite-wasm`. The
  browser app now takes a `BrowserMiraDatabase`, not a
  `SqliteWasmDatabaseConfig`.
- **The thumbnail default changes from Photon to no-op.** The main builder
  imports only `ThumbnailServiceNoopLive` and uses
  `platform.thumbnailLayer ?? ThumbnailServiceNoopLive` when a collection has a
  file field. `NodePlatform` supplies the lazy Photon layer explicitly,
  `BunPlatform` keeps its native layer, and `BrowserPlatform` supplies the
  no-op. The browser source graph no longer reaches `@cf-wasm/photon`. A custom
  platform that omitted `thumbnailLayer` now gets the no-op; set it explicitly
  to restore Photon.
- **The browser file key extension comes from the validated MIME type.**
  `makeFileKey` gains an optional MIME argument and options object; the
  `safeExtension` path maps `image/png` to `.png`, `text/plain` to `.txt`,
  unknown types to `.bin`, and never uses the client filename. The server path
  sanitizes the original extension to one alphanumeric segment and keeps a
  media type such as `mp4` or `js`. An `image/png` upload named `x.html` now
  serves as `image/png` in the browser.
- **`BrowserStorage` changes from a constant to a factory.** `BrowserStorage`,
  `browserStorage`, and `makeBrowserStorage` are exported from
  `@gettersethya/mira/browser`; `BrowserStorage` takes
  `{ appId, tree, durable, maxStoreBytes? }`, and `browserStorage` chooses the
  OPFS or memory tree from `durable` while `browserStorage.fromWorker(init)`
  derives `appId`, durability, and budget from the page handshake. The browser
  builder no longer rejects every file field: a collection with a file field
  mounts the file routes and must declare a `mimeTypes` allowlist without active
  types, and a protected field must have a bearer session and a view rule.
- **`StoreSqlCapabilities` gained required members.** Custom dialects must now
  supply `keyColumnType`, `textColumnType`, `bucketColumnType`,
  `bucketMaxLength`, `createIndexIfNotExists`, `isIgnorableBootstrapError`,
  `insertIgnoreClause`, `upsertClause`, `mutationResult`, and `challengeLive`.
  The built-in SQLite, libSQL, PostgreSQL, MySQL, and MariaDB dialects already
  do. Internal store DDL identifiers are now quoted on every engine, and the
  rate-limit retention delete uses one derived-table shape on every engine;
  schema and semantics are unchanged.
- **The migrator has a catalog-guarded statement mode for engines where DDL
  commits implicitly.** `DialectType.migrationModel` selects `transaction` or
  `statement`. Statement mode reserves one connection, applies DDL outside a
  transaction, checks `information_schema` before and after, retries transient
  conflicts, and writes `_migrations` and `_collections` last in one
  parameterized transaction. `plan` and `status` are read-only on those engines.
  The required `migrationModel` field is a source-breaking addition for external
  dialect implementations.
- **`TranslatePlanContext` gains the guarded `readonlyQuery` executor and
  `translatePlan`'s error channel includes `SqlError`.** The context type is not
  root-exported; the change is source-compatible through the exported
  `DialectType` signature; the supported package surface is unaffected, and any
  external code referencing the internal context type directly must supply the
  executor. Six silent successes become named refusals (untracked and tracked
  dependents of rebuilt or dropped objects, triggers on recreated views,
  explicit column lists, triggers on rebuilt tables, a `createView` over an
  existing untracked object), and a migration that would have succeeded while
  leaving a connected view broken now rolls back on its probe.
- **Breaking: user filter `like` requires a dialect pattern renderer.**
  `DialectType` gains a required `caseInsensitivePattern(left, right)` member, and
  `FilterCompileOptions` gains a required `caseInsensitivePattern` member of the
  same shape. Custom dialects and direct filter-compiler callers must supply it.
  `FilterCompileOptions` is now exported from `@gettersethya/mira-collection` so
  callers can name the changed option. The rule-side `caseInsensitiveLike`
  capability is unchanged and still limited to `prefix` and `contains`. libSQL
  inherits the SQLite `LIKE` behavior.
- **Custom dialects must implement `StoreSqlCapabilities.isDuplicateKey`.**
  This required classifier names how a dialect recognizes a primary-key or
  unique-key violation. SQLite-like dialects can spread `sqliteDialect.store`;
  new engines must supply a structured predicate. The PostgreSQL capability
  object now classifies SQLSTATE `23505` for the shipped dialect.
- **The collection cursor is now opaque `number | string`.** The shipped SQLite
  and libSQL presets keep returning numbers. PostgreSQL `BIGINT` cursors are
  canonical decimal strings, because a JSON number cannot represent every
  64-bit value exactly. `after` accepts either form and never rounds a large
  decimal string. A final page with exactly `perPage` rows now returns
  `nextCursor: null` instead of forcing one extra empty request. Descending
  `seqId` pagination now advances. A page with more rows and an unusable
  last-returned `seqId` logs and fails visibly instead of returning null. The
  client no longer retries HTTP 500 on any operation; 503 still retries.
  TanStack Query keys stringify a non-null cursor, so a numeric cursor and its
  decimal string share one cache entry.
- **Breaking: `DialectType` gains a required `transactionProbe` member.** It
  names the transaction liveness probe strategy (`nested-begin` or
  `select-only`); a custom dialect must choose a verified strategy because no
  default is safe on an unverified engine. The `TransactionProbeStrategy` type
  is re-exported from the package root alongside `DialectType`.
- **Breaking: `makeMutationBatcherLayer` now requires `Dialect`.** It reads the
  probe strategy from the active dialect at layer build. Direct builders of the
  layer must provide it; the public collection service layer signatures are
  unchanged because `CollectionServiceDeps` already includes `Dialect`.
- **PostgreSQL batches now follow the documented per-entry failure policy.**
  A statement-level failure isolates to its entry instead of being accidentally
  all-or-nothing, so entries that already succeeded still commit. The PostgreSQL
  preset ships in this change.
- **A failed savepoint release after a successful entry now aborts the batch.**
  The wrapper-failure guard compares the guarded exit's cause with the entry's
  own cause; when they differ the batch aborts without probing instead of
  settling only that entry as a failure while its row commits.
- **A fast-path failure after a successful write commits that row on PostgreSQL.**
  This hazard already exists on SQLite and was previously masked on PostgreSQL by
  the misfiring probe; the single-entry fast path has no savepoint.
- **libSQL inherits the SQLite probe declaration.** Local and remote libSQL use
  `nested-begin` through `sqliteDialect`, unchanged by this work.
- **Rule, filter, and view types are PostgreSQL-safe without changing normal
  SQLite rows.** Rule comparisons of non-text columns to string literals now cast
  the literal to the column type and leave the column uncast, so `age >= "18"`
  compares numerically; `FieldValueType` gains `"bigint"` for `seqId` and
  PostgreSQL renders `::bigint`. The user filter compiler casts comparison and
  `IN` values to the field type, casts `like` patterns and non-text `like` columns
  to text, accepts booleans (encoded as `0`/`1` on SQLite), and validates
  malformed integer, number, boolean, and bigint strings as 422. A view row is
  decoded by its declared field types, including `BIGINT` `COUNT`/`SUM`, numeric
  strings, booleans, and JSON. SQLite SQL is unchanged unless a filter value was
  previously malformed and silently coerced.
- **`seqId` normalization at the collection decode boundary.** PostgreSQL `BIGINT`
  decodes to a JavaScript bigint, which `JSON.stringify` rejects. The decoder
  converts a top-level or nested-`expand` `seqId` to a canonical decimal string
  when the dialect sets `normalizesBigintSeqId`. SQLite and libSQL keep the number
  and the identity fast path.
- **PostgreSQL text literals render as `E'...'`.** Backslashes and single quotes
  are escaped independently of `standard_conforming_strings`, so schema JSON in
  `_collections` and any other DDL literal stay safe. Null, boolean, and numeric
  literals are unchanged.
- **`like` adds an `ESCAPE` clause on both engines.** SQLite renders
  `ESCAPE '\'` and PostgreSQL renders `ESCAPE E'\\'`, so a backslash escapes `%`
  and `_` instead of matching a literal backslash. Patterns without a backslash
  are unchanged.
- **Migrations run in one transaction with a PostgreSQL advisory lock.**
  `Migrator.migrate` now runs `migrationTransactionSetupSql`, the system-table
  bootstrap, the stored-schema read, the plan render, the labeled DDL, the
  `_migrations` row, and the `_collections` upsert in one transaction. PostgreSQL
  takes `pg_advisory_xact_lock` after pinning `READ COMMITTED`, so concurrent
  replicas serialize. `Migrator.plan` and `Migrator.status` take a non-blocking
  preview lock and fail with `MigrationBusyError` instead of waiting or racing
  the bootstrap. SQLite and libSQL keep their behavior and omit the preview lock.
  `PostgresDatabase.migrateAtStartup: false` supports a single collection
  migration job; internal store and shared telemetry bootstrap DDL still runs on
  each boot.
- **Telemetry retention uses a portable derived-table delete.** MySQL 8.4 and
  MariaDB 11.4 reject a `LIMIT` directly inside an `IN` subquery, so retention
  now deletes through a derived table. A `returning` dialect runs
  `DELETE ... RETURNING 1` and counts the returned rows; an `affectedRows`
  dialect runs the same delete without `RETURNING` and reads the affected count.
  The `seqId` list stays server-side, so a large `seqId` never crosses into
  JavaScript. An unreadable or impossible affected-row count now fails instead
  of silently stalling after a partial batch; a 1,000-batch cap stops a wrong
  reader with a partial-run warning. The daily cleanup cron marks a failed
  retention run as an error instead of logging a zero-count success.
- **Internal PostgreSQL DDL capability and plan notes.** `TranslatePlanContext`
  gains a required `views` map with stored and desired query shapes.
  `MigrationPlan` and `TranslatedPlan` gain optional `notes`.
  `postgresDdlSql` renders identity columns, boolean and real types, native
  `ALTER COLUMN`, 63-byte-safe index names, and dependent-view drops and
  recreates. This is the PostgreSQL DDL used by the shipped dialect. SQLite and
  libSQL behavior is unchanged for plans without a `dropColumn`; see the SQLite
  dependent-view fix below.
- **Internal auth, session, rate-limit, config, and cron stores are dialect-aware.**
  `DialectType.store` supplies bootstrap locking, a zero-or-one-row column probe,
  request-path lock timeout, and retry classification. SQLite and libSQL keep
  their current non-transactional DDL path; PostgreSQL uses a transaction-scoped
  advisory lock. Epoch-millisecond columns now use `BIGINT`. The token store
  uses parameterized `ON CONFLICT DO NOTHING`, cron state uses
  `ON CONFLICT DO UPDATE`, and the rate-limit store uses a write-free
  conditional upsert with a read-only pre-blocked fast path. `_config` is
  created by `AppConfigLive` and the cron layer through one shared DDL constant.
- **Breaking: store layers and `DialectType` changed.** `DialectType` gains a
  required `store` member. `AppConfigLive`, `TokenStoreLive`,
  `AuthChallengeStoreLive`, `SqlRateLimitStoreLive`, and
  `makeCronServiceLayer` now require `Dialect`. `SqliteRateLimitStoreLive` is
  renamed to `SqlRateLimitStoreLive`; the old name remains as a deprecated
  alias until the next minor release.
- **Telemetry now sits behind a `TelemetryStore` boundary.** `makeTelemetryLayer`
  supports dedicated storage (a full database preset with both `SqlClient` and
  `Dialect`) and shared storage (the application database). The SQL-free core
  owns queueing, batching, drain, and shutdown; `SqlTelemetryStore` owns appends,
  retention, reads, and migrations. `flushBatchSize` and `flushInterval` are
  available without changing the default one-row behavior. Telemetry migration
  metadata is isolated in shared mode with `_telemetry_collections` and
  `_telemetry_migrations`; dedicated databases keep `_collections` and
  `_migrations`, so existing telemetry files upgrade without table re-creation.
- **Dialect telemetry hooks.** `DialectType` now supplies placeholders, a
  portable upsert for the migrator, and optional setup, cleanup, retry, and
  insert-conflict hooks. SQLite keeps its PRAGMAs and busy classifier in
  `dialect-sqlite.ts`; the telemetry core never branches on a dialect name.
- **Telemetry responses and schemas are unchanged.** The span response still
  omits `seqId`; the filtered span cursor is fixed internally. Logs keep their
  existing fields and response shape.
- **Rule SQL now compiles with the active dialect.** Identifier quoting,
  current timestamp, timestamp add, timestamp diff, case-insensitive LIKE, and
  typed parameter casts are dialect capabilities. `dateDiff` honors `day`,
  `hour`, and `minute`. SQLite keeps its existing SQL and libSQL inherits it. A
  pure `postgresRuleSql` renderer is validated on PostgreSQL 17.12; it is not a
  database preset and adds no driver.
- **Breaking: dialect is required for repository and rule APIs.**
  `RepositoryLive` now requires `Dialect`. `enforceRule`, `enforcerForAction`,
  `buildCtxCacheTag`, `authenticateSession`, `idClause`, `cursorClause`,
  `keysetClause`, `resolveCtxPlaceholders`, `resolveFieldRefs`, and
  `filterNodeToWhereClause` take stricter arguments. `enforcerForAction` is the
  normal column-mode entry point; `payloadEnforcerForAction` handles create and
  manage pre-checks. `DialectType` gains `currentTimestamp`, `timestampAdd`,
  `timestampDiff`, `caseInsensitiveLike`, and `castValue`. The package root now
  exports `Dialect`, `sqliteDialect`, `DialectType`, `RuleSqlDialect`,
  `FieldValueType`, `Quote`, and `TimestampUnit` so custom layers can satisfy
  the requirement.
- **Placeholder translation is explicit.** The repository rewrites `?` to
  `Dialect.placeholder` and executes raw statements through `sql.unsafe`;
  `Statement.literal` does not perform that translation. Create and manage
  pre-checks use the same rewrite. Token rewriting skips quoted identifiers and
  string literals.
- **Plugin routes may depend on the collection set.** `MiraPlugin.routes` accepts
  either a static route array or a function receiving the final resolved
  collection list, so plugin routes can validate names (the dashboard email
  template preview uses this to 404 non-auth collections).
- **GitHub release notes.** The Publish workflow now extracts the matching
  `## [<version>]` section from `CHANGELOG.md` with `scripts/release-notes.ts`
  and uses it as the GitHub release body instead of `--generate-notes`.
  `pnpm release:alpha` / `pnpm release:stable` refuse to tag when that section
  is missing or empty.

### Removed

- **Breaking: telemetry API rename.** `makeSqliteTelemetryLayer` is now
  `makeTelemetryLayer`, `makeSqliteTelemetryLayerForClient` is now
  `makeTelemetryLayerForClient`, and `SqliteLoggerConfig` is now
  `TelemetryLoggerConfig`. `TelemetrySqlClient` is removed; use
  `TelemetryStore`. There are no compatibility aliases.

### Fixed

- **The landing page ships no favicon.** `apps/landing/src/app.html` declares a
  transparent data-URL icon, so the browser stops requesting `/favicon.ico` and
  replaces the icon cached from the earlier `favicon.svg`. There is no icon file
  to serve.
- **Docs At a glance content keeps `$&` literal.** The rendered At a glance
  alert was inserted with a plain `String.replace` replacement string, so
  escaped code such as `scrypt$&lt;salt&gt;` re-inserted the whole matched
  section. The alert is now built through a replacer function and guarded by a
  docs fixture.
- **The browser bridge carries bytes in both directions.** `encodeRequest`,
  `decodeRequest`, `encodeResponse`, and `decodeResponse` always carry
  `Uint8Array` bodies after the 10 MiB check, so a `text/plain` body with
  invalid UTF-8 and a binary file keep their exact bytes. `Request.json()`,
  `Request.text()`, `Response.json()`, and `Response.text()` still work.
- **A failed multipart create or update deletes the keys it uploaded.**
  `processMultipartUpload` tracks `uploadedKeys`, and the create and update
  routes delete them on a pre-write rejection (`ForbiddenError`,
  `ValidationError`, `NotFoundError`, `AuthError`, `ReadOnlyError`). A timeout,
  a post-write SQL failure, an interruption, or a defect keeps the keys because
  the row may already exist.
- **Bulk update and delete run file cleanup after their transaction commits.**
  `updateMany` and `deleteMany` collect the single-record `afterCommit` effects
  and run them after `sql.withTransaction` commits, so a rolled-back entry no
  longer loses bytes for a record that survives. Nesting a bulk method inside a
  wider caller transaction remains outside the guarantee.
- **A browser file quota or budget failure maps to 507.** `FileStorageError`
  carries an optional `quota` marker. A browser OPFS quota or the per-app file
  budget returns `507 { error: "insufficient_storage", reason }` and leaves no
  partial key; other storage I/O keeps the 502 mapping, and the local disk
  preset does not set the marker.
- **A protected file key copied into a public field still requires a token.**
  The serve route matches every file field whose stored value equals the
  filename and requires a token when any matching field is protected, instead
  of stopping at the first match.
- **Boolean string filter and write values now match on integer boolean
  columns.** The filter compiler accepts `"true"`, `"false"`, `"0"`, and `"1"`
  for a boolean field, but the row encoder only converted real booleans, so
  those values were stored as text or matched nothing on SQLite and
  MySQL/MariaDB. The encoder now normalizes all four forms, case-insensitively,
  to `0`/`1` for boolean columns. Found by the filter oracle's SQLite row-set
  check.
- **Real bigint filter values now reach the `seqId` check.** `isValidBigint`
  accepted a real bigint, but `isScalar` rejected it first, so the branch was
  unreachable and the scalar message asked for a bigint. A real bigint in the
  signed 64-bit range is now an accepted scalar for a `seqId` field; the scalar
  message names bigint. Found by the filter oracle's gap check.
- **Field defaults now reach the collection schema (#94).** `Field.text`,
  `Field.literalText`, `Field.email`, `Field.date`, `Field.relation`,
  `Field.file`, `Field.number`, and `Field.integer` now serialize their
  `default`, matching `Field.boolean`. `Field.json` and `Field.seqId` remain
  unserialized because a JSON value is not a text literal and `seqId` is
  auto-increment. Only a default whose scalar value matches the field kind is
  serialized; a scalar mismatch is ignored. MySQL/MariaDB still check the
  length of an indexed text default; PostgreSQL and MySQL still check the
  integer range. Adding or changing only a default on an existing field now
  produces a non-destructive `alterColumn`; the default
  comparator no longer throws when one side has no default. On upgrade, SQLite
  rebuilds an affected table once and MySQL/MariaDB copies a text column. A
  rollback to an older build after the migration needs the comparator patch or a
  database restore.
- **Create and bulk-create responses include declared defaults (#97).** After
  validation, rule checks, and credential checks, the service writes a field's
  declared `default` into the inserted row when the caller omits it. The
  response echoes the values Mira writes, so an omitted field is present without
  an extra read. Explicit values and `null` still win, an explicit `undefined`
  is treated as absent, hidden defaults are still stripped for non-admin
  callers, and `json`/`seqId` defaults remain unsupported. Password defaults are
  never materialized. A value changed by a trigger or an external writer still
  appears only after a view. With `migrateAtStartup: false`, apply the migration
  that adds a new defaulted column before serving creates that write it.
- **MySQL/MariaDB internal stores now boot.** The previous SQL used
  `TEXT PRIMARY KEY`, unquoted `key`, `CREATE INDEX IF NOT EXISTS`, partial
  indexes, `ON CONFLICT`, and `UPDATE ... RETURNING`, all rejected by one or
  both engines. The portable DDL/DML and the MySQL-only generated live column
  replace them.
- **Rate-limit retention on MySQL/MariaDB.** The `prune` statement no longer
  puts `LIMIT` inside an `IN` subquery; expired buckets are deleted in batches
  on both engines.
- **The MySQL/MariaDB transaction probe could report a dead transaction as
  usable.** `select-only` succeeds after InnoDB rolls a deadlock back, and
  `nested-begin` is unusable on MySQL (`ER_UNSUPPORTED_PS` on the prepared
  protocol) and destructive on MariaDB (implicit commit). The
  classify-before-guard order makes `1213` the deciding signal and keeps the
  savepoint guard as the backstop for uncoded wrapper failures.
- **Destructive SQLite plans no longer silently break untracked views or discard
  view-attached objects.** The preflight scan names the object it would damage,
  native drops log a note, and every connected surviving view is probed inside
  the transaction.
- **Telemetry duplicate recovery is transaction-safe on PostgreSQL.** The SQL
  store now appends with a dialect conflict clause, by default
  `ON CONFLICT (id) DO NOTHING`, instead of catching a failed insert and running
  a recovery `SELECT`. A duplicate id no longer aborts a caller transaction with
  `25P02`, while at-least-once delivery and id-based deduplication are preserved.
  SQLite and libSQL keep their externally observable behavior. An
  environment-gated shared-mode test covers the PostgreSQL transaction contract.
- **User filter `like` is dialect-aware.** SQLite keeps its ASCII-insensitive
  `LIKE`, while PostgreSQL uses `ILIKE` so the same filter keeps its meaning
  across databases. Telemetry log and span reads share the behavior with
  collection lists. The pattern stays a bound parameter with no added wildcards,
  and both engines add an `ESCAPE` clause (`ESCAPE '\'` on SQLite and
  `ESCAPE E'\\'` on PostgreSQL) so a backslash escapes `%` and `_`. Non-ASCII
  folding still follows the engine and locale.
- **A mid-batch statement failure no longer rolls back already-succeeded entries
  on PostgreSQL.** A failing entry now isolates to its own savepoint instead of
  aborting the whole batch. The liveness probe no longer issues SQLite-specific
  `BEGIN`/`ROLLBACK` on that engine, so it can no longer abort the outer
  transaction with its cleanup `ROLLBACK`. The PostgreSQL preset ships in this
  change.
- **Duplicate email changes now return 409 instead of 503 when the confirmation update loses a race.** The auth email path classifies the driver's structured duplicate-key code through the dialect store instead of matching SQLite message text. SQLite and libSQL are covered by real classifier tests; a fake PostgreSQL classifier test covers `23505`. A non-duplicate update failure still returns 503.
- **SQLite `dropColumn` now handles dependent tracked views.** The dialect drops affected views in reverse dependency order, applies the column change, recreates desired views in dependency order, and validates their declared properties plus `seqId` inside the migration transaction. A view that still names the dropped column, or declares a property the view no longer returns, fails and rolls back. Local SQLite and libSQL inherit the behavior. Views created outside Mira are not tracked; see #59 for detection.
- **`TranslatedPlan.validations` is a separate read-only channel.** The migrator runs it after the DDL statements and before the `_migrations` insert, so a failed view probe rolls back the plan. The SQLite rebuild also no longer claims a `PRAGMA legacy_alter_table` cleanup; it drops and recreates the table in place.
- **Migrations now use `sql.withTransaction`.** The migrator no longer issues raw `BEGIN`, `COMMIT`, or `ROLLBACK` statements, which `@effect/sql-libsql` cannot keep on one connection. The plan statements, `_migrations` row, and `_collections` upserts commit or roll back together.
- **The SQLite table rebuild works remotely.** It now creates the table in place with a scratch copy, preserves the AUTOINCREMENT high-water mark, recreates indexes, and no longer emits `PRAGMA legacy_alter_table`. A view that references surviving columns keeps working; a new column that would collapse a single-field unique index is rejected before any copy.
- **Auth create rejects an empty password.** Creating a record in an auth
  collection with `password: ""` now fails with `422 validation_failed` and the
  issue `password: must not be empty` for public, admin, and internal callers,
  including bulk create. Update still drops an empty password so a blank edit
  form preserves the stored hash. Existing rows with empty hashes are untouched.
  Passwordless OTP login still works, but OTP-only accounts must be created with
  an application-generated unique per-account random password with at least 128
  bits of CSPRNG entropy plus a matching `passwordConfirm` for non-admin,
  non-internal callers; never log, return, or display it, discard the plaintext
  after create, and never use a fixed or shared placeholder, because any
  non-empty password also works with password login.

## [0.1.0-alpha.38] - 2026-11-16

### Added

- **Opt-in transparent mutation batching (create, update, delete).**
  `.batchMutation({ create: {}, update: {}, delete: {} })` merges concurrent
  single-record mutations into one SQLite transaction. Create prepares
  validation, rules and hashing in the request fiber and queues only the insert.
  Update/delete read the stored row, check the update/delete rule, `manage` rule
  and credentials inside the batch transaction, so a later entry in the same
  flush sees an earlier entry's write. One FIFO flusher runs entries in queue
  order, uses a savepoint per entry (single-entry fast path preserved), isolates
  statement-level failures, and settles deferreds only after `COMMIT`. A
  constraint failure at commit (for example a deferred foreign key) maps to
  `409 { error: "batch_conflict", operation }` / `BatchMutationConflictError`
  and does not count as a batcher defect; driver defects close the batcher after
  three consecutive failures. Queue-full, timeout and closed map to `503
{ error: "batch_unavailable", operation, retryable }`; create is never
  retryable, update/delete are retryable for queue-full/timeout (a retried
  delete may return 404). Admin is captured per entry and hidden fields are
  stripped per entry. File and auth-challenge cleanup runs after commit through
  a bounded worker; abandoned jobs are counted and logged. Off by default: the
  disabled path runs inline and the default behaviour is unchanged.
  `BatchMutationStats` exposes overall and per-operation `batches`, `applied`,
  `maxBatchSize`, `lastBatchSizes`, `rejected`, `timedOut`, `admitted` and
  `cleanupAbandoned`, plus `commits`/`inlineCommits` and
  `lastFlushDurationsMs`. `updateMany`/`deleteMany` keep their all-or-nothing
  contract and bypass the queue. Measured on Windows/Node 24, cache off:
  `synchronous=FULL` c50/c100 update **2.23x/2.48x**, delete **2.60x/2.60x**;
  `NORMAL` is flat; c1 regresses (update 0.89x, delete 0.74x), so the feature
  remains opt-in and is not recommended for `NORMAL` or low-concurrency traffic.
  See `.egm/create-batch-polish-2026-11-15/`.
- **Transactional bulk update and delete.** `PATCH /api/collections/:name/bulk` accepts
  `{ "records": [{ "id": string, "data": { ... } }, ...] }` and returns `200 { "records": [...] }`;
  `DELETE /api/collections/:name/bulk` accepts a JSON `{ "ids": string[] }` body (intentional -
  up to 1 000 ids do not fit a URL) and returns `200 { "ids": [...] }` in input order. Both run
  every entry through the normal `CollectionService.update`/`delete` path inside one SQLite
  transaction, so a missing id, denied rule or invalid patch rolls the whole batch back; empty
  batches, non-unique or empty ids, malformed bodies and batches over `MAX_BULK_RECORDS`
  (1 000, the shared limit; `MAX_BULK_CREATE_RECORDS` stays as a deprecated alias) return
  `422`. Hooks run per record, the cache invalidates every affected record and the list cache
  once after commit, and the client SDK gains `updateMany().raw([{ id, data }])` /
  `deleteMany().raw(ids)` with TanStack `mutationOptions` enrichment. Bulk routes are
  registered before `/:id`, so a record id literally named `bulk` is shadowed.
- **Transactional bulk create.** `POST /api/collections/:name/bulk` accepts
  `{ "records": [...] }` and creates up to 1 000 records inside a single SQLite transaction,
  returning `201 { "records": [...] }`. Every record still goes through the normal
  `CollectionService.create` path - Effect Schema validation, create-rule enforcement,
  credential checks, password hashing, id/timestamp generation, and hidden-field stripping - so
  a single invalid or denied record rolls the whole batch back. Empty/non-array `records`,
  malformed elements, and batches over the limit return `422`. Record lifecycle hooks run per
  item (pre/execute before the transaction, success observers per created record), the list
  cache is nuked once after commit, and the client SDK gains
  `createMany().raw(records)` plus an enriched `mutationOptions` through the TanStack adapter.
  `pnpm --filter mira-benchmarks bulk-create:audit` compares 500 individual creates with one
  500-record batch under `BENCH_SYNCHRONOUS=FULL`.
- **Self-service email change.** Auth collections can opt in with
  `email: { emailChange: true }`. An authenticated user calls
  `POST /api/collections/:name/request-email-change` with `{ newEmail, oldPassword }`; Mira
  verifies the current password with the login rate limits and sends a 30-minute confirmation
  link to the new address. `POST /api/collections/:name/confirm-email-change` accepts the
  token, sets `email` and `emailVerified: true`, bumps the user's token generation so existing
  sessions are invalid, and consumes the user's other outstanding challenges. The request always
  returns the same generic `202`; if the new address belongs to another account, no mail is sent,
  so the endpoint does not reveal whether an address exists. The current address returns
  `422 email_unchanged`, and confirmation returns `409 email_taken` if the address became taken
  in the meantime. The client SDK exposes `requestEmailChange()` / `confirmEmailChange()`, the
  TanStack adapter enriches both, and `auth-config` reports the new `emailChange` flag.
  `SmtpEmail` accepts `emailChangeUrl` and defaults it to
  `${applicationUrl}/email-change?token={{token}}&collection={{collection}}`.

### Changed

- **Tracing-off request-path fast paths.** HTTP, collection-service, cache, hook
  and mutation-batch spans now use `withSpanWhenEnabled`, and `auth.*` /
  `cache.hit` / `http.forwarded_for` annotations use
  `annotateCurrentSpanWhenEnabled` (`fiber.cache.tracerEnabled` + native span).
  Tracing-off requests no longer build no-op spans or perform
  `Effect.currentSpan` lookups; tracing-on names, kinds, attributes and
  parent/child topology are unchanged. The benchmark harness now writes a
  windowed inspector heap profile (`PROFILE_HEAP=1`). Fedora 44, 5,000 list
  requests: **960 -> 1048 rps** (+9.2%), p50 **47.4 -> 42.8 ms**, p99
  **103.0 -> 94.2 ms**, profile CPU **5449 -> 4954 ms**; update **801 -> 847
  rps** (+5.7%); sampled heap **593.7 -> 471.4 MiB** (-20.6%, **121.6 -> 96.5
  KiB/request**). Helper isolation: `Effect.withSpan` 1295 ns/op / 276.63 MiB
  sampled -> `withSpanWhenEnabled` 499 ns/op / 111.16 MiB. Internal performance
  only; no API shape change.
- **Read-path fast path for default list responses.** Default visible fields
  are cached per schema, `fields + seqId` is cached for the default projection,
  and the no-select/no-expand list path uses a projection-based row mapper that
  preserves SELECT key order and skips `seqId` without a per-row `Object.keys`.
  `select`/`expand` keep the existing mapper. Measured list medians: **2569 ->
  2673 rps**, p99 **33.5 -> 30.3 ms**, profile CPU **2084 -> 2024 ms**; the mapper
  microbenchmark is **3.81M -> 4.20M ops/s** on the full projection (narrow
  `select` still uses the old mapper). Internal performance only; no API shape
  change.
- **Effect-runtime fast paths for the mutation request path.** Placeholder-free
  rules (`1 = 1`) return their compiled clause without a regex scan; batched
  entries use a plain one-way cancellation flag and a mutable observed-cause
  slot instead of per-entry `Ref` allocations; repository CRUD spans are skipped
  when tracing is disabled, while `CurrentStackFrame` is preserved so failure
  causes still name `repository.*`; and `batch.wait_ms` clock reads/annotations
  are skipped when tracing is off. Measured at `synchronous=FULL` c50 with
  batching on: update **1847 -> 2003 rps** (median, +8.4%), p99 **50.9 -> 44.9 ms**,
  profile CPU **2805 -> 2606 ms**; create is non-inferior (2299 vs 2269 rps);
  tracing-on is neutral. The benchmark profiler now prints p50/p99 and accepts
  `PROFILE_TRACING=on`.
- **Delete fast path with dialect-aware affected-row reporting.** Delete now reads
  the stored row and the delete-rule result in one `SELECT` via
  `Repository.viewWithAccess`, then removes the row with
  `Repository.deleteExisting` instead of a separate existence query (service-layer
  statements 4 -> 2; full HTTP 5 -> 3). `DialectType.deleteResult` selects the
  strategy: `returning` for SQLite/Postgres/MariaDB, `affectedRows` for MySQL
  when its driver exposes an affected count, and `precheck` as the portable
  fallback. SQLite `DELETE ... RETURNING` is verified on Node 24 and Bun 1.4.
  Body-placeholder and anonymous `@auth_*` delete rules keep the existing
  fallback, preserving 404-before-403 and body semantics. **Breaking for custom
  dialects:** `DialectType` now requires `deleteResult`; use
  `{ _tag: "precheck" }` when the driver has no affected-row signal.
- **Update fast path with body-aware rule predicates.** Update now reads the
  stored row, the update rule, and the `manage` rule result in one `SELECT` via
  `Repository.viewWithAccess`, then writes with `Repository.update` (service-layer
  statements 4 -> 3; auth + `manage` 5 -> 3). A `@request_body_*` key present in
  the patch binds the patch value; an absent key that is a real non-generated
  field binds `t."<key>"` so the rule still evaluates against the stored row.
  Body-only keys, generated/system fields, subquery body rules, unknown request
  sources, and anonymous auth-requiring rules keep the row-first fallback, so
  404-before-403 and merged-body semantics are unchanged. Measured at
  `synchronous=FULL` c50 with batching on: 1.08x-1.21x in two off/on runs;
  statement count is the deterministic evidence.
- **SQLite WAL is explicit for Node and Bun.** `SqliteDatabase` and `BunSqliteDatabase`
  now issue `PRAGMA journal_mode = WAL` themselves when the connection opens, immediately
  before the optional `PRAGMA synchronous` mode. The Effect SQLite drivers already default
  writable connections to WAL; issuing it in Mira keeps that guarantee independent of a
  driver default change. `":memory:"` reports `memory` (WAL is not available there). The
  telemetry database already applies WAL explicitly and is unchanged. Node tests assert
  `journal_mode = wal`; the Bun smoke test asserts it for both the main and telemetry
  databases.
- **Breaking: driver-neutral SQLite telemetry.** `makeSqliteTelemetryLayer` no longer
  accepts `dbPath` and no longer opens the database itself. Pass a `SqlClient` layer for a
  dedicated telemetry database:
  `makeSqliteTelemetryLayer({ sqlLayer: SqliteClient.layer({ filename: "mira-logs.db" }) })`,
  importing `SqliteClient` from `@effect/sql-sqlite-node` on Node or
  `@effect/sql-sqlite-bun` on Bun. Both the Node entry and `@gettersethya/mira/bun` export
  `makeSqliteTelemetryLayer`, `SqliteLoggerConfig`, `TelemetrySqlClient`, and
  `logCleanupCronDef`; the telemetry layer no longer pulls a SQLite driver into either
  entry. At construction the layer applies WAL, `synchronous=NORMAL`, and
  `busy_timeout=5000`, then adds a `created` index to `logs` and `spans`. Log rows now go
  through a bounded 10,000-entry queue drained by a scoped writer, spans keep their
  unbounded queue, and both queues are flushed on shutdown with dropped log rows reported.
  `MiraBuilder`/`MiraApp` now carry the telemetry output type, so
  `buildLayer()`/`buildServiceLayer()` expose `TelemetrySqlClient` to `Context.get` without
  `getUnsafe`. The retention cron deletes in batches of 1,000 using the new index,
  checkpoints the WAL with `PRAGMA wal_checkpoint(TRUNCATE)`, and warns instead of failing
  when the checkpoint is busy. Upgrading an existing telemetry database builds the `created`
  indexes once on the first boot after upgrade, which can pause startup on a large `logs` or
  `spans` table.
- **Lazy Photon thumbnails.** Importing `@gettersethya/mira` no longer loads
  `@cf-wasm/photon`; the WASM backend is imported through `thumbnail/lazy.ts` only when the
  thumbnail layer is built, and the app builder builds `ThumbnailServiceNoopLive` when no
  collection declares a file field. `BunPlatform` no longer statically imports Photon either:
  the Bun layer's `cover`/fallback path loads it on the first fallback resize. The Photon
  layers and factories exported from the package keep their names and behavior, and
  `computeDimensions` moved to `thumbnail/dimensions.ts` (still re-exported from
  `thumbnail/photon.ts`).

### Fixed

- **Sorted list cursor pagination.** `?sort=<field>&after=<seqId>` now resolves
  the cursor row's sort value and continues with a `(sortField, seqId)` keyset,
  with `seqId` as the tie-breaker. Previously the server filtered on `seqId`
  and then sorted by the requested field, so later pages could skip or repeat
  rows. Nullable sort fields and deleted cursor rows now fail closed with `422`
  instead of returning a silently incomplete page. The numeric `nextCursor` /
  `after` contract is unchanged; only non-`seqId` cursor pages pay one
  primary-key lookup.

## [0.1.0-alpha.37] - 2026-11-14

### Added

- **Landing API reference and changelog.** The landing now builds a TypeDoc reference for
  every public package and the Bun entry, linked from `/docs/api/`, and a `/changelog`
  page that renders `CHANGELOG.md` from GitHub at build time. The landing `build` script
  regenerates the reference, and CI checks it.
- **SMTP email service.** Optional `.email(SmtpEmail(...))` builder step backed by
  `nodemailer` and a platform `MailTransport` capability. Settings accept plain values or
  Effect `Config` values; missing required values fail at layer build. Without the step a
  no-op `EmailService` is used.
- **Auth email flows.** Per-auth-collection options for login alerts, email verification,
  login OTP, and passwordless login. New routes for verification, reset, login OTP, and
  passwordless login; reset links use a configurable `passwordResetUrl`.
- **Email plugin surface.** Plugins can use `EmailService` and observe sends through
  `onEmailSend`, `onEmailSent`, and `onEmailError`.
- **Local email testing.** `docker-compose.mailpit.yml`, plus an in-process `smtp-server`
  test suite.
- **Rate-limit engine and email budgets.** A reusable `RateLimiter` with an in-memory
  store for tests and a swappable `RateLimitStore` (SQLite by default). Auth email requests
  are limited per IP and recipient; sends are limited per recovery, login, or notification
  class, collection, and recipient. Daily caps bound cost. `429` responses
  carry `retryAfterSeconds` and `Retry-After`. The builder accepts `.rateLimits({ store,
emailPolicies })`.
- **Bun runtime.** `BunPlatform` and `BunSqliteDatabase` backed by
  `@effect/platform-bun` and `@effect/sql-sqlite-bun`, plus the
  `@gettersethya/mira/bun` package entry and a root `bun` export condition. Bun uses native
  filesystem, path, HTTP server, runtime, SQLite, hashing (`Bun.CryptoHasher`), password
  hashing (`Bun.password` Argon2id), UUIDs (`Bun.randomUUIDv7`), and contain/fill
  thumbnails (`Bun.Image`). SMTP reuses `nodemailer` on Bun's native sockets; `cover`
  thumbnails reuse Photon because `Bun.Image` has no crop. Requires Bun `1.3.14+`
  (`Bun.Image`); `BunPlatform` fails fast below that floor and `engines.bun` declares
  it. `BunPortablePlatform` keeps scrypt hashing for databases that must move between
  Node and Bun. A Bun smoke app exercises migrations, HTTP CRUD, Argon2id, legacy
  scrypt, UUIDv7, native thumbnails, and the rate-limit store.
- **Password-login rate limits and hash upgrades.** `auth-with-password` charges per-IP
  and per-submitted-recipient budgets before the user lookup; store errors fail closed
  with `503`. A successful login upgrades a legacy `scrypt$...` row to the platform's
  current hash (Argon2id on Bun). `BunPortablePlatform` keeps scrypt for bidirectional
  databases.
- **Image decode budget.** PNG/JPEG/WebP headers are checked against a 64 MP budget
  before Photon or `Bun.Image` allocates pixels, including the Node/Photon path and
  the Bun `cover`/fallback. `makeThumbnailServicePhotonLive({ maxPixels })` and
  `makeThumbnailServiceBunLive({ maxPixels })` override the budget.

### Changed

- **Dashboard config is read-only and live.** Settings -> App now shows the live
  `FileStorage` and `EmailService` descriptions instead of editable legacy `_config`
  rows. S3/email `_config` keys are hidden and rejected by the update route.
- **Auth client result.** `authWithPassword()` now returns a union: a session result or
  `{ otpRequired: true, challengeId, expiresAt }`. This is a pre-1.0 type change.
- **Bun floor is 1.3.14.** `engines.bun` declares `>=1.3.14`, and `BunPlatform` checks
  `Bun.version` at layer build, failing with a clear error instead of silently losing the
  native `Bun.Image` path. The tested baseline remains 1.4.2.
- **Legacy `use_s3` is non-fatal.** An incomplete `use_s3=true` row logs a warning and
  yields no S3 config instead of crashing boot.
- **Auth email request outcomes.** Request endpoints now return `503 email_not_configured`
  when no transport is configured and can return `429 rate_limited`. Signup returns
  `verificationDeferred: true` when verification mail is blocked. `EmailService.send` gains
  `RateLimitedError` and `RateLimitUnavailableError` in its error union. These are pre-1.0
  client-visible changes.
- **Spans use `http.forwarded_for`.** The header-derived IP attribute is no longer named
  `http.client_ip`; enforcement uses `remoteAddress`.

### Fixed

- **Boolean rule parameters.** Auth rules such as
  `R.auth(Users, "emailVerified").eq(R.literal(true))` now encode booleans for the active
  dialect, including create and `manage` pre-checks.
- **Session invalidation.** Password reset bumps the token generation and consumes all
  outstanding auth challenges; dashboard auth now uses `authenticateSession`.

## [0.1.0-alpha.36] - 2026-11-09

### Added

- **Dashboard: inline collection filter builder.** The collection records page now filters
  in a bar directly above the table instead of a modal. Condition chips show field, operator
  and value; `and` / `or` pills toggle connectors backed by Mira's `Filter.and` /
  `Filter.or` DSL. Operators and value editors adapt to the collection schema (text,
  number, date, boolean, relation, and `x-literal` values), new conditions inherit the last
  connector, and the active search is shown as a `search` chip grouped with the condition
  expression.
- **Dashboard: anchored condition editor.** Editing a chip or adding a condition opens a
  viewport-clamped popover with Field / Operator / Value labels, focus/select of the value,
  Enter-to-apply, Escape close, and focus return. It is fully keyboard and phone operable.
- **Dashboard: schema inspector dialog.** The collection schema now opens from a `Schema`
  button beside `Connect`, with fixed header/footer, an independently scrollable field list,
  per-field icons, type labels and required/hidden annotations.
- **Dashboard: responsive record list.** Identity-first rows, copyable short IDs, ISO
  timestamps, text status labels, mobile card rows and a sticky, capped table header.
- **Dashboard: accessible form feedback.** Field labels are associated with controls,
  required fields expose `aria-required`, errors use alert semantics, and composite inputs
  focus as one group.

### Changed

- **Dashboard: landing-aligned palette.** Dashboard colours now mirror the landing project's
  black-and-white tokens (`#fafafa` / `#08080a` grounds, ink/primary, neutral borders and
  muted text) instead of the previous teal-tinted palette.
- **Dashboard: shell and navigation.** Breadcrumb alignment, active navigation state,
  compact mobile drawer and full-width phone navigation.
- **Dashboard: Connect and collections index.** Fitted Connect tabs and control sizes,
  fixed index action widths and a schema/operations footer.

### Fixed

- **Dashboard:** removed page-level horizontal overflow at tablet widths, fixed modal
  scrolling and clipped dialog actions, and removed the duplicate Clear Filters trigger.
- **Dashboard:** focus now outlines the whole input group rather than the inner input, so
  password fields no longer draw an overlapping inner rectangle.

## [0.1.0-alpha.35] - 2026-10-28

### Added

- **Storage: S3-compatible backend.** `S3CompatibleStorage(...)` and
  `makeS3FileStorageLayer(...)` back `FileStorage` with any S3-compatible bucket (AWS S3,
  MinIO, RustFS, LocalStack, Cloudflare R2, Backblaze B2). Requests are signed by
  `files-sdk`'s zero-peer `s3Fetch` adapter, so no `@aws-sdk/*` package is installed.
  Path-style addressing is the default; `url()` supports path-style, virtual-host and
  `publicBaseUrl` links. The adapter-agnostic `makeFileStorageFromFiles` core keeps
  `upload` stream errors (such as the upload-size limit) in their original error channel.
- **Storage: `Config`-based options.** Every `S3CompatibleStorage` field accepts a plain
  value or an Effect `Config` (`Config.String`, `Config.Redacted`, `Config.withDefault`, ...).
  Values are resolved once when the layer is built with the active `ConfigProvider`, so a
  missing variable fails at startup instead of on the first upload. `accessKey` / `secret`
  also accept `Redacted` values.
- **Testing: RustFS end-to-end suite.** `docker-compose.rustfs.yml` starts RustFS on
  `:9000` (console `:9001`). The opt-in `MIRA_S3_E2E=1` test
  (`packages/mira/tests/storage/s3-rustfs.e2e.test.ts`) covers the full path: multipart
  upload -> object stored in RustFS -> `GET /api/files/...` streaming -> prefix listing ->
  record delete removing the object, plus a direct `FileStorage` roundtrip and `url()`.
- **Dashboard: package-manager selector.** The Connect sheet's install blocks have a
  `pnpm` / `npm` / `yarn` / `bun` dropdown that rewrites both install snippets. The choice
  is persisted in `localStorage` (`mira.dashboard.package-manager`).
- **Example app:** `apps/example` documents switching from `LocalFileStorage` to
  `S3CompatibleStorage`.

### Changed

- **Dependencies:** `@gettersethya/mira` now depends on `files-sdk@^3.1.2` for the S3
  adapter; local-disk deployments are unaffected but install the package.

## [0.1.0-alpha.34] - 2026-10-27

### Changed

- **npm:** alpha releases now also move the `latest` dist-tag onto the new version. While the
  project is pre-1.0 the npm package page (which renders `latest`) shows the newest build, and
  `npm i @gettersethya/mira` resolves to it. Stable releases take `latest` back by publishing
  with `--tag latest`.
- **CI:** `actions/checkout@v7`, `actions/setup-node@v7`, `actions/upload-artifact@v7` and
  `actions/download-artifact@v8`. `pnpm/action-setup` stays on v4 because v6 requires pnpm 11+.

## [0.1.0-alpha.33] - 2026-10-27

First release published by CI from a `v*` tag, with npm trusted publishing (OIDC) and
build provenance for all five packages.

### Added

- **Dashboard: Connect sheet.** Every collection page now has a `Connect` button that
  opens a tabbed sheet with ready-to-copy integration code for that collection.
  - `SDK` tab: install line, `createMiraClient(...).withCollections(collections)`, typed
    CRUD calls, the `@gettersethya/mira-tanstack-adapter` form, and a server-token variant.
    Auth collections lead with `register()` -> `authWithPassword()` -> `me()`.
  - `fetch` tab: wire-accurate HTTP calls, switchable between `fetch` and `curl`, including
    the JSON `FilterNode` used by the `filter` query parameter and multipart uploads when
    the collection has a file field.
  - `Types` tab: a generated `mira.generated.ts` with `BaseCollection` / `AuthCollection` /
    `ViewCollection` definitions, `PostsRecord` / `PostsCreate` / `PostsUpdate` aliases and a
    `collections` map, scoped to the current collection (plus its relation targets) or the
    whole schema, with copy and download.
  - The sheet state lives in the URL (`?connect=sdk|fetch|types`), and the base URL is
    editable and seeded from the configured `application_url`.
- **Dashboard: app settings.** `/settings` is split into `/settings/app` (editable
  configuration with editable/read-only/secret fields driven by the server) and
  `/settings/account`. The config API now returns `AppConfigResponse` and supports updates.
- **Dashboard: `InputGroup` primitive**, adopted across the record form fields.
- **Client:** `ApiFieldSchema` exposes the constraint annotations that `GET /api/_schema`
  already returned (`x-literal`, `x-maxSize`, `x-mimeTypes`, `minLength`, `maxLength`,
  `minimum`, `maximum`, `default`), so consumers can read field metadata without casts.
- **Release tooling:** tag-driven publishing. `pnpm release:alpha` / `pnpm release:stable`
  bump every manifest, commit and tag; `pnpm release:info <tag>` validates a tag against the
  manifests. `.github/workflows/publish.yml` verifies the tag, builds, typechecks, tests,
  packs with `pnpm pack` (which rewrites `workspace:*` to exact versions), publishes with
  `npm publish` in dependency order and creates a GitHub Release.

### Changed

- **Client:** `select` and `expand` keys are surfaced in the query option types.
- **Dashboard:** record forms, tables, sidebar, theme toggle and account menu were reworked
  on top of the new `InputGroup` primitive, and hidden values are stripped from exported and
  copied records.
- **Dashboard package:** `@gettersethya/mira-dashboard` now ships `ui/dist`, so the SPA is
  served from the published package instead of only from a local build.
- **Build:** each package has `clean-dist` and `check-exports` steps plus a dedicated
  `tsconfig.build.json`; pnpm is pinned through `packageManager`; the workspace root is
  `"type": "module"`.
- **CI:** least-privilege workflow permissions, no npm token (OIDC only), and a weekly
  Dependabot update for GitHub Actions.

### Fixed

- **Dashboard:** the Connect sheet was clamped to 75% width by the sheet primitive; it is now
  full-width on small screens and 896/1024 px on larger ones.
- **Dashboard:** snippets use unambiguous `<placeholder>` values instead of repeating the
  field name as the example value.
- **Example app:** `apps/example` declares `@types/node`, fixing `pnpm -r typecheck` on a
  clean install.

### Removed

- `scripts/bump-alpha.mjs` and `scripts/retag-latest.mjs`. Alpha releases no longer move the
  `latest` dist-tag; `latest` is reserved for stable releases.

### Security

- npm publishing uses short-lived OIDC credentials bound to the `npm_alpha` / `npm_stable`
  GitHub environments, with provenance attestations and no long-lived token in the repository.

[Unreleased]: https://github.com/GetterSethya/mira/compare/v0.1.0-alpha.36...HEAD
[0.1.0-alpha.36]: https://github.com/GetterSethya/mira/releases/tag/v0.1.0-alpha.36
[0.1.0-alpha.35]: https://github.com/GetterSethya/mira/releases/tag/v0.1.0-alpha.35
[0.1.0-alpha.34]: https://github.com/GetterSethya/mira/releases/tag/v0.1.0-alpha.34
[0.1.0-alpha.33]: https://github.com/GetterSethya/mira/releases/tag/v0.1.0-alpha.33
