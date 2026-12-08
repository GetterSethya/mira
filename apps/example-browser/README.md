# Mira browser example

A runnable, in-tab Mira backend: a dedicated request worker serves the generated
collection routes with SQLite WASM in memory or OPFS, or PGlite in memory or
IndexedDB. SQLite OPFS uses a second dedicated worker; PGlite runs in the request
worker. The page talks to the request worker through the
`@gettersethya/mira/browser/client` bridge.

The example defines two collections:

- `users` - an auth collection with public create (register).
- `posts` - a base collection with public list/view, an authenticated create,
  an owner-only update and delete, and an optional protected file field.
  `posts.author` is a relation to `users`; `posts.attachment` allows PNG, JPEG,
  WebP, and plain text.

## Requirements

- Node 24 or newer (the build, serve, and smoke scripts run as TypeScript).
- pnpm 10.
- Google Chrome 121 or newer. The smoke test uses `channel: "chrome"` and the
  in-tab backend uses Web Locks and OPFS, which are Chromium-only in v1.
- A secure context. Browsers treat `http://localhost`, `http://127.0.0.1`, and
  `http://[::1]` as secure. `file://` and a plain `http://` LAN host do not work.

## Develop

The example is a standard Vite vanilla-TS app, the same layout `npm create
vite@latest` produces: `index.html` at the app root, `src/main.ts`,
`src/style.css`, and `vite.config.ts`. Start the Vite dev server with:

```sh
pnpm --filter mira-example-browser dev
```

Each worker URL comes from Vite's `import.meta.glob` with the `?worker&url`
query, so the page stays driver-free and the lint resolver never sees a virtual
import:

```ts
const workerUrls = import.meta.glob<string>("./*worker.ts", {
  eager: true,
  query: "?worker&url",
  import: "default"
})

const bridge = await createBrowserClient({
  // ...
  requestWorkerUrl: new URL(workerUrls["./pglite-request-worker.ts"], document.baseURI)
})
```

Vite emits a separate chunk per worker, so a SQLite page never loads PGlite and
a PGlite page never loads SQLite WASM. `worker.format: "es"` in
`vite.config.ts` keeps the module workers.

The dev server is for editing. Production is `build` plus `serve`, and that is
the path the smoke, presets, and host checks exercise.

## Build

From the repository root:

```sh
pnpm --filter mira-example-browser build
```

That runs `vite build` and then `scripts/postbuild.ts`. Vite emits
`dist/index.html` and `dist/assets/*`, including the hashed
`pglite-*.wasm`, `pglite-*.data`, `initdb-*.wasm`, and `wa-sqlite-*.wasm`
files. Vite rewrites the packages' internal `new URL(..., import.meta.url)`
references, so each asset stays next to the chunk that loads it; the example
does not copy or rename them.

`scripts/postbuild.ts` then applies the #110 host recipe: it guards the entry
bundle against database-driver leaks and Node builtins, compresses files over
1 KiB, computes the content id over the served bytes, moves `assets` under
`dist/v/<buildId>/`, adds `<base href="./v/<buildId>/">` to the entry document,
and writes `dist/build-id.json`. The entry document and the manifest stay at the
root.

The example installs both adapters and engines because it demos both presets. A
real app installs one adapter; its engine comes with it (the SQLite engine is a
peer of the adapter, the PGlite engine is a dependency).

## Serve

```sh
pnpm --filter mira-example-browser serve
```

This is a one-shot static server on `http://127.0.0.1:4173/` with no watch mode.
It serves `.js`/`.mjs` as `text/javascript`, `.wasm` as `application/wasm`,
`pglite.data` as `application/octet-stream`, and sends the strict CSP from the
#32 S8 spike plus `X-Content-Type-Options: nosniff`:

```text
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';
worker-src 'self'; connect-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'
```

Any other static server works if it sends the same MIME types and CSP and serves
from `dist/`. The two shapes are:

- `/` is the revalidated entry document. It is served with `cache-control:
  no-cache` and a strong ETag, and it loads the Vite entry from
  `./v/<buildId>/assets/...` through `<base href="./v/<buildId>/">`. HTML is
  never immutable, so a reload always has a path to a new build.
