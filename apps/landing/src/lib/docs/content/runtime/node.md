Run the default Mira app on Node with the package-root entry point, `NodePlatform`, and the Node SQLite preset. Your collections and builder stay the same when you move to Bun later.

## At a glance

- Node 20 or newer, tested on 24, is the default server path. [When to choose Node](#when-to-choose-node)
- Passwords are `scrypt$<salt>$<hash>` rows, so a later move to Bun needs no password reset. [When to choose Node](#when-to-choose-node)

## Quick start

```install
pnpm add @gettersethya/mira effect@4.0.0
```

Import the Node presets from the package root:

```ts
import { BaseCollection, Field, LocalFileStorage, Mira, NodePlatform, SqliteDatabase } from "@gettersethya/mira"

const Posts = BaseCollection.define("posts", {
  title: Field.text({ required: true })
})

Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "data.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Posts])
  .build()
  .serve()
```

Four builder steps are required before `build()` exists: `platform`, `database`, `storage`, and `collections`. Email, rate limits, rules bindings, crons, telemetry, CORS, and migration options are optional steps on the same builder.

Auto-migration runs while the layer graph initializes, so the plan completes before the server binds. `serve()` accepts an optional `port` and `maxPortAttempts` (default 10); on a busy port it retries upward and reports the bound port to `AppConfig`, keeping `applicationUrl` accurate. `NodePlatform.runMain` hands the effect to `NodeRuntime.runMain`, so the Node runtime owns process lifecycle and signal handling for `serve()`.

The package root is the Node entry point. It also resolves the Bun entry under Bun, so an import from `@gettersethya/mira` follows the runtime you actually run it on; Node and bundlers that do not know the `bun` condition keep the Node entry.

## What Node gives you

`NodePlatform` assembles the Node service implementations behind the same builder interfaces, so app code does not change between runtimes:

- **Filesystem and path.** `NodeFileSystem` and `NodePath` from `@effect/platform-node`, behind the file services that `LocalFileStorage` and the storage adapters use.
- **HTTP server.** `NodeHttpServerFactoryLayer` creates the server with `node:http` and serves it through `@effect/platform-node`, so `serve()` binds a real HTTP listener on the chosen port.
- **Randomness and hashing.** `NodeCryptoLayer` uses `node:crypto` `randomBytes` and `randomUUID`. The `sha256Base64Url`, `hmacSha256Base64Url`, and `hmacSha256Base64` helpers run on WebCrypto (`crypto.subtle`) on Node, byte-identical to the native Bun path.
- **Passwords.** `NodeAuthServiceLayer` hashes new passwords with async `node:crypto` scrypt, stored as `scrypt$<salt>$<hash>`, and never flags a row for rehash. Node has no Argon2id verifier, which is why the direction of a later move matters below.
- **Images.** `NodePlatform.thumbnailLayer` is the lazy Photon backend (`ThumbnailServicePhotonLive`, from `@cf-wasm/photon/node`). The WASM module loads only when the layer is built, so apps without file fields do not pay for it, and Photon covers every resize spec on Node. There is no native image backend equivalent to `Bun.Image`.
- **Email.** `NodeMailTransportLayer` provides SMTP through `nodemailer`, and it is merged into the Node platform layer.

`NodeRuntime` is re-exported from the package root for custom entry points that need the Node main loop without importing `@effect/platform-node` themselves.

## Database presets

The Node entry exports the SQLite, libSQL, PostgreSQL, PGlite, and MySQL presets. See [SQLite](/docs/database/sqlite/), [libSQL and Turso](/docs/database/libsql/), [PostgreSQL](/docs/database/postgresql/), [PGlite](/docs/database/pglite/), and [MySQL](/docs/database/mysql/) for the shared preset options.

- **SQLite.** `SqliteDatabase({ filename })` pairs the `@effect/sql-sqlite-node` client with `sqliteDialect`, so migrations, `_config`, `_auth_challenges`, `_revoked_tokens`, and `_rate_limits` use the same SQL as the other SQLite presets. The file is created on demand when the layer is built, WAL is enabled explicitly as the connection opens, and `":memory:"` selects an ephemeral test database. Omit `synchronous` to keep the driver default (`FULL`); `NORMAL` stays durable across process crashes but can lose recent transactions on power loss, and `OFF` is unsafe for production. Treat a file-backed database as single-process in the default local deployment: one app process owns the named file, so run one instance per file and move to a server database when several instances must share one database.
- **libSQL.** `LibsqlDatabase` and its alias `TursoDatabase` work on Node. Local files apply WAL, `busy_timeout=5000`, `foreign_keys=OFF`, and an optional `synchronous` mode; remote libSQL skips writable pragmas because sqld rejects them.
- **PostgreSQL.** `PostgresDatabase` runs PostgreSQL 15+ through `@effect/sql-pg`; 17.12 is the validated version. It runs a `SELECT 1` readiness probe at boot and supports `maxConnections`, `idleTimeout`, `prepare`, `ssl`, and `migrateAtStartup`. Set `prepare: false` for a statement-mode pooler such as PgBouncer.
- **PGlite.** `PgliteDatabase` runs PostgreSQL 18.7 inside the Node process. Install both optional peers in the app with `pnpm add @effect/sql-pglite @electric-sql/pglite`, then pass `PgliteDatabase({ dataDir })`. Omit `dataDir` or use `"memory://"` for an ephemeral database. One process holds a `dataDir` at a time through a sibling lock; a second process fails with `PgliteDataDirLockedError`. For a file-backed `dataDir`, telemetry must use shared storage.
- **MySQL and MariaDB.** `MysqlDatabase` runs MySQL 8.4+ and MariaDB 11.4.6+ through `@effect/sql-mysql2`; 8.4.13 and 11.4.13 are the validated versions. It supports `maxConnections`, `connectionTTL`, `ssl`, `connectTimeout`, `disablePreparedStatements`, and `migrateAtStartup`.

Telemetry is driver-neutral on Node: keep a dedicated telemetry database with `SqliteDatabase` or use shared storage when a second connection is impossible. Console telemetry is the default and has no SQLite dependency. Add `logCleanupCronDef` to `.crons([...])` to retain persisted logs and spans.

The tested set is Node 24 with `effect@4.0.0` and the 4.0.0 platform and SQL packages, local SQLite 3.45.1, `@libsql/client` 0.18.0, and `@electric-sql/pglite` 0.5.17.

## When to choose Node

Choose Node when you want the default tested server path: a real HTTP listener with local or S3 storage, thumbnails, SMTP email, and the dashboard plugin, on Node 20 or newer.

- **Choose Bun instead** when you want the same builder with native Bun services: `Bun.Image` thumbnails, Argon2id password hashing, `bun:sqlite`, synchronous native SHA-256 and HMAC helpers, and generated UUIDv7 values. See the [Bun runtime](/docs/runtime/bun/).
- **Choose the browser instead** only when the app must run local-first inside one Chromium tab and keep data on the device, with no listener and the origin as the trust boundary. See the [Browser runtime](/docs/runtime/browser/).

The migration direction matters for passwords:

- **Node to Bun** works without a password reset. Legacy `scrypt$<salt>$<hash>` rows verify on Bun, and a successful login upgrades the row to Argon2id on a best-effort basis.
- **Bun to Node** is not automatic. The Node platform has no Argon2id verifier, so it fails closed on `$argon2id$...` rows and those users cannot log in until they reset their password or the database moves back to Bun.
- **Bidirectional portability** needs `BunPortablePlatform` on the Bun side instead of `BunPlatform`. It keeps every other native Bun layer but hashes new passwords with the shared scrypt implementation, so both runtimes can verify them.

Database files themselves move with the preset: the SQLite dialect and SQL are the same on both runtimes, and a Node-written `scrypt$<salt>$<hash>` row verifies on Bun because password hashing lives in the app layer, not the database.

## Continue

- [Runtime overview](/docs/runtime/): the decision table for Node, Bun, and the browser.
- [Bun runtime](/docs/runtime/bun/): the Bun entry point, native services, and password behavior when you move between runtimes.
- [Browser runtime](/docs/runtime/browser/): the local-first in-tab backend when you do not need a server process.
- [Databases](/docs/database/): SQLite and libSQL, PostgreSQL, PGlite, and MySQL presets for Node and Bun.
- [Configuration](/docs/operations/configuration/): ports, the `_config` table, and storage settings shared by both server runtimes.
