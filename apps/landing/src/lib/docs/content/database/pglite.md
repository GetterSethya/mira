PGlite runs PostgreSQL 18.7 inside your Node or Bun process, so an app needs no server, port, or connection URL. It suits tests, demos, and single-process deployments, and it takes a sibling lock on its data directory.

## At a glance

- One process per data directory. No pool, replication, or online migration. [Details](#limits)
- Needs the optional `@effect/sql-pglite` peer and runs PostgreSQL 18.7 in process.

## Single writer

```ts
import { PgliteDatabase } from "@gettersethya/mira"

.database(PgliteDatabase({ dataDir: "./data" }))
```

Install both driver packages in the app:

```bash
pnpm add @effect/sql-pglite @electric-sql/pglite
```

Omit `dataDir` or use `"memory://"` for an ephemeral database. One process may hold a `dataDir` at a time; the preset takes a sibling `<dataDir>.lock`, and a second process or layer fails with `PgliteDataDirLockedError`. After a crash, confirm the holder is gone and run `mira-pglite-unlock "<dataDir>" --force`. The data directory is local-filesystem only.

PGlite is single-threaded WASM with one connection, so a long query blocks the event loop and every request. A `BIGINT` `seqId` follows the PostgreSQL cursor rule and comes back as a decimal string. PGlite uses the PostgreSQL transaction migration model and inherits the PostgreSQL migration behavior.

The tested pair is `@effect/sql-pglite` 4.0.0 with `@electric-sql/pglite` 0.5.17 on PostgreSQL 18.7, on Node and Bun. The browser preset runs on IndexedDB; [browser storage](/docs/runtime/browser/storage/) owns its persistence, eviction, and Reset.

## Support

<!-- docs:matrix:start database-pglite -->
| Fact | PGlite (Node and Bun) | PGlite (browser) |
| --- | --- | --- |
| Status | Supported | Supported |
| Node | Supported | Not supported |
| Bun | Supported | Not supported |
| Browser | Not supported | Supported |
| Tested | `@electric-sql/pglite` 0.5.17; PostgreSQL 18.7 on Node and Bun | `@electric-sql/pglite` 0.5.17; PostgreSQL 18.7; IndexedDB on Chrome 158 |
| Install | Optional peers | Adapter only |
| Migrations at boot | Supported, transactional | Supported, transactional |
| Shared telemetry | Supported | Supported |
| Dedicated telemetry | Limited, memory only | Not supported |
| SQL rate-limit store | Supported, single process | Supported, single process |
| Cursor `seqId` type | decimal string | decimal string |
| Booleans | native `BOOLEAN` | native `BOOLEAN` |
| Delete result | `RETURNING` | `RETURNING` |
<!-- docs:matrix:end database-pglite -->

## Backup and restore

```bash
mira-pglite-backup backup ./data ./backup/data.gz
mira-pglite-backup verify ./backup/data.gz
mira-pglite-backup restore ./backup/data.gz ./restored --replace
```

`verify` proves the dump starts. `restore` stages, journals, and keeps the previous directory. The dump contains password hashes, session material, and the JWT secret, so keep it private (mode `0600`); uploads are not included.

A parent-directory backup must exclude `<dataDir>.lock`, `<dataDir>.lock.claim`, and `<dataDir>.lock.stale.*`. Cross-major PostgreSQL upgrades use a logical export and import into a new database.

## Limits

There is no connection pool, no replication, no high availability, and no online migration. No extensions are exposed. A long query blocks the event loop and every request because the engine is single-threaded WASM with one connection.

A dedicated telemetry database is refused on a file-backed `dataDir`, because a second instance on the same directory is unsafe. Use shared storage or `memory://`. PGlite is not a substitute for a PostgreSQL server at scale; use [PostgreSQL](/docs/database/postgresql/) for concurrency, pooling, and replicas.

## Continue

- [PostgreSQL](/docs/database/postgresql/): the server backend for concurrent processes.
- [Migrations](/docs/database/migrations/): boot migration, destructive work, and dialect differences.
- [Storage](/docs/operations/storage/): uploads, local disk, and S3-compatible storage.