- `/v/<buildId>/...` is the immutable build. Every file is served with
  `cache-control: public, max-age=31536000, immutable`, the precompressed
  `.br`/`.gz` sibling when `Accept-Encoding` allows it (q-values honored), and
  `Vary: Accept-Encoding`. The id maps to the physical `dist/v/<buildId>/`
  directory, so the id and the bytes cannot diverge for the files the id covers; source maps are excluded. The directory is the
  authority: any build directory still on disk is served, and an id whose
  directory is gone gets a 404; `/v/<buildId>` redirects to `/`.

Deploy in order: upload the whole `v/<newBuildId>/` directory, verify it, then
switch the entry document and `build-id.json`. Never write into a live build
directory. The example build wipes `dist/`, so old ids disappear on a rebuild; a
production host may retain the previous directory for at least one deploy window (typically one release) so in-flight
pages keep working.

`pnpm --filter mira-example-browser verify:host` checks this contract without a
browser: entry revalidation and 304, immutable asset headers, brotli/gzip/q
selection, the unknown-id 404, the `/v/<id>` redirect, and HEAD.

`pnpm --filter mira-example-browser preview` serves the unversioned Vite output
for a quick look. It does not apply the versioned host or the CSP; use `serve`
for the production shape.

## PGlite payload and preset timeouts

The emitted PGlite payload is about 15 MiB raw:

| File | Raw | gzip | brotli |
|---|---:|---:|---:|
| `pglite.wasm` | 8.7 MiB | 3.2 MiB | 2.8 MiB |
| `pglite.data` | 6.0 MiB | 2.0 MiB | 1.3 MiB |
| `initdb.wasm` | 0.3 MiB | 0.1 MiB | 0.1 MiB |
| Total | 15.0 MiB | 5.3 MiB | 4.2 MiB |
| `wa-sqlite.wasm` (not fetched by PGlite) | 0.57 MiB | 0.28 MiB | 0.26 MiB |

`pglite.data` is fetched on every cold load. The browser database plan gives the
PGlite presets `readyTimeoutMs` 60 000 and `disposeTimeoutMs` 15 000; every other
builtin or custom kind keeps 20 000 and 5 000. `createBrowserClient` uses the
plan value unless the caller passes `readyTimeoutMs` or `disposeTimeoutMs`, and
`client.timeouts` reports the effective pair. The example page passes neither, so
it exercises the preset path. A custom PGlite-backed preset must pass both
overrides; the page entry exports `browserBootBudget`, `resolveBrowserBudget`,
and `DEFAULT_BROWSER_TIMEOUTS` for that.

Measure the real host on a 2 Mbps / 40 ms profile:

```sh
pnpm --filter mira-example-browser build
pnpm --filter mira-example-browser measure:host
```

The script runs three Chrome passes: cold with the cache disabled, warm with the
cache enabled in a new browser process on the same profile, and cold unthrottled.
It counts bytes at the server because PGlite fetches its assets inside the
request worker, and it fails unless the cold pass serves the three PGlite assets
as brotli from the immutable route and the warm pass requests no versioned file.
It writes `measurements/pglite-boot.md` (gitignored). Set `MIRA_MEASURE_MBPS` to
change the download rate. Recorded runs (ranges):

| Run | Cache | Ready | Total transfer | Requests | Asset requests |
|---|---|---:|---:|---:|---:|
| Cold | disabled | 22.7-22.9 s | 4.53 MiB | 7 | 3 |
| Warm | enabled | 2.5 s | 0 MiB | 1 | 0 |
| Cold, unthrottled | disabled | 4.5 s | 4.53 MiB | 7 | 3 |

The 4.53 MiB covers the whole page; the three PGlite assets are 4.22 MiB of it
and 3 of the 7 cold requests. The warm pass still revalidates the entry
document, which is a 304 and transfers no asset.

CI runs `verify:host` and `verify:presets`; run `measure:host` locally (or in a
release check) to record the numbers above.

## Database presets

- `http://127.0.0.1:4173/` uses **SQLite WASM on OPFS**. The page creates the
  SQLite worker, acquires the origin-wide `mira-browser-db` Web Lock, and the rows
  survive a reload. Only one tab can own the database at a time; a second tab shows
  a blocked state and does not start the worker.
