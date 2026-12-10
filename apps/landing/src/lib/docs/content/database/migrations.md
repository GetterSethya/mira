Mira diffs your collection definitions against the stored schema at boot and applies the difference before the server serves. This page covers the plan, the destructive gate, and what each dialect can express.

## At a glance

- Destructive changes need `allowDestructive: true`. MySQL commits DDL as it runs. [Destructive changes](#destructive-work)
- A failed migration stops the boot.
- SQLite and libSQL rebuild tables; PostgreSQL and PGlite run one transaction.

## Boot migration

```ts
import { LocalFileStorage, Mira, NodePlatform, SqliteDatabase } from "@gettersethya/mira"

Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "./mira.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Posts])
  .migrations({ allowDestructive: false, logLevel: 2 })
  .build()
  .serve()
```

Auto-migration runs during layer initialization, before any request, and a failed migration stops the boot. It bootstraps two system tables:

- `_collections` stores each collection's name, JSON schema, and update timestamp.
- `_migrations` stores one row per applied plan with an id, name, steps JSON, and timestamp.

The desired schema is diffed against `_collections`. On PostgreSQL, the system-table bootstrap, stored-schema read, diff, render, and validation all run inside the migration transaction, after the dialect's migration setup statements and before any plan DDL. On SQLite and libSQL the same work runs inside the transaction, and an impossible plan fails before any DDL reaches the driver. Applied plans commit with their `_migrations` row, and only then is `_collections` upserted.

MySQL and MariaDB use the statement model instead: DDL commits implicitly, the catalog is verified before metadata is written, and a failed plan can leave partial DDL for the next boot to resume. `plan` and `status` bootstrap the system tables on transaction-model dialects and therefore need write permission on first use; the MySQL statement model checks `information_schema` instead.

`logLevel` sets the verbosity of the boot migration log. `allowDestructive` is the gate that [Destructive work](#destructive-work) describes.

## Destructive work

`allowDestructive` gates data-losing work: dropped tables and columns always qualify, and an `alterColumn` qualifies only on a type change or `nullable` to `NOT NULL`. Nullability relaxation and default changes are safe. With the flag off the whole plan is skipped and each destructive step is logged. Removed collections drop only with the flag on.

A new column, a nullable-to-`NOT NULL` default, or a type change on a single-field unique index is rejected before any table copy. Removing a default without `required: false` makes the field required, which is a destructive change.

Adding or changing only a default on an existing collection is non-destructive: SQLite rebuilds the table, PostgreSQL changes the default in place, and MySQL or MariaDB modifies the column, using `ALGORITHM=COPY, LOCK=SHARED` for a text column.

On SQLite and libSQL, a `dropColumn` plan with tracked views drops the views that depend on the changed table in reverse dependency order, applies the column change, recreates the desired views in dependency order, and validates their declared properties plus `seqId` with a `LIMIT 0` probe. If a view query or declared property still names the dropped column, the probe fails and the whole plan rolls back.

## Dialect differences

| Family | Plan model | Column change | View behavior |
|---|---|---|---|
| SQLite, libSQL, SQLite WASM | One write transaction; table rebuild for a column type, nullability, or default change | Scratch table, row copy, `sqlite_sequence` high-water mark, drop and recreate, copy back, restore indexes | `sqlite_master` scan inside the transaction, named preflight failures, and `LIMIT 0` probes on every connected surviving view |
| PostgreSQL, PGlite | One transaction with `READ COMMITTED` and `pg_advisory_xact_lock` | `ALTER COLUMN TYPE ... USING` in place | No `pg_catalog` scan; an untracked dependent view fails at the statement, and a desired view name that exists outside Mira fails `CREATE VIEW` |
| MySQL, MariaDB | Statement model with implicit DDL commits | Catalog-guarded `MODIFY COLUMN` outside a transaction; metadata written last | `information_schema` checks; a failed plan can leave partial DDL for the next boot |

The abstract step order is global: drop views, drop indexes, table changes, create indexes, create views. Synthesized view drops and creates follow the plan's dependency order, and synthesized validations run after the DDL.

A table rebuild on SQLite copies existing rows through `COALESCE(column, default)` when a column becomes `NOT NULL` with a default. A new `NOT NULL` column without a default gets a synthetic `DEFAULT ''` or `0`. No `PRAGMA legacy_alter_table` is emitted, so the same rebuild works on local SQLite and remote libSQL.

Name limits differ: table, column, view, and index-field names over 63 bytes fail preflight on PostgreSQL, and over 64 code points on MySQL and MariaDB. Generated index names over the limit are truncated with an FNV-1a suffix.

On PostgreSQL, `migrate` takes a transaction-scoped advisory lock, so concurrent replicas serialize instead of racing `CREATE TABLE`. On SQLite and libSQL the write transaction serializes its own DDL; for a remote deployment, run migrations on one instance or as a deploy step. `plan` and `status` take a non-blocking preview lock on PostgreSQL and fail with `MigrationBusyError` rather than waiting behind a migration.

## Moving from SQLite to PostgreSQL

There is no built-in SQLite-to-PostgreSQL data migration. Move the rows with a dump and `COPY` (or an export and import tool), then start the app against the new database and let collection migrations create the schema.

- Booleans move from SQLite `0`/`1` to native `BOOLEAN`.
- Timestamps stay `TEXT`; Mira does not convert them to `timestamptz`.
- `seqId` identity values restart at the new database's sequence, so do not assume the old SQLite row numbers carry over. Use `id` for application references.
- Password hashes copy unchanged. A Node-written `scrypt$...` row verifies on PostgreSQL because password hashing is in the app layer, not the database.
- Reverting the builder configuration does not copy PostgreSQL data back. Rows written after cutover stay in PostgreSQL, so plan an export and import if you need to return to SQLite.

## Continue

- [SQLite](/docs/database/sqlite/): the table-rebuild dialect and its pragmas.
- [libSQL and Turso](/docs/database/libsql/): remote primaries and embedded replicas on the same dialect.
- [PostgreSQL](/docs/database/postgresql/): the advisory lock, the cursor rule, and the deploy job.
- [MySQL and MariaDB](/docs/database/mysql/): statement migrations, roles, and grants.
- [Collections](/docs/core/collections/): defaults, required fields, and indexes that shape a plan.
