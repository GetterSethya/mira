# Database Presets

## Overview

Preset `MiraDatabase` implementations that the App Builder's `.database()` step consumes.
Each preset bundles both the SQL client layer and the matching `Dialect` into one
`{ layer }` object, so selecting a database also selects how its schema is generated.
SQLite ships for Node (`@effect/sql-sqlite-node`), Bun
(`@effect/sql-sqlite-bun`), libSQL on Node and Bun (`@effect/sql-libsql`), and
PostgreSQL on Node and Bun (`@effect/sql-pg`).

## Interface

- `SqliteDatabase(config)` - Node SQLite preset; returns a `MiraDatabase` whose `layer` provides `SqlClient` and `Dialect` [sqlite.ts:SqliteDatabase]
- `BunSqliteDatabase(config)` - Bun SQLite preset using `bun:sqlite`; same shape [sqlite-bun.ts:BunSqliteDatabase]
- `LibsqlDatabase(config)` - Node libSQL preset backed by `@effect/sql-libsql`; local `file:`/`:memory:` or remote `libsql:`, `http(s):`, `ws(s):` URLs [libsql.ts:LibsqlDatabase]
- `TursoDatabase` - alias for `LibsqlDatabase` [libsql.ts:TursoDatabase]
- `LibsqlConfigError` - thrown for an unknown URL scheme or invalid option combination [libsql.ts:LibsqlConfigError]
- `PostgresDatabase(config)` - Node and Bun PostgreSQL preset backed by a static `@effect/sql-pg` import; returns a `MiraDatabase` whose `layer` provides `SqlClient` and the composed `postgresDialect` [postgres.ts:PostgresDatabase]
- `PostgresDatabaseConfig` - `{ url, maxConnections?, idleTimeout?, prepare?, ssl?, migrateAtStartup? }`; `url` is `Redacted<string>` [postgres.ts:PostgresDatabaseConfig]
- `PostgresConfigError` - plain `Error` subclass with a `_tag`, matching `LibsqlConfigError`, for a non-positive `maxConnections` [postgres.ts:PostgresConfigError]
- The Node barrel re-exports `SqliteDatabase`, `LibsqlDatabase`, `TursoDatabase`, and the PostgreSQL preset [index.ts:SqliteDatabase]; the Bun entry exports `BunSqliteDatabase` (aliased as `SqliteDatabase`) plus the same libSQL and PostgreSQL names [index.bun.ts:SqliteDatabase] [index.bun.ts:LibsqlDatabase].

## Invariants

