Wire the browser entry points, workers, and WASM assets so the page can boot the in-tab backend. Install one database adapter, start one request worker, and serve the engine files next to your workers. The setup targets Chromium 121+.

## At a glance

- The browser setup requires Chromium 121+.
- Install either SQLite WASM or use the bundled PGlite adapter, one adapter only. [Worker and WASM assets](#worker-and-wasm-assets)
- Never import `@gettersethya/mira` or `@gettersethya/mira/bun` in browser code.

## Worker and WASM assets

```install
pnpm add @gettersethya/mira effect@4.0.0
# SQLite WASM:
pnpm add @effect/sql-sqlite-wasm@4.0.0
```

`@effect/wa-sqlite` is the SQLite engine peer of `@effect/sql-sqlite-wasm`, and pnpm installs it automatically. Add it explicitly only if peer auto-install is disabled or your build resolves the `wa-sqlite.wasm` asset itself.

`@effect/sql-pglite` and `@electric-sql/pglite` are bundled dependencies, so the PGlite preset needs no extra adapter install. The two presets are alternatives: install SQLite WASM only when you use that preset, never both.

| Subpath | Contents |
|---|---|
| `@gettersethya/mira/browser` | `Mira`, `BrowserPlatform`, `browserStorage`, `makeBrowserApp`, `startRequestWorker`, bridge and boot errors. Driver-free. |
| `@gettersethya/mira/browser/client` | `createBrowserClient`, `browserSqliteWasm`, `browserPglite`, eviction errors. Page-only. |
| `@gettersethya/mira/browser/sqlite-wasm` | `SqliteWasmDatabase`, `startSqliteWorker`, SQLite config types. |
| `@gettersethya/mira/browser/pglite` | `PgliteBrowserDatabase`, `PgliteBrowserConfig`. |

The four subpaths keep the two drivers apart: a SQLite-only app never imports PGlite, and a PGlite-only app never imports SQLite WASM. The request worker builds the app. SQLite WASM receives a transferred port only in OPFS mode; PGlite runs in the same worker.

Keep `@gettersethya/mira` and `@gettersethya/mira/bun` out of browser code. Both pull in Node or Bun platform layers.

```ts
import { browserStorage, BrowserPlatform, makeBrowserApp, Mira, startRequestWorker } from "@gettersethya/mira/browser"
import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"
import { Posts } from "./collections.js"

startRequestWorker(self, {
  build: (init) =>
    makeBrowserApp(
      Mira.builder()
        .platform(BrowserPlatform)
        .database(SqliteWasmDatabase.fromWorker(init))
        .storage(browserStorage.fromWorker(init))
        .collections([Posts])
        .build(),
      init
    )
})
```

For PGlite, swap in `PgliteBrowserDatabase.fromWorker(init)` from `@gettersethya/mira/browser/pglite` and keep the rest of the worker the same.

Only SQLite WASM in OPFS mode needs a second worker entry: `startSqliteWorker(self, { dbName: "example" })` from the sqlite-wasm subpath.

`makeBrowserApp` adds only the web handler, the ready probe, the telemetry routes, and the lifecycle. The builder owns composition, including `migrations` and auth collections.

## Database presets

| Preset | Import | Worker | Persistence | Eviction |
|---|---|---|---|---|
| SQLite WASM memory | `/browser/sqlite-wasm` | none | lost on reload | none |
| SQLite WASM OPFS | `/browser/sqlite-wasm` | SQLite worker | OPFS | marker, warning, Reset |
| PGlite memory | `/browser/pglite` | none | lost on reload | none |
| PGlite idb | `/browser/pglite` | none | IndexedDB | marker, version check, warning, Reset |

### Descriptor and locks

The page passes a descriptor that matches the preset. The descriptor sets the Web Lock and the kind. `createBrowserClient` returns an `Effect`, not a promise, so run it once at the page bootstrap boundary with `Effect.runPromise`:

```ts
import { Effect } from "effect"
import { browserSqliteWasm, createBrowserClient } from "@gettersethya/mira/browser/client"

const bridge = await Effect.runPromise(
  createBrowserClient({
    appId: "example",
    databaseName: "example",
    database: browserSqliteWasm({ workerUrl: sqliteWorkerUrl }),
    requestWorkerUrl
  })
)
```

The returned `BrowserClient` methods (`ready`, `fetch`, `fetchFile`, `clearFiles`, `dispose`, and `telemetry.logs`, `telemetry.spans`, `telemetry.maintain`) are Effect values too. Run each with `Effect.runPromise`, or compose them inside one Effect pipeline.

`fromWorker` reads the page `databaseKind` and `databaseName`, and rejects a mismatch with `BrowserDatabaseKindMismatchError` or `BrowserDatabaseNameMismatchError` before `ready`. It rejects a mismatch before changing the store.

A durable preset without a descriptor fails with `BrowserDatabaseLockRequiredError`. OPFS files and a PGlite IndexedDB store open only with the lock.

For SQLite WASM and memory PGlite, the default lock is the origin-wide `mira-browser-db`. For PGlite on IndexedDB, the lock is per database: `mira-browser-db-<databaseName>`, with `databaseName` defaulting to `appId`.

Every client also holds an app lock, `mira-browser-app-<appId>`, so a second tab of the same app id is refused even under a different database name.

Pass `lockName` only for a test or a separate verification database. Give a concurrent verification its own `appId`.

Several PGlite apps and databases can share one origin, each behind its own lock. SQLite OPFS keeps one open database per origin; a second SQLite tab fails with `BrowserLockUnavailableError` and its workers do not start. A SQLite app and a PGlite app use separate origins; open one family per origin.

If a store or probe check fails, boot rejects with `BrowserEvictionCheckError` and the workers stop. It offers no Reset.

A marker write failure keeps the app serving with `storageWarning` only when every storage write fails. [Browser storage](/docs/runtime/browser/storage/) owns recovery.

## Ready

`client.ready` is an Effect that completes after the worker starts and its migration layer completes. On first boot or adoption, it writes the eviction marker; it also upgrades an existing marker that lacks a kind or PGlite version. `client.fetch` is an Effect too, and it waits for `ready` internally, so run `client.ready` once during bootstrap with `Effect.runPromise`, or let the first request wait on `client.fetch`. Startup can take longer than later requests because migrations run before ready.

## Server-mode client

Point a server-mode client at the bridge with `createMiraClient(location.origin, { type: "server", transport: bridge.httpClient })`. The base URL must be absolute; the bridge transport rejects relative URLs.

## Continue

- [Browser auth](/docs/runtime/browser/auth/): bearer login and browser password storage.
- [Browser hosting](/docs/runtime/browser/hosting/): build output, engine assets, and the host contract.
- [Browser storage](/docs/runtime/browser/storage/): persist the database, quotas, eviction, and Reset.
- [Browser files](/docs/runtime/browser/files/): uploads, limits, allowlists, protected reads, and thumbnails.
- [Browser security](/docs/runtime/browser/security/): the threat model, CSP, and isolation options.
- [PGlite](/docs/database/pglite/): the server PGlite preset and offline backup, for contrast with the browser preset.
