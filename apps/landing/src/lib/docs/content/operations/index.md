Configure and secure a running Mira server. Start with the four required builder steps, then add only the optional services your deployment needs.

## Required configuration

```ts
import {
  LocalFileStorage,
  Mira,
  NodePlatform,
  SqliteDatabase
} from "@gettersethya/mira"

const app = Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "data.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Articles, Accounts])
  .build()

app.serve()
```

The snippet assumes `Articles` and `Accounts` are defined in your app. Call `.platform(...)` before `.storage(...)`. The builder exposes `build()` only once all four required steps exist, and re-checks at runtime.

| Step | Supplies |
|---|---|
| `platform` | Runtime services, password auth, and `runMain` |
| `database` | `SqlClient` and the active `Dialect` |
| `storage` | `FileStorage` for uploads, downloads, and thumbnails |
| `collections` | Base, auth, and view definitions |

`serve()` accepts optional `port` and `maxPortAttempts` (default 10). On a busy port it retries upward and reports the bound port to `AppConfig`, keeping `applicationUrl` accurate.

For Bun, import `BunPlatform` and `BunSqliteDatabase` from `@gettersethya/mira/bun` and pass them to the same `.platform(...)` and `.database(...)` steps. The rest of the builder is unchanged.

A collection with no rule denies ordinary callers. See [access rules](/docs/core/rules/).

## Optional services

Add these steps only when you need them. Storage and email backends are selected in code, not in `_config`.

| Step | Default | Supplies |
|---|---|---|
| `email` | No-op `EmailService` | SMTP `EmailService` from `SmtpEmail(...)` |
| `rateLimits` | SQL-backed store | Custom `RateLimitStore` and email policy overrides |
| `rules` | Empty bindings | Server-only bindings merged onto schemas |
| `crons` | No jobs | Scoped scheduled jobs |
| `telemetry` | `ConsoleTelemetryLayer` | Tracer and logger layer |
| `cors` | `defaultCorsConfig` | Origin, method, header, exposed header, `maxAge`, and credential policy |
| `migrations` | `{}` | `allowDestructive`, `logLevel`, and migration lock timeout |
| `emailTemplates` | Built-in messages | App-wide and per-collection auth email overrides |

Without `.email(...)`, `EmailService.enabled` is `false`, `send` fails with `EmailNotConfiguredError`, and email-dependent endpoints return `503 email_not_configured`. A collection that requires login OTP returns `503 email_not_configured` after a correct password instead of silently downgrading to password-only.

The default telemetry layer prints JSON trace lines. The default CORS config reflects every requesting origin and allows credentials, so lock it down for production.

## Production checklist

- Call `.cors(...)` with explicit `allowedOrigins` for production. Do not combine `credentials: true` with a wildcard origin.
- Set `application_url` to the public base URL. Password reset and email-change links default from `applicationUrl`.
- Leave `allowDestructive: false` unless a migration needs data-losing steps. Drops always qualify, and an `alterColumn` qualifies only on a type change or nullable to `NOT NULL`.
- Run collection migrations on one instance or as a deploy step for remote SQLite and libSQL. PostgreSQL replicas serialize on an advisory lock.
- Use a shared database or shared `RateLimitStore` for multi-instance deployments. Request policies fail open on store errors, and send policies fail closed with `503 rate_limit_unavailable`.
- Back up the local storage directory with the database, or create the S3 bucket before boot and point every instance at it.
- Configure an SMTP transport if any auth collection enables verification, login OTP, passwordless login, login alerts, or email change.
- Persist telemetry with `makeTelemetryLayer(...)` when you need SQL logs, and add `logCleanupCronDef` to `.crons([...])` for retention.
- Finish dashboard registration before exposing the server, and protect superadmin credentials. A superadmin token bypasses rules and hidden-field stripping.
- Preserve the peer address behind a proxy, or every caller shares one rate-limit bucket.

## Continue

- [Configuration](/docs/operations/configuration/): `_config` keys, boot order, port handling, rate limits, and telemetry.
- [Storage](/docs/storage/): local disk, S3-compatible buckets, and thumbnails.
- [Email](/docs/email/): SMTP transport, per-collection opt-ins, templates, and preview.
- [Security](/docs/operations/security/): JWT claims, CORS, admin bypass, grants, and proxy deployment.
