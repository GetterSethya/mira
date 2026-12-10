libSQL runs the SQLite dialect over a local file, a remote Turso or sqld endpoint, or an embedded replica that syncs from a remote primary. Pick the URL that matches where the primary lives. For a plain local file on Node or Bun, [SQLite](/docs/database/sqlite/) is the bundled preset.

## Choose a URL

```ts
import { LibsqlDatabase } from "@gettersethya/mira"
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

| URL | Use it when |
|---|---|
| `file:./mira.db` | The database is a local file reached through the libSQL client, with no remote primary. |
| `libsql://your-db.turso.io` | Turso or sqld is the primary and the app talks to a remote endpoint with an auth token. |
| `file:` plus `syncUrl` | The app runs against a local embedded replica that syncs from a remote primary. |

`LibsqlDatabase` runs on Node and Bun, and `TursoDatabase` is an alias for the same preset. `authToken` is a `Redacted` value, so wrap the token from your environment instead of passing a plain string. The tested set is `@effect/sql-libsql` 4.0.0, `@libsql/client` 0.18.0, and sqld `v0.24.33` on SQLite 3.47.0. The driver loads only when the preset is built, so importing `@gettersethya/mira` does not load the native addon. `@libsql/client` ships platform-native binaries.

## Remote Turso and sqld

A remote URL uses `libsql:`, `http:`, `https:`, `ws:`, or `wss:`. Pass the endpoint token as `authToken`. Remote libSQL applies no writable pragmas because sqld rejects them, so `synchronous` with a remote URL fails at construction instead of being silently ignored.

The write transaction serializes its own DDL, so run migrations on one instance or as a deploy step for a remote deployment. The [migrations page](/docs/database/migrations/) owns the step order and the destructive gate.

## Embedded replicas

Add `syncUrl`, a remote primary URL, to a local `file:` URL and the preset becomes an embedded replica. `syncInterval` is in seconds and requires `syncUrl`. The replica preset sets `migrateAtStartup: false`, so migrate the primary, sync the replica, then start the app.

Mira does not call `sync()` itself and does not claim read-your-writes across a replica. Do not assume a read from the replica reflects the latest write to the primary. Use a replica when the app should run next to a local copy and can tolerate sync lag, not when every read must see the last write.

## Local pragmas and invalid combinations

A local `file:` or `":memory:"` libSQL database applies WAL, `busy_timeout=5000`, `foreign_keys=OFF`, and an optional `synchronous` mode with the same `FULL`, `NORMAL`, and `OFF` meanings as the SQLite presets. Those explicit busy-timeout and foreign-key values are libSQL-only; the shared dialect facts, including table rebuilds and the support behavior, are documented once on [SQLite](/docs/database/sqlite/#pragmas-and-limits/).

Invalid combinations fail at construction:

- a remote URL with `synchronous`
- a remote URL with `syncUrl`
- a plain local URL with `authToken`, which is only valid for a remote URL or a local `file:` URL with `syncUrl`
- a `":memory:"` URL with `syncUrl`, because an in-memory database cannot be an embedded replica
- `syncInterval` without `syncUrl`
- a `syncUrl` that is not a remote libSQL URL

## Support

::: support database-sqlite-libsql
:::

## Continue

- [SQLite](/docs/database/sqlite/): the local Node and Bun presets, pragmas, and single-process writer limits.
- [Migrations](/docs/database/migrations/): the deploy step for a remote primary and the dialect differences.
- [PostgreSQL](/docs/database/postgresql/): move to a server with pooling, concurrency, and an advisory lock.
