Run the same Mira builder on Bun with native filesystem, HTTP, SQLite, hashing, and images. Only the platform and database presets change; your collections stay as they are.

## At a glance

- Requires Bun 1.3.14 or newer, tested on 1.4.2, because `Bun.Image` backs the native thumbnail path. [Details](#moving-between-runtimes)
- Bun writes Argon2id passwords by default, so a Bun to Node move needs care before you switch.

## Quick start

```install
bun add @gettersethya/mira effect@4.0.0
```

Install the same packages you would on Node. `@gettersethya/mira` includes the Bun presets; there is no separate package. Import the Bun presets from the Bun entry so TypeScript sees the Bun declarations, and import collection builders from the server root:

```ts
import { BunPlatform, BunSqliteDatabase, LocalFileStorage, Mira } from "@gettersethya/mira/bun"
import { BaseCollection, Field } from "@gettersethya/mira"

const Posts = BaseCollection.define("posts", {
  title: Field.text({ required: true })
})

Mira.builder()
  .platform(BunPlatform)
  .database(BunSqliteDatabase({ filename: "./data.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Posts])
  .build()
  .serve()
```

Run it with `bun run src/index.ts`. `BunPlatform.runMain` hands the effect to `BunRuntime.runMain`, so `serve()` uses Bun signal and shutdown handling. `BunPlatform` checks `Bun.version` when the layer builds and fails with a clear error on older runtimes.

### Import paths

| Import | Runtime |
|---|---|
| `@gettersethya/mira/bun` | Explicit Bun entry. Use this for TypeScript so you get the Bun declarations. |
| `@gettersethya/mira` | Resolves the `bun` export condition under Bun and the Node entry everywhere else. |

The root condition is a convenience. Bun resolves `bun` before `default`; Node and bundlers that do not know the condition keep the Node entry. TypeScript only sees the Bun declarations from the root when `moduleResolution` is `bundler` and `customConditions` includes `bun`. Otherwise import from `@gettersethya/mira/bun`.

## Native services

Native Bun services, selected by `BunPlatform` so app code does not change:

- `BunHttpServer` through `HttpServerFactory`, `BunFileSystem` and `BunPath`, and `BunRuntime.runMain`.
- `@effect/sql-sqlite-bun` on `bun:sqlite`.
- `Bun.CryptoHasher` for SHA-256 and HMAC-SHA-256, including rate-limit keys and the per-request `pwf` credential binding. `sha256Base64Url`, `hmacSha256Base64Url`, and `hmacSha256Base64` run synchronously and natively; Node and edge runtimes keep the byte-identical WebCrypto fallback.
- `Bun.password` for Argon2id password hashing and verification.
- `Bun.randomUUIDv7()` for generated UUIDs, falling back to `crypto.randomUUID()` (v4) when the runtime does not expose it.
- `Bun.Image` for `contain` and `fill` thumbnail resizing and JPEG, PNG, and WebP encoding. `Bun.Image` has no centre-crop operation, so `cover` (the default) uses Photon, and a native failure also falls back to Photon instead of failing the request. A header parser enforces a 64-megapixel budget before either backend decodes pixels.

Reused layers stay Node-compatible: `node:crypto` async `scrypt` verifies only legacy `scrypt$<salt>$<hash>` password rows, `nodemailer` handles SMTP over Bun native `node:net` and TLS, and `@cf-wasm/photon` covers `cover` thumbnails as the image fallback. The dashboard plugin, rate limiter, auth flows, and storage adapters are unchanged.

**Passwords.** `BunAuthServiceLayer` hashes new passwords with `Bun.password` using OWASP-recommended Argon2id parameters (19 MiB, 2 iterations), stored as `$argon2id$v=19$...`. Verification auto-detects the encoded algorithm. A successful login upgrades a legacy `scrypt$...` row to Argon2id on Bun; the upgrade is best-effort, so a failed rehash still logs the user in with the old row.

**Login rate limiting.** Password login consumes two budgets before the user lookup: 100 attempts per IP and 10 per submitted recipient in a 15-minute window. Unknown addresses are charged too, so the endpoint is not an account-enumeration oracle. A store failure fails closed with `503 rate_limit_unavailable`. Override the limits with `.rateLimits({ authPolicies })`.

**Images.** `ThumbnailServiceBunLive` uses `Bun.Image` for `contain` and `fill` off the JavaScript thread, encoded back to the input MIME type (JPEG quality 80). Use `makeThumbnailServiceBunLive({ maxPixels, allowPhotonFallback })` for a different pixel budget or a strict no-fallback layer.

## Database presets

The Bun entry exports the same preset names as Node. See [SQLite and libSQL](/docs/database/sqlite-libsql/), [PostgreSQL](/docs/database/postgresql/), [PGlite](/docs/database/pglite/), and [MySQL](/docs/database/mysql/) for the shared preset options.

- **SQLite.** `BunSqliteDatabase` pairs the Bun SQLite client with the existing SQLite dialect, so migrations, `_config`, `_auth_challenges`, `_revoked_tokens`, and `_rate_limits` use the same SQL as the Node preset. The preset enables WAL explicitly and keeps the driver 5-second busy timeout default. `SqliteDatabase` is also exported from the Bun entry as an alias, so code that follows the Node docs keeps working.
- **libSQL.** `LibsqlDatabase` and its alias `TursoDatabase` work on Bun. Local files apply WAL, `foreign_keys=OFF`, `busy_timeout=5000`, and an optional `synchronous` mode; remote libSQL skips writable pragmas because sqld rejects them.
- **PostgreSQL.** `PostgresDatabase` runs PostgreSQL 15+ through `@effect/sql-pg`; 17.12 is the validated version. It runs a `SELECT 1` readiness probe at boot and supports `maxConnections`, `idleTimeout`, `prepare`, `ssl`, and `migrateAtStartup`. Set `prepare: false` for a statement-mode pooler such as PgBouncer.
- **PGlite.** `PgliteDatabase` runs PostgreSQL 18.7 inside the Bun process. Install both optional peers in the app with `bun add @effect/sql-pglite @electric-sql/pglite`, then pass `PgliteDatabase({ dataDir })`. Omit `dataDir` or use `"memory://"` for an ephemeral database. One process holds a `dataDir` at a time through a sibling lock; a second process fails with `PgliteDataDirLockedError`. For a file-backed `dataDir`, telemetry must use shared storage.
- **MySQL and MariaDB.** `MysqlDatabase` runs MySQL 8.4+ and MariaDB 11.4.6+ through `@effect/sql-mysql2`; 8.4.13 and 11.4.13 are the validated versions. It supports `maxConnections`, `connectionTTL`, `ssl`, `connectTimeout`, `disablePreparedStatements`, and `migrateAtStartup`.

Telemetry is driver-neutral on Bun: keep a dedicated telemetry database with `BunSqliteDatabase` (WAL, `synchronous=NORMAL`, `busy_timeout=5000`) or use shared storage when a second connection is impossible. Console telemetry is the default and has no SQLite dependency. Add `logCleanupCronDef` to `.crons([...])` to retain persisted logs and spans.

The tested set is Bun 1.4.2 with `effect@4.0.0` and the 4.0.0 platform and SQL packages, `@libsql/client` 0.18.0, and `@electric-sql/pglite` 0.5.17. The supported floor is 1.3.14, declared in `engines.bun`.

## Support

Bun is a supported server runtime. The table records the floor, the tested set, and the capabilities `BunPlatform` provides.

<!-- docs:matrix:start runtime-bun -->
| Fact | Bun |
| --- | --- |
| Status | Supported |
| Version | 1.3.14+, tested on 1.4.2 |
| HTTP server | Supported |
| Storage | Local and S3 |
| Thumbnails | Supported |
| SMTP email | Supported |
| Dashboard plugin | Supported |
| Auth flows and sessions | Supported |
| SQL database presets | Supported |
| Client SDK | Supported |
| Persisted telemetry | Supported |
| Databases | SQLite, libSQL / Turso, PostgreSQL, PGlite, MySQL 8.4+, MariaDB |
<!-- docs:matrix:end runtime-bun -->

## Moving between runtimes

The migration direction matters for passwords:

- **Node to Bun** works without a password reset. Legacy `scrypt$...` rows verify on Bun, and a successful login upgrades the row to Argon2id on a best-effort basis.
- **Bun to Node** is not automatic. The Node platform has no Argon2id verifier, so it fails closed on `$argon2id$...` rows and those users cannot log in until they reset their password or the database moves back to Bun.
- **Bidirectional portability** needs `BunPortablePlatform` instead of `BunPlatform`. It keeps every other native Bun layer but hashes new passwords with the shared scrypt implementation, so both runtimes can verify them, and it does not rehash legacy rows.

Database files themselves move with the preset: the SQLite dialect and SQL are the same on both runtimes, and a Node-written `scrypt$...` row verifies on Bun because password hashing lives in the app layer, not the database.

## Continue

- [Runtime overview](/docs/runtime/): the decision table for Node, Bun, and the browser.
- [Browser runtime](/docs/runtime/browser/): the local-first in-tab backend when you do not need a server process.
- [Configuration](/docs/operations/configuration/): ports, the `_config` table, and storage settings shared by both server runtimes.
- [Databases](/docs/database/): install and wire each preset on Node and Bun.
