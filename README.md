# Mira

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/GetterSethya/mira)

> **Early pre-alpha.** This project is under active development. Any new feature or fix may introduce breaking changes without notice. Use at your own risk.

Mira is a self-hosted backend framework in TypeScript built on [Effect v4](https://effect.website/). You define your data model as typed collections, and Mira generates a full REST API with authentication, file uploads, access rules, cursor pagination, hooks, and an admin dashboard — all from code, with zero config files.

Your collections are TypeScript files. Your rules are composable expressions evaluated server-side on every request.

**Documentation:** https://gettersethya.github.io/mira/docs/

---

## Packages

| Package | Description | npm |
|---|---|---|
| `@gettersethya/mira` | Server library (Node.js and Bun) — the main package you run on the server | [![npm](https://img.shields.io/npm/v/@gettersethya/mira)](https://www.npmjs.com/package/@gettersethya/mira) |
| `@gettersethya/mira-collection` | Collection definitions, filter DSL, rule builder — isomorphic (browser + Node) | [![npm](https://img.shields.io/npm/v/@gettersethya/mira-collection)](https://www.npmjs.com/package/@gettersethya/mira-collection) |
| `@gettersethya/mira-client` | Type-safe HTTP client SDK for browsers or server-to-server calls | [![npm](https://img.shields.io/npm/v/@gettersethya/mira-client)](https://www.npmjs.com/package/@gettersethya/mira-client) |
| `@gettersethya/mira-tanstack-adapter` | Framework-agnostic TanStack Query adapter (React / Svelte / Solid) | [![npm](https://img.shields.io/npm/v/@gettersethya/mira-tanstack-adapter)](https://www.npmjs.com/package/@gettersethya/mira-tanstack-adapter) |
| `@gettersethya/mira-dashboard` | Admin dashboard plugin — SvelteKit SPA with a record editor, log viewer, and config display | [![npm](https://img.shields.io/npm/v/@gettersethya/mira-dashboard)](https://www.npmjs.com/package/@gettersethya/mira-dashboard) |

All packages require `effect >= 4` (Effect v4) as a peer dependency.

---

## Installation

**Server** (runs in Node.js or Bun, produces the HTTP API)

```bash
npm install @gettersethya/mira @gettersethya/mira-collection effect
# or
pnpm add @gettersethya/mira @gettersethya/mira-collection effect
```

**Client** (runs in the browser or in SSR/server-to-server contexts)

```bash
npm install @gettersethya/mira-client @gettersethya/mira-collection effect
```

**TanStack adapter** — one framework-agnostic package; install your framework's TanStack Query package alongside it:

```bash
npm install @gettersethya/mira-tanstack-adapter @tanstack/react-query   # React
npm install @gettersethya/mira-tanstack-adapter @tanstack/svelte-query  # Svelte
npm install @gettersethya/mira-tanstack-adapter @tanstack/solid-query   # Solid
```

**Admin dashboard** (optional plugin)

```bash
npm install @gettersethya/mira-dashboard
```

---

## Quick start

### 1. Define your collections

```typescript
// collections.ts
import { AuthCollection, BaseCollection, Bytes, Field } from "@gettersethya/mira-collection"

export const Users = AuthCollection.define("users", {
  displayName: Field.text({ maxLength: 100 }),
  role:        Field.literalText({ literal: ["user", "admin"], default: "user" }),
})

export const Posts = BaseCollection.define("posts", {
  title:     Field.text({ maxLength: 200 }),
  content:   Field.text(),
  published: Field.boolean({ default: false }),
  authorId:  Field.relation(Users),
  thumbnail: Field.file({ maxSize: Bytes.fromMB(5), mimeTypes: ["image/*"] }),
})
```

### 2. Bootstrap the server

```typescript
// server.ts
import { defineRule, LocalFileStorage, Mira, NodePlatform, Rule, SqliteDatabase } from "@gettersethya/mira"
import { Users, Posts } from "./collections.js"

const userRules = defineRule(Users, (R) => ({
  list:   Rule.public(),
  view:   Rule.public(),
  create: Rule.public(),
  update: R.selfId().eq(R.authId(Users)),
}))

const postRules = defineRule(Posts, (R) => ({
  list:   R.field("published").eq(R.literal(true)),
  view:   R.or(
    R.field("published").eq(R.literal(true)),
    R.field("authorId").eq(R.authId(Users))
  ),
  create: R.authId(Users).neq(R.literal("")),
  update: R.field("authorId").eq(R.authId(Users)),
  delete: R.field("authorId").eq(R.authId(Users)),
}))

const app = Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "mira.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Users, Posts])
  .rules([userRules, postRules])
  .build()

app.serve()
```

To run the same app on PostgreSQL, keep the collections and rules and swap the
database step:

```typescript
import { Redacted } from "effect"
import { PostgresDatabase } from "@gettersethya/mira"

Mira.builder()
  .platform(NodePlatform)
  .database(PostgresDatabase({
    url: Redacted.make(process.env.DATABASE_URL!)
  }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Users, Posts])
  .rules([userRules, postRules])
  .build()
  .serve()
```

On first boot Mira:
- Auto-generates a `jwt_secret` and stores it in the database
- Runs schema migrations (creates tables, indexes, views)
- Starts listening (default port 8080 — configure via `AppConfig` in the `_config` table)

---

## The builder API

`Mira.builder()` returns a `MiraBuilder<Has>` that uses TypeScript's type system to enforce step order. You cannot call `.build()` until all four required steps have been called.

```typescript
Mira.builder()
  .platform(NodePlatform)                                            // required — Node.js runtime
  .database(SqliteDatabase({ filename: "mira.db" }))                // required - database backend
  .storage(LocalFileStorage({ directory: "./uploads" }))            // required - local disk storage
  .collections([Users, Posts])                                      // required — your collections
  .rules([userRules, postRules])                                    // optional — server-side access rules
  .crons([/* CronDef definitions */])                               // optional — cron jobs
  .telemetry(makeTelemetryLayer({                             // optional — SQLite telemetry
    storage: {
      mode: "dedicated",
      database: SqliteDatabase({ filename: "mira-logs.db" }),
    },
  }))
  .cors({ allowedOrigins: ["https://app.example.com"] })            // optional — CORS (defaults to permissive *)
  .build()                                                          // produces MiraApp
  .extend(MiraDashboard)                                            // optional — register plugins
  .serve({ port: 3000 })                                            // starts the HTTP server
```

| Step | Required | Description |
|---|---|---|
| `.platform(p)` | yes | Runtime environment. `NodePlatform`, or `BunPlatform` from the `@gettersethya/mira/bun` entry. |
| `.database(d)` | yes | SQL backend. `SqliteDatabase({ filename })`, `BunSqliteDatabase({ filename })` on Bun, `LibsqlDatabase({ url, authToken?, syncUrl?, syncInterval?, synchronous? })` / `TursoDatabase` on Node, `PostgresDatabase({ url, maxConnections?, idleTimeout?, prepare?, ssl?, migrateAtStartup? })`, or `MysqlDatabase({ url, maxConnections?, connectionTTL?, ssl?, connectTimeout?, disablePreparedStatements?, migrateAtStartup? })` on Node and Bun. |
| `.storage(s)` | yes | File storage. `LocalFileStorage({ directory })` for local disk, or `S3CompatibleStorage({ endpoint, bucketName, regionName, accessKey, secret })` for S3-compatible buckets (AWS S3, MinIO, R2, LocalStack). |
| `.email(e)` | no | Email transport. `SmtpEmail({ host, port, secure, auth, from })`. Without it, a no-op `EmailService` is used. |
| `.emailTemplates(t)` | no | Auth email overrides: `{ defaults?, collections? }`. Resolution is per-collection → app-wide → built-in. |
| `.collections(c)` | yes | Array of collection definitions. |
| `.rules(r)` | no | Array of `RuleBinding` from `defineRule(collection, cb)`. Collections without rules deny all actions. |
| `.crons(c)` | no | Array of `CronDef` — scheduled tasks using Effect `Schedule`. |
| `.telemetry(l)` | no | Telemetry layer. Defaults to `ConsoleTelemetryLayer` (stdout JSON). `makeTelemetryLayer({ storage })` persists logs and spans through `TelemetryStore`. Use dedicated storage with a database preset, or shared storage to reuse the application database. |
| `.cors(c)` | no | CORS config. Defaults to permissive (`*`), so a separately-hosted frontend works with zero config. |
| `.schemaCompiler(c)` | no | Enables Effect's JIT schema compiler for Mira's request-path schemas with `{ mode: "jit" }`. Off by default. |
| `.build()` | — | Produces `MiraApp`. Fails at compile time if any required step is missing. |
| `.extend(plugin)` | — | Called on `MiraApp` after `.build()`. Registers a `MiraPlugin`. |
| `.serve(opts?)` | — | Starts the HTTP server. Optional `{ port, maxPortAttempts }` overrides `AppConfig`. If the port is already in use, the server automatically retries on the next available port (up to `maxPortAttempts`, default 10). |

### Schema compiler

Mira interprets collection create/update input schemas, request-body schemas,
filter schemas, and span attributes on the request path. Setting
`.schemaCompiler({ mode: "jit" })` registers those decode roots with Effect's
experimental schema compiler before the first parser is created. Supported
nodes then use generated JavaScript; unsupported nodes stay interpreted.

```typescript
Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "mira.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Posts])
  .schemaCompiler({ mode: "jit" })
  .build()
```

The compiler is process-wide and cannot be disabled once enabled, so it is a
startup decision. Decoded values and validation issues are unchanged. A runtime
that blocks `new Function` (for example a strict CSP) falls back to the
interpreter. The option is opt-in because Effect marks the compiler as
experimental and the benefit depends on the schema and workload.

### Databases

SQLite is available on Node (`SqliteDatabase`) and Bun (`BunSqliteDatabase`).
PostgreSQL 15+ is available on Node and Bun through `PostgresDatabase`. MySQL
8.4 and MariaDB 11.4.6+ are available on Node and Bun through `MysqlDatabase`.
libSQL is available on Node as `LibsqlDatabase`, with `TursoDatabase` as an
alias:

```typescript
import { LibsqlDatabase } from "@gettersethya/mira"
import { Redacted } from "effect"

// local file
LibsqlDatabase({ url: "file:./mira.db" })

// remote Turso or sqld
LibsqlDatabase({
  url: "libsql://your-db.turso.io",
  authToken: Redacted.make(process.env.TURSO_AUTH_TOKEN!)
})

// embedded replica: file: URL plus a remote primary
LibsqlDatabase({
  url: "file:./replica.db",
  syncUrl: "libsql://your-db.turso.io",
  authToken: Redacted.make(process.env.TURSO_AUTH_TOKEN!),
  syncInterval: 60
})
```

Local libSQL applies WAL, an optional `synchronous` mode, `busy_timeout=5000`,
and `foreign_keys=OFF`. Remote libSQL applies no writable pragmas; sqld rejects
them. A remote URL with `synchronous`, a remote URL with `syncUrl`, or a plain
local URL with `authToken` is rejected at construction instead of being silently
ignored.

`syncUrl` is an embedded replica. The preset sets `migrateAtStartup: false`, so
Mira does not run DDL through the replica. Migrate the primary, sync the replica,
then start the app. Mira does not call `sync()` for you and does not claim
read-your-writes across the replica.

`@libsql/client` ships platform-native binaries and is statically imported. Importing `@gettersethya/mira` loads the driver and its native addon. libSQL works on Node and Bun; the Bun entry exports the same `LibsqlDatabase` and `TursoDatabase` names. PostgreSQL is available on both runtimes through `PostgresDatabase`, described below.

#### PostgreSQL

`PostgresDatabase` runs PostgreSQL 15+ on Node and Bun through
`@effect/sql-pg`. PostgreSQL 17.12 is the validated version and the CI target;
15+ is the support policy. Node 24 and Bun 1.4.2 are the tested runtimes.

```typescript
import { Redacted } from "effect"
import { PostgresDatabase } from "@gettersethya/mira"

const database = PostgresDatabase({
  url: Redacted.make("postgres://mira:secret@db.internal:5432/mira"),
  maxConnections: 20,
  idleTimeout: "30 seconds",
  prepare: true,
  ssl: false
})
```

The URL is `Redacted`, and the preset does not log it. The driver parses
`connect_timeout`, `application_name`, `sslmode`, and `options` from the URL;
`ssl: true` is a convenience for URLs that do not set `sslmode`. `maxConnections`
defaults to the driver's 10 and must be a positive integer, `idleTimeout`
controls pool idle retirement, and `prepare` defaults to true. Set
`prepare: false` for a transaction-mode or statement-mode pooler such as
PgBouncer that cannot keep named prepared statements. The preset acquires one
pooled connection and runs `SELECT 1` at boot, so a malformed URL, bad password,
refused TLS handshake, or unreachable host fails before the app serves.
`connect_timeout` bounds the attempt.

The schema uses `BIGINT GENERATED BY DEFAULT AS IDENTITY` for `seqId`, native
`BOOLEAN` columns, `DOUBLE PRECISION` for `Field.number()`, and `TEXT`
timestamps. A `BIGINT` `seqId` becomes a string in `nextCursor` and in admin
view/update/expand responses; public list items still omit `seqId`. A JavaScript
number is exact only below 2^53, so a PostgreSQL cursor above that limit is a
canonical decimal string. Pass it back unchanged.

`migrateAtStartup` defaults to true. Collection migrations run in one transaction
with `SET LOCAL transaction_isolation = 'read committed'`, a transaction-scoped
`pg_advisory_xact_lock(hashtextextended('mira.migrations', 0))`, and
`SET LOCAL lock_timeout = '5s'`. Replicas booting together serialize on the
advisory lock: the first applies the plan, and later replicas re-read the
schema and apply nothing. The lock releases on commit or rollback. `Migrator.plan`
and `Migrator.status` use a non-blocking `pg_try_advisory_xact_lock` preview and
fail with `MigrationBusyError` while a migration is running. A role or URL
`lock_timeout` set before the transaction can cancel the lock wait with SQLSTATE
`55P03`; a `statement_timeout` can cancel it with `57014`. Give the migration
role enough wait budget, and schedule migrations before traffic or in a
maintenance window. Request transactions and shared telemetry use the app pool;
check `pg_stat_activity` and pool sizing when a deployment approaches its
connection limit.

For a deploy job, set `migrateAtStartup: false` and run the exported `Migrator`
before starting replicas. This disables collection migrations only: the internal
stores and shared telemetry still run their idempotent bootstrap DDL on every
boot.

```typescript
import { Effect, Redacted } from "effect"
import { LocalFileStorage, Mira, Migrator, NodePlatform, PostgresDatabase } from "@gettersethya/mira"

const app = Mira.builder()
  .platform(NodePlatform)
  .database(PostgresDatabase({
    url: Redacted.make(process.env.DATABASE_URL!),
    migrateAtStartup: false
  }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Users, Posts])
  .build()

const migrate = Effect.gen(function* () {
  const migrator = yield* Migrator
  yield* migrator.migrate(app.collections.map(({ name, schema }) => ({ name, schema })))
}).pipe(Effect.provide(app.buildServiceLayer()))

await Effect.runPromise(migrate)
```

`buildServiceLayer()` already includes the exported `MigratorLive`, so the job
resolves only the `Migrator` tag. The snippet reads `app.collections`, which
contains the app, plugin, and admin collections with rules applied, instead of a
private collection list.

PostgreSQL does not preflight untracked catalog objects the way SQLite's
`sqlite_master` scan does. An untracked view that depends on a dropped column
makes `DROP COLUMN` or `ALTER COLUMN TYPE` fail at the statement, the transaction
rolls back, and the existing table and view survive. A desired view whose name
already exists outside Mira fails `CREATE VIEW` for the same reason, because
PostgreSQL has no `CREATE VIEW IF NOT EXISTS`. Resolve either failure by tracking
the view in Mira, or by removing or renaming it before migrating. Table, column,
view, and index-field names over 63 bytes fail preflight with
`UnsupportedMigrationStepError` before any DDL. Generated index names over 63
bytes are truncated deterministically with an FNV-1a suffix.

Telemetry has two modes. Shared storage is the recommended PostgreSQL mode:
`makeTelemetryLayer({ storage: { mode: "shared" } })` reuses the app `SqlClient`
and `Dialect`, creates `_telemetry_collections` and `_telemetry_migrations`, and
migrates `logs` and `spans` in the app database. Dedicated mode takes a second
`PostgresDatabase` and requires a separate database or schema. Pointing dedicated
mode at the app database can make the app migrator treat `logs` and `spans` as
app collections. The telemetry read cursor stays numeric and is exact only below
2^53; retention deletes by a `seqId` subquery, so retention is not affected by
that ceiling.

There is no built-in SQLite-to-PostgreSQL data migration. Use a dump and `COPY`
(or an export/import tool): booleans move to `BOOLEAN`, timestamps stay `TEXT`,
and `seqId` identity values restart rather than preserving the old SQLite
values. Password hashes copy unchanged. Reverting the configuration does not copy
PostgreSQL data back, so any rows written after cutover stay in PostgreSQL.

The main and Bun entries keep SQLite, libSQL, PostgreSQL, MySQL, and MariaDB. A PostgreSQL-only
Node app can import `@gettersethya/mira/postgres` instead; that subpath exports
the app builder, Node platform, local storage, `PostgresDatabase`, and `Migrator`
without the SQLite/libSQL preset barrel. A MySQL-only Node app can import
`@gettersethya/mira/mysql` for the same builder and platform plus
`MysqlDatabase` and `mysqlDialect`. The Bun entry exports `PostgresDatabase`
and `MysqlDatabase` as well.

The CI `postgres-e2e` job runs the gated PostgreSQL behavior, migration, cursor,
batch, and shared telemetry suites against `postgres:17.12-alpine`, then runs
`bun run packages/mira/tests/databases/postgres-bun.e2e.ts`.

### Storage

`.storage()` accepts one of two presets:

```typescript
.storage(LocalFileStorage({ directory: "./uploads" }))    // local disk

.storage(S3CompatibleStorage({                            // AWS S3 / MinIO / R2 / LocalStack
  endpoint: "http://localhost:9000",
  bucketName: "mira-uploads",
  regionName: "us-east-1",
  accessKey: "minioadmin",
  secret: "minioadmin",
}))
```

`S3CompatibleStorage` signs requests with `files-sdk`'s `s3Fetch` adapter, so no `@aws-sdk/*` package is needed. The bucket must already exist. `forcePathStyle` defaults to `true` (what MinIO and LocalStack need); pass `forcePathStyle: false` for virtual-host addressing. Files are still served through Mira's `/api/files/...` route — `publicBaseUrl` only changes the direct URL returned by `FileStorage.url()`, which is useful for a CDN or custom domain (private buckets have no public URL).

Every option accepts either a plain value or an Effect `Config`, resolved once when the layer is built with the active `ConfigProvider`, so missing variables fail at startup:

```typescript
import { Config } from "effect"

.storage(S3CompatibleStorage({
  endpoint: Config.String("S3_ENDPOINT"),
  bucketName: Config.String("S3_BUCKET_NAME"),
  regionName: Config.String("S3_REGION_NAME").pipe(Config.withDefault("us-east-1")),
  accessKey: Config.Redacted("S3_ACCESS_KEY"),
  secret: Config.Redacted("S3_SECRET"),
}))
```

Plain strings and `Redacted.make(...)` values still work for `accessKey` / `secret`.

For a local S3-compatible server, the repo ships `docker-compose.rustfs.yml`:

```bash
docker compose -f docker-compose.rustfs.yml up -d
```

RustFS serves the S3 API on `http://localhost:9000` (console on `:9001`) with `miraadmin` / `miraadmin-secret` by default — override with `RUSTFS_ACCESS_KEY` / `RUSTFS_SECRET_KEY`. The opt-in E2E test creates the `mira-e2e` bucket and exercises the full multipart upload → file-serving → record-delete path:

```bash
MIRA_S3_E2E=1 pnpm --filter @gettersethya/mira exec vitest run tests/storage/s3-rustfs.e2e.test.ts
```

Endpoint, bucket and credentials can be overridden with `MIRA_S3_ENDPOINT`, `MIRA_S3_BUCKET`, `MIRA_S3_REGION`, `MIRA_S3_ACCESS_KEY` and `MIRA_S3_SECRET_KEY`.

### Email (SMTP)

Email is optional. Select the transport in code, the same way storage is selected:

```typescript
import { Config } from "effect"
import { Mira, NodePlatform, SmtpEmail, SqliteDatabase, LocalFileStorage } from "@gettersethya/mira"

Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "data.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .email(SmtpEmail({
    host: Config.String("SMTP_HOST"),
    port: Config.Number("SMTP_PORT"),
    secure: false,
    auth: {
      user: Config.String("SMTP_USER"),
      pass: Config.Redacted("SMTP_PASS")
    },
    from: "Mira <no-reply@example.com>"
  }))
  .collections([Users])
  .build()
  .serve()
```

Every setting accepts a plain value or an Effect `Config`, resolved once at layer build. Without `.email(...)`, a no-op `EmailService` is used and email-dependent request endpoints return `email_not_configured`. `passwordResetUrl` and `emailChangeUrl` default to `${applicationUrl}/reset-password` and `${applicationUrl}/email-change` with `{{token}}` / `{{collection}}` placeholders.

Auth collections opt into each flow with a third argument:

```typescript
const Users = AuthCollection.define("users", {
  name: Field.text()
}, {
  email: {
    verification: true,     // send an OTP after registration
    loginAlerts: true,      // alert after a successful login
    loginOtp: "required",   // require an OTP after a correct password
    passwordless: true,     // allow email-OTP login
    emailChange: true       // allow confirmed self-service email changes
  }
})
```

New auth routes:

| Method | Route | Purpose |
|---|---|---|
| `POST` | `/api/collections/:name/auth-with-password` | Password login; returns `otpRequired` + `challengeId` when login OTP is required |
| `POST` | `/api/collections/:name/auth-with-password/verify-otp` | Complete login OTP |
| `POST` | `/api/collections/:name/auth-with-password/resend-otp` | Reissue a login OTP |
| `POST` | `/api/collections/:name/auth-with-otp/request` | Request a passwordless code |
| `POST` | `/api/collections/:name/auth-with-otp` | Complete passwordless login |
| `POST` | `/api/collections/:name/verify-email/request` | Request/resend an email verification code |
| `POST` | `/api/collections/:name/verify-email` | Verify email by `challengeId` + code |
| `POST` | `/api/collections/:name/request-email-change` | Send a confirmation link to a new address; requires `newEmail` + `oldPassword` |
| `POST` | `/api/collections/:name/confirm-email-change` | Complete the change by token; sets `emailVerified` and invalidates old sessions |
| `POST` | `/api/collections/:name/password-reset/request` | Request a reset link |
| `POST` | `/api/collections/:name/password-reset` | Complete reset by token |
| `GET` | `/api/collections/:name/auth-config` | Public auth capability flags |

Plugins can use `EmailService` directly and observe sends with `onEmailSend`, `onEmailSent`, and `onEmailError`.

#### Email templates

Override the six auth emails with `.emailTemplates()`:

```typescript
.emailTemplates({
  defaults: {
    loginOtp: ({ appName, code, expiresMinutes }) => ({
      subject: `Your ${appName} login code`,
      text: `Your code is ${code}. It expires in ${expiresMinutes} minutes.`
    })
  },
  collections: {
    users: {
      verification: ({ code }) => ({
        subject: "Confirm your address",
        text: `Your code is ${code}.`,
        html: `<p>Your code is <strong>${code}</strong>.</p>`
      })
    }
  }
})
```

Template ids are `verification`, `loginOtp`, `passwordless`, `passwordReset`, `emailChange`, and `loginAlert`. A renderer receives the flow's typed input and returns `{ subject, text, html?, replyTo?, headers? }`; the recipient (`to`) stays owned by the auth flow, so an override cannot retarget mail. Resolution is per-collection override → `defaults` → built-in, and untouched templates keep the default output exactly.

`collections` keys must be registered auth collections — an unknown or non-auth key throws at build time. Custom HTML is trusted application code: use `escapeHtml(value)` for interpolated user data. Rendered subjects are stripped of CR/LF so a custom subject cannot inject mail headers.

The dashboard's collection schema dialog has a read-only email preview (`GET /_dashboard/api/email/templates?collection=...`) that renders all six effective templates with sentinel sample values and a `source` label. It works while email is disabled and never returns live links or SMTP configuration.

For local testing, Mailpit is enough — no paid provider is required:

```bash
docker run -d --name mira-mailpit -p 1025:1025 -p 8025:8025 axllent/mailpit
# SMTP: localhost:1025, inbox: http://localhost:8025
```

Use `SmtpEmail({ host: "127.0.0.1", port: 1025, secure: false, from: "Mira <no-reply@mira.local>" })`. Automated tests use an in-process `smtp-server`; see `packages/mira/tests/email/smtp.test.ts`.

The dashboard Settings -> App cards show the live storage and email descriptions read-only. They do not edit backend settings; use the builder.

### CORS

By default the server is fully permissive (`Access-Control-Allow-Origin: *`), so a frontend hosted on another origin (e.g. API on `:8000`, SPA on `:3000`) works with zero configuration. `OPTIONS` preflights are answered automatically, and error responses carry CORS headers too.

Lock the API down with the optional `.cors()` step:

```typescript
Mira.builder()
  // ... required steps
  .cors({
    allowedOrigins: ["https://app.example.com"],  // list, or (origin) => boolean predicate
    credentials: true,                            // requires explicit origins — never combines with "*"
    // allowedMethods, allowedHeaders, exposedHeaders, maxAge are optional
  })
  .build()
```

`credentials: true` combined with a wildcard origin throws at build time — browsers reject that combination.

---

## Collection definitions

Collections are the schema of your data. Every collection generates a set of REST endpoints automatically. Rules are attached server-side via `defineRule()`.

### BaseCollection

A standard CRUD collection. System fields `id` (random base64url string), `seqId` (auto-increment integer), `created` (ISO timestamp), and `updated` (ISO timestamp) are injected automatically and are never exposed in user input.

```typescript
import { BaseCollection, Bytes, Field } from "@gettersethya/mira-collection"

export const Posts = BaseCollection.define("posts", {
  title:       Field.text({ maxLength: 200 }),
  slug:        Field.text({ unique: true }),
  content:     Field.text(),
  published:   Field.boolean({ default: false }),
  authorId:    Field.relation(Users),
  viewCount:   Field.integer({ min: 0, default: 0 }),
  thumbnail:   Field.file({ maxSize: Bytes.fromMB(5), mimeTypes: ["image/*"] }),
})
.indexes((I) => [
  I.on("authorId"),              // non-unique index
  I.on("authorId", "published"), // composite index
  I.unique("slug"),              // unique constraint
])
```

Generated endpoints:

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/collections/posts` | List with cursor pagination, filtering, sorting |
| `GET` | `/api/collections/posts/:id` | Single record |
| `POST` | `/api/collections/posts` | Create |
| `PATCH` | `/api/collections/posts/:id` | Update |
| `DELETE` | `/api/collections/posts/:id` | Delete |

### AuthCollection

An `AuthCollection` extends `BaseCollection` with three extra system fields: `email` (unique, required), `password` (scrypt-hashed, hidden from API responses), and `emailVerified` (boolean). It also adds a login endpoint.

Passwords are automatically hashed on create and update. Create requires a non-empty `password` and, for non-admin, non-internal callers, a matching `passwordConfirm`. A create with `password: ""` returns `422 validation_failed` with the issue `password: must not be empty`. If an update payload passes an empty password string `""` (e.g. from a blank profile edit form), it is safely dropped so the existing hash remains untouched. Hidden fields (`x-hidden: true`) like password are automatically stripped from non-admin responses (including `/api/auth/me` and create/update returns).

Passwordless email OTP is an alternate login for an existing account, not an alternate create path. Creating an OTP-only user still requires an application-generated unique per-account random password with at least 128 bits of CSPRNG entropy, plus a matching `passwordConfirm` for non-admin, non-internal callers. Generate it in trusted application code (server or worker), never log, return, or display it, and discard the plaintext after create. Never use a fixed or shared placeholder: any non-empty password also works with `auth-with-password`.

```typescript
import { AuthCollection, Field } from "@gettersethya/mira-collection"

export const Users = AuthCollection.define("users", {
  displayName: Field.text(),
  username:    Field.text({ unique: true }),
  bio:         Field.text({ required: false }),
  role:        Field.literalText({ literal: ["user", "admin"], default: "user" }),
})
.indexes((I) => [I.unique("username")])
```

Additional endpoints:

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/collections/users/auth-with-password` | Login with `{ email, password }`, returns `{ token, record }` |
| `GET` | `/api/auth/me` | Returns `{ collection, record }` for the current session |
| `POST` | `/api/auth/logout` | Revokes the presented token and clears the cookie |
| `POST` | `/api/auth/logout-all` | Revokes every session for the current user |

Registration is an ordinary create against the auth collection, so open signup requires the collection's `create` rule to allow it. The client exposes `register()` as a convenience wrapper; it does not log the user in.

Inside auth collection rules defined with `defineRule(Users, (R) => ...)`, `R.selfId()` is a chainable operand referring to the record's own `id` (e.g. `R.selfId().eq(R.authId(Users))`). `manage` is an additive auth-only rule that lets a matching manager change `email`, `emailVerified`, or a password without `oldPassword`; it never bypasses the base create/update rule.

### ViewCollection

A read-only collection backed by a SQL `VIEW`. Use it to expose joined or aggregated data without running the JOIN on every request. Only `list` and `view` rules are supported. Every field must be marked `.view()`. `id` and `seqId` must be declared explicitly because they come from the SQL query, not from auto-injection.

```typescript
import { Field, ViewCollection } from "@gettersethya/mira-collection"

export const PostsWithAuthors = ViewCollection.define(
  "posts_with_authors",
  `SELECT
     p.id,
     p.seqId,
     p.title,
     p.published,
     u.displayName AS authorName
   FROM posts p
   LEFT JOIN users u ON p.authorId = u.id
   WHERE p.published = 1`,
  {
    id:         Field.text().view(),
    seqId:      Field.integer().view(),
    title:      Field.text().view(),
    published:  Field.boolean().view(),
    authorName: Field.text().view(),
  }
)
```

The `VIEW` is created in SQLite during auto-migration. If the SQL body or field list changes, the view is dropped and recreated. View collections are read-only — `create`, `update`, `delete` return `405 Method Not Allowed`.

---

## Field types

All field builders except `Field.seqId` return a `FieldDef` with a `.view()` method for use in `ViewCollection`. Every field inherits these base options:

| Option | Type | Default | Description |
|---|---|---|---|
| `required` | `boolean` | `true` (unless `default` is set) | Whether the field must be present when creating a record |
| `default` | `any` | - | Default value written and returned when the field is omitted on create or bulk-create |
| `unique` | `boolean` | `false` | Creates a unique index on this field |
| `indexed` | `boolean` | `false` | Creates a non-unique index on this field |
| `name` | `string` | key name | Alternative column name in the database |
| `hidden` | `boolean` | `false` | Strip from non-admin responses and reject in `select` for ordinary callers |
| `error` | `(kind) => string \| undefined` | — | Callback for custom validation error messages |

### `Field.text(opts?)`

UTF-8 string. Stored as `TEXT` in SQLite.

```typescript
Field.text()
Field.text({ maxLength: 200 })
Field.text({ minLength: 3, maxLength: 100, default: "untitled" })
Field.text({ required: false, unique: true })
Field.text({ error: (kind) => kind === "maxLength" ? "Title is too long" : undefined })
```

| Option | Type | Description |
|---|---|---|
| `minLength` | `number` | Minimum string length |
| `maxLength` | `number` | Maximum string length |

### `Field.literalText(opts)`

A text field restricted to a fixed set of string values. The TypeScript type narrows to the exact literal union so filters and client SDK calls are type-checked against the allowed values. The server rejects values outside the set on create and update.

```typescript
Field.literalText({ literal: ["draft", "published"] })
Field.literalText({ literal: ["draft", "published"], default: "draft" })
Field.literalText({ literal: ["admin", "agent", "readonly"], required: false })
```

| Option | Type | Description |
|---|---|---|
| `literal` | `readonly string[]` | The allowed values (required, narrowed via `const` type param) |
| `default` | `literal[number]` | Default value — must be one of the allowed values |

### `Field.integer(opts?)`

Whole number. Stored as `INTEGER` in SQLite.

```typescript
Field.integer()
Field.integer({ min: 0, default: 0 })
Field.integer({ min: 1, max: 5 })
```

| Option | Type | Description |
|---|---|---|
| `min` | `number` | Minimum value (inclusive) |
| `max` | `number` | Maximum value (inclusive) |

### `Field.number(opts?)`

Floating-point number. Stored as `REAL` in SQLite.

```typescript
Field.number()
Field.number({ min: 0, max: 100 })
```

| Option | Type | Description |
|---|---|---|
| `min` | `number` | Minimum value (inclusive) |
| `max` | `number` | Maximum value (inclusive) |

### `Field.boolean(opts?)`

True/false. Stored as `INTEGER` (0/1) in SQLite. Default is `false` unless overridden.

```typescript
Field.boolean({ default: false })
Field.boolean({ default: true })
```

### `Field.date(opts?)`

Date/time stored as `TEXT` in SQLite. The server stores the provided string verbatim — no parsing or validation is applied. Use ISO 8601 strings by convention.

```typescript
Field.date()
Field.date({ required: false })
```

### `Field.email(opts?)`

A text field with built-in email format validation. Stored as `TEXT`. The server validates the format on create and update.

```typescript
Field.email()
Field.email({ required: false, unique: true })
```

### `Field.json(opts?)`

Arbitrary structured data. Serialized to a JSON string and stored as `TEXT`. The server serializes on write and deserializes on read.

```typescript
Field.json()
Field.json({ required: false })
```

### `Field.file(opts?)`

An uploaded file. Stores the filename as `TEXT` in SQLite. The actual bytes are stored in the file storage backend (local disk or S3). Files are served at `/api/files/:collection/:id/:filename`.

```typescript
Field.file()
Field.file({ maxSize: Bytes.fromMB(5), mimeTypes: ["image/jpeg", "image/png"] })
Field.file({ protected: true, maxSize: Bytes.fromGB(1) })   // requires auth token to download
```

| Option | Type | Description |
|---|---|---|
| `maxSize` | `number` | Maximum upload size in bytes. Use `Bytes.*` helpers |
| `mimeTypes` | `string[]` | Allowed MIME types. Supports wildcards like `"image/*"` |
| `protected` | `boolean` | If `true`, downloads require a short-lived JWT file token |

Byte size helpers:

```typescript
Bytes.fromKB(100)   // 102400
Bytes.fromMB(5)     // 5242880
Bytes.fromGB(1)     // 1073741824
Bytes.fromTB(1)     // 1099511627776
```

### `Field.relation(collection, opts?)`

A foreign key referencing another collection's record. Stores the target record's `id` (or another specified field) as `TEXT`. The `_target` phantom property is used by the client SDK's `WithExpand` type inference at compile time only — it is not serialized.

```typescript
Field.relation(Users)                     // stores Users.id
Field.relation(Users, { field: "email" }) // stores Users.email instead
```

| Option | Type | Description |
|---|---|---|
| `field` | `keyof C["fields"] \| "id" \| "created" \| "updated"` | Which field of the target to store. Defaults to `"id"` |

---

## Index examples

Indexes can be defined at the field level (for single-column cases) or in the `.indexes()` callback (for composite indexes or explicit unique constraints).

```typescript
// Field-level shortcuts
Field.text({ unique: true })     // UNIQUE index on this column
Field.text({ indexed: true })    // non-unique index on this column

// Callback — prefer this for composite indexes
.indexes((I) => [
  I.on("authorId"),                       // single non-unique index
  I.on("authorId", "published"),          // composite index
  I.unique("slug"),                       // single unique constraint
  I.unique("teamId", "userId"),           // composite unique constraint
])
```

---

## Rule system

Rules are TypeScript expressions evaluated server-side on every request. They are compiled to SQL `WHERE` clauses and enforced at the database layer.

Rules are defined server-side using `defineRule(Collection, (R) => ({ ... }))` from `@gettersethya/mira` and passed to `Mira.builder().rules([ ... ])`.

A missing rule for an action means **deny all** for that action. `Rule.public()` means allow all.

The `(R) => ({...})` callback receives a rule builder `R`. You must use `R.*` inside this callback — rule expressions cannot be created outside of it.

```typescript
import { defineRule, Rule } from "@gettersethya/mira"

const postsRules = defineRule(Posts, (R) => ({
  list:   /* rule */,
  view:   /* rule */,
  create: /* rule */,
  update: /* rule */,
  delete: /* rule */,
}))
```

- **BaseCollection**: accepts rules for `list`, `view`, `create`, `update`, `delete`.
- **AuthCollection**: accepts rules for `list`, `view`, `create`, `update`, `delete`, plus the additive `manage` rule. `R.selfId()` is a chainable operand representing the authenticated record's own `id`.
- **ViewCollection**: accepts rules for `list` and `view` only (`create`, `update`, `delete` are disallowed since views are read-only).

`manage` is auth-only and additive: it never bypasses the base create/update rule, but a matching manager may set `email`/`emailVerified` and change a password without `oldPassword`. It has no effect on `list`, `view`, or `delete`.

### Allow / deny shorthands

```typescript
Rule.public()   // always allow (1 = 1)
// omit the key   // always deny
```

### Auth checks

```typescript
// Any logged-in user
R.authId(Users).neq(R.literal(""))

// Specific user owns the record
R.field("authorId").eq(R.authId(Users))

// Edit your own record (inside AuthCollection)
R.selfId().eq(R.authId(Users))

// Check an attribute of the authenticated user's record
R.auth(Users, "role").eq(R.literal("admin"))
```

> **Use `R.literal("")`, not `R.literal(null)`, for the logged-in check.**
> `authId` is a string, and an unauthenticated request is already rejected before the
> rule even runs. In SQLite `value != NULL` evaluates to `NULL` (never true), so
> `R.authId(Users).neq(R.literal(null))` would deny *every* request:
>
> ```typescript
> // ✗ Wrong — matches nobody
> create: R.authId(Users).neq(R.literal(null)),
>
> // ✓ Correct — any logged-in user
> create: R.authId(Users).neq(R.literal("")),
> ```

### Field comparisons

```typescript
R.field("status").eq(R.literal("published"))
R.field("status").neq(R.literal("deleted"))
R.field("price").lt(R.literal(100))
R.field("price").lte(R.literal(100))
R.field("viewCount").gt(R.literal(0))
R.field("viewCount").gte(R.literal(0))
R.field("role").in(R.literal(["admin", "moderator"]))
R.field("title").startsWith(R.literal("Breaking:"))
R.field("body").contains(R.literal("effect"))
```

### Combining rules

```typescript
Rule.and(
  R.field("published").eq(R.literal(true)),
  R.authId(Users).neq(R.literal(""))
)

Rule.or(
  R.field("isPublic").eq(R.literal(true)),
  R.field("ownerId").eq(R.authId(Users))
)

Rule.not(R.field("archived").eq(R.literal(true)))
```

### Date arithmetic

```typescript
// Records created in the last 30 days
R.field("created").gte(Rule.dateAdd(Rule.now(), -30, "day"))

// Records expiring before today
R.field("expiresAt").lt(Rule.now())
```

Units accepted: `"day"`, `"hour"`, `"minute"`, `"second"`.

### Request values

```typescript
// Check a request header
Rule.request("header", "x-api-key").eq(R.literal("secret"))

// Check a query param
Rule.request("query", "preview").eq(R.literal("true"))

// Check a field in the create/update payload (null in list/view/delete)
Rule.request("body", "tenantId").eq(R.literal("tenant-a"))
```

### Subqueries

Use a subquery to enforce membership — for example, only members of a team can view a resource.

```typescript
const Members = BaseCollection.define("members", {
  userId: Field.text(),
  teamId: Field.text(),
})

// A post's teamId must match a team the authenticated user belongs to
Rule.subquery(Members, "teamId").where(
  R.field("userId").eq(R.authId(Users))
)
```

`Rule.subquery(collection, field)` checks that the current record's `field` value exists in `collection` for at least one row matching the `.where()` condition.

---

## Filter system

Filters are used in client queries. They are type-checked at compile time against the collection's field types.

```typescript
// Equality / comparison
f.field("published").eq(true)
f.field("viewCount").gt(0)
f.field("viewCount").gte(100)
f.field("price").lt(50)
f.field("price").lte(100)

// Set membership
f.field("status").in(["draft", "published"])

// String patterns
f.field("title").like("%effect%")    // dialect-aware (LIKE/ILIKE)

// Null checks
f.field("deletedAt").null()
f.field("deletedAt").notNull()

// Range
f.field("price").between(10, 100)

// Boolean logic
f.and(
  f.field("published").eq(true),
  f.field("viewCount").gte(100)
)
f.or(
  f.field("category").eq("tech"),
  f.field("category").eq("science")
)
f.not(f.field("archived").eq(true))
```

`like` matching is case-insensitive per dialect: SQLite uses ASCII `LIKE` under
the default `PRAGMA case_sensitive_like`, and PostgreSQL uses `ILIKE`. Both
engines add an `ESCAPE` clause: `ESCAPE '\'` on SQLite and `ESCAPE E'\\'` on
PostgreSQL. A backslash escapes `%` and `_`, and patterns without a backslash are
unchanged. Non-ASCII folding and text `ORDER BY` follow the database collation:
ASCII order matches SQLite, while mixed-case and non-ASCII order follow
PostgreSQL's locale.

---

## Plugin system

Plugins are the extension point for Mira. A plugin can:

- Run bootstrap code during server startup
- Intercept and modify record operations before they execute
- React to record operations after they complete (fire-and-forget)
- Register additional HTTP routes
- Add extra Effect service layers
- Register additional collections
- Declare lifecycle, cron, and layer hooks for the host app

Plugins are created with `MiraPlugin.define()` and registered with `app.extend()` before `.serve()`.

```typescript
import { MiraPlugin } from "@gettersethya/mira"
import { Effect } from "effect"

const myPlugin = MiraPlugin.define({
  onBootstrap: () => Effect.log("Server is starting..."),

  onRecordCreateSuccess: {
    handler: (ctx) => Effect.log(`Created ${String(ctx.result["id"])} in ${ctx.collection.name}`)
  },
})

app.extend(myPlugin).serve()
```

`onServe` and `onTerminate` exist on the plugin interface, but the current `serve()` launch flow does not reach them. Use `onBootstrap` for startup work and your platform's shutdown signal for cleanup.

### Wrapping a plain Effect Layer

If you have an existing Effect `Layer` and just want to run it as part of the app (e.g., a background job or a singleton service), wrap it with `MiraPlugin.fromLayer()`.

```typescript
import { MiraPlugin } from "@gettersethya/mira"
import { Layer, Effect, Schedule } from "effect"

// A background job that runs every minute
const backgroundJobLayer = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.repeat(
      Effect.log("background tick"),
      Schedule.fixed("1 minute")
    )
  )
)

app.extend(MiraPlugin.fromLayer(backgroundJobLayer)).serve()
```

---

### Lifecycle hooks

`serve()` runs `onBootstrap` during layer startup, after the socket binds and before requests are handled. `onServe` and `onTerminate` are declared on the plugin interface but are **not reached by the current `serve()` flow**; put required cleanup on your platform's shutdown signal instead.

```typescript
MiraPlugin.define({
  // Runs during layer startup, after the socket binds and before requests
  // are handled. Has access to AppConfig and CollectionService.
  onBootstrap: () =>
    Effect.gen(function* () {
      const cfg = yield* AppConfig
      yield* Effect.log(`Starting on port ${cfg.port}`)
    }),

  // Declared for completeness, but not invoked by serve() today.
  onServe: () => Effect.log("Server is ready"),
  onTerminate: () => Effect.log("Shutting down"),
})
```

---

### Record lifecycle hooks

Every CRUD operation fires up to four hook slots per plugin. Hooks within the same slot across multiple plugins run **serially in registration order**.

| Hook name | Stage | Blocks? | Can modify ctx? |
|---|---|---|---|
| `onRecordCreate` | Pre — before validation | yes | yes |
| `onRecordCreateExecute` | Execute — after validation, before write | yes | yes |
| `onRecordCreateSuccess` | After successful write | no (fire-and-forget) | no |
| `onRecordCreateError` | After a failed write | no (fire-and-forget) | no |
| `onRecordUpdate` | Pre — before validation | yes | yes |
| `onRecordUpdateExecute` | Execute — after validation, before write | yes | yes |
| `onRecordUpdateSuccess` | After successful write | no (fire-and-forget) | no |
| `onRecordUpdateError` | After a failed write | no (fire-and-forget) | no |
| `onRecordDelete` | Pre — before delete | yes | yes |
| `onRecordDeleteExecute` | Execute — immediately before delete | yes | yes |
| `onRecordDeleteSuccess` | After successful delete | no (fire-and-forget) | no |
| `onRecordDeleteError` | After a failed delete | no (fire-and-forget) | no |
| `onRecordList` | Pre — before list query | yes | yes (filter/sort/select/expand) |
| `onRecordListSuccess` | After successful list | no (fire-and-forget) | no |
| `onRecordListError` | After a failed list | no (fire-and-forget) | no |
| `onRecordView` | Pre — before single-record fetch | yes | yes (select/expand) |
| `onRecordViewSuccess` | After successful view | no (fire-and-forget) | no |
| `onRecordViewError` | After a failed view | no (fire-and-forget) | no |

**Blocking hooks** (pre and execute) receive a context object, may modify it, and must return it. The returned context is passed to the next plugin's hook. Only the fields the decorator forwards can change the operation: list hooks can rewrite `limit`, `filter`, `sort`, `select`, and `expand`; view hooks can rewrite `select` and `expand`; create and update forward rewritten `data`. Rewrites to `cursor`, `id`, and `auth` are not forwarded. **Fire-and-forget hooks** (success and error) run in a detach fiber — errors are logged but do not affect the HTTP response.

#### Context types

**`RecordHookContext`** — passed to `onRecordCreate`, `onRecordCreateExecute`, `onRecordUpdate`, `onRecordUpdateExecute`, `onRecordDelete`, `onRecordDeleteExecute`:

```typescript
interface RecordHookContext {
  collection: AnyCollectionDef      // the collection being operated on
  data:       RepoRecord            // the input data (request body fields)
  record:     RepoRecord | undefined // existing record; undefined on create
  auth:       AuthContext | undefined
}

interface AuthContext {
  collection: string     // the auth collection name (e.g. "users")
  record:     RepoRecord // the authenticated user's full record
}
```

**`RecordResultContext`** — passed to `onRecordCreateSuccess`, `onRecordUpdateSuccess`, `onRecordDeleteSuccess`. Extends `RecordHookContext`:

```typescript
interface RecordResultContext extends RecordHookContext {
  result: RepoRecord   // the record as it exists after the operation
}
```

**`ListHookContext`** — passed to `onRecordList`. Fields can be mutated to modify the query before it runs:

```typescript
interface ListHookContext {
  collection: AnyCollectionDef
  filter:     FilterNode | undefined         // modify to add extra filters
  sort:       SortOrder | undefined          // modify to change sort direction
  select:     ReadonlyArray<string> | null | undefined  // restrict returned fields
  expand:     ReadonlyArray<string> | null | undefined  // which relations to expand
  cursor:     number | string | null        // opaque; pass back unchanged
  limit:      number
  auth:       AuthContext | undefined
}
```

**`ListResultContext`** — passed to `onRecordListSuccess`. Extends `ListHookContext`:

```typescript
interface ListResultContext extends ListHookContext {
  items:       ReadonlyArray<RepoRecord>
  nextCursor:  number | string | null       // opaque; SQLite/libSQL number, PostgreSQL BIGINT string
}
```

**`ViewHookContext`** — passed to `onRecordView`:

```typescript
interface ViewHookContext {
  collection: AnyCollectionDef
  id:         string                                    // the record id being fetched
  select:     ReadonlyArray<string> | null | undefined
  expand:     ReadonlyArray<string> | null | undefined
  auth:       AuthContext | undefined
}
```

**`ViewResultContext`** — passed to `onRecordViewSuccess`. Extends `ViewHookContext`:

```typescript
interface ViewResultContext extends ViewHookContext {
  result: RepoRecord   // the fetched record
}
```

**`HookErrorContext`** — passed to all error hooks (`onRecordCreateError`, etc.):

```typescript
interface HookErrorContext {
  collection: AnyCollectionDef
  action:     string        // "create" | "update" | "delete" | "list" | "view"
  error:      unknown
  auth:       AuthContext | undefined
}
```

---

### Hook examples

#### Audit log (all collections)

```typescript
MiraPlugin.define({
  onRecordCreateSuccess: {
    handler: (ctx) =>
      Effect.log(`audit: created ${String(ctx.result["id"])} in ${ctx.collection.name}`)
  },
  onRecordUpdateSuccess: {
    handler: (ctx) =>
      Effect.log(`audit: updated ${String(ctx.result["id"])} in ${ctx.collection.name}`)
  },
  onRecordDeleteSuccess: {
    handler: (ctx) =>
      Effect.log(`audit: deleted ${String(ctx.result["id"])} in ${ctx.collection.name}`)
  },
})
```

#### Target specific collections

Pass a `collections` array to any hook to make it fire **only** when the operation is on one of those collections. Without `collections`, the hook fires for every collection.

```typescript
import { onCollection, onCollectionSuccess } from "@gettersethya/mira"

MiraPlugin.define({
  // Only fires for creates on "orders" and "line_items"
  onRecordCreateSuccess: onCollectionSuccess(
    ["orders", "line_items"],
    (ctx) => Effect.log(`New record in ${ctx.collection.name}: ${String(ctx.result["id"])}`)
  ),

  // Only fires for list queries on "posts"
  onRecordList: onCollection(
    ["posts"],
    (ctx) => Effect.succeed({ ...ctx, limit: Math.min(ctx.limit, 50) }) // cap limit
  ),
})
```

`onCollection(collections, handler)` builds a `RecordHook` / `ListHook`. `onCollectionSuccess(collections, handler)` builds a `RecordSuccessHook` / `ListSuccessHook`.

You can also set `collections` inline:

```typescript
MiraPlugin.define({
  onRecordCreateSuccess: {
    collections: ["orders"],
    handler: (ctx) => sendOrderConfirmationEmail(ctx.result),
  },
})
```

#### Modify list queries in a pre-hook

Pre-hooks on `onRecordList` can modify the query before it is executed. The hook must return the (optionally modified) context.

```typescript
MiraPlugin.define({
  // Force all list queries on "posts" to exclude archived posts
  onRecordList: {
    collections: ["posts"],
    handler: (ctx) => {
      const archivedFilter = Filter.field("archived").eq(false)
      const merged = ctx.filter
        ? Filter.and(ctx.filter, archivedFilter)
        : archivedFilter
      return Effect.succeed({ ...ctx, filter: merged })
    }
  },
})
```

#### Inject data in a pre-hook

```typescript
MiraPlugin.define({
  // Automatically set authorId to the authenticated user on create
  onRecordCreate: {
    collections: ["posts"],
    handler: (ctx) =>
      Effect.succeed({
        ...ctx,
        data: { ...ctx.data, authorId: ctx.auth?.record["id"] ?? null }
      })
  },
})
```

#### Abort an operation from an execute hook

Execute-hooks run after validation but before the write. If you `Effect.die` (or `Effect.fail`) from an execute hook, the operation is aborted and the error is returned to the client.

```typescript
MiraPlugin.define({
  onRecordCreateExecute: {
    collections: ["payments"],
    handler: (ctx) =>
      Effect.gen(function* () {
        const amount = ctx.data["amount"] as number
        if (amount > 10_000) {
          yield* Effect.die(new Error("Amount exceeds limit"))
        }
        return ctx
      })
  },
})
```

#### Add custom routes

Plugins can expose HTTP routes that are merged into the server router. Routes have access to the full service stack (`AppConfig`, `Repository`, `CollectionService`, `AuthService`, `SqlClient`, `FileSystem`, `Path`).

```typescript
import { HttpRouter, HttpServerResponse } from "effect/http"

MiraPlugin.define({
  routes: [
    HttpRouter.route(
      "GET",
      "/api/health",
      HttpServerResponse.json({ status: "ok" })
    )
  ],
})
```

#### Add extra collections

Plugins can register additional collections. These are auto-migrated on boot alongside the app's own collections.

```typescript
const AuditLogs = BaseCollection.define("audit_logs", {
  action:       Field.text(),
  collectionName: Field.text(),
  recordId:     Field.text(),
  actorId:      Field.text({ required: false }),
})

MiraPlugin.define({
  collections: [AuditLogs],
  onRecordCreateSuccess: {
    handler: (ctx) =>
      // Write to the extra collection via a service or custom route
      Effect.void
  },
})
```

---

## Cron jobs

Mira includes a built-in cron subsystem for scheduling recurring tasks. Crons are defined as `CronDef` objects with an Effect `Schedule` and a `handler` Effect, and are registered via the builder's `.crons()` method.

```typescript
import { Effect, Schedule } from "effect"
import { CronService } from "@gettersethya/mira"

const app = Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "mira.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Users, Posts])
  .crons([
    {
      name: "cleanup-expired-tokens",
      schedule: Schedule.fixed("1 hour"),
      handler: () => Effect.log("[cron] cleaning expired tokens..."),
    },
    {
      name: "sync-external-service",
      schedule: Schedule.cron("0 */6 * * *"),  // every 6 hours
      handler: () => Effect.log("[cron] syncing..."),
    },
  ])
  .build()
  .serve()
```

Cron names must be globally unique across all crons (including those registered by plugins). Duplicate names cause the server to fail at layer construction.

### CronDef

| Property | Type | Description |
|---|---|---|
| `name` | `string` | Unique cron identifier |
| `schedule` | `Schedule.Schedule<unknown, unknown, never>` | Effect Schedule — use `Schedule.fixed`, `Schedule.cron`, `Schedule.spaced`, etc. |
| `handler` | `() => Effect.Effect<void, unknown, R>` | The task to run. Default context includes `PlatformServices`, `AppConfig`, `Repository`, and `CollectionService`. |

### CronService

The `CronService` tag exposes methods for runtime interaction:

| Method | Returns | Description |
|---|---|---|
| `getAll()` | `Effect<CronState[]>` | Returns the current state of every registered cron |
| `runNow(name)` | `Effect<void, CronNotFoundError>` | Manually trigger a cron run outside its schedule |

`CronState` includes `name`, `status` (`"standby"` / `"running"`), `lastRunAt`, `lastStatus`, `lastDurationMs`, and `lastError`. After each run, success or error, the last-run snapshot is persisted in `_config` under `cron_state`; `status` is never persisted, so every boot starts at standby. `runNow(name)` forks the run and returns before the handler finishes.

### Cron hooks in plugins

Plugins can declare crons and hook into cron lifecycle events via the `MiraPlugin` interface:

| Hook | Signature | Description |
|---|---|---|
| `crons` | `CronDef[]` | Additional cron definitions merged with the app's own |
| `onCronStart` | `CronHook<CronContext>` | Before a cron tick begins — blocking, can modify context |
| `onCronExecute` | `CronHook<CronContext>` | After start hooks run, before the handler — blocking |
| `onCronSuccess` | `CronObserverHook<CronResultContext>` | After a successful run — fire-and-forget |
| `onCronError` | `CronObserverHook<CronErrorContext>` | After a failed run — fire-and-forget |
| `onCronFinished` | `CronObserverHook<CronFinishedContext>` | After any run (success or error) — fire-and-forget |

```typescript
MiraPlugin.define({
  crons: [
    {
      name: "nightly-report",
      schedule: Schedule.cron("0 2 * * *"),
      handler: () => Effect.log("Generating nightly report..."),
    },
  ],

  onCronSuccess: {
    crons: ["nightly-report"],
    handler: (ctx) => Effect.log(`Report ran in ${ctx.durationMs}ms`),
  },

  onCronError: {
    crons: ["nightly-report"],
    handler: (ctx) => Effect.log(`Report failed: ${String(ctx.error)}`),
  },
})
```

The `crons` filter on cron hooks works like `collections` on record hooks — omit it to match all crons, or pass an array of names to target specific ones. Cron hooks run serially within each slot, matching record hook semantics.

## Admin dashboard

The `@gettersethya/mira-dashboard` package is a ready-made plugin that adds an admin UI at `/_dashboard/`. It includes:

- Collection browser with record list, create, edit, and delete
- Per-collection **Connect** sheet: SDK snippets, raw `fetch`/`curl` calls, and a generated `mira.generated.ts`
- Logs and span viewer (works best with `makeTelemetryLayer`)
- App config display
- Superadmin account management
- Cron job listing and manual run trigger

```typescript
import { Mira, NodePlatform, SqliteDatabase, LocalFileStorage } from "@gettersethya/mira"
import { MiraDashboard } from "@gettersethya/mira-dashboard"
import { Posts, Users } from "./collections.js"

const app = Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "mira.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Users, Posts])
  .build()

app.extend(MiraDashboard).serve()
```

On first boot under `serve()`, the dashboard prints a first-boot registration URL to stdout:

```
[dashboard] Register at: http://localhost:8080/_dashboard/register?token=<token>
```

Open that URL to create the first superadmin account. Once an account exists, subsequent boots print the regular login URL instead.

The dashboard registers a `SuperAdminCollection` (an `AuthCollection`) under the name `_superadmin`. Its rules grant list, view, update, and delete only to `_superadmin` actors, and `create` is denied by default. Generic `POST /api/collections/_superadmin` and bulk create return `403` for anonymous and non-admin callers. A `_superadmin` token receives `ctx.admin = true` on generic collection and protected-file routes, so treat it as a root credential.

The registration token gates `POST /_dashboard/api/register`, rejects an empty stored token, an empty supplied token, or a mismatch with `403 invalid_token`, and only permits creation while the collection is empty. A bootstrap lookup failure fails closed without creating a record. `app.serve()` arms the token from `onBootstrap`; an embedder using `buildWebHandler()` must call `setRegisterToken(generateRegisterToken())` before registering. Dashboard routes create superadmins through an admin context. Across Mira core, an effective auth admin collection that explicitly keeps a public `create` rule still boots for compatibility, but startup logs one warning naming the collection, routes, risk, plugin-author remediation, and operator remediation (shadow the collection through app config collections with a safe definition or disable the plugin). Audit existing `_superadmin` rows before upgrading and remove any unrecognized accounts; removing a row invalidates its sessions on the next request, and rolling back to a pre-fix dashboard build restores the public create rule.

The dashboard also exposes cron management endpoints:

| Method | Path | Description |
|---|---|---|
| `GET` | `/_dashboard/api/crons` | List all registered cron jobs with their current state |
| `POST` | `/_dashboard/api/crons/:name/run` | Trigger immediate execution of a cron job |

### Connect sheet

Every collection page (`/_dashboard/collections/<name>`) has a **Connect** button next to *New record*. It opens a sheet with three tabs, all generated from the live schema served by `GET /api/_schema`:

- **SDK** — `createMiraClient(...).withCollections(collections)` usage for the collection (browser cookie and server token variants), the `@gettersethya/mira-tanstack-adapter` form, and the auth operations (`authWithPassword`, `register`, `me`) when the collection is an auth collection.
- **fetch** — the exact HTTP calls, switchable between `fetch` and `curl`, including the `filter` query param's JSON `FilterNode` AST.
- **Types** — a generated `mira.generated.ts` file containing `BaseCollection` / `AuthCollection` / `ViewCollection` definitions plus `InferRecord` and `CreateInput`/`UpdateInput` aliases, ready to copy or download. Switch between *This collection* (which pulls in relation targets so the file compiles) and *All collections*.

Snippet content is tailored to the collection kind: `view` collections show read-only calls only, `base` collections show full CRUD, and collections with `Field.file()` fields gain a multipart upload example. The base URL defaults to the configured `application_url` and is editable in the sheet.

---

## Telemetry

By default Mira uses `ConsoleTelemetryLayer`, which prints JSON trace spans to stdout:

```
[trace] {"span":"collection.list","traceId":"...","spanId":"...","durationMs":3.2,"status":"ok","attributes":{"collection":"posts","cache.hit":true}}
```

Pass `{ pretty: true }` to `makeConsoleTelemetryLayer` to print human-readable, Chalk-colored logs and spans instead:

```typescript
import { makeConsoleTelemetryLayer } from "@gettersethya/mira"

.telemetry(makeConsoleTelemetryLayer({ pretty: true }))
```

```text
08:07:42.159 INFO  Migrating 4 collections...  0a0aa8ba/cf6a2535
[trace] collection.list client 3.20ms ok posts cache.hit=true
```

To persist logs and spans, use `makeTelemetryLayer`. It writes through the `TelemetryStore` boundary. Dedicated storage opens a separate database from a full database preset; shared storage reuses the application `SqlClient` and `Dialect` when a second connection is impossible.

```typescript
import {
  LocalFileStorage,
  makeTelemetryLayer,
  Mira,
  NodePlatform,
  SqliteDatabase,
} from "@gettersethya/mira"

const app = Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "mira.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Users, Posts])
  .telemetry(makeTelemetryLayer({
    storage: {
      mode: "dedicated",
      database: SqliteDatabase({ filename: "mira-logs.db" }),
    },
    logConsole: true,
    pretty: true,
  }))
  .build()
```

On Bun, use `BunSqliteDatabase` from `@gettersethya/mira/bun` as the dedicated preset. Both entries export `makeTelemetryLayer`, `makeTelemetryLayerForClient`, `TelemetryStore`, `makeSqlTelemetryStoreLayer`, and `logCleanupCronDef`.

For libSQL, use `LibsqlDatabase` as the dedicated preset. Local `file:` telemetry reuses the SQLite WAL and checkpoint hooks. Remote libSQL skips setup and cleanup because sqld rejects writable pragmas. Each unbatched row is a network round trip, so set a batch and interval for remote:

```typescript
.telemetry(makeTelemetryLayer({
  storage: {
    mode: "dedicated",
    database: LibsqlDatabase({
      url: "libsql://your-db.turso.io",
      authToken: Redacted.make(process.env.TURSO_AUTH_TOKEN!)
    })
  },
  flushBatchSize: 100,
  flushInterval: "1 second"
}))
```

A `syncUrl` replica sets `TelemetryDatabase.migrateAtStartup` to false, so dedicated telemetry does not create tables on the replica. Shared telemetry on a replica needs `{ mode: "shared", migrate: false }`; migrate the tables on the primary and sync first.

For PostgreSQL, use shared storage to reuse the app `SqlClient`, `Dialect`, and pool. Dedicated mode opens a second pool from a `PostgresDatabase` and requires a separate database or schema; pointing it at the app database can make the app migrator treat `logs` and `spans` as app collections. PostgreSQL telemetry has no setup or cleanup statements and classifies `40001`, `40P01`, and `55P03` as retryable.

Dedicated mode applies `journal_mode=WAL`, `synchronous=NORMAL`, and `busy_timeout=5000` during construction, then migrates two collections into that database. Set `manageConnection: false` to keep a preset's explicit `synchronous` setting. Remote libSQL has no setup or cleanup statements; local libSQL gets `foreign_keys=OFF` as well.

- **`logs`** — structured log entries from `Effect.log()`. Fields: `seqId`, `level`, `message`, `traceId?`, `spanId?`, `created`, `updated`.
- **`spans`** — completed Effect spans. Fields: `seqId`, `name`, `traceId`, `spanId`, `parentSpanId?`, `kind`, `durationMs`, `status`, `error?`, `attributes`, `created`, `updated`.

Both tables index `created` for retention scans. Completed spans are offered to an unbounded queue and log rows to a bounded queue (10,000 entries) drained by scoped fibers, so record and span completion never blocks on I/O. On shutdown Mira interrupts the writers, drains both queues with a 2-second budget, and reports lost rows. The store is visible to the admin telemetry routes through `TelemetryStore`. `logConsole` echoes to stdout and `pretty` affects only that echo. Set `flushBatchSize` to batch rows per store call; the default of one preserves today's behavior.

`logCleanupCronDef` is a daily `0 0 * * *` job. It deletes rows older than `AppConfig.logRetentionDays` in batches of 1,000 through `TelemetryStore.deleteOlderThan`, then runs the dialect's cleanup hook (the SQLite checkpoint) and logs the deleted counts. Add it to `.crons([...])`. The default console telemetry does not provide a store, so the cron only works with `makeTelemetryLayer` or a custom `TelemetryStore`. Reading persisted telemetry needs a superadmin session; see the [HTTP API](../http-api/).

The telemetry endpoints (`GET /api/_telemetry/logs` and `GET /api/_telemetry/spans`) require a session from a plugin-declared admin collection and support cursor-based pagination via `?after=<seqId>&limit=<n>`. Logs return `{ logs, total, limit, nextCursor }`; spans return `{ spans, total, limit, nextCursor }`. Spans also accept `traceId`, and a bad telemetry filter is a `400`, not a `422`. The dashboard's log/span viewer uses these routes for continuous pagination. The telemetry read cursor is numeric and exact only below 2^53. Retention deletes by a `seqId` subquery, so a high `seqId` cannot be rounded to the wrong row.

---

## Schema introspection

`GET /api/_schema` returns an array of collection schemas. It requires a session from a plugin-declared admin collection; without an admin plugin the admin set is empty, so every authenticated session receives `403`, and missing or invalid tokens receive `401`.

```json
[
  {
    "name": "posts",
    "kind": "base",
    "fields": { ... },
    "required": [ ... ],
    "indexes": [ ... ],
    "viewQuery": null
  }
]
```

Each entry exposes `name`, `kind`, `fields`, `required`, `indexes`, and `viewQuery`. Field annotations (`x-system`, `x-hidden`, `x-generated`, `x-kind`) are preserved inside `fields` so UI dashboards and code generators can distinguish read-only/generated system fields, write-only password fields, and hidden fields.

---

## Client usage (browser)

```typescript
import { createMiraClient } from "@gettersethya/mira-client"
import { Posts, Users } from "./collections.js"

const mira = createMiraClient("/").withCollections({ posts: Posts, users: Users })
```

For browser clients, the server sets an HttpOnly `mira_token` cookie on successful login. The browser sends it automatically on every same-origin request — the client never reads or writes the token directly. Call `mira.auth.ensureSession()` from route guards (it is memoized per page load) or `mira.auth.refresh()` for a fresh check on app startup.

### Queries

Every query method returns a `ClientHandler<TData>` with two execution styles:

- `.raw()` — returns a `Promise<TData>`. Throws `MiraError` on failure.
- `.toEffect()` — returns an `Effect.Effect<TData, MiraError, HttpClient>` for use in Effect pipelines.

```typescript
// Paginated list - returns { items: Post[], nextCursor: number | string | null }
const { items, nextCursor } = await mira.posts.getList({
  filter: (f) => f.field("published").eq(true),
  sort:   "created",
  order:  "desc",
  limit:  10,
  cursor: null,          // pass nextCursor to fetch the next page
  expand: ["authorId"],  // joins the related Users record inline
  select: ["id", "title", "authorId"],  // restrict returned fields
}).raw()

// Single record by id — throws if not found
const post = await mira.posts.getOne("post-id").raw()

// First match or nothing — returns Option<Post> (never throws 404).
// The filter is a separate argument and is mandatory; the limit is forced to 1.
const latest = await mira.posts.getFirstOrNone(
  (f) => f.field("published").eq(true),
  { sort: "created", order: "desc" },
).raw()

// One page as a flat array. The server clamps the limit to 100.
// getFullList does not follow nextCursor; use getList to page.
const page = await mira.posts.getFullList({ limit: 100 }).raw()
```

`nextCursor` is opaque. The shipped SQLite and libSQL presets return a number;
PostgreSQL returns a decimal string for `BIGINT`. Pass it back unchanged; do not
convert a string cursor to a number.

### Mutations

Mutations follow a two-call pattern: `.create()` returns a handler, then `.raw(data)` executes it. This allows the handler to be stored in TanStack mutation options without executing immediately.

```typescript
// Create a record
const post = await mira.posts.create().raw({
  title:     "Hello world",
  published: false,
})

// Create with file upload — pass a File or Blob for file fields
const post = await mira.posts.create().raw({
  title:     "With image",
  thumbnail: new File([bytes], "cover.png", { type: "image/png" }),
})

// Update (partial patch)
const updated = await mira.posts.update().raw({ id: "post-id", data: { title: "Updated title" } })

// Delete
await mira.posts.delete().raw("post-id")
```

### Authentication

```typescript
// Register — wraps the collection create endpoint and does not auto-login.
// Open signup requires the auth collection's create rule to allow it.
const user = await mira.users.register().raw({
  email:           "user@example.com",
  password:        "password123",
  passwordConfirm: "password123",
})

// Login — server sets an HttpOnly cookie; browser sends it on every subsequent request
const { token, record } = await mira.users.authWithPassword().raw({
  email:    "user@example.com",
  password: "password123",
})

// On app startup (e.g. in onMount / useEffect) — restore session from persisted cookie
const loggedIn = await mira.auth.refresh()

// In route guards, prefer the per-page-load memoized check
const hasSession = await mira.auth.ensureSession()

// Check login state (synchronous — reflects last known state)
mira.auth.isLoggedIn()   // boolean

// Logout — clears the server cookie and resets the in-memory flag
mira.auth.clear()
```

### Effect-based usage

```typescript
import { Effect } from "effect"

Effect.gen(function* () {
  const { items } = yield* mira.posts.getList({ limit: 10 }).toEffect()
  const post      = yield* mira.posts.getOne("post-id").toEffect()
  const created   = yield* mira.posts.create().toEffect({ title: "New", published: false })
})
```

---

## Client usage (server-to-server)

When calling Mira from a server context (SSR, API routes, background scripts), use `{ type: "server" }`. The token is managed manually instead of being auto-stored.

```typescript
import { createMiraClient } from "@gettersethya/mira-client"
import { Posts, Users } from "./collections.js"

const mira = createMiraClient("http://localhost:3000", { type: "server" })
  .withCollections({ posts: Posts, users: Users })

// Obtain a token (e.g., service account credentials)
const { token } = await mira.users.authWithPassword().raw({
  email:    "service@example.com",
  password: "secret",
})

mira.auth.setToken(token)

// All subsequent calls include the Bearer token
const { items } = await mira.posts.getList({ limit: 100 }).raw()
```

---

## TanStack Query adapter

The TanStack adapter wraps a collection accessor's methods in `queryOptions` and
`mutationOptions` objects compatible with TanStack Query's `useQuery` and
`useMutation` hooks. It is framework-agnostic (no runtime dependency on TanStack)
and applied to the whole collection map in one call.

```typescript
// setup.ts
import { createMiraClient } from "@gettersethya/mira-client"
import { collectionAdapter } from "@gettersethya/mira-tanstack-adapter"
import { Posts, Users } from "./collections.js"

export const client = createMiraClient("/api").withCollections(
  { posts: Posts, users: Users },
  { adapter: collectionAdapter },
)
```

### Queries and mutations

```tsx
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { client } from "./setup.js"

function PostList() {
  const { data, isLoading } = useQuery(
    client.posts.getList({
      filter: (f) => f.field("published").eq(true),
      limit:  10,
    }).queryOptions
  )
  if (isLoading) return <p>Loading...</p>
  return <ul>{data?.items.map(p => <li key={p.id}>{p.title}</li>)}</ul>
}

function PostDetail({ id }: { id: string }) {
  const { data } = useQuery(client.posts.getOne(id).queryOptions)
  return <h1>{data?.title}</h1>
}

function CreatePost() {
  const queryClient = useQueryClient()
  const create = useMutation({
    ...client.posts.create().mutationOptions,
    onSuccess: () => client.posts.invalidateAll(queryClient),
  })
  const update = useMutation({
    ...client.posts.update().mutationOptions,
    onSuccess: (post) => client.posts.invalidateOne(queryClient, post.id),
  })
  const remove = useMutation({
    ...client.posts.delete().mutationOptions,
    onSuccess: () => client.posts.invalidateAll(queryClient),
  })
  return (
    <button onClick={() => create.mutate({ title: "New post", published: false })}>
      Create
    </button>
  )
}
```

### Solid and Svelte

The same call shape works everywhere — Svelte reads options through reactive getters:

```typescript
// Solid — createQuery / createMutation from @tanstack/solid-query
createQuery(() => client.posts.getList({ limit: 10 }).queryOptions)

// Svelte — reactive getters (v6) from @tanstack/svelte-query
createQuery(() => client.posts.getList({ limit: 10 }).queryOptions)
```

To adapt a single collection instead, call the adapter directly:
`collectionAdapter(client.collection(Posts), Posts.name, Posts.schema["x-collection-kind"])`.

### Query key structure

The adapter uses structured query keys. This lets you invalidate at any granularity.

```typescript
// ["posts", "getList",        { limit, filter, sort, order, cursor, select, expand }]
// ["posts", "getOne",         "post-id", { select, expand }]
// ["posts", "getFirstOrNone", { sort, order, select, expand }]
// ["posts", "getFullList",    { limit, filter, sort, order, select, expand }]
// ["posts", "me"]

// Invalidate all queries for "posts"
queryClient.invalidateQueries({ queryKey: ["posts"] })

// Invalidate only list queries
queryClient.invalidateQueries({ queryKey: ["posts", "getList"] })

// Invalidate a specific record
queryClient.invalidateQueries({ queryKey: ["posts", "getOne", "post-id"] })
```

The v1 key for `getFirstOrNone` does not include its filter argument. Use `getList` with a filter when the filter must be part of the cache identity.

`postsApi.invalidateAll(queryClient)` is a shortcut for invalidating all queries under `["posts"]`.
`postsApi.invalidateOne(queryClient, id)` is a shortcut for invalidating `["posts", "getOne", id]`.

---

## File serving

Files are served at `/api/files/:collection/:id/:filename`.

**Public files** — no auth required. Upload and download work immediately.

**Protected files** — `Field.file({ protected: true })` requires a short-lived JWT token to download. Obtain a token from `POST /api/files/token` (requires a valid Bearer token). Tokens expire in 5 minutes.

```typescript
// Step 1: request a file access token
const res = await fetch("/api/files/token", {
  method:  "POST",
  headers: {
    Authorization:  `Bearer ${token}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ collection: "posts" }),
})
const { token: fileToken, expiresAt } = await res.json()

// Step 2: pass it as a query param to download the file
const file = await fetch(`/api/files/posts/${recordId}/thumb.png?token=${fileToken}`)
```

File tokens are scoped to a single collection. A token issued for `"posts"` cannot access files from `"invoices"`.

---

## Commands

```bash
# Build all packages in dependency order (collection → client → mira → adapter → dashboard)
pnpm build

# Typecheck all packages (client must be built first)
pnpm -r typecheck

# Run all tests across all packages
pnpm -r test

# Lint the whole workspace with Oxlint in type-aware mode
# (@effect/tsgo adds the Effect diagnostics and rules)
pnpm lint

# Rebuild the dashboard SPA bundle (not part of `pnpm build`)
pnpm build:ui

# Refresh the Node vs Bun benchmark data shown on the landing /benchmarks page
pnpm benchmark:platforms

# Build individual packages
pnpm --filter @gettersethya/mira-collection build
pnpm --filter @gettersethya/mira-client build
pnpm --filter @gettersethya/mira build
pnpm --filter @gettersethya/mira-tanstack-adapter build
```

> Build order matters: `@gettersethya/mira-collection` and `@gettersethya/mira-client` must be built before running `pnpm lint`, typecheck, or tests in `@gettersethya/mira` or `@gettersethya/mira-tanstack-adapter`.

---

## Releasing

Releases are tag-driven and published by `.github/workflows/publish.yml`. Nothing is published from a laptop.

Before tagging, move the `## [Unreleased]` entries into a `## [<version>] - <YYYY-MM-DD>` section in `CHANGELOG.md` and commit it. That section is the GitHub release body; it must be non-empty. `pnpm release:alpha` / `pnpm release:stable` refuse to tag when it is missing, and the workflow extracts it with `scripts/release-notes.ts`.

| Git tag | npm dist-tag | Notes |
|---|---|---|
| `v0.1.0-alpha.33` | `alpha` **and** `latest` | pre-release. While the project is pre-1.0 the newest alpha also becomes `latest`, so the npm package page shows it. |
| `v0.1.0` | `latest` | stable; requires approval on the `npm_stable` environment |

```bash
# Bump all five manifests, commit, and create the tag (does not push)
pnpm release:alpha     # 0.1.0-alpha.32 -> 0.1.0-alpha.33
pnpm release:stable    # 0.1.0-alpha.32 -> 0.1.0

# Publish by pushing the tag
git push origin HEAD --follow-tags
```

`pnpm release:info v0.1.0-alpha.33` validates a tag against the manifests without changing anything. The workflow runs the same check first and refuses to build if the tag and the package versions disagree.

What the workflow does, in order:

1. **Verify** — every publishable manifest must share one version, and the tag must be `v<version>`.
2. **Build, typecheck, test** — `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm build:ui`, `pnpm -r typecheck`, `pnpm -r test`.
3. **Pack** — `pnpm pack` per package (rewrites `workspace:*` to exact versions) and uploads the tarballs as an artifact.
4. **Publish** — `npm publish` of the exact tarballs in dependency order (`collection → client → mira → adapter → dashboard`), skipping versions that already exist. Alpha releases then move the `latest` dist-tag onto the new version.
5. **Release** — a GitHub Release whose body is the matching `CHANGELOG.md` section (marked pre-release for alpha).

### One-time npm setup

Authentication uses **npm Trusted Publishing (OIDC)**, so there is no `NPM_TOKEN` in this repository. Short-lived credentials are exchanged per run and npm attaches provenance attestations automatically.

For each of the five packages on npmjs.com → **Settings → Trusted publisher**, add **two** GitHub Actions entries:

| Field | Value |
|---|---|
| Organization or user | `GetterSethya` |
| Repository | `mira` |
| Workflow filename | `publish.yml` |
| Environment | `npm_alpha` (no reviewers) / `npm_stable` (required reviewers) |

When creating each entry, tick **Allow npm publish**. On the `npm_alpha` entry also tick **Allow npm dist-tag**, because the alpha job moves `latest` onto the freshly published version; the `npm_stable` entry needs publish only (it passes `--tag latest` at publish time).

Then set **Publishing access** to *Require two-factor authentication and disallow tokens*. Each package's `repository` field must stay pointed at this repo — npm rejects the publish otherwise.

Finally, add a **tag protection rule** for `v*` in the repository settings so only maintainers can create release tags. The `build` job needs no secrets; publish jobs only request `id-token: write`.
