Persist the in-tab database and files in OPFS or IndexedDB, and recover when the browser evicts them. Durable browser storage is a request the browser can refuse, not a guarantee.

## At a glance

- SQLite WASM persists in OPFS and PGlite persists rows in IndexedDB; memory presets lose rows and files on reload. [Quotas and eviction](#quotas-and-eviction)
- Files always live in OPFS under `files/<appId>/`, with a 32 MiB per-app budget and an explicit clear recovery.

## Persist the database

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

For PGlite, build `PgliteBrowserDatabase.fromWorker(init)` from `@gettersethya/mira/browser/pglite` instead: rows persist in IndexedDB (`idb://`) and files still persist in OPFS. `appId` must match `[a-z0-9-]{1,32}`; `databaseName` defaults to `appId` and, for the eviction marker, must match `[a-z0-9._-]{1,64}`.

`fromWorker` reads the page `databaseKind` and `databaseName` and rejects a mismatch with `BrowserDatabaseKindMismatchError` or `BrowserDatabaseNameMismatchError` before `ready`, so a descriptor and preset mismatch never writes an eviction marker for the wrong store. A durable preset without the page Web Lock descriptor fails with `BrowserDatabaseLockRequiredError`. The backend never silently turns a durable declaration into memory: if the store fails, the page shows a warning and stops writing until the user resets. Memory mode is chosen only when the page omits the database descriptor and the request worker builds a memory preset.

Schema changes use the same migrator as the server. Changing an existing column type has no in-place SQLite form, so the migrator rebuilds the table through a scratch table; rows, indexes, views, and the autoincrement high-water mark survive, and a failed rebuild rolls back. Pass `allowDestructive: true` on the boot that applies a destructive change.

## Files

A browser app that declares a `Field.file()` collection field stores uploads in the Origin Private File System under `files/<appId>/`. SQLite WASM keeps its database in the sibling `opfs/` directory; PGlite keeps rows in IndexedDB and files in OPFS. The record stores a bare generated key, and the browser storage maps that key under the app namespace:

```ts
cover: Field.file({
  required: false,
  protected: true,
  mimeTypes: ["image/png", "image/jpeg", "image/webp", "text/plain"]
})
```

Four names stay distinct: the storage key (the bare value in the record), the record filename (the same value in the `:filename` segment), the route URL (`buildFileUrl(...)` or `BrowserClient.fetchFile(...)`), and the storage identifier (`FileStorage.url(key)`, which returns the key and is not fetchable). `appId` is the file scope; changing it orphans the files in that scope.

Limits and status:

- The request-body ceiling is 9 MiB (`DEFAULT_BROWSER_MAX_UPLOAD_BYTES`). A collection effective multipart budget is the minimum of 64 MiB, `maxUploadBytes`, and 1 MiB plus the sum of per-file maximums, defaulting each file field to 8 MiB. The page preflights `File.size` against 8 MiB (`DEFAULT_BROWSER_MAX_FILE_BYTES`), or `maxUploadBytes` minus 1 MiB (`DEFAULT_BROWSER_FILE_OVERHEAD_BYTES`) when it lowers the ceiling. A schema whose per-file maximums cannot fit the ceiling is rejected at boot.
- Over the effective request budget: `413`, before the record commits and with no partial key.
- OPFS quota or per-app file budget: `507 { error: "insufficient_storage", reason }`, with no partial key and the worker still serving.
- Other storage I/O: `502 { error: "storage_error", reason }`.
- Missing key or record: `404`.

The per-app file budget is 32 MiB (`DEFAULT_BROWSER_MAX_STORE_BYTES`), lowered to one quarter of the reported origin quota when `navigator.storage.estimate()` reports one. Usage is measured by walking `files/<appId>/` before each upload. `BrowserApp.clearFiles()` and the page Clear all files action delete `files/<appId>/` and reset usage. That is destructive: it also deletes files that surviving records still reference, and those reads return 404. It does not clear the database.

**Protected files.** A protected field requires `auth: "bearer"` and a collection `view` rule. Mint a five-minute token with `POST /api/files/token` and pass it to `BrowserClient.fetchFile(collection, id, key, { token })`. A missing, invalid, or cross-collection token returns `403`, as does a collection without a view rule. A token still enforces the view rule.

**Allowlist and rejection.** A browser file field must declare a non-empty `mimeTypes` allowlist and may not allow `text/html`, `application/xhtml+xml`, `image/svg+xml`, `application/javascript`, `text/javascript`, `application/xml`, or `text/xml`. The file route serves any of those as `application/octet-stream`. The key extension comes from the validated upload MIME, not the client filename, so an `image/png` upload named `x.html` still serves as `image/png`. The browser app rejects a JSON create or update, a bulk JSON record, or a multipart text part named for a file field with `422`; file values enter only through multipart file parts. That divergence is deliberate: it stops one user copying another record key into their own record or a public field.

**Memory mode and thumbnails.** A memory database uses an in-memory file tree, and a reload loses the rows and the files together. A durable preset uses OPFS for files. `?thumb=` is ignored: the browser platform supplies the no-op thumbnail service, so the original bytes are returned and no thumbnail key is written.

**Rendering untrusted bytes.** The page is the only layer that can keep bytes from executing on the app origin. Render an allowed image only in an `img` element, text with `element.textContent`, and every other type through a download anchor. Never use `innerHTML`, an `iframe`, `window.open`, or top-level navigation, and use a Blob URL only as an `img` source or a download anchor. SVG is not an image type here. The library does not sanitize bytes.

## Quotas and eviction

OPFS survives reloads, but it is still subject to browser quota and eviction. Treat durability as a request, not a guarantee.

- Call `navigator.storage.persist()` during bootstrap. A granted request makes eviction less likely; a denial does not block the app.
- Call `navigator.storage.estimate()` at boot and log or display usage and quota. A demo dataset should stay well below the reported quota. The estimate is a guide, not an enforcement point: a failed write is the source of truth.
- If a write fails with a quota error, surface it and stop the write. Do not retry in a loop and do not switch to memory. Telemetry follows the same rule: a quota failure is a typed `TelemetryQuotaExceededError` in the store, the worker drops that batch and keeps serving, and a quota failure during boot degrades to console telemetry instead of taking the app down.

**Eviction marker.** The page records that a durable boot succeeded in `localStorage` and `sessionStorage` under `mira:opfs-initialized:<appId>`. The value is the configured `databaseName`. On boot, `createBrowserClient` reads the marker and probes the presence of the driver `opfs/` directory (SQLite) or `idb://` store (PGlite) and the app `files/<appId>/` namespace without creating either:

| Marker | Database store | `files/<appId>/` | Decision |
|---|---|---|---|
| present | entries | any | existing: start the workers, do not rewrite the marker |
| present | empty or absent | any | evicted: open no database, reject with `BrowserEvictionDetectedError` |
| absent | entries | any | adopt: start the workers, write the marker after `ready` |
| absent | empty or absent | entries | evicted: surviving files are evidence of a prior app |
| absent | empty or absent | empty or absent | first boot: start the workers, write the marker after `ready` |

An evicted boot opens no database. The request worker only reports the preset kind and is terminated, and the SQLite worker receives no port, so collection requests, file routes, and telemetry reads and writes have no client to run through. `BrowserEvictionDetectedError` carries `reset()` and a message that names the app and database without claiming a cause.

The marker is a same-origin heuristic, not integrity evidence. Any script on the origin can read, forge, or clear it, and the probe checks presence only. A partial eviction or leftover placeholder can be a false negative. If the browser clears OPFS, `localStorage`, and `sessionStorage` together and the app never wrote files, the next boot is a first boot with no signal. A database evicted before this feature shipped has no marker and cannot be detected retroactively. Eviction is detected at boot only; a running tab sees the normal write errors, not an eviction warning.

Several PGlite apps and databases can share an origin, each behind its own marker and per-database lock. SQLite OPFS keeps one open database per origin behind its origin-wide lock. `evictionDetection: "off"` is a test-harness escape hatch, not a supported mode. Usage display and automatic reclamation remain follow-ups.

The page also releases the Web Lock on `pagehide` or dispose. On a bfcache `pageshow` with `event.persisted`, dispose the worker and show a reload prompt instead of keeping the database open after a restore.

## Reset and recovery

`reset()` is the only recovery entry point for an evicted database. It reacquires the database lock and the app lock, re-runs the probe, and proceeds only when the current state is still evicted (or, for PGlite, still version-mismatched). SQLite deletes the driver `opfs/` directory, the app `files/<appId>/` namespace, and the marker, in that order. PGlite deletes the `idb://` store, the app `files/<appId>/` namespace, and the marker, in that order. `files/` entries for another app survive either way.

Reset is destructive: rows and app files that survive a partial eviction are deleted too. A SQLite Reset refuses while the shared OPFS pool is present and another app marker exists, and a PGlite Reset likewise refuses while another app marker names the same database, because neither store can be deleted for one app alone. While the store is present the other app is refused the same way, so neither Reset is reachable; recovery is clearing this site data. A `BrowserStorageResetError` names the failing step (`lock`, `probe`, `state`, `database`, `indexeddb`, `files`, or `marker`) and leaves the marker last, so a retry still sees the eviction when an earlier step fails. After Reset the page calls `location.reload()`, which destroys the old client, acquires the lock fresh, writes the marker, and creates a new schema including the shared telemetry tables.

The other boot failures offer Reload, not Reset:

- An unreadable marker with no database, a failed probe, or a marker that names a different database rejects with `BrowserEvictionCheckError`. The page shows the message and a Reload control, keeps writes disabled, and opens no database.
- An unreadable marker with a present database adopts the database and serves; `BrowserClient.storageWarning` carries the read failure and the page shows a visible warning. The next boot retries the marker write.
- A marker write failure after a successful boot keeps the app serving with a visible `storageWarning`; the next boot retries the write.

A PGlite version mismatch follows the same shape: the marker records the PostgreSQL server version, a mismatch fails boot with a typed error carrying Reset, quota failures surface as typed errors, and if the store and marker are both cleared the next boot is a first boot. Rows in IndexedDB and files in OPFS can still be evicted independently.

## Continue

- [Browser setup](/docs/runtime/browser/setup/): presets, locks, and the descriptor the page must send.
- [Browser security](/docs/runtime/browser/security/): why the marker and the store are not a boundary against same-origin script.
- [Files](/docs/core/files/): the server file fields and storage this browser storage mirrors.
