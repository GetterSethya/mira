Configure a Mira server from the builder and the seeded `_config` table. There is no config-file layer, and the running process resolves its values at boot.

## At a glance

- Changes to `_config` apply after a restart, and the builder is the source of truth for storage and email. [Configuration](#config)
- `AppConfig` seeds `_config` on first boot, then reads it on every start. Existing rows win.
- The dashboard can update `app_name`, `application_url`, `port`, and `log_retention_days`. It cannot change `jwt_secret`.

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
| `use_s3` | `"false"` | Legacy storage flag, not the current backend switch |
| `log_retention_days` | `"30"` | Days kept by telemetry retention |
| `jwt_secret` | 48 random bytes as hex | Persisted signing secret, held as `Redacted<string>` |

Seeding only fills missing keys. `jwt_secret` is generated on first boot and persisted, so tokens survive restarts.

The dashboard config API returns `{ appName, applicationUrl, port, values, editable, readOnly, secret, storage, email }`. `values` drops `cron_state` and the legacy S3 and email keys. `editable` is only `app_name`, `application_url`, `port`, and `log_retention_days`. `readOnly` holds `jwt_secret`, and `secret` names `jwt_secret`.

`PUT /_dashboard/api/config` accepts `{ values: Record<string, string> }`. Any key outside the allowlist rejects the whole request with `400 not_editable`. Accepted keys upsert into `_config`, but the running process keeps resolved values, so changes apply after a restart.

`storage` is the live `FileStorage.describe()` result (local directory, or S3 endpoint, bucket, and region). `email` is the live `EmailService.describe()` result (transport, host, port, TLS, From, and auth presence). Neither contains credentials.

Email settings are not stored in `_config`. They come from `.email(...)`, and the dashboard shows the live transport read-only. The `_config` table also carries `use_s3` and `s3_*` legacy keys, but the current storage layer is activated by `.storage(S3CompatibleStorage(...))`, not by those rows. An incomplete `use_s3=true` row logs a warning and yields no S3 config instead of crashing boot.

## Boot sequence

Building the app assembles the layer graph in a fixed order. The foundation binds the platform, database, storage, thumbnails, and telemetry. The mid layer adds `Repository`, the migrator, `AppConfig`, the token store, and the rate-limit stores. The email transport, plugin layers, the cached collection service, and the hook decorator sit on top.

Auto-migration is a side effect of that graph, so the plan completes before the server binds. A failed migration stops the boot. The server layer then adds the router (generated collection routes plus plugin routes) and the port-retry binding.

Plugin `onBootstrap` hooks run during startup, after the socket binds and before requests are handled.

For Bun, import `BunPlatform` and `BunSqliteDatabase` from `@gettersethya/mira/bun` and pass them to the same `.platform(...)` and `.database(...)` steps. The rest of the builder is unchanged.

## Port, CORS, and migrations

`serve()` accepts optional `port` and `maxPortAttempts` (default 10). On a busy port it retries upward and reports the bound port to `AppConfig`. After a fallback, `updateBoundPort` rewrites the URL port in process, so plugin logs and links point at the real address.

When `.cors()` is never called, the server uses `defaultCorsConfig`: every requesting origin is reflected, credentials are allowed, and `Retry-After` is exposed. That default is development-first. For production, pass explicit `allowedOrigins` with `credentials: true`. A literal `"*"` origin, an omitted origin list, or an empty list combined with `credentials: true` throws at boot.

A custom CORS config must list `Retry-After` in `exposedHeaders` for browser clients to read it. CORS headers appear on error responses too.

`.migrations(...)` accepts `allowDestructive`, `logLevel`, and `migrationLockTimeoutSeconds`. The lock timeout applies only to statement engines that declare a migration lock, and only to `migrate`.

`allowDestructive` gates data-losing work. Dropped tables and columns always qualify, and an `alterColumn` qualifies only on a type change or nullable to `NOT NULL`. Nullability relaxation and default changes are safe. With the flag off, the whole plan is skipped and each destructive step is logged. Removed collections drop only with the flag on.

Auto-migration bootstraps `_collections`, which stores each collection name, JSON schema, and update timestamp, and `_migrations`, which stores one row per applied plan. See [migrations](/docs/database/migrations/) for dialect behavior.

## Rate limits

Rate limits use a `RateLimitStore` service. The default store is the SQL-backed store in `_rate_limits`, on SQLite, libSQL, PostgreSQL, PGlite, MySQL, and MariaDB. PostgreSQL and PGlite use a conditional upsert with `RETURNING`. MySQL and MariaDB use a locked transaction with `FOR UPDATE`, an explicit guard, and all-or-nothing rollback.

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

The SQL store is single-node on SQLite, libSQL, and PGlite, and row-locked on PostgreSQL, MySQL, and MariaDB. A multi-instance deployment needs a shared database or a shared store. Tests use an explicit in-memory store.

Request policies fail open on store errors. Send policies fail closed with `503 rate_limit_unavailable`. Buckets longer than 512 code points are rejected on MySQL and MariaDB. SQLite, PostgreSQL, and PGlite impose no new cap.

## Telemetry

`ConsoleTelemetryLayer` prints one JSON line per completed span prefixed `[trace]`, plus structured logs carrying `traceId` and `spanId` when a span is active. `makeConsoleTelemetryLayer({ pretty: true })` switches the console echo to Chalk output.

To keep logs and spans in SQL, use `makeTelemetryLayer(...)`:

```ts
import { makeTelemetryLayer, SqliteDatabase } from "@gettersethya/mira"

.telemetry(makeTelemetryLayer({
  storage: {
    mode: "dedicated",
    database: SqliteDatabase({ filename: "mira-logs.db" })
  },
  logConsole: true,
  pretty: false
}))
```

Dedicated mode applies `journal_mode=WAL`, `synchronous=NORMAL`, and `busy_timeout=5000` at construction, then migrates `logs` and `spans`. Both tables index `created`, so retention scans do not read the whole table. Shared mode reuses the app database and its pool.

Set `flushBatchSize` to batch rows per store call. The default of one preserves current behavior. For remote libSQL, each unbatched row is a network round trip, so set `flushBatchSize: 100` and `flushInterval: "1 second"`. A `syncUrl` replica sets `migrateAtStartup` to false. Migrate the telemetry tables on the primary and sync first. Shared telemetry on a replica needs `{ mode: "shared", migrate: false }`.

For PostgreSQL, shared storage is the recommended mode. Dedicated mode needs a second `PostgresDatabase` and a separate database or schema. Pointing it at the app database can make the app migrator treat `logs` and `spans` as app collections.

For file-backed PGlite, shared storage is the only option. The layer refuses a dedicated second instance because PGlite is single-writer. An in-memory PGlite database (`memory://`) may use dedicated telemetry.

For MySQL and MariaDB, shared storage is also the recommended mode. Dedicated mode needs a second `MysqlDatabase` and its own database, not a schema.

Completed spans go onto an unbounded queue and log rows onto a bounded 10,000-entry queue, each drained by a scoped fiber, so completion never blocks on I/O. On shutdown Mira interrupts the writers, drains both queues with a 2-second budget, and reports log rows dropped because the bounded queue was full. `logConsole` echoes to stdout. `pretty` affects only that echo, never the stored rows.

Add `logCleanupCronDef` to `.crons([...])` for retention. It is a daily `0 0 * * *` job deleting `logs` and `spans` older than `AppConfig.logRetentionDays` through `TelemetryStore.deleteOlderThan`, in batches of 1,000 using the `created` index. The default console telemetry has no store, so retention needs `makeTelemetryLayer(...)` or a custom store. Reading persisted telemetry needs a superadmin session. See the [HTTP API](/docs/reference/http-api/).

## Continue

- [Storage](/docs/operations/storage/): local disk, S3-compatible buckets, and thumbnails.
- [Email](/docs/operations/email/): SMTP transport, templates, budgets, and local testing.
- [Security](/docs/operations/security/): JWT claims, CORS lockdown, admin bypass, and proxy deployment.
- [Migrations](/docs/database/migrations/): dialect migration models and destructive-step rules.