- SQLite presets accept `{ filename: string, synchronous?: "FULL" | "NORMAL" | "OFF" }`; `":memory:"` selects an ephemeral test database [sqlite.ts:SqliteDatabase] [sqlite-bun.ts:BunSqliteDatabase]
- `LibsqlDatabase` accepts `{ url, authToken?, syncUrl?, syncInterval?, synchronous? }`. `authToken` is a `Redacted<string>`. `syncInterval` is in seconds [libsql.ts:LibsqlDatabaseConfig]
- URL classification is pure and single-source: `:memory:` and `file:` are local; `libsql:`, `http:`, `https:`, `ws:`, and `wss:` are remote; anything else throws [dialect-libsql.ts:libsqlConnectionMode]
- Remote URLs reject `synchronous`, `syncUrl`, and a plain local URL rejects `authToken` unless it is a `file:` replica with `syncUrl`. `:memory:` cannot be a replica. `syncInterval` requires `syncUrl` [libsql.ts:LibsqlDatabase]
- A `syncUrl` preset sets `migrateAtStartup: false`. The app skips auto-migration on a replica; the operator migrates the primary and syncs first [libsql.ts:LibsqlDatabase] [app.ts:buildServiceLayer]
- Every local SQLite preset explicitly enables `PRAGMA journal_mode = WAL` through the layer's own `SqlClient` (via `Layer.tap`) right after the connection opens, before the app serves requests. This does not rely on the driver default staying WAL; `":memory:"` reports `memory` and cannot use WAL. Remote libSQL skips this because sqld rejects writable pragmas [pragmas.ts:withSqlitePragmas] [libsql.ts:LibsqlDatabase]
- Local libSQL also sets `busy_timeout=5000` and `foreign_keys=OFF`. libSQL defaults foreign keys to on; Mira's other SQLite presets leave them off, and the drop/create rebuild must not cascade into user-defined child tables [pragmas.ts:withSqlitePragmas] [libsql.ts:LibsqlDatabase]
- `synchronous` is applied as `PRAGMA synchronous = ...` through the layer's own `SqlClient` (via `Layer.tap`) right after the connection opens and before the app serves requests; the pragma is connection-level, so it must use that client. It runs after WAL; omitted means no statement is issued and the driver default (`FULL`) stays in effect [pragmas.ts:withSqlitePragmas]
- Local libSQL is created with `concurrency: 1` so the client's connection pool cannot hand a later statement a connection that missed the per-connection pragmas. The Effect driver already serializes statements [libsql.ts:LibsqlDatabase]
- `NORMAL` is durable across process crashes but can lose recent transactions on power loss; `OFF` is unsafe for production [pragmas.ts:SqliteSynchronousMode]
- `PostgresDatabase` validates only what the driver does not: `maxConnections`, when present, must be a positive integer, otherwise `PostgresConfigError` throws with `maxConnections must be a positive integer`. URL syntax, TLS, and connectivity are the driver's responsibility [postgres.ts:PostgresDatabase]
- `PostgresDatabase` imports `PgClient` statically from `@effect/sql-pg`, merges `PgClient.layer(options)` with `Layer.succeed(Dialect, postgresDialect)`, and wraps the merged layer with `Layer.tap` and `Layer.orDie`. The tap reads `SqlClient.SqlClient` and runs `SELECT 1`, so an unreachable server, bad password, or refused TLS handshake fails before the app serves [postgres.ts:PostgresDatabase]
- `url` is a `Redacted<string>` and is not logged. The driver parses `connect_timeout`, `application_name`, `sslmode`, and `options` from the URL; `ssl: true` is a convenience for a URL without `sslmode`; `prepare` defaults to true and `prepare: false` supports statement-mode poolers such as PgBouncer; `maxConnections` defaults to the driver's 10; `idleTimeout` controls pool idle retirement [postgres.ts:PostgresDatabaseConfig]
- `migrateAtStartup` defaults to true when omitted and returns `migrateAtStartup: false` only when configured. The flag disables collection migrations only; internal stores and shared telemetry still run their idempotent bootstrap DDL on each boot [postgres.ts:PostgresDatabase] [app.ts:buildServiceLayer]
- `MiraDatabase` has `{ layer, migrateAtStartup? }`. `migrateAtStartup` defaults to true when omitted [types.ts:MiraDatabase]
- Each layer is `Layer.mergeAll` of its SQL client layer and `Layer.succeed(Dialect, ...)` - the SQL client and its dialect are always paired [sqlite.ts:SqliteDatabase] [sqlite-bun.ts:BunSqliteDatabase] [libsql.ts:LibsqlDatabase]
- The libSQL driver is loaded with a dynamic import inside `Layer.unwrap`, so importing `@gettersethya/mira` does not load the native libSQL addon [libsql.ts:LibsqlDatabase]
- `Layer.orDie` turns a config error into a defect, so bad database config panics at startup instead of surfacing as a typed error callers must handle [sqlite.ts:SqliteDatabase]
- The boolean storage convention comes from the bundled dialect (`sqliteDialect`), not from the preset [sqlite.ts:SqliteDatabase]
- The Bun preset's `index.bun.ts` aliases `BunSqliteDatabase` as `SqliteDatabase` so the builder code is portable [index.bun.ts:SqliteDatabase]

## Side Effects

- Opens (and creates on demand) the SQLite database file named by `filename` when the layer is built [sqlite.ts:SqliteDatabase] [sqlite-bun.ts:BunSqliteDatabase]
- Opens a local libSQL file or a remote connection when the libSQL layer is built [libsql.ts:LibsqlDatabase]
- Registers the `Dialect` service in the Effect context as `sqliteDialect` for local libSQL or the remote telemetry-hook variant [libsql.ts:LibsqlDatabase] [dialect-libsql.ts:libsqlDialect]
- Enables WAL explicitly; the Bun driver also keeps its 5-second busy timeout default. Local libSQL gets an explicit busy timeout and foreign-key enforcement off [sqlite-bun.ts:BunSqliteDatabase] [pragmas.ts:withSqlitePragmas]
- libSQL remote setup is a network operation when the first migration or query runs; the preset itself does not probe the endpoint [libsql.ts:LibsqlDatabase]
- PostgreSQL opens one pooled connection during the readiness probe when the layer is built. The probe is a `SELECT 1`; the pool otherwise connects lazily [postgres.ts:PostgresDatabase]
- Building a PostgreSQL layer registers `postgresDialect`, so migrations, internal stores, and shared telemetry see the PostgreSQL capabilities without a second selection step [postgres.ts:PostgresDatabase]
- `PgliteDatabase` opens the embedded PostgreSQL 18.7 engine and takes the sibling lock before the engine starts. The factory creates no directory, lock, or driver import [pglite.ts:PgliteDatabase]
- `PgliteDatabase` creates PGlite itself and closes it with `closeTimeoutMs`, because the managed `PgliteClient.layer` uses a fixed 1 second close and cannot keep the lock when close hangs [pglite.ts:PgliteDatabase] [pglite-lock.ts:acquirePgliteLockEffect]
- `PgliteDatabase` supports `memory://` and omitted `dataDir` for ephemeral use. A missing `dataDir` logs a warning [pglite.ts:PgliteDatabase]