- `http://127.0.0.1:4173/?mode=memory` uses **memory SQLite**. No SQLite worker
  is created and every reload starts with an empty database.
- `http://127.0.0.1:4173/?preset=pglite` uses **PGlite on IndexedDB**. It runs in
  the request worker, takes a per-database Web Lock (`mira-browser-db-<databaseName>`),
  and survives a reload. Different PGlite databases can boot side by side on one
  origin; two tabs of one database still exclude each other.
- `http://127.0.0.1:4173/?preset=pglite&mode=memory` uses **memory PGlite**.

The page sends the preset's kind (`sqlite-wasm-opfs`, `pglite-idb`, ...) and the
database name to the request worker. A mismatch fails boot with
`BrowserDatabaseKindMismatchError` or `BrowserDatabaseNameMismatchError` before
any eviction marker is written.

OPFS data belongs to the origin and can be evicted by the browser under storage
pressure. After the first successful OPFS boot the page writes
`mira:opfs-initialized:<appId>` to `localStorage` and `sessionStorage`; the value
is the configured `databaseName` (`example-browser.sqlite3`), which the page and
the SQLite worker must agree on. On a later boot the page combines the marker
with a presence probe of `opfs/` and `files/<appId>/`:

- Marker and database present: existing. Serve and do not rewrite the marker.
- Marker present, database absent: eviction. `createBrowserClient` rejects with
  `BrowserEvictionDetectedError`.
- Marker absent, database present: adoption. Serve and write the marker after
  `ready`.
- Marker absent, database absent, app files present: eviction. Surviving files
  are evidence of a prior app.
- All three absent: first boot. Serve and write the marker after `ready`.

An eviction opens no database, so collection, file, and telemetry requests cannot
run. The page shows a warning, disables every data control, and offers Reset.
Reset reacquires the Web Locks, re-probes, and proceeds only while the authorization still
describes the store (evicted, or a PGlite server-version mismatch). SQLite deletes `opfs/`,
`files/<appId>/`, then the marker; PGlite deletes the `idb://` store, `files/<appId>/`, then
the marker. Reset refuses while another app's marker blocks the shared store (a present
SQLite pool, or a marker naming the same PGlite database); recovery is clearing site data.
The page reloads after
Reset. A failed probe or an unreadable marker with no database rejects with
`BrowserEvictionCheckError` and offers Reload, not Reset. An unreadable marker
with a present database adopts it and shows `storageWarning`; a marker write
failure also shows `storageWarning` while the app serves. The marker is a
same-origin heuristic, not integrity evidence. A partial eviction, a browser that
clears OPFS and both web storages together, a database evicted before this feature
shipped, and an in-session eviction can go undetected. Several PGlite apps and
databases can share an origin: each app id gets its own marker and each database
name its own lock. SQLite OPFS
keeps one open database per origin, and a SQLite Reset refuses while another
app's marker exists because the OPFS pool is shared.

Call `navigator.storage.persist()` when you need a stronger durability request.
Telemetry lives in the same database, so eviction removes app data and telemetry
together.

## Files

`posts.attachment` is `Field.file({ required: false, protected: true, mimeTypes:
["image/png", "image/jpeg", "image/webp", "text/plain"] })`. A record stores a
bare generated key such as `<uuid>.png`; the bytes live in the Origin Private File
System under `files/<appId>/`. SQLite WASM keeps its database in the sibling
`opfs/` directory; PGlite keeps rows in IndexedDB and files in OPFS. Changing
`appId` orphans that scope's files.

