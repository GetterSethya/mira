SQLite is the zero-setup local backend for development and tests. One Mira process writes to one file on Node or Bun, so pick this preset when the database lives next to the app.

## SQLite preset

```ts
import { SqliteDatabase, Mira, NodePlatform } from "@gettersethya/mira"

Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "data.db" }))
```

`SqliteDatabase({ filename })` wires the Node SQLite client (`@effect/sql-sqlite-node`) and `sqliteDialect`. SQLite is bundled with `@gettersethya/mira`. The tested set is Node 24 and local SQLite 3.45.1, and SQLite 3.35 or newer is required because migrations use `DROP COLUMN` and `RENAME COLUMN`.

Use `":memory:"` for tests. A file database creates the file when the layer builds and runs boot migration before the server binds. Tables, indexes, and view collections all come from the collection schemas; see [collections](/docs/core/collections/).

## On Bun

```ts
import { BunPlatform, BunSqliteDatabase, Mira } from "@gettersethya/mira/bun"

Mira.builder()
  .platform(BunPlatform)
  .database(BunSqliteDatabase({ filename: "data.db" }))
```

On Bun, import `BunSqliteDatabase` from `@gettersethya/mira/bun`. It pairs native Bun SQLite (`bun:sqlite` through `@effect/sql-sqlite-bun`) with the same `sqliteDialect`, so migrations and the internal tables use the same SQL as the Node preset. Tested with Bun 1.4.2. The Bun entry also exports the preset as `SqliteDatabase`, so the Node example keeps working after the import changes. The [Bun page](/docs/runtime/bun/) covers the runtime differences that sit around the database, such as password hashing.

## Pragmas and limits

The local presets enable WAL explicitly when the connection opens, instead of relying on a driver default. A `":memory:"` database reports `memory` and cannot use WAL, so the pragma is a no-op there. The Bun driver keeps its 5-second busy timeout.

`synchronous` is optional on both presets. Omit it and the driver default (`FULL`) stays in effect. `"NORMAL"` fsyncs at checkpoints in WAL mode: durable across process crashes, but a power loss can lose the most recent transactions while the file stays consistent. `"OFF"` skips fsync entirely and can lose data or corrupt the database on power loss, so never use it in production.

Treat one file as a single-process writer deployment: run one Mira process against a given `filename`. WAL lets readers run alongside the writer, but the preset is for one host and one file, not a database several app processes coordinate around. When several processes or hosts must share a database, use [libSQL and Turso](/docs/database/libsql/) or [PostgreSQL](/docs/database/postgresql/) instead.

This page owns the shared SQLite dialect facts that libSQL also uses. The support block below records the boolean, cursor, delete-result, and rate-limit behavior for both. A table change rebuilds the table instead of altering it in place, and a rebuild that would break an untracked dependent view fails preflight. The [migrations page](/docs/database/migrations/) owns the step order, the destructive gate, and the view probes.

## Support

::: support database-sqlite-libsql
:::

## Continue

- [libSQL and Turso](/docs/database/libsql/): remote primaries and embedded replicas on the same dialect.
- [Migrations](/docs/database/migrations/): boot migration, destructive work, and the dialect differences.
- [Collections](/docs/core/collections/): the definitions that produce the tables and views.
- [Databases](/docs/database/): compare every preset before you pick one.
