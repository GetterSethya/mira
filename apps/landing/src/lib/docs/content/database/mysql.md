MySQL 8.4+ and MariaDB 11.4.6+ run on the same `MysqlDatabase` preset on Node and Bun. The engines commit DDL implicitly, so migrations are guarded per statement, and the runtime and migration roles need different grants.

## At a glance

- Requires MySQL 8.4+ or MariaDB 11.4.6+. A single-role deployment needs the union of the runtime and migration grants. [Details](#roles-and-grants)
- MySQL 8.0 through 8.3 and MariaDB before 11.4.6 fail at boot.
- DDL commits implicitly, so a failed plan can leave partial schema for the next boot.

## Connect MySQL

```ts
import { Redacted } from "effect"
import { MysqlDatabase } from "@gettersethya/mira"

.database(MysqlDatabase({
  url: Redacted.make(process.env.MYSQL_URL ?? ""),
  maxConnections: 20,
  connectionTTL: "30 seconds",
  ssl: true,
  connectTimeout: "5 seconds",
  disablePreparedStatements: false
}))
```

`MysqlDatabase` runs MySQL 8.4+ and MariaDB 11.4.6+ on Node and Bun through `@effect/sql-mysql2` 4.0.0. 8.4.13 and 11.4.13 are the validated versions and CI targets. MariaDB 11.4.6 is the floor because earlier 11.4 patches lack the `utf8mb4_0900_*` collations or alias them to a PAD-space collation.

The URL is `Redacted` and is not logged. The preset parses the standard `mysql://user:password@host:3306/database` shape into the driver's non-URL options, so `ssl`, `connectTimeout`, and `disablePreparedStatements` reach the pool. Query parameters are not forwarded. `connectionTTL` is the pool idle setting, not a maximum connection age. `maxConnections` defaults to 10.

The preset validates the URL and `maxConnections` synchronously and runs a readiness probe that logs the engine version and database at boot, never credentials.

## Support

<!-- docs:matrix:start database-mysql -->
| Fact | MySQL 8.4+ | MariaDB |
| --- | --- | --- |
| Status | Supported | Supported |
| Node | Supported | Supported |
| Bun | Supported | Supported |
| Browser | Not supported | Not supported |
| Tested | 8.4.13 tested; 8.4+ supported | 11.4.13 tested; 11.4.6+ supported |
| Install | Bundled | Bundled |
| Migrations at boot | Supported, statement model | Supported, statement model |
| Shared telemetry | Supported | Supported |
| Dedicated telemetry | Supported, separate database | Supported, separate database |
| SQL rate-limit store | Supported, row-locked | Supported, row-locked |
| Cursor `seqId` type | number, string above 2^53 | number, string above 2^53 |
| Booleans | `0`/`1` | `0`/`1` |
| Delete result | `affectedRows` | `affectedRows` |
<!-- docs:matrix:end database-mysql -->

## Schema notes

MySQL stores `seqId` as `BIGINT AUTO_INCREMENT`, booleans as `tinyint(1)`, `Field.number()` as `DOUBLE`, and timestamps as text. Keyed text is `VARCHAR(n)` with the binary `utf8mb4_0900_bin` collation. A `seqId` above 2^53 comes back as a decimal string; pass it back unchanged as a cursor.

Table, column, view, and index-field names over 64 code points fail preflight; generated index names are truncated with an FNV-1a suffix. Rate-limit buckets over 512 code points are rejected.

## Roles and grants

The runtime and migration roles have different grants. A minimal deployment separates them:

```sql
-- Runtime role: app DML plus the idempotent internal-store bootstrap DDL.
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON mira.* TO 'mira_app'@'%';

-- Migration role: everything above plus destructive and view DDL.
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, CREATE VIEW, SHOW VIEW
  ON mira.* TO 'mira_migrator'@'%';

-- Dedicated telemetry database, if used.
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON mira_logs.* TO 'mira_app'@'%';
```

The runtime role must keep `CREATE`, `ALTER`, and `INDEX` because the internal config, token, rate-limit, auth-challenge, and cron stores re-run their guarded bootstrap on every boot. The default `migrateAtStartup: true` also runs collection migrations, so a single-role deployment needs the migration grants too. Use `mira_migrator` for `Migrator` and `mira_app` for the server only when `migrateAtStartup: false`.

If one role runs both the server and `migrateAtStartup: true`, grant the union:

```sql
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, CREATE VIEW, SHOW VIEW
  ON mira.* TO 'mira'@'%';
```

The dialect does not enable `NO_BACKSLASH_ESCAPES`; user data is always bound. Request-path locking reads use `FOR UPDATE` inside a short transaction, and the store retries once on `1205`/`1213`. The bootstrap sets a five-second lock-wait timeout for its own connection and restores both session values before the connection returns to the pool.

## Statement migrations

MySQL commits DDL implicitly, so migrations use the statement model. `Migrator.migrate` reserves one connection, takes a session-scoped `GET_LOCK`, applies catalog-guarded statements outside a transaction, verifies the catalog, and writes metadata last. A failed plan can leave partial DDL; the next boot resumes from the catalog and the stored schema.

`plan` and `status` check `information_schema` instead of bootstrapping tables, so a dry run does not mutate the database. Both fail with `MigrationBusyError` while another migration holds the lock.

`migrateAtStartup: false` skips collection migrations only. The internal stores still run idempotent DDL at boot, so the runtime role needs `CREATE`, `ALTER`, and `INDEX` on the app database. The bootstrap sets a five-second metadata-lock timeout on its connection. The [migrations page](/docs/database/migrations/) owns the destructive gate and the shared step order.

## Continue

- [Migrations](/docs/database/migrations/): destructive work, dialect differences, and moving from SQLite.
- [Collections](/docs/core/collections/): fields, defaults, and indexes that the schema notes describe.
- [Configuration](/docs/operations/configuration/): the builder, `_config`, and rate limits.
