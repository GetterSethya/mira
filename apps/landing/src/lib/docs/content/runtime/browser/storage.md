Persist the in-tab database and files in OPFS or IndexedDB, and recover when the browser evicts them. Browser storage needs Chromium 121+, and `reset()` is the only recovery for an evicted database.

## At a glance

- An evicted database needs `reset()`, then a reload. [Reset and recovery](#reset-and-recovery)
- Durable browser data survives a reload, but memory mode loses rows and files.
- Durable data can still be evicted under quota pressure. [Eviction](#eviction)

## Persist the database

```ts
.storage(browserStorage.fromWorker(init))
```

The full request worker is on [Browser setup](/docs/runtime/browser/setup/). Memory mode is chosen only when the page omits the database descriptor and the request worker builds a memory preset.

For PGlite, build `PgliteBrowserDatabase.fromWorker(init)` from `@gettersethya/mira/browser/pglite` instead: rows persist in IndexedDB (`idb://`) and files still persist in OPFS. `appId` must match `[a-z0-9-]{1,32}`; `databaseName` defaults to `appId` and, for the eviction marker, must match `[a-z0-9._-]{1,64}`.

`fromWorker` reads the page descriptor that setup sends. [Browser setup](/docs/runtime/browser/setup/) owns the descriptor, lock, and mismatch errors.

Schema changes use the same migrator as the server. [Migrations](/docs/database/migrations/) owns the table rebuild and the destructive gate.

Browser uploads live in OPFS under `files/<appId>/`. [Browser files](/docs/runtime/browser/files/) owns file fields, limits, allowlists, protected reads, and thumbnails.

## Eviction

### Quotas

OPFS survives reloads, but the browser can still evict it under quota pressure.

- Call `navigator.storage.persist()` during bootstrap. A granted request makes eviction less likely; a denial does not block the app.
- Call `navigator.storage.estimate()` at boot and log or display usage and quota. A demo dataset should stay well below the reported quota. Treat the estimate as guidance; a failed write is the real limit.
- If a write fails with a quota error, surface it and stop the write. Do not retry in a loop and do not switch to memory.
- Telemetry follows the same rule. A quota failure is a typed `TelemetryQuotaExceededError` in the store; the worker drops that batch and keeps serving. A quota failure during boot keeps the app on console telemetry.

### Boot decision

The page records that a durable boot succeeded in `localStorage` and `sessionStorage` under `mira:opfs-initialized:<appId>`. The value is a JSON marker with `version: 1`, `databaseName`, `kind`, an optional PGlite `serverVersion`, `instanceId`, and the `filesWritten`/`filesChangedAt` file-tracking fields.

On boot, `createBrowserClient` reads the marker and probes the presence of the driver `opfs/` directory (SQLite) or `idb://` store (PGlite) and the app `files/<appId>/` namespace without creating either. The table covers readable, unreadable, disagreeing, and foreign cases.

| Marker | Database store | `files/<appId>/` | Decision |
|---|---|---|---|
| present | entries | any | existing: start the workers, upgrade a marker that lacks a kind or PGlite version |
| present | empty or absent | any | evicted: open no database, reject with `BrowserEvictionDetectedError`; call `reset()` and reload |
| absent | entries | any | adopt: start the workers, write the marker after `ready` |
| absent | empty or absent | entries | evicted: surviving files are evidence of a prior app; call `reset()` and reload |
| absent | empty or absent | empty or absent | first boot: start the workers, write the marker after `ready` |
| unreadable, SQLite, database present, no disagreeing marker | entries | any | adopt and serve; `storageWarning` |
| unreadable, no database, or PGlite unreadable | any | any | `BrowserEvictionCheckError`; message names reload or clear site data; no Reset |
| failed probe | any | any | `BrowserEvictionCheckError`; message names reload or clear site data; no Reset |
| readable marker with a different database | any | any | boot check error; message names reload or clear site data |
| readable marker with a kind mismatch | any | any | boot check error; message names reload or clear site data |
| foreign store or app marker | any | any | boot check error; message names reload or clear site data |
| readable marker with a PGlite serverVersion mismatch | any | any | `BrowserDatabaseVersionMismatchError`; `reset()` provided |

An evicted boot opens no database. The request worker only reports the preset kind and is terminated, and the SQLite worker receives no port. Collection requests, file routes, and telemetry have no client to run through.

`BrowserEvictionDetectedError` provides `reset()` and a message that names the app and database without stating a cause.

If every storage write fails, the app keeps serving with `storageWarning` and retries the marker write next boot.

The marker has known blind spots:

- The marker is a same-origin heuristic. Any script on the origin can read, forge, or clear it, and the probe checks presence only.
- A partial eviction or leftover placeholder can be a false negative.
- If the browser clears OPFS, `localStorage`, and `sessionStorage` together and the app never wrote files, the next boot is a first boot with no signal.
- A database evicted before the marker existed cannot be detected.
- Eviction is detected at boot only; a running tab sees the normal write errors, not an eviction warning.

Lock scope is on [Browser setup](/docs/runtime/browser/setup/). `evictionDetection: "off"` is a test-only option; leave it off in production. Usage display and automatic reclamation remain follow-ups.

Quota failures surface as typed errors. If the store and marker are both cleared, the next boot is a first boot. Rows in IndexedDB and files in OPFS can still be evicted independently.

## Reset and recovery

### Reset

`reset()` reacquires the database lock and the app lock, re-runs the probe, and proceeds only when the current state is still evicted (or, for PGlite, still version-mismatched).

SQLite deletes the driver `opfs/` directory, the app `files/<appId>/` namespace, and the marker, in that order. PGlite deletes the `idb://` store, the app `files/<appId>/` namespace, and the marker, in that order. `files/` entries for another app survive either way.

Reset is destructive: rows and app files that survive a partial eviction are deleted too.

Reset refuses while another app marker prevents deleting the store: SQLite while the shared OPFS pool is present, PGlite while a store is present and another app marker names the same database. In that state neither app can Reset; clear this site data instead.

A `BrowserStorageResetError` names the failing step: `lock`, `probe`, `state`, `database`, `indexeddb`, `files`, or `marker`. It leaves the marker last, so a retry still sees the eviction when an earlier step fails.

After Reset the page calls `location.reload()`, which destroys the old client, acquires the lock fresh, writes the marker, and creates a new schema including the shared telemetry tables.

## Lifecycle

The page releases the Web Lock on `pagehide` or dispose. On a bfcache `pageshow` with `event.persisted`, dispose the worker, close the database, and show a reload prompt.

## Continue

- [Browser setup](/docs/runtime/browser/setup/): presets, locks, and the descriptor the page must send.
- [Browser security](/docs/runtime/browser/security/): why same-origin script can read the marker and the store.
- [Browser files](/docs/runtime/browser/files/): uploads, limits, allowlists, protected reads, and thumbnails.
