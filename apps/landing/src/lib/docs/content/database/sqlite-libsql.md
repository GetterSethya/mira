SQLite is the zero-setup backend for local development and tests, and libSQL runs the same dialect over Turso, sqld, or an embedded replica. Pick the preset that matches where the database lives.

## SQLite preset

```ts
import { SqliteDatabase, Mira, NodePlatform } from "@gettersethya/mira"

Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "data.db" }))
```

`SqliteDatabase({ filename })` wires the Node SQLite client and `sqliteDialect`. On Bun, import `BunSqliteDatabase` from `@gettersethya/mira/bun`; it pairs native Bun SQLite with the same dialect and builder. SQLite is bundled with `@gettersethya/mira`, and the tested set is Node 24, Bun 1.4.2, and local SQLite 3.45.1.

Use `":memory:"` for tests. A file database creates the file and runs boot migration before the server binds. Tables, indexes, and view collections all come from the collection schemas; see [collections](/docs/core/collections/).

## libSQL, Turso, and replicas

```ts
import { LibsqlDatabase, TursoDatabase } from "@gettersethya/mira"
import { Redacted } from "effect"

LibsqlDatabase({ url: "file:./mira.db" })

LibsqlDatabase({
  url: "libsql://your-db.turso.io",
  authToken: Redacted.make(process.env.TURSO_AUTH_TOKEN ?? "")
})

LibsqlDatabase({
  url: "file:./replica.db",
  syncUrl: "libsql://your-db.turso.io",
  authToken: Redacted.make(process.env.TURSO_AUTH_TOKEN ?? ""),
  syncInterval: 60
})
```

`LibsqlDatabase` runs libSQL on Node and Bun, and `TursoDatabase` is an alias. A `file:` URL is local, `libsql://` is remote Turso or sqld, and `syncUrl` turns the preset into an embedded replica. `authToken` is a `Redacted` value.

The tested set is `@effect/sql-libsql` 4.0.0, `@libsql/client` 0.18.0, and sqld `v0.24.33` on SQLite 3.47.0. The driver loads only when the preset is built, so importing `@gettersethya/mira` does not load the native addon. `@libsql/client` ships platform-native binaries, and the preset is available on Node and Bun.

A remote URL with `synchronous`, a remote URL with `syncUrl`, or a plain local URL with `authToken` fails at construction. `syncUrl` sets `migrateAtStartup: false`, so migrate the primary, sync the replica, then start the app. Mira does not call `sync()` and does not claim read-your-writes across a replica.

## Support

<!-- docs:matrix:start database-sqlite-libsql -->
| Fact | SQLite | libSQL / Turso |
| --- | --- | --- |
| Status | Supported | Supported |
| Node | Supported | Supported |
| Bun | Supported | Supported |
| Browser | Not supported | Not supported |
| Tested | Bundled; tested on Node 24 and Bun 1.4.2 | `@libsql/client` 0.18.0; sqld v0.24.33 |
| Install | Bundled | Bundled |
| Migrations at boot | Supported, table rebuild | Supported, table rebuild |
| Shared telemetry | Supported | Supported |
| Dedicated telemetry | Supported | Supported |
| SQL rate-limit store | Supported, single node | Supported, single node |
| Cursor `seqId` type | number | number |
| Booleans | `0`/`1` | `0`/`1` |
| Delete result | `RETURNING` | `RETURNING` |
<!-- docs:matrix:end database-sqlite-libsql -->

## Pragmas and limits

Local libSQL applies WAL, an optional `synchronous` mode, `busy_timeout=5000`, and `foreign_keys=OFF`. Remote libSQL applies no writable pragmas because sqld rejects them.

The support table records the boolean, cursor, delete-result, and rate-limit behavior. The write transaction serializes its own DDL, so run migrations on one instance or as a deploy step for a remote deployment.

A table change rebuilds the table instead of altering it in place, and a rebuild that would break an untracked dependent view fails preflight. The [migrations page](/docs/database/migrations/) owns the step order, the destructive gate, and the view probes.

## Continue

- [PostgreSQL](/docs/database/postgresql/): move to a server with pooling, concurrency, and an advisory lock.
- [Migrations](/docs/database/migrations/): boot migration, destructive work, and the dialect differences.
- [Collections](/docs/core/collections/): the definitions that produce the tables and views.