- The request-body ceiling is 9 MiB (`DEFAULT_BROWSER_MAX_UPLOAD_BYTES`). A
  collection's effective multipart budget is `min(64 MiB, maxUploadBytes, 1 MiB +
  Σ per-file max)`, defaulting each file field to 8 MiB.
- The page preflights `File.size` against 8 MiB
  (`DEFAULT_BROWSER_MAX_FILE_BYTES`), or `maxUploadBytes - 1 MiB` when `?maxUpload=`
  lowers the ceiling. `?maxStore=` lowers the 32 MiB
  (`DEFAULT_BROWSER_MAX_STORE_BYTES`) per-app budget.
- An upload over the request budget returns `413`. An OPFS quota or file-budget
  failure returns `507 insufficient_storage`. Other storage I/O returns `502
  storage_error`. A missing key or record returns `404`.
- The 32 MiB budget is measured by walking `files/<appId>/` before each upload and
  is capped at one quarter of the reported origin quota. **Clear all files** deletes
  the app namespace and resets usage; it also deletes attachments that surviving
  records still reference, so those records return 404. Eviction detection, the
  warning, and Reset ship in #92, and Reset also deletes the app namespace. Usage
  display remains a follow-up.
- `?thumb=` is ignored. The browser platform supplies the no-op thumbnail
  service, so a thumbnail request returns the original bytes.

A protected file needs `auth: "bearer"` and a collection `view` rule. The page
mints a five-minute file token with `POST /api/files/token` and passes it to
`BrowserClient.fetchFile`; **Read attachment without token** shows the `403`.

The browser field rules are stricter than the server. A browser file field must
declare a non-empty `mimeTypes` allowlist and may not allow HTML, XHTML, SVG,
JavaScript, or XML. The key extension comes from the validated upload MIME, not
the client filename. A JSON create/update, a bulk JSON record, or a multipart text
part named for a file field returns `422`; file values enter only through multipart
file parts.

Memory mode uses an in-memory file tree, so a reload loses rows and files
together. OPFS mode keeps both. The page renders untrusted bytes safely: allowed
images in `<img>`, text through `textContent`, and everything else through a
download anchor. It never uses `innerHTML`, `iframe`, `window.open`, or a Blob URL
as a page navigation.

## Telemetry

The request worker enables `telemetry: { mode: "shared" }`. Logs and spans are
written to the same database as the posts: OPFS for SQLite WASM, IndexedDB for
PGlite. They are capped at 10,000 logs and 5,000 spans. Use the **Read telemetry**
button to show the log and span counts; the read flushes the queue first, so it
includes the request you just made. Use **Run retention** to delete rows older
than now. One retention call deletes at most 1,000 rows from each table.

A quota-limited telemetry write is dropped with a console error and does not
stop the app. If the shared store cannot initialize because the origin is full,
the app falls back to console telemetry and keeps serving.

The bearer token lives in a module variable in `page.ts` only. It is never
written to `localStorage`, `sessionStorage`, or a cookie, so a reload logs you
out and you log in again. That is deliberate: the browser host cannot mint an
`HttpOnly` cookie.

## Smoke test

```sh
pnpm --filter mira-example-browser smoke
```

The smoke test starts the static server on port 4173, launches the installed
Chrome through `playwright-core`, and asserts by visible text:

1. the app boots and the in-tab banner is visible;
2. an anonymous list succeeds;
3. an anonymous create is denied;
4. register and login work;
5. an authenticated create succeeds and the post appears in the list;
6. telemetry reads return log rows and survive a reload;
7. after a reload in OPFS mode, logging in again shows the same post;
8. a PNG and a text attachment upload and read back through the bridge;
9. after a reload the same attachment bytes still read;
10. a protected file without a token is denied with `403`;
11. a file over the 8 MiB page limit is rejected before upload and creates no
    record;
12. with a lowered `maxStore`, the second upload gets `507`, clear files reclaims
    the budget, and the next upload succeeds;
13. deleting the record makes a later read return `404`.

It uses no screenshots. Run `build` first; the smoke test serves `dist/`.

## Preset acceptance test

```sh
pnpm --filter mira-example-browser verify:presets
```

The script walks the emitted page and worker graphs (the page imports no preset, each request
worker excludes the other driver and the page client, and the PGlite chunks keep their
`ENVIRONMENT_IS_NODE` guard), checks `wa-sqlite.wasm`, `pglite.wasm`, `pglite.data`, and
`initdb.wasm`, and runs auth, create/update/delete, list/cursor, bulk, boolean, telemetry, and
reload persistence on all four presets: SQLite WASM OPFS, SQLite memory, PGlite IndexedDB, and
PGlite memory. It also runs a kind-mismatch case that proves the eviction probe does not run before
the worker-kind check. Run `build` first.

## Multiple databases per origin

```sh
pnpm --filter mira-example-browser multi-app
```

The script boots two PGlite databases with distinct app ids side by side, checks
that each holds its own per-database lock and marker, and proves a second tab of the first
database is refused. SQLite OPFS stays one open database per origin (#111).
Run `build` first; the script serves `dist/`.

## File quota smoke

```sh
pnpm --filter mira-example-browser file-quota
```

The script boots OPFS, reads `Storage.getUsageAndQuota` through the Chrome DevTools
Protocol, and overrides the origin quota to the finished boot usage plus 1 MiB. It
then uploads a 2 MiB file and asserts `507 insufficient_storage`, followed by a
16 KiB upload that succeeds. The override follows the boot so it never falls
below the SQLite footprint.

## Eviction smoke

```sh
pnpm --filter mira-example-browser eviction
```

The script boots OPFS in Chrome and covers the first boot, the marker in both
storages, no marker rewrite on a later boot, adoption, an eviction that starts no
worker, Reset's deletions, file-namespace isolation, marker read and write
failures, probe failure, and a failed boot that writes no marker. Run `build`
first; the script serves `dist/`.

## OPFS table rebuild verification

```sh
pnpm --filter mira-example-browser verify:rebuild
```

The request worker selects a collection set from the `schema` query parameter
(`v1`, `v2`, or `broken`) only when `verify=1`. The SQLite worker selects the
database file from the `db` parameter; when `db` is absent outside verification it
uses the demo file. In verification mode the page derives a `verify-*` name instead.

The script uses two OPFS databases. The first boots v1 and then v2. The v2 boot
changes `rebuild_items.note` from text to integer, which takes the SQLite table
rebuild path. The script inserts the text note `"42"`, a `NULL` note, and a third
row, deletes the third row to leave a sequence gap, and asserts the note becomes the
number `42`. It checks two rows, the `title` index, the `published_items` view, the
`sqlite_sequence` high-water mark, the stored schema type, the absence of a leftover
scratch table, and `PRAGMA journal_mode = delete` before and after the rebuild. It
then inserts a fourth row and checks that the sequence high-water is 4, not the
deleted 3.

The second database starts at v1 and then boots the `broken` set. The type change
is still present, so the rebuild starts, and the new unique index on `title`
collides with the duplicate titles from v1. That boot fails, and the next v1 boot
proves the transaction rolled back: the rows, the index, the view, the `TEXT`
column, and the sequence high-water mark are all still there.

`window.__miraVerify` exists only when the page has `verify=1`. It is a test hook in
the example, not part of the `@gettersethya/mira` API.

## Unsupported in the browser slice

- Email auth flows: verification, OTP, passwordless login, login alerts, and
  email change.
- `/api/_schema`, the admin-gated telemetry routes, and the dashboard admin
  surface. The browser reads telemetry through `BrowserClient.telemetry` and a
  private worker route, not those admin routes.
- `HttpOnly` cookies, and any multi-user trust boundary. The page owns the
  database and the signing secret.
- Multi-tab writes to one database and a Service Worker routing shim. Different
  PGlite databases on one origin are supported (#111); SQLite OPFS is one open
  database per origin.
- Firefox and Safari.
- Opening the OPFS database from Node or Bun, or exporting it. The OPFS VFS is
  an access-handle pool, not one portable file.
- Using the browser presets on Node or Bun. `SqliteWasmDatabase` and
  `PgliteBrowserDatabase` are browser-only; use the server presets there.
- PGlite eviction without a surviving marker. Detection, the version check, and Reset ship in
  #108; if the `idb://` store and its marker are both cleared, the next boot is a first boot.
  Rows in IndexedDB and files in OPFS can still be evicted independently.
- Crons, SMTP, image transforms, thumbnails, and S3-compatible storage.

## Security

This is a local-first in-tab runtime, not a server. The page, the request
worker, the SQLite worker, and the JWT secret share one origin. The origin is the
trust boundary: any script in it can call the same APIs, read the database, and
mint a token, and the device user owns the data. Rules and auth guard the app's
own logic. Do not load untrusted scripts into the origin.
