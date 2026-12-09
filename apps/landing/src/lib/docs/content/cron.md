A cron is a named Effect schedule that runs beside your app in its own fiber. Register it once, and Mira starts it after boot, records the last outcome, and lets you inspect or trigger it.

## Define a cron

```ts
import { Effect, Schedule } from "effect"
import { CollectionService, type CronDef } from "@gettersethya/mira"
import { Posts } from "./collections.js"

export const digestCron: CronDef = {
  name: "digest:hourly",
  description: "Count posts on the first page every hour",
  schedule: Schedule.cron("0 * * * *"),
  handler: () =>
    Effect.gen(function* () {
      const svc = yield* CollectionService
      const page = yield* svc.list(Posts, null, 100, { headers: {}, query: {}, admin: true })
      yield* Effect.logInfo(`[digest] ${page.items.length} posts on the first page`)
    })
}
```

A cron definition is `{ name, description?, schedule, handler }`. The schedule is an Effect `Schedule`, and the handler returns an Effect using the default services `PlatformServices | AppConfig | Repository | CollectionService`. `description` is optional.

## Register and persist state

Register a definition with `.crons([digestCron])` on the builder or with `crons` on a plugin. Names must be unique across the builder and every plugin, and a duplicate dies at boot.

Each definition gets a scoped fiber, and the first tick is skipped. `CronService.getAll()` returns state, and `CronService.runNow(name)` triggers a run.

After each run, success or error, Mira writes one JSON blob to `_config` under the `cron_state` key, keyed by cron name. It stores `lastRunAt`, `lastStatus`, `lastDurationMs`, and `lastError`, and boot restores those into `CronState`. `_config` is owned by the [operations](/docs/operations/) layer, so treat the row as internal state.

- `status` (`"standby"` or `"running"`) is never persisted. Every boot starts from standby.
- Persistence write failures and corrupted stored JSON are logged as warnings. A bad blob falls back to empty state at boot.

`runNow` forks the run and returns before the handler finishes. It skips the start and execute hooks and still records the outcome. An unknown name fails with `CronNotFoundError`.

## Observe runs and failures

Cron hooks follow the record stages. `onCronStart` and `onCronExecute` block and may rewrite the context, while `onCronSuccess`, `onCronError`, and `onCronFinished` are detached observers. Per tick the order is start, execute, the run, then success or error plus finished.

Each cron hook accepts an optional `crons` allowlist; omit it to observe every cron. Use the error stage for alerts and the finished stage for metrics. A detached observer failure cannot fail the run.

## Continue

- [Hooks](/docs/hooks/): the blocking and observer stages behind the cron hooks.
- [Dashboard](/docs/plugins/dashboard/): read cron state and trigger runs from the admin UI.
- [Operations](/docs/operations/): configure the database and process that own persisted cron state.
