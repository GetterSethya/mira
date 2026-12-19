Configure a Mira server from the builder and the seeded `_config` table. The running process resolves its values at boot. CORS defaults and production settings are on [Security and deployment](/docs/operations/security/).

## At a glance

- `_config` changes apply after a restart. [Configuration](#config)
- Storage and email are set in the builder, not `_config`.

## Config

```ts
import {
  LocalFileStorage,
  Mira,
  NodePlatform,
  SqliteDatabase
} from "@gettersethya/mira"

Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "data.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Articles, Accounts])
  .migrations({ allowDestructive: false, logLevel: 2 })
  .cors({ allowedOrigins: ["https://app.example.com"], credentials: true })
  .build()
  .serve()
```

There is no config-file layer. `AppConfig` seeds a `_config` table on first boot and reads it on every start. Some values, such as S3 credentials, can also be supplied as Effect `Config` values and resolved once at build.

Inspect the live rows with:

```sql
SELECT `key`, `value` FROM `_config`;
```

The backticks are required on MySQL and MariaDB because `key` is a reserved word.

| Key | Seeded default | Meaning |
|---|---|---|
| `app_name` | `"mira"` | Application name used in messages and logs |
| `port` | `"8080"` | Configured server port |
| `application_url` | `"http://localhost:8080"` | Public base URL for links and generated email URLs |
| `use_s3` | `"false"` | Legacy storage flag; the builder selects the backend |
| `log_retention_days` | `"30"` | Days kept by telemetry retention |
| `jwt_secret` | 48 random bytes as hex | Persisted signing secret, held as `Redacted<string>` |

Seeding only fills missing keys. `jwt_secret` is generated on first boot and persisted, so tokens survive restarts. Changing it changes the HMAC key space used by sessions and rate-limit buckets.

The dashboard config API exposes the editable keys and a read-only `jwt_secret`; [Dashboard API](/docs/plugins/dashboard-api/) owns the response shape, status codes, and restart behavior.

Email settings are not stored in `_config`. They come from `.email(...)`, and the dashboard shows the live transport read-only.

The `_config` table also stores `use_s3` and `s3_*` legacy keys. The storage layer is activated by `.storage(S3CompatibleStorage(...))`; these rows are ignored. An incomplete `use_s3=true` row logs a warning, yields no S3 config, and boot continues.

## Boot sequence

Building the app assembles the layer graph. Auto-migration completes before the server binds, and a failed migration stops the boot. Plugin `onBootstrap` hooks run after the socket binds and before requests are handled.

## Port

`serve()` accepts optional `port` and `maxPortAttempts` (default 10). On a busy port it retries upward and reports the bound port to `AppConfig`. After a fallback, `updateBoundPort` rewrites the URL port in process, so plugin logs and links point at the real address.

## Migrations

`.migrations(...)` accepts `allowDestructive`, `logLevel`, and `migrationLockTimeoutSeconds`. The lock timeout applies only to statement engines with a migration lock, and only to `migrate`. `migrateAtStartup: false` skips collection migrations only; the internal stores still run idempotent DDL. [Migrations](/docs/database/migrations/) owns the destructive gate and the system tables.

## Rate limits

### Store

Rate limits use a `RateLimitStore` service. The default store is the SQL-backed store in `_rate_limits`, across every supported database.

To use another backend, pass a self-contained store layer:

```ts
.rateLimits({
  store: MyRedisRateLimitStoreLayer,
  emailPolicies: {
    sendRecoveryHourly: {
      name: "email:send:recovery-hourly",
      limit: 300,
      windowMs: 3_600_000,
      onStoreError: "deny"
    }
  }
})
```

### Dialects

SQLite, libSQL, PostgreSQL, and PGlite use a conditional upsert with `RETURNING`. MySQL and MariaDB use a locked transaction with `FOR UPDATE`, an explicit guard, and all-or-nothing rollback.

SQLite, libSQL, PostgreSQL, and PGlite cap bucket names at 1,000,000 code points. MySQL and MariaDB reject buckets longer than 512 code points.

The SQL store is single-node on SQLite, libSQL, and PGlite, and row-locked on PostgreSQL, MySQL, and MariaDB. A multi-instance deployment needs a shared database or a shared store. Tests use an explicit in-memory store.

### Policies

Request policies fail open on store errors. Send policies fail closed with `503 rate_limit_unavailable`.

## Continue

- [Storage](/docs/storage/): local disk, S3-compatible buckets, and thumbnails.
- [Email](/docs/email/): SMTP transport, templates, budgets, and local testing.
- [Telemetry](/docs/operations/telemetry/): log and span storage, batching, queues, and retention.
- [Security](/docs/operations/security/): CORS settings, admin bypass, and proxy deployment.
- [Migrations](/docs/database/migrations/): dialect migration models and destructive-step rules.
