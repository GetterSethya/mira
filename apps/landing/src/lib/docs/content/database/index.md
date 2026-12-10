Pick the database your app runs on, then pass one preset to `.database(...)`. This page compares the supported backends, the version floors, and the packages each one needs.

## At a glance

- PGlite is single-writer. MySQL and MariaDB need 8.4+ and 11.4.6+. Browser presets are limited. [Choose a database](#choose-a-database)
- Every server backend except PGlite is bundled with `@gettersethya/mira`.

## Choose a database

```ts
import { SqliteDatabase } from "@gettersethya/mira"

.database(SqliteDatabase({ filename: "./mira.db" }))
```

Swap the preset and keep the `.database(...)` step. The table gives the runtime, the version floor, and the page that owns the options.

| Database | Good for | Version floor | Details |
|---|---|---|---|
| SQLite | Local development and tests in one file on Node or Bun. | Bundled; local SQLite 3.45.1 tested | [SQLite](/docs/database/sqlite/) |
| libSQL and Turso | Turso, sqld, and embedded replicas over libSQL. | Bundled driver; `@libsql/client` 0.18.0 tested | [libSQL and Turso](/docs/database/libsql/) |
| PostgreSQL | Production servers that need pooling, concurrency, and transactional migrations. | 15+; 17.12 validated and CI target | [PostgreSQL](/docs/database/postgresql/) |
| PGlite | Tests, demos, and one-process apps with no database server. | PostgreSQL 18.7 in process | [PGlite](/docs/database/pglite/) |
| MySQL | Production servers on MySQL. | 8.4+; 8.4.13 validated | [MySQL and MariaDB](/docs/database/mysql/) |
| MariaDB | Production servers on MariaDB. | 11.4.6+; 11.4.13 validated | [MySQL and MariaDB](/docs/database/mysql/) |
| SQLite WASM (browser) | In-tab apps on OPFS with no network listener. | Browser only; Chrome 158 tested | [SQLite WASM](/docs/database/sqlite-wasm/) |

PostgreSQL, MySQL, MariaDB, and libSQL drivers need a raw TCP or TLS socket, so they do not run in the browser. The browser gets SQLite WASM on OPFS and PGlite on IndexedDB, both local-first with the origin as the trust boundary. The [SQLite WASM](/docs/database/sqlite-wasm/) and [PGlite](/docs/database/pglite/) pages own those presets.

## Install a preset

Install the base package once. It bundles SQLite, libSQL, PostgreSQL, and the MySQL driver:

```install
pnpm add @gettersethya/mira effect@4.0.0
```

PGlite needs its optional peers in the app:

```bash
pnpm add @effect/sql-pglite @electric-sql/pglite
```

`@electric-sql/pglite` is a dependency of `@effect/sql-pglite`; add the engine explicitly for the Node preset or when your bundler cannot resolve the transitive package. The browser SQLite WASM preset needs `@effect/sql-sqlite-wasm` and its `@effect/wa-sqlite` peer, plus the `wa-sqlite.wasm` asset.

On Bun, import the same preset names from `@gettersethya/mira/bun`. `BunSqliteDatabase` is the native SQLite one; `PostgresDatabase`, `PgliteDatabase`, and `MysqlDatabase` keep the same builder shape. Each preset page lists its own tested versions.

## Continue

- [SQLite](/docs/database/sqlite/): local files on Node and Bun.
- [libSQL and Turso](/docs/database/libsql/): Turso, sqld, and embedded replicas.
- [SQLite WASM](/docs/database/sqlite-wasm/): the browser-only preset on OPFS.
- [PostgreSQL](/docs/database/postgresql/): pooled connections and transactional migrations under an advisory lock.
- [Migrations](/docs/database/migrations/): boot behavior, destructive work, and dialect differences.