## PGlite operations

- Lock path is `<canonicalDataDir>.lock`, a sibling. The payload is versioned and contains the holder PID, host, instance, optional Linux identity fields, token, and acquisition time [pglite-lock.ts:PgliteLockPayload].
- One writer per canonical path. A second process or layer fails with `PgliteDataDirLockedError`. An unparseable lock is never deleted; it fails closed after `pendingGraceMs` [pglite-lock.ts:tryAcquirePgliteLock].
- `recoverStaleLock: "same-instance"` allows reclaim only on a confirmed local filesystem and only when the recorded PID is dead. An alive recorded PID is never reclaimed [pglite-lock.ts:staleVerdict].
- Close runs before lock release. A failed or timed-out close keeps the lock. Confirm the process is gone, then run `mira-pglite-unlock "<dataDir>" --force` [pglite.ts:closePglite].
- Recovery: read the startup error, confirm the holder is gone, run `mira-pglite-unlock "<dataDir>" --force`, inspect the `.stale.*` artifact, then start again [pglite-unlock.ts].
- A parent-directory backup must exclude `<dataDir>.lock`, `<dataDir>.lock.claim`, and `<dataDir>.lock.stale.*`, or remove them after restore. A restored database on a new path fails with `data-dir-mismatch`.
- The sibling lock must be on the same filesystem as `dataDir`. Mount a volume at a parent and set `dataDir` to a subdirectory. A data path on a different filesystem from its parent is rejected.
- One process, one host, one container per `dataDir`. Two live containers must not share an `instanceId`. A recreated container with a new hostname needs `--force`; a pinned identity still needs `--force` when the old PID is alive in the new container.
- Network filesystems, cloud-synced folders, UNC shares, and bind-mount aliases are unsupported. An unknown filesystem requires `allowUnsafeFilesystem` for development.
- For two processes on one host, use a SQLite preset or a PostgreSQL server. PGlite is single-process by construction.
- `relaxedDurability: true` can lose recent transactions on power loss. The default is false.
- `statementTimeoutMs` applies to the single PGlite session, including auto-migration statements. Leave it unset when `migrateAtStartup` is enabled unless the migration budget is understood.
- Dedicated telemetry is rejected for file-backed PGlite. Use `storage.mode: "shared"`, a real PostgreSQL server, or a different telemetry store. The flag is advisory; the lock is the boundary [telemetry/layer.ts:makeTelemetryLayer].
- `.mira-pglite-version` records `v`, engine, engine version, PostgreSQL version, `PG_VERSION`, Mira version, `createdAt`, and optional `pending`/`adoptedAt`. Writes are `wx` temp, fsync, rename, size-capped, and reject symlinks [pglite-version.ts:writePgliteMarker].
- A fresh empty directory initializes and writes the marker after boot. A #80-era markerless directory needs `allowUnmarkedAdopt: true` once. A marker without `PG_VERSION`, a pending marker, an unknown engine, a downgrade, or a different PostgreSQL major fails closed [pglite.ts:preflightMarker].
- `@electric-sql/pglite` int8 is parsed as `bigint` (OID 20), matching `@effect/sql-pg`; `normalizesBigintSeqId` converts it to the public decimal string [pglite.ts:pgliteParsers] [decode.ts:normalizeSeqId].
- `mira-pglite-backup` is offline and database-only. `backup` writes a temp dump and sidecar, verifies by loading the temp dump into a staging directory, then publishes. `restore` validates the sidecar checksum and versions, classifies the target, acquires the target lock, stages, journals every phase, and keeps `.previous-*` [pglite-backup.ts:backupPglite].
- Target classification refuses `postmaster.pid`, `standby.signal`, unrelated non-empty directories, and markerless existing targets. `.mira-restore-token` proves a swapped target came from the journal [pglite-backup.ts:classifyTarget].
- Restore journal phases are `prepared`, `staged`, `target-moved`, `swapping`, `swapped`, `verified`, `complete`, `rolling-back`, `failed`. Resume requires the canonical target lock, works without the dump or sidecar, and never deletes both target and previous [pglite-backup.ts:restorePglite].
- `verify` performs a staging load, not only a checksum check. A dump that cannot boot is never published. `version` never creates a directory [pglite-backup.ts:verifyPgliteDump].
- Backup dumps contain password hashes, session material, and the JWT secret. Keep them private, mode `0600`, and do not place them on shared storage. Uploads are outside the data directory and are not backed up.

