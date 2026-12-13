Persist logs and spans next to the app database or in a dedicated store. Console output is the default; SQL storage adds retention and querying.

## Console telemetry

`ConsoleTelemetryLayer` prints one JSON line per completed span prefixed `[trace]`, plus structured logs carrying `traceId` and `spanId` when a span is active. `makeConsoleTelemetryLayer({ pretty: true })` switches the console echo to Chalk output.

## SQL storage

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

For a SQLite dedicated database, the layer applies `journal_mode=WAL`, `synchronous=NORMAL`, and `busy_timeout=5000` at construction, then migrates `logs` and `spans`. Both tables index `created`, so retention scans do not read the whole table. Shared mode reuses the app database and its pool.

## Dedicated and shared

Dedicated telemetry per database:

| Database | Dedicated mode |
|---|---|
| PostgreSQL | Needs a second `PostgresDatabase` and a separate database or schema. Shared is recommended. Pointing it at the app database can make the app migrator treat `logs` and `spans` as app collections. |
| File-backed PGlite | Refused: PGlite is single-writer, so shared is the only option. `memory://` may use dedicated. |
| MySQL, MariaDB | Needs a second `MysqlDatabase` and its own database, not a schema. Shared is recommended. |

## Batching and replicas

Set `flushBatchSize` to batch rows per store call. The default of one preserves current behavior. For remote libSQL, each unbatched row is a network round trip, so set `flushBatchSize: 100` and `flushInterval: "1 second"`.

A `syncUrl` replica sets `migrateAtStartup` to false. Migrate the telemetry tables on the primary and sync first. Shared telemetry on a replica needs `{ mode: "shared", migrate: false }`.

## Queues and shutdown

Completed spans go onto an unbounded queue and log rows onto a bounded 10,000-entry queue, each drained by a scoped fiber, so completion never blocks on I/O.

On shutdown Mira interrupts the writers, drains both queues with a 2-second budget, and reports log rows dropped because the bounded queue was full. `logConsole` echoes to stdout. `pretty` affects only that echo, never the stored rows.

## Retention

Add `logCleanupCronDef` to `.crons([...])` for retention. It is a daily `0 0 * * *` job deleting `logs` and `spans` older than `AppConfig.logRetentionDays` through `TelemetryStore.deleteOlderThan`, in batches of 1,000 using the `created` index.

The default console telemetry has no store, so retention needs `makeTelemetryLayer(...)` or a custom store. Reading persisted telemetry needs a superadmin session. See the [HTTP API](/docs/reference/http-api/).
