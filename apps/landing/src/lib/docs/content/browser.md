Run a Mira app inside one Chromium tab. The **in-tab backend** keeps the collection, rule, migration, and cursor behavior you already use, but it binds no port and owns no network listener. A dedicated request worker builds the app, serves its generated collection routes through `buildWebHandler()`, and talks to SQLite WASM through a second worker when OPFS is enabled, or runs PGlite in the request worker.

This page records the browser slice from [#32](https://github.com/GetterSethya/mira/issues/32). Read it with the [support matrix](../support-matrix/), which stays the canonical runtime and database table.

## What the in-tab backend is

An in-tab backend is a real `MiraApp` built with the public builder and adapted by `makeBrowserApp`. It runs in a dedicated request worker and exposes `fetch(request): Promise<Response>`. The adapter calls `MiraApp.buildWebHandler()`, which wraps `HttpRouter.toWebHandler`, so the same route assembly as a Node or Bun app handles list, view, create, update, delete, and bulk requests.

There is no `serve()` and no `extend()`. `BrowserPlatform` deliberately throws `BrowserServeUnsupportedError` if a listener is requested, because a browser cannot bind a port. There is also no Service Worker in this slice: it cannot own an OPFS database, and it cannot mint an `HttpOnly` cookie.

Several PGlite apps can share one origin. PGlite uses a separate IndexedDB store and a per-database Web Lock (`mira-browser-db-<databaseName>`) for each logical database, so different PGlite databases boot side by side while two tabs of one database still exclude each other. SQLite WASM on OPFS is different: the driver's access-handle pool is shared and exclusive per origin, so only one SQLite OPFS database can be open at a time and its lock stays origin-wide. A second SQLite tab fails immediately with `BrowserLockUnavailableError` ("already open in another tab"); its workers never start. One app id names one logical database; a second app id with the same preset and database name still collides on that database's lock. Every client also holds an app lock (`mira-browser-app-<appId>`), so a second tab of the same app id is refused with `The app "<appId>" is already open in another tab` even under a different database name. A different app id naming a database whose store is present is likewise refused at boot with a `BrowserEvictionCheckError` naming the other app; Reload only, no Reset. A SQLite app and a PGlite app still do not share an origin: cross-family exclusion is checked by the boot probes rather than a shared lock, so simultaneous first boots of different families in two tabs can race and leave the next boot of either refused as `foreign-store` with no Reset. Open one family first.

## Runnable example

`apps/example-browser` in the repository is the runnable demo for this page. It is a Vite React app, the same layout `npm create vite@latest` produces. It uses OPFS by default, falls back to memory with `?mode=memory`, and includes registration, login, owner-ruled posts, a protected attachment field, the safe rendering branches, and the file controls. Run the dev server with `pnpm --filter mira-example-browser dev`, or build it with `pnpm --filter mira-example-browser build` and serve `apps/example-browser/dist` over localhost. The browser end-to-end suite lives with the runtime: `pnpm --filter @gettersethya/mira test:browser` builds its own fixture and runs the Playwright checks.

## Architecture

```text
Page (main thread)
  |  postMessage request / response
  v
Request worker (dedicated)
  |  Mira.builder().platform(BrowserPlatform)
  |  buildWebHandler() -> HttpRouter.toWebHandler
  |  CollectionService, Repository, Dialect, Telemetry
  |  PGlite (idb:// or memory) in-process
  |
  |  SQLite client messages (OPFS only)
  v
SQLite worker (dedicated)
  |  OpfsWorker + AccessHandlePoolVFS
  v
OPFS database (or memory VFS)
```

The page owns the request worker and, for SQLite OPFS, the SQLite worker and the `MessageChannel`.
It transfers one port to the request worker and one to the SQLite worker. It also acquires the Web
Lock before starting either worker. PGlite needs no second worker; it runs inside the request worker.

The request worker owns the Mira service layer and serializes requests. One request per app instance runs at a time. The SQLite worker owns the OPFS access-handle pool. Memory mode starts no SQLite worker and moves no OPFS data.

The bridge sends method, URL, header pairs, and a byte body in both directions. A `Request` object is not structured-cloneable, so the worker rebuilds one per message. Text, JSON, and binary bodies are byte-identical through the bridge. Streaming is not supported, and the body limit is 10 MiB on both sides.

## Requirements

| Requirement | Detail |
|---|---|
| Secure context | HTTPS or `http://localhost`. Web Crypto, OPFS, and Web Locks are unavailable elsewhere. |
| Hostname | `localhost`, `127.0.0.1`, or `[::1]`. `allowPublicOrigin: true` suppresses the hostname check only; it is an accident guard, not a boundary. |
| Browser | Chromium 121+ is the policy floor because sync access handles and Web Locks exist there. The tested build is Chrome 158. `channel: "chrome"` is the CI path. |
| Database | Origin-local and browser-only. SQLite WASM persists in OPFS; PGlite persists in IndexedDB (`idb://`). A browser database is not promised to open in Node or Bun, and there is no export or import path in this slice. |
| App id | `appId` must match `[a-z0-9-]{1,32}` and is used as the database label and diagnostic name. |

Firefox and Safari are not supported in this slice. Chromium-only support is a documented limit, not a claim of cross-browser parity.

## Setup

The browser runtime is driver-free. Install the package and the optional peer for the preset you use:

```install
pnpm add @gettersethya/mira effect@4.0.0
# SQLite WASM:
pnpm add @effect/sql-sqlite-wasm@4.0.0
# or PGlite:
pnpm add @effect/sql-pglite@4.0.0
```

`@effect/wa-sqlite` is the SQLite engine peer of `@effect/sql-sqlite-wasm`; pnpm installs
it automatically. Add it explicitly only if peer auto-install is disabled or your build script
resolves the `wa-sqlite.wasm` asset itself. `@electric-sql/pglite` is a dependency of
`@effect/sql-pglite`, so the browser PGlite preset needs only the adapter; add the engine
explicitly only if your bundler cannot resolve the transitive package or you also use the Node
PGlite preset. The two presets are alternatives: install one adapter, not both.

| Subpath | Contents |
|---|---|
| `@gettersethya/mira/browser` | `Mira`, `BrowserPlatform`, `browserStorage`, `makeBrowserApp`, `startRequestWorker`, bridge and boot errors. Driver-free. |
| `@gettersethya/mira/browser/client` | `createBrowserClient`, `browserSqliteWasm`, `browserPglite`, eviction errors. Page-only. |
| `@gettersethya/mira/browser/sqlite-wasm` | `SqliteWasmDatabase`, `startSqliteWorker`, SQLite config types. |
| `@gettersethya/mira/browser/pglite` | `PgliteBrowserDatabase`, `PgliteBrowserConfig`. |

Do not import the root entry or `@gettersethya/mira/bun` in browser code: they carry the Node or Bun
platform and server presets. The four subpaths also keep the two drivers apart: a SQLite-only app
never imports PGlite, and a PGlite-only app never imports SQLite WASM.

The request worker builds the app. SQLite WASM receives a transferred port only in OPFS mode; PGlite
runs in the same worker.

```ts
// request-worker.ts (SQLite WASM)
import {
  browserStorage,
  BrowserPlatform,
  makeBrowserApp,
  Mira,
  startRequestWorker
} from "@gettersethya/mira/browser"
import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"
import { Posts } from "./collections.js"
import { postsRules } from "./rules.js"

startRequestWorker(self, {
  build: (init) => {
    const database = SqliteWasmDatabase.fromWorker(init)
    return makeBrowserApp(
      Mira.builder()
        .platform(BrowserPlatform)
        .database(database)
        .storage(browserStorage.fromWorker(init))
        .collections([Posts])
        .rules([postsRules])
        .build(),
      init
    )
  }
})
```

```ts
// pglite-request-worker.ts
import {
  browserStorage,
  BrowserPlatform,
  makeBrowserApp,
  Mira,
  startRequestWorker
} from "@gettersethya/mira/browser"
import { PgliteBrowserDatabase } from "@gettersethya/mira/browser/pglite"

startRequestWorker(self, {
  build: (init) => {
    const database = PgliteBrowserDatabase.fromWorker(init)
    return makeBrowserApp(
      Mira.builder()
        .platform(BrowserPlatform)
        .database(database)
        .storage(browserStorage.fromWorker(init))
        .collections([Posts])
        .rules([postsRules])
        .build(),
      init
    )
  }
})
```

`fromWorker` reads the page's `databaseKind` and `databaseName`, rejects a mismatch, and never
silently turns a durable declaration into memory. `makeBrowserApp` only adds the web handler,
the ready probe, the telemetry routes, and the lifecycle; the builder owns composition.

The request worker compares `databaseKind` with the preset's `browser.kind` and `databaseName` with
the preset's named store. A mismatch fails with `BrowserDatabaseKindMismatchError` or
`BrowserDatabaseNameMismatchError` before `ready`, so a descriptor/preset mismatch never writes an
eviction marker for the wrong store.

Only SQLite WASM OPFS needs a second worker:

```ts
// sqlite-worker.ts
import { startSqliteWorker } from "@gettersethya/mira/browser/sqlite-wasm"

startSqliteWorker(self, { dbName: "example" })
```

The page creates the client and passes the page descriptor that matches the preset:

```ts
// main.tsx (SQLite WASM, Vite)
import { createMiraClient } from "@gettersethya/mira-client"
import { browserSqliteWasm, createBrowserClient } from "@gettersethya/mira/browser/client"
import { Posts } from "./collections.js"

const workerUrls = import.meta.glob<string>("./*worker.ts", {
  eager: true,
  query: "?worker&url",
  import: "default"
})

const sqliteWorkerUrl = new URL(workerUrls["./sqlite-worker.ts"], document.baseURI)
sqliteWorkerUrl.searchParams.set("db", "example")

const bridge = await createBrowserClient({
  appId: "example",
  databaseName: "example",
  database: browserSqliteWasm({ workerUrl: sqliteWorkerUrl }),
  requestWorkerUrl: new URL(workerUrls["./request-worker.ts"], document.baseURI)
})

// The base URL must be absolute; the bridge transport rejects relative URLs.
const mira = createMiraClient(location.origin, {
  type: "server",
  transport: bridge.httpClient
}).withCollections({ posts: Posts })

mira.auth.setToken(session.token)

const created = await mira.posts.create().raw({ title: "Hello" })
const { items, nextCursor } = await mira.posts.getList({ limit: 20 }).raw()

// Raw escape hatch stays available.
const response = await bridge.fetch(
  new Request(new URL("/api/collections/posts", location.origin))
)
```

```ts
// main.tsx (PGlite; no SQLite worker, Vite)
const workerUrls = import.meta.glob<string>("./*worker.ts", {
  eager: true,
  query: "?worker&url",
  import: "default"
})

const bridge = await createBrowserClient({
  appId: "example",
  databaseName: "example",
  database: browserPglite(),
  requestWorkerUrl: new URL(workerUrls["./pglite-request-worker.ts"], document.baseURI)
})
```

`browserSqliteWasm` and `browserPglite` set the Web Lock and the descriptor kind. A durable preset
without a descriptor fails with `BrowserDatabaseLockRequiredError`; the app never opens OPFS files or
a PGlite `idb` store without the lock. For SQLite WASM and memory PGlite the default lock is the
origin-wide `mira-browser-db`. For PGlite on IndexedDB the plan derives `mira-browser-db-<databaseName>`
(`databaseName` defaults to `appId`), so its lock is per database. Pass `lockName` only for a test or a
separate verification database, and give a concurrent verification its own `appId` (the app lock is per app id).

`client.ready` resolves when the request worker has created the app and written the eviction marker
(SQLite OPFS). `client.fetch` waits for it, so either await it once during bootstrap or let the first
request wait. The first request also resolves the service layer and runs migrations, so it can take
longer than later requests.

The worker entry imports `@gettersethya/mira/browser` and one preset subpath. The page imports
`@gettersethya/mira/browser/client`: it carries the bridge, the page descriptors, and the eviction
adapter, not the Mira service graph or the database drivers.

The builder owns `migrations` and auth collections. An auth collection mounts its routes through
`app.browser.hasAuth`; see [Auth](#auth).

### Database presets

| Preset | Import | Worker | Persistence | Eviction |
|---|---|---|---|---|
| SQLite WASM memory | `/browser/sqlite-wasm` | none | lost on reload | none |
| SQLite WASM OPFS | `/browser/sqlite-wasm` | SQLite worker | OPFS | #92 marker, warning, Reset |
| PGlite memory | `/browser/pglite` | none | lost on reload | none |
| PGlite idb | `/browser/pglite` | none | IndexedDB | #108 marker, version check, warning, Reset |

The in-tab backend never switches a durable configuration to memory on its own. If the store fails,
the page must show a warning and stop writing until the user resets, rather than silently pretending
the database is durable.

### Schema changes

Changing an existing column's type has no in-place SQLite form, so the migrator rebuilds the table through a scratch table. The text-to-integer branch is verified on OPFS: rows, indexes, views, the autoincrement high-water mark, and the absence of a leftover scratch table survive the rebuild, the connection still reports `PRAGMA journal_mode = delete` afterwards, and a failed rebuild rolls back to the previous table. Nullability and default changes use the same rebuild path but are not the case this check drives. Pass `allowDestructive: true` on the boot that applies the change. Run the check with `pnpm --filter @gettersethya/mira test:browser:rebuild`.

### Worker and WASM assets

Mira does not copy assets into your build output. The example is a Vite React app, the same layout `npm create vite@latest` produces:
`index.html` at the app root, `src/main.tsx`, `src/App.tsx`, and `vite.config.ts`. Worker URLs come from Vite's `import.meta.glob` with the `?worker&url` query, so
the page holds no driver import and the emitted URL is a normal string:

```ts
const workerUrls = import.meta.glob<string>("./*worker.ts", {
  eager: true,
  query: "?worker&url",
  import: "default"
})
```

A static `import url from "./worker?worker&url"` is the same Vite feature when your tooling resolves
Vite's virtual modules. Set `worker: { format: "es" }` in `vite.config.ts` so the module workers keep
their imports. Vite emits one chunk per worker, and a SQLite page never loads PGlite while a PGlite
page never loads SQLite WASM.

**Vite and the engine assets.** Vite follows the engine packages' internal
`new URL(..., import.meta.url)` references and emits `wa-sqlite-*.wasm`, `pglite-*.wasm`,
`pglite-*.data`, and `initdb-*.wasm` next to the chunk that loads them. Do not copy or rename those
files; the hashed names are part of the emitted graph. Mark `node:module` external in
`build.rollupOptions.external`; PGlite's import is behind its `ENVIRONMENT_IS_NODE` guard, and the
driver's Node-only `node:fs` branches never run in the browser.

**Other bundlers.** Emit `wa-sqlite.wasm` from the engine package installed with
`@effect/sql-sqlite-wasm` next to the emitted SQLite worker; `wa-sqlite.mjs` resolves it with
`new URL("wa-sqlite.wasm", import.meta.url)`. Emit `pglite.wasm`, `pglite.data`, and `initdb.wasm`
next to the PGlite request-worker chunk. Mark `node:module` external. Keep those stable names; the
Vite path uses hashed names because Vite rewrites the URL itself.

The engine payload is about 15 MiB raw:

| File | Raw | gzip | brotli |
|---|---:|---:|---:|
| `pglite.wasm` | 8.7 MiB | 3.2 MiB | 2.8 MiB |
| `pglite.data` | 6.0 MiB | 2.0 MiB | 1.3 MiB |
| `initdb.wasm` | 0.3 MiB | 0.1 MiB | 0.1 MiB |
| Total | 15.0 MiB | 5.3 MiB | 4.2 MiB |

Mira does not repack or tree-shake these files. The size is the engine's published build; a smaller
payload needs an upstream PGlite change. Compression and caching are the levers this slice has.

PGlite resolves these fixed names relative to its emitted chunk, so do not rename or hash the files:
version the deployment path instead. The example build writes `dist/build-id.json` and a `.br` and
`.gz` sibling for every compressible file over 1 KiB, then moves every subresource into
`dist/v/<buildId>/`. The server serves that directory with
`cache-control: public, max-age=31536000, immutable`. The entry document stays at `/` with
`no-cache` and a strong ETag, and it loads the Vite entry from `./v/<buildId>/assets/...` through `<base href="./v/<buildId>/">`, so a reload revalidates the
document and picks up a new build. Never serve HTML or the build pointer as immutable. Precompress at
build time and pick the sibling from `Accept-Encoding` (honor `q` values); do not brotli the 8.7 MiB
WASM file on every request. `pglite.data` is fetched on every cold load, not once per profile.

Deploy in this order: upload the whole `v/<newBuildId>/` directory, verify it, then switch the entry
document and `build-id.json`. Never write into a live build directory. The directory itself is the
authority: any build directory still on disk is served, and an id whose directory is gone answers 404.
A production host may keep the previous directory for at least one deploy window (typically one release) so in-flight pages keep working; `verify:host` covers a served retained directory; the
example build wipes `dist/`, so old ids disappear on a rebuild.

For another host, the same contract is:

1. Choose any per-deploy unique build id.
2. Upload the whole build under `/v/<id>/` and verify it.
3. Send `cache-control: public, max-age=31536000, immutable` on that prefix, with
   `Vary: Accept-Encoding` and per-encoding files.
4. Keep `/` and `build-id.json` on `no-cache` with a strong ETag, and load the Vite entry from `./v/<id>/assets/...` via the `<base>`
   the document.
5. Answer 404 for an id whose directory is absent, and never rewrite a live id directory.
6. Serve the app at the origin root, or strip a subpath prefix at the proxy. The example server
   implements this in `apps/example-browser/scripts/serve.ts`; the SHA-256 id is its choice, not part
   of the protocol. Source maps are excluded from the id and not loaded in production, so a map-only
   change can reuse an id; disable them for release. The example also serves identity when a client
   refuses identity and offers no supported encoding instead of answering 406.

The plan carries the preset timeouts: `readyTimeoutMs` 60 000 and `disposeTimeoutMs` 15 000 for the
PGlite kinds, against 20 000 and 5 000 for every other kind. `createBrowserClient` uses the plan value
unless you pass `readyTimeoutMs` or `disposeTimeoutMs` yourself, and `client.timeouts` reports the
effective pair. The example page passes neither. A custom kind gets 20 000 / 5 000; a custom
PGlite-backed preset must pass both overrides. The page entry exports `browserBootBudget`,
`resolveBrowserBudget`, and `DEFAULT_BROWSER_TIMEOUTS` for a custom preset that needs the same table.

Serve `.js` and `.mjs` as `text/javascript`, `.wasm` as `application/wasm`, and the PGlite data file
as `application/octet-stream`. The workers use module type, so
`new Worker(url, { type: "module" })` is the expected construction.

## Auth

Auth is bearer-only. An auth collection in the builder mounts password login, `/api/auth/me`, logout, and logout-all; no separate `auth` flag is needed. Log in through the bridge and keep the returned token in memory:

```ts
const login = await client.fetch(
  new Request(new URL("/api/collections/users/auth-with-password", location.origin), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ada@example.com", password })
  })
)
const { token } = await login.json()
```

Send the token as `Authorization: Bearer <token>` on later requests. The response is a normal JSON body with `token` and `record`.

Browser passwords use PBKDF2-SHA256 with Web Crypto, not scrypt or Argon2id. The stored format is `pbkdf2-sha256$v=1$<iterations>$<salt>$<hash>`, with a fixed floor of 600,000 iterations and a cap of 2,000,000. Salt is 16 bytes and the derived key is 32 bytes, both unpadded base64url. Passwords are capped at 1,024 bytes. Verification is constant time and rehashes on a successful login when the floor has moved.

There is no `HttpOnly` cookie. The token lives in page memory, so a reload loses the session unless the app logs in again, and XSS can read it. Do not put the token in a cookie to imitate the server-mode client: a synthetic `Response` cannot set `HttpOnly`, so the flag would be a lie.

Email-driven auth is not mounted: no verification, login alerts, OTP, passwordless login, password reset, or email change. A Node or Bun database with scrypt or Argon2id rows cannot be verified here. Start browser auth collections with their own users.

The browser client SDK's default cookie mode does not work against the in-tab backend. Use the bridge directly, or a server-mode client with an explicit bearer token.

## Files

A browser app that declares a `Field.file()` collection field stores uploads in the Origin Private File System. The bytes live under `files/<appId>/` in OPFS. SQLite WASM keeps its database in the sibling `opfs/` directory; PGlite keeps rows in IndexedDB and files in OPFS. The record stores a bare generated key such as `4f1c….png`. The browser storage maps that key under the app namespace; the serve route resolves it per record.

```ts
const Posts = BaseCollection.define("posts", {
  title: Field.text({ required: true }),
  author: Field.relation(Users, { required: true }),
  cover: Field.file({
    required: false,
    protected: true,
    mimeTypes: ["image/png", "image/jpeg", "image/webp", "text/plain"]
  })
})
```

**Key, record, and namespace.** Four names stay distinct: the storage key (the bare value in the record), the record filename (the same value in the `:filename` segment), the route URL (`buildFileUrl(...)` or `BrowserClient.fetchFile(...)`), and the storage identifier (`FileStorage.url(key)`, which returns the key and is not fetchable). `appId` is the file scope; changing it orphans that scope's files. Several apps may share an origin under the database rules in [What the in-tab backend is](#what-the-in-tab-backend-is).

**Limits and status.** The request-body ceiling is 9 MiB (`DEFAULT_BROWSER_MAX_UPLOAD_BYTES`). A collection's effective multipart budget is `min(64 MiB, maxUploadBytes, 1 MiB + Σ per-file max)`, defaulting each file field to 8 MiB. The page preflights `File.size` against 8 MiB (`DEFAULT_BROWSER_MAX_FILE_BYTES`), or `maxUploadBytes - 1 MiB` (`DEFAULT_BROWSER_FILE_OVERHEAD_BYTES`) when it lowers the ceiling. A schema whose per-file maximums cannot fit the ceiling is rejected at boot.

- Over the effective request budget: `413`, before the record commits and with no partial key.
- OPFS quota or per-app file budget: `507 { error: "insufficient_storage", reason }`, with no partial key and the worker still serving.
- Other storage I/O: `502 { error: "storage_error", reason }`.
- Missing key or record: `404`.

The per-app file budget is 32 MiB (`DEFAULT_BROWSER_MAX_STORE_BYTES`), lowered to one quarter of the reported origin quota when `navigator.storage.estimate()` reports one. Usage is measured by walking `files/<appId>/` before each upload. `BrowserApp.clearFiles()` and the page's **Clear all files** action delete `files/<appId>/` and reset usage. That is destructive: it also deletes files that surviving records still reference, and those reads return 404. It does not clear the database. For SQLite WASM, eviction detection, the warning, and Reset ship in #92, and Reset also deletes this namespace. PGlite has the same marker, warning, and Reset since #108. Usage display remains a follow-up.

**Protected files.** A protected field requires `auth: "bearer"` and a collection `view` rule. Mint a five-minute token with `POST /api/files/token` and pass it to `BrowserClient.fetchFile`:

```ts
const tokenResponse = await client.fetch(
  new Request(new URL("/api/files/token", location.origin), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${session}` },
    body: JSON.stringify({ collection: "posts" })
  })
)
const { token } = await tokenResponse.json()
const bytes = await client.fetchFile("posts", id, key, { token })
```

A missing, invalid, or cross-collection token returns `403`, as does a collection without a view rule. A token still enforces the view rule.

**Allowlist and rejection.** A browser file field must declare a non-empty `mimeTypes` allowlist and may not allow `text/html`, `application/xhtml+xml`, `image/svg+xml`, `application/javascript`, `text/javascript`, `application/xml`, or `text/xml`. The file route serves any of those as `application/octet-stream`. The key extension comes from the validated upload MIME, not the client filename, so an `image/png` upload named `x.html` still serves as `image/png`. The browser app rejects a JSON create/update, a bulk JSON record, or a multipart text part named for a file field with `422`; file values enter only through multipart file parts. That divergence is deliberate: it stops one user copying another record's key into their own record or a public field.

**Memory mode.** A memory database uses an in-memory file tree. An upload and read work within the session, and a reload loses the rows and the files together. A durable preset (SQLite OPFS or PGlite `idb`) uses OPFS for files; PGlite keeps its rows in IndexedDB.

**Thumbnails.** `?thumb=` is ignored. The browser platform supplies the no-op thumbnail service, so the original bytes are returned and no thumbnail key is written.

**Rendering untrusted bytes.** The page is the only layer that can keep bytes from executing on the app origin. Render an allowed image only in `<img>`, text with `element.textContent`, and every other type through an `<a download>` link. Never use `innerHTML`, an `iframe`, `window.open`, or top-level navigation, and use a Blob URL only as an `<img>` source or a download anchor. SVG is not an image type here. The library does not sanitize bytes.

## Security model

The in-tab backend is a local-first runtime: the device user owns the data, and the origin is the trust boundary. It is not a multi-tenant server, and it does not defend the user from code running in the same origin. This is the in-tab threat model from [#112](https://github.com/GetterSethya/mira/issues/112), under the browser scope of [#32](https://github.com/GetterSethya/mira/issues/32) and the SQLite WASM work of [#39](https://github.com/GetterSethya/mira/issues/39).

- The page, the request worker (and the SQLite worker in OPFS mode), the database, and the JWT signing secret share one origin. `AppConfig` keeps the signing secret in the `_config` table next to the data.
- **XSS.** Any script in the origin can call the same bridge, read the OPFS database, and mint a token with the stored secret. A bearer token in memory is visible to XSS, and there is no `HttpOnly` protection.
- **Database.** A durable SQLite WASM database lives in OPFS and a durable PGlite store in IndexedDB; memory presets keep the data in worker memory. Script in the origin can reach it through the bridge, and can read, change, or delete the durable stores directly.
- **Signing secret.** Reading `_config` is enough to mint a token for any user. The password is not a barrier once the origin is compromised.
- **Password.** XSS can read the password in the page before it is submitted. TLS protects it in transit, not from script on the page.
- Rules and auth guard the app's own logic, not the device user: the runtime does not sandbox the device user, and on a shared device it does not isolate users from each other.
- Another app user can author a record. A higher-privileged user with the view rule can display it on the same app origin, so the rendering contract in [Files](#files) is part of the feature: untrusted bytes are never rendered as HTML.
- Cross-origin frames and openers cannot read this origin's DOM or storage. The bridge is a `MessagePort` created by the page, so there is no window-level message listener another origin could drive. A hostile opener can still navigate the tab, but that does not read this origin's data.

Show a persistent banner: local-first in-tab runtime, the origin is the trust boundary, do not load untrusted scripts. This slice is for local-first apps, docs playgrounds, and test harnesses.

### Isolation options

None of the storage options removes the same-origin exposure:

- **Storage Buckets.** Buckets separate OPFS, IndexedDB, and expiry per name, but the page can list, reopen, read, and delete any of them. The probe saw the same origin quota for a bucket, so use them for organization and eviction, not isolation.
- **Partitioned origins.** Storage partitioning is a web-platform mechanism that separates third-party embeds by top-level site. This slice does not rely on it, and it does nothing against XSS in the app's own page, where the page and its workers share one origin.
- **Separate origin.** Serving the backend from another origin through a cross-origin iframe is the only real boundary: XSS cannot read the database or the signing secret. The page can still call the API as the user, so it remains a confused deputy, and it needs a second origin.

The recommendation is to keep the local-first model: the origin is the trust boundary. A deployment that must protect data from page XSS, such as a hosted or multi-user app, should move the backend to its own origin as a follow-up.

## Limits

| Not available | Detail |
|---|---|
| S3-compatible storage | No S3 backend in the browser slice. `BrowserStorage` is OPFS-backed, or an in-memory tree in memory mode. |
| Thumbnails | No image pipeline in the browser slice. |
| SMTP and email auth | No mail transport, verification, reset, OTP, login alerts, or email change. |
| Dashboard SPA and admin HTTP routes | No dashboard plugin, `/api/_schema`, or `/api/_telemetry/*`. |
| Crons | No scheduled jobs or retention cron. |
| Multi-tab writes | One tab owns each database through its Web Lock, and one tab owns each app id. A second tab of the same database fails immediately with `BrowserLockUnavailableError` and starts no workers; different PGlite databases under different app ids lock independently. |
| Firefox and Safari | Chromium only. |
| Persisted telemetry | Opt-in with `telemetry: { mode: "shared" }`. Logs and spans share the app's database and are capped at 10,000 logs and 5,000 spans. Reads use `BrowserClient.telemetry`, not the admin HTTP routes. |
| PGlite eviction | Detection, the warning, and Reset ship in #108: a marker with a missing `idb://` store is an eviction. If the store and marker are both cleared, the next boot is a first boot. Rows in IndexedDB and files in OPFS can still be evicted independently. |
| PGlite version and quota | The marker records the PostgreSQL server version (#108); a mismatch fails boot with a typed error carrying Reset. Quota failures surface as typed errors, not raw driver errors (#109). |
| PGlite boot budget | The PGlite preset supplies 60 000 ms ready and 15 000 ms dispose; every other kind supplies 20 000 ms and 5 000 ms. A custom PGlite-backed kind must pass both overrides. A cold PGlite boot took 22.7-23.1 s on a 2 Mbps / 40 ms profile, so the old flat 20 s client default was not enough. |
| Node and Bun browser presets | `SqliteWasmDatabase` and `PgliteBrowserDatabase` are browser-only. Use the server presets on Node and Bun. |
| Browser export and import | No portable database file. OPFS is an access-handle pool, not a single file. |
| OPFS table rebuild | Verified by `pnpm --filter @gettersethya/mira test:browser:rebuild`: rows, indexes, views, and the autoincrement high-water mark survive an `alterColumn` rebuild, the connection still reports `PRAGMA journal_mode = delete`, and a failed rebuild rolls back. |

Schema introspection is not exposed. Import your collection definitions in the app. Persisted telemetry is read through `BrowserClient.telemetry`, which calls an internal route inside the worker; the admin HTTP telemetry routes stay unmounted in the browser.

## Persisted telemetry

Console telemetry is the default. To keep logs and spans across reloads, opt in when you build the app:

```ts
import { browserSharedTelemetry, browserStorage, BrowserPlatform, Mira } from "@gettersethya/mira/browser"
import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"

const database = SqliteWasmDatabase.fromWorker(init)

const app = Mira.builder()
  .platform(BrowserPlatform)
  .database(database)
  .storage(browserStorage.fromWorker(init))
  .collections([Posts])
  .rules([postAccess])
  .telemetry(browserSharedTelemetry())
  .build()
```

The request worker normally passes `databaseName`/`databaseKind`/`locked` from the page init; the snippet shows the matching direct durable boot. `port` is the `MessagePort` the page transferred to the request worker.

The shared store creates `logs` and `spans` in the same database as application data (OPFS for SQLite WASM, IndexedDB for PGlite). It does not create a second connection or a second database.

The page reads through the client:

```ts
const logs = await client.telemetry.logs({ limit: 20 })
const spans = await client.telemetry.spans({ limit: 20 })
const deleted = await client.telemetry.maintain({ olderThanDays: 30 })
```

- Reads flush the telemetry queue first, so a read after a request sees that request's rows. If the flush cannot finish within five seconds, the read returns 504 instead of a stale page.
- Caps are enforced on write: 10,000 log rows and 5,000 span rows, oldest first. A failed trim leaves the rows for the next append.
- `maintain()` is manual because the browser has no daily cron. One call deletes at most 1,000 rows from each table; repeat it if you need a full pass.
- A quota failure is a typed `TelemetryQuotaExceededError` in the store. The worker drops that batch and keeps serving. A quota failure during boot degrades to console telemetry instead of taking the app down.
- If the origin is evicted, the next boot opens no database: `createBrowserClient` rejects with `BrowserEvictionDetectedError` instead of starting an empty database, and the page shows the warning and Reset. The marker, visible warning, and Reset ship in [#92](https://github.com/GetterSethya/mira/issues/92); see [Eviction and Reset](#eviction-and-reset).

Mounted routes are list, view, create, update, delete, and `POST`/`PATCH`/`DELETE /api/collections/:name/bulk`. A collection with a file field also mounts `GET /api/files/:collection/:id/:filename` and `POST /api/files/token`. With `auth: "bearer"`, the four password session routes are also mounted.

## Quotas and eviction

OPFS survives reloads, but it is still subject to browser quota and eviction. Treat durability as a request, not a guarantee.

- Call `navigator.storage.persist()` during bootstrap. A granted request makes eviction less likely; a denial does not block the app.
- Call `navigator.storage.estimate()` at boot and log or display the usage and quota. A demo dataset should stay well below the reported quota.
- If a write fails with a quota error, surface it and stop the write. Do not retry in a loop and do not switch to memory. Telemetry follows the same rule: it drops the failed batch and keeps the app serving.
- `navigator.storage.estimate()` is a guide, not an enforcement point. DevTools quota overrides may not be reflected there, so treat a failed write as the source of truth.
- If OPFS is missing or fails to open, `createBrowserClient` rejects with `BrowserEvictionCheckError` and the page offers Reload, not Reset; see [Eviction and Reset](#eviction-and-reset).
- If the database disappears after it was initialized, the page reports an eviction instead of a first boot. The marker and warning ship in [#92](https://github.com/GetterSethya/mira/issues/92); see [Eviction and Reset](#eviction-and-reset).

### Eviction and Reset

The page records that a SQLite WASM OPFS boot succeeded in `localStorage` and `sessionStorage` under `mira:opfs-initialized:<appId>`. The value is the configured `databaseName`, which defaults to `appId` and must match `[a-z0-9._-]{1,64}`. The page sends the same `databaseName` to the request worker, and `SqliteWasmDatabase({ mode: "opfs", ..., databaseName })` must name the same store. A second page client with a different name fails closed with `BrowserEvictionCheckError` or `BrowserDatabaseNameMismatchError` instead of reusing the marker.

The page descriptor also sends its `kind` (`sqlite-wasm-opfs`, `pglite-idb`, ...). `SqliteWasmDatabase.fromWorker` and `PgliteBrowserDatabase.fromWorker` reject a mismatch with `BrowserDatabaseKindMismatchError` before `ready`, so a SQLite OPFS adapter cannot write a marker for a memory or PGlite store. Both adapters write the marker; they differ in the probe (the `opfs/` directory for SQLite, the `idb://` store for PGlite) and in the Reset order.

On boot, `createBrowserClient` reads the marker and probes presence of the driver's `opfs/` directory and the app's `files/<appId>/` namespace without creating either. It then takes one of five paths:

| Marker | `opfs/` | `files/<appId>/` | Decision | Action |
|---|---|---|---|---|
| present | entries | any | existing | Start the workers and do not rewrite the marker. |
| present | empty or absent | any | evicted | Open no database; reject with `BrowserEvictionDetectedError`. |
| absent | entries | any | adopt | Start the workers and write the marker after `ready`. |
| absent | empty or absent | entries | evicted | Open no database; surviving files are evidence of a prior app. |
| absent | empty or absent | empty or absent | first boot | Start the workers and write the marker after `ready`. |

An evicted boot opens no database. The request worker only reports the preset kind and is terminated, and the SQLite worker receives no port, so collection requests, file routes, and telemetry reads and writes have no client to run through. `BrowserEvictionDetectedError` carries `reset()` and a message that names the app and database without claiming a cause.

`reset()` is the only recovery entry point. It reacquires the database lock and the app lock, re-runs the probe, and proceeds only when the current state is still evicted (or, for PGlite, still version-mismatched). SQLite deletes the driver's `opfs/` directory, the app's `files/<appId>/` namespace, and the marker, in that order. PGlite deletes the `idb://` store, the app's `files/<appId>/` namespace, and the marker, in that order. `files/` entries for another app survive either way. A SQLite Reset refuses while the shared OPFS pool is present and another app's marker exists, with a `state` `BrowserStorageResetError` naming that app, because the pool cannot be deleted for one app alone; a PGlite Reset likewise refuses while another app's marker names the same database. Recovery is clearing this site's data: while the store is present the other app is refused the same way, so neither Reset is reachable. The page then calls `location.reload()`, which destroys the old client, acquires the lock fresh, writes the marker, and creates a new schema including the shared telemetry tables. Reset is destructive: rows and app files that survive a partial eviction are deleted too. A `BrowserStorageResetError` names the failing step (`lock`, `probe`, `state`, `database`, `indexeddb`, `files`, or `marker`) and leaves the marker last, so a retry still sees the eviction when an earlier step fails.

The other boot failures offer Reload, not Reset:

- An unreadable marker with no database, a failed probe, or a marker that names a different database rejects with `BrowserEvictionCheckError`. The page shows the message and a Reload control, keeps writes disabled, and opens no database.
- An unreadable marker with a present database adopts the database and serves; `BrowserClient.storageWarning` carries the read failure and the page shows a visible warning. The next boot retries the write.
- A marker write failure after a successful boot keeps the app serving with a visible `storageWarning`; the next boot retries the write.

The marker is a same-origin heuristic, not integrity evidence. Any script on the origin can read, forge, or clear it, and the probe checks presence only. Detection has these limits:

- A partial eviction or a leftover placeholder in `opfs/` can be a false negative. Checking schema integrity needs a database open and is out of scope.
- If the browser clears OPFS, `localStorage`, and `sessionStorage` together and the app never wrote files, the next boot is a first boot with no signal.
- Clearing one marker storage is covered by the other. Clearing both is covered by the files row for an app that wrote files.
- A database evicted before this feature shipped has no marker and cannot be detected retroactively.
- Eviction is detected at boot only. A running tab sees the normal write errors, not an eviction warning.

Several PGlite apps and databases can share an origin; `pnpm --filter @gettersethya/mira test:browser:multi-app` boots two together with their markers and locks and proves a second tab of one database is refused. SQLite OPFS keeps one open database per origin behind its origin-wide lock. `evictionDetection: "off"` is a test-harness escape hatch, not a supported mode. A PGlite eviction with a surviving marker is detected the same way (#108); clearing the store and the marker together looks like a first boot. Usage display and automatic reclamation remain follow-ups.

The client does not silently fall back to memory. Memory mode is chosen only when the page omits the database descriptor and the request worker builds a memory preset.

The page also releases the Web Lock on `pagehide` or `dispose`. On a bfcache `pageshow` with `event.persisted`, dispose the worker and show a reload prompt instead of keeping the database open after a restore.

## CSP and hosting

The tested policy from S8 is:

```text
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; connect-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'
```

`worker-src 'self'` allows the two module workers. `wasm-unsafe-eval` permits the WASM instance used by SQLite. Do not add `unsafe-eval`: the in-tab backend does not run `new Function`, and the schema compiler stays off. Use external CSS; the policy above does not allow inline styles.

No COOP or COEP header is required. Do not turn on cross-origin isolation just for this slice.

Serve from HTTPS or `http://localhost`, send the policy on the document response, and keep the WASM file same-origin. A `file://` page is unsupported because OPFS and Web Crypto need a secure context.

Cache the build by its deployment path. The example writes a content-addressed `dist/build-id.json`,
moves every subresource into `dist/v/<buildId>/`, and serves that directory with
`cache-control: public, max-age=31536000, immutable`. The entry document stays at `/` on `no-cache`
with a strong ETag and loads the Vite entry from `./v/<buildId>/assets/...` through `<base href="./v/<buildId>/">`, so a reload revalidates the document and then
uses the cached subresources. The directory is the authority: any build directory still on
disk is served, and an id whose directory is gone answers 404. The build also writes `.br` and `.gz` siblings
for compressible files over 1 KiB, and the server picks the highest-quality encoding from
`Accept-Encoding` (q-values honored) with `Vary: Accept-Encoding`. Upload a new build directory
completely, verify it, then switch the entry document and the manifest; never write into a live build
directory.

On a 2 Mbps / 40 ms profile, the example boots PGlite cold in 22.7-23.1 s with 4.53 MiB transferred over
7 requests (3 of them the PGlite assets), and warms in 2.5 s in a new browser process with no asset
requests. Reproduce with
`pnpm --filter @gettersethya/mira test:browser:measure` after the build; set `MIRA_MEASURE_MBPS` to change
the download rate. `pnpm --filter @gettersethya/mira test:browser:host` checks the headers, compression,
revalidation, and unknown-id 404 without a browser.

## Support and issues

- [#32](https://github.com/GetterSethya/mira/issues/32): browser runtime support and the scope decision.
- [#39](https://github.com/GetterSethya/mira/issues/39): SQLite WASM and PGlite browser presets, the database-agnostic seam, and the page worker split.
- [#88](https://github.com/GetterSethya/mira/issues/88): persisted shared telemetry on OPFS and quota handling.
- [#90](https://github.com/GetterSethya/mira/issues/90): OPFS-backed file storage and file routes.
- [#92](https://github.com/GetterSethya/mira/issues/92): OPFS eviction marker, warning, and Reset. Usage display and automatic reclamation remain follow-ups.
- [#110](https://github.com/GetterSethya/mira/issues/110): PGlite asset delivery and the first-boot budget. The preset supplies 60 s / 15 s for PGlite, and the host recipe precompresses, versions the path, and caches immutably.
- [#111](https://github.com/GetterSethya/mira/issues/111): multiple apps or databases per origin. PGlite databases coexist with per-database locks; SQLite OPFS stays one open database per origin.
- [#112](https://github.com/GetterSethya/mira/issues/112): the in-tab threat model and the storage isolation options. There is no same-origin boundary; a separate origin is the only real one.
- [Support matrix](../support-matrix/): the canonical runtime and database status, including the Browser row.

The browser runtime is `Limited` in the support matrix: the client SDK is supported, and the in-tab backend ships SQLite WASM and PGlite as a local-first runtime where the origin is the trust boundary.

## Next

- [Server and operations](../server/) for the Node and Bun builder the browser app reuses.
- [Client SDK and TanStack](../client-sdk/) for the cookie-based client that targets a real server, and the server mode with an explicit token.
- [HTTP API and files](../http-api/) for the generated routes the in-tab backend serves and the file routes it serves.