## Version and packaging

- Tested with Node 24, Bun 1.4.2, `@effect/sql-libsql` 4.0.0, `@libsql/client` 0.18.0, local SQLite 3.45.1, and sqld `v0.24.33` (SQLite 3.47.0).
- PostgreSQL 15+ is the support policy; 17.12 is the validated version and the CI service image. `@effect/sql-pg` 4.0.0 is a runtime dependency. The driver is pure JavaScript and implements the wire protocol itself; there is no `pg` package [postgres.ts:PostgresDatabase].
- MySQL 8.4 and MariaDB 11.4.6+ are supported; 8.4.13 and 11.4.13 are the validated versions and CI images. `MysqlDatabase` parses the URL into the driver's non-URL options, because the URL branch ignores `poolConfig`. It exposes `maxConnections`, `connectionTTL`, `ssl`, `connectTimeout`, `disablePreparedStatements`, and `migrateAtStartup`, validates the URL and `maxConnections` synchronously, and runs a readiness probe that logs the engine version and database [mysql.ts:MysqlDatabase].
- `@effect/sql-mysql2` is a runtime dependency. `mysql2` remains transitive; the tests import it directly as a dev dependency. The `./mysql` entry mirrors `./postgres` and does not load the other presets.
- SQLite 3.35+ is required for `DROP COLUMN` and `RENAME COLUMN`. Both tested engines are above it.
- `@libsql/client` ships platform-native binaries. It is a direct dependency so the packed package pins the version; the dynamic import keeps it out of the root import graph.

## Verification

- Run: `pnpm --filter @gettersethya/mira test`
- Bun smoke: `bun run packages/bun-e2e/src/smoke.ts`
- libSQL remote e2e: `docker run --rm -d --name mira-libsql-sqld -p 18080:8080 ghcr.io/tursodatabase/libsql-server:v0.24.33`, then `MIRA_LIBSQL_E2E=1 pnpm --filter @gettersethya/mira exec vitest run tests/databases/libsql-sqld.e2e.test.ts`
- PostgreSQL e2e: `docker run --rm -d --name mira-pg-29 -e POSTGRES_PASSWORD=mira -e POSTGRES_DB=mira_test -p 55432:5432 postgres:17.12-alpine`, set `MIRA_TEST_POSTGRES_URL=postgres://postgres:mira@127.0.0.1:55432/mira_test`, then run the three `tests/databases/postgres*.e2e.test.ts` files plus `postgres-batch` and `postgres-shared` with `--no-file-parallelism`
- Bun PostgreSQL smoke: `bun run packages/mira/tests/databases/postgres-bun.e2e.ts`
- PGlite lock, path, preset, cross-process, CLI, and telemetry tests: `pnpm --filter @gettersethya/mira exec vitest run tests/databases/pglite-lock.test.ts tests/databases/pglite-path.test.ts tests/databases/pglite-preset.test.ts tests/databases/pglite-lock-cross.test.ts tests/databases/pglite-missing-peer.test.ts tests/bin/pglite-unlock.test.ts tests/telemetry/pglite-telemetry-guard.test.ts --no-file-parallelism`
- PGlite behavior, backup, marker, and seqid tests: `$env:MIRA_PGLITE_E2E = "1"` then `pnpm --filter @gettersethya/mira exec vitest run tests/databases/pglite.e2e.test.ts tests/databases/pglite-backup.e2e.test.ts tests/databases/pglite-seqid.test.ts tests/databases/pglite-version.test.ts --no-file-parallelism`
- PGlite parity: start PostgreSQL on 55432 and 55433, set `MIRA_TEST_POSTGRES_URL` and `MIRA_PGLITE_PARITY=1`, then run `tests/databases/pglite-parity.test.ts` against each URL with `--no-file-parallelism`
- Packed backup CLI: `pnpm pack:smoke`
- PGlite Bun smoke: `bun run packages/mira/tests/databases/pglite-bun.e2e.ts`
- PGlite Docker smoke: `MIRA_TEST_DOCKER=1 node scripts/pglite-docker-lock-smoke.ts`
- Typecheck: `pnpm --filter @gettersethya/mira typecheck`
