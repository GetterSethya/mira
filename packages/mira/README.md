# @gettersethya/mira

[![npm](https://img.shields.io/npm/v/@gettersethya/mira)](https://www.npmjs.com/package/@gettersethya/mira)

> **Early pre-alpha.** Breaking changes may occur without notice.

Self-hosted backend in TypeScript using [Effect v4](https://effect.website). Define collections, get a full REST API with auth, file storage, access rules, and schema migrations — all with zero config.

**Documentation:** https://gettersethya.github.io/mira/docs/

## Installation

```bash
npm install @gettersethya/mira @gettersethya/mira-collection effect
# or
pnpm add @gettersethya/mira @gettersethya/mira-collection effect
```

PGlite is optional. Install it only when you want an in-process PostgreSQL engine:

```bash
npm install @effect/sql-pglite @electric-sql/pglite
# or
pnpm add @effect/sql-pglite @electric-sql/pglite
```

## Quick start

```typescript
import { defineRule, LocalFileStorage, Mira, NodePlatform, Rule, SqliteDatabase } from "@gettersethya/mira"
import { Posts, Users } from "./collections.js"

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

app.serve({ port: 3000 })
```

The builder uses phantom types to enforce step ordering — TypeScript will not let you call `.build()` until all four required steps are complete.

On first boot, Mira auto-generates a `jwt_secret`, runs schema migrations, and creates SQL views for view collections. Everything is persisted in the database.

## Builder steps

| Step | Required | Description |
|---|---|---|
| `.platform(p)` | Yes | Runtime environment (Node.js, etc.) |
| `.database(d)` | Yes | Database backend |
| `.storage(s)` | Yes | File storage backend |
| `.collections(c)` | Yes | Collection definitions |
| `.rules(r)` | No | Array of `RuleBinding` from `defineRule(collection, cb)` |
| `.crons(c)` | No | Array of `CronDef` — scheduled tasks using Effect `Schedule` |
| `.telemetry(layer)` | No | Custom Effect telemetry layer |
| `.cors(c)` | No | CORS config. Defaults to permissive (`*`), so a separately-hosted frontend works with zero config |
| `.migrations(m)` | No | Schema-migration options (`allowDestructive`, `logLevel`). Defaults to additive-only |
| `.extend(plugin)` | No | Register a `MiraPlugin` (lifecycle hooks, routes, crons, layers) |

## Migrations

On boot, Mira auto-migrates collection schemas. Additive changes (new tables,
new columns, new indexes) apply automatically. Destructive changes — `dropTable`,
`dropColumn`, and an `alterColumn` that changes the type or makes a column
`NOT NULL` — are skipped with a warning unless explicitly allowed. Relaxing
nullability and changing a default are treated as non-destructive:

```typescript
Mira.builder()
  // ... required steps
  .migrations({ allowDestructive: true })
  .build()
```

SQLite can execute `dropColumn` natively, but it cannot `ALTER COLUMN`. When a
column's type, nullability, or default changes, the SQLite dialect rebuilds the
affected table: create a scratch table, copy rows with `INSERT … SELECT`, transfer
`sqlite_sequence`, drop and recreate the table, then recreate indexes. A column
becoming `NOT NULL` with a default is copied through `COALESCE(column, default)`.
The rebuild also subsumes that table's add/drop/index steps. The whole plan is
rendered before the migration transaction opens and checked to contain real
SQL; view validation probes run inside the transaction. SQLite returns an empty
cleanup list.

A `dropColumn` plan with tracked views also drops the views that depend on the
changed table, recreates them after the column change, and validates their
declared properties plus `seqId`. A view whose query or declared properties
still name the dropped column fails the migration and rolls back. This covers
local SQLite and libSQL. Views created outside Mira are not tracked; a native
drop fails immediately if such a view names the column, and a table rebuild can
leave it broken. See #59 for detection.

## Platforms

```typescript
import { NodePlatform } from "@gettersethya/mira"

// Provides: CryptoService, FileSystem, HttpServerFactory, AuthService
```

## Databases

```typescript
import { SqliteDatabase } from "@gettersethya/mira"

SqliteDatabase({ filename: "mira.db" })
SqliteDatabase({ filename: ":memory:" })  // in-memory for tests
```

### PGlite (in-process PostgreSQL)

PGlite runs PostgreSQL 18.7 inside your process. Install both driver packages in your app, not in Mira itself:

```bash
npm install @effect/sql-pglite @electric-sql/pglite
# or
pnpm add @effect/sql-pglite @electric-sql/pglite
```

You do not need a separate database server or a `DATABASE_URL`. Pass the preset to the builder's `.database()` step:

```typescript
import { LocalFileStorage, Mira, NodePlatform, PgliteDatabase } from "@gettersethya/mira"
import { Posts, Users } from "../collections.js"

const app = Mira.builder()
  .platform(NodePlatform)
  .database(PgliteDatabase({ dataDir: "./data" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Users, Posts])
  .build()

app.serve({ port: 3000 })
```

The preset accepts these options:

```typescript
const database = PgliteDatabase({
  dataDir: "./data",        // omit or use "memory://" for an ephemeral database
  relaxedDurability: false, // false is durable; true trades durability for speed
  statementTimeoutMs: 30_000
})
```

`@electric-sql/pglite@0.5.17` is 9,321,695 bytes as a tarball and 26,369,652 bytes unpacked. `@effect/sql-pglite@4.0.0` is 65,245 bytes as a tarball and 246,558 bytes unpacked. Tested with `@electric-sql/pglite` 0.5.17 and PostgreSQL 18.7. Installing Mira without these packages adds about 26,609,997 bytes less than installing them.

The driver is loaded lazily when the layer is built, so importing Mira never loads the engine. A layer built without the peers fails with `PgliteConfigError` and an install command.

One writer may hold a `dataDir` at a time. If a crashed process left a lock, run `mira-pglite-unlock <dataDir> --force` after confirming the process is gone.

When bundling with `bun build` in a project without the peers, pass `--external @electric-sql/pglite --external @effect/sql-pglite` even if your app does not use PGlite. The public entry re-exports the preset, so the bundler sees the dynamic imports. With the peers installed, copy these three files from the installed engine's `dist` directory next to your bundle: `initdb.wasm`, `pglite.data`, and `pglite.wasm`.

Node and Bun are supported. Browser/IndexedDB support is not included.

### PGlite backup and restore

Backups are offline and database-only. Stop the app first; uploads and files outside the database are not included.

```bash
mira-pglite-backup backup ./data ./backup/data.gz
mira-pglite-backup verify ./backup/data.gz
mira-pglite-backup restore ./backup/data.gz ./restored --replace
```

`verify` loads the dump into a temporary directory and proves it starts. `restore` validates the sidecar checksum and versions, stages the load, journals a two-phase swap, and keeps the previous directory as `<target>.previous-*`. Use `restore --resume <dataDir>` after a crash and `restore --resume <dataDir> --cleanup-previous` after verifying the new data.

The CLI writes a `.mira-pglite-version` marker inside the data directory and a `<dump>.mira-version.json` sidecar with the checksum and metadata table pair. A marker mismatch fails closed; `allowVersionMismatch` is only for same-major recovery. A directory created before the marker existed requires one app boot with `allowUnmarkedAdopt: true` before it can be backed up. Cross-major PostgreSQL upgrades use a logical export/import into a new database, not this CLI.

Dumps contain password hashes, session material, and the JWT secret. Keep them private. Staging plus the previous directory can need up to three copies of the expanded database; snapshot the filesystem for very large databases.

## Storage

```typescript
import { LocalFileStorage, S3CompatibleStorage } from "@gettersethya/mira"

LocalFileStorage({ directory: "./uploads" })

// S3-compatible buckets (AWS S3, MinIO, R2, LocalStack); the bucket must exist.
S3CompatibleStorage({
  endpoint: "http://localhost:9000",
  bucketName: "mira-uploads",
  regionName: "us-east-1",
  accessKey: "minioadmin",
  secret: "minioadmin",
})
```

S3 options accept plain values or Effect `Config` values; see the root README for the
full configuration and `publicBaseUrl`/path-style notes.

## CORS

By default the server is fully permissive (`Access-Control-Allow-Origin: *`), so a frontend hosted on another origin works with zero configuration. `OPTIONS` preflights are answered automatically, and error responses carry CORS headers too.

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

`credentials: true` combined with a wildcard origin throws at build time.

## Auto-generated endpoints

Each collection gets a full set of REST endpoints:

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/collections/:collection` | List (filter, sort, cursor, expand, select) |
| `GET` | `/api/collections/:collection/:id` | Get one |
| `POST` | `/api/collections/:collection` | Create |
| `PATCH` | `/api/collections/:collection/:id` | Update |
| `DELETE` | `/api/collections/:collection/:id` | Delete |
| `POST` | `/api/collections/:collection/auth-with-password` | Login (auth collections only) |
| `GET` | `/api/auth/me` | Current authenticated record |
| `POST` | `/api/auth/logout` | Revoke the presented token and clear the cookie |
| `POST` | `/api/auth/logout-all` | Revoke every session for the current user |
| `POST` | `/api/files/token` | Request protected file token |
| `GET` | `/api/files/:collection/:id/:filename` | Serve file |
| `GET` | `/api/_schema` | Schema introspection (admin collection session required) |
| `GET` | `/api/_telemetry/logs` | Read persisted logs (admin collection session required) |
| `GET` | `/api/_telemetry/spans` | Read persisted spans (admin collection session required) |

`nextCursor` is opaque: the shipped SQLite and libSQL presets return a number, PostgreSQL returns a decimal string for `BIGINT`, and callers pass the value back unchanged.

## Cron jobs

Register scheduled tasks via the `.crons()` builder step. Each cron uses an Effect `Schedule` to define its recurrence.

```typescript
import { Schedule } from "effect"
import { CronService } from "@gettersethya/mira"

const app = Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "mira.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Users, Posts])
  .crons([
    {
      name: "cleanup",
      schedule: Schedule.fixed("1 hour"),
      handler: () => Effect.log("[cron] cleaning up..."),
    },
  ])
  .build()
  .serve()
```

Cron names must be globally unique; each definition gets a scoped fiber and the first tick is skipped. Use `CronService.getAll()` to inspect state and `CronService.runNow(name)` to trigger immediate execution; `runNow` forks the run and returns before the handler finishes. Last-run snapshots persist in `_config` under `cron_state`, while live status starts at standby on every boot. Plugins can declare crons via `crons` and hook into `onCronStart`/`onCronExecute`/`onCronSuccess`/`onCronError`/`onCronFinished`.

See the [Mira root README](https://github.com/gettersethya/mira#cron-jobs) for full cron documentation.

## Testing with the service layer

Use `.buildServiceLayer()` to get an Effect `Layer` for all services without starting an HTTP server:

```typescript
import { Effect, Layer } from "effect"

const serviceLayer = app.buildServiceLayer()

const test = Effect.gen(function* () {
  // inject and use services directly
}).pipe(Effect.provide(serviceLayer))
```

## More

See the [Mira root README](https://github.com/gettersethya/mira) for collection definitions, field types, rules, filter DSL, and client usage.
