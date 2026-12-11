Wire the browser entry points, workers, and WASM assets so the page can boot the in-tab backend. Install one database adapter, start one request worker, and serve the engine files next to your workers. The setup targets Chromium 121+.

## At a glance

- The browser setup requires Chromium 121+.
- Install either the SQLite WASM adapter or the PGlite adapter, not both. [Worker and WASM assets](#worker-and-wasm-assets)
- Never import `@gettersethya/mira` or `@gettersethya/mira/bun` in browser code.

## Worker and WASM assets

```install
pnpm add @gettersethya/mira effect@4.0.0
# SQLite WASM:
pnpm add @effect/sql-sqlite-wasm@4.0.0
# or PGlite:
pnpm add @effect/sql-pglite@4.0.0
```

`@effect/wa-sqlite` is the SQLite engine peer of `@effect/sql-sqlite-wasm`; pnpm installs it automatically. Add it explicitly only if peer auto-install is disabled or your build script resolves the `wa-sqlite.wasm` asset itself. `@electric-sql/pglite` is a dependency of `@effect/sql-pglite`, so the browser PGlite preset needs only the adapter; add the engine explicitly only if your bundler cannot resolve the transitive package or you also use the Node PGlite preset. The two presets are alternatives: install one adapter, not both.

| Subpath | Contents |
|---|---|
| `@gettersethya/mira/browser` | `Mira`, `BrowserPlatform`, `browserStorage`, `makeBrowserApp`, `startRequestWorker`, bridge and boot errors. Driver-free. |
| `@gettersethya/mira/browser/client` | `createBrowserClient`, `browserSqliteWasm`, `browserPglite`, eviction errors. Page-only. |
| `@gettersethya/mira/browser/sqlite-wasm` | `SqliteWasmDatabase`, `startSqliteWorker`, SQLite config types. |
| `@gettersethya/mira/browser/pglite` | `PgliteBrowserDatabase`, `PgliteBrowserConfig`. |

The four subpaths also keep the two drivers apart: a SQLite-only app never imports PGlite, and a PGlite-only app never imports SQLite WASM. The request worker builds the app. SQLite WASM receives a transferred port only in OPFS mode; PGlite runs in the same worker:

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

For PGlite, swap in `PgliteBrowserDatabase.fromWorker(init)` from `@gettersethya/mira/browser/pglite` and keep the rest of the worker the same. Only SQLite WASM in OPFS mode needs a second worker entry: `startSqliteWorker(self, { dbName: "example" })` from the sqlite-wasm subpath.

`fromWorker` reads the page `databaseKind` and `databaseName`, rejects a mismatch with `BrowserDatabaseKindMismatchError` or `BrowserDatabaseNameMismatchError` before `ready`, and never silently turns a durable declaration into memory. `makeBrowserApp` only adds the web handler, the ready probe, the telemetry routes, and the lifecycle; the builder owns composition, including `migrations` and auth collections.

## Database presets

| Preset | Import | Worker | Persistence | Eviction |
|---|---|---|---|---|
| SQLite WASM memory | `/browser/sqlite-wasm` | none | lost on reload | none |
| SQLite WASM OPFS | `/browser/sqlite-wasm` | SQLite worker | OPFS | marker, warning, Reset |
| PGlite memory | `/browser/pglite` | none | lost on reload | none |
| PGlite idb | `/browser/pglite` | none | IndexedDB | marker, version check, warning, Reset |

The in-tab backend never switches a durable configuration to memory on its own. If the store fails, the page must show a warning and stop writing until the user resets, rather than silently pretending the database is durable.

The page passes a descriptor that matches the preset, and the descriptor sets the Web Lock and the kind:

```ts
const bridge = await createBrowserClient({
  appId: "example",
  databaseName: "example",
  database: browserSqliteWasm({ workerUrl: sqliteWorkerUrl }),
  requestWorkerUrl
})
```

A durable preset without a descriptor fails with `BrowserDatabaseLockRequiredError`: the app never opens OPFS files or a PGlite IndexedDB store without the lock. For SQLite WASM and memory PGlite the default lock is the origin-wide `mira-browser-db`. For PGlite on IndexedDB the lock is per database (`mira-browser-db-<databaseName>`, with `databaseName` defaulting to `appId`). Pass `lockName` only for a test or a separate verification database, and give a concurrent verification its own `appId`. `client.ready` resolves when the request worker has created the app and written the eviction marker; `client.fetch` waits for it, so await it once during bootstrap or let the first request wait. The first request also resolves the service layer and runs migrations, so it can take longer than later requests.

Point a server-mode client at the bridge with `createMiraClient(location.origin, { type: "server", transport: bridge.httpClient })`. The base URL must be absolute; the bridge transport rejects relative URLs.

## Auth setup

Auth is bearer-only. An auth collection in the builder mounts its routes through `app.browser.hasAuth`: password login, `/api/auth/me`, logout, and logout-all, with no separate `auth` flag needed. Log in through the bridge and keep the returned token in memory. The login response is a normal JSON body with `token` and `record`; send the token as `Authorization: Bearer <token>` on later requests.

Browser passwords use PBKDF2-SHA256 with Web Crypto, not scrypt or Argon2id. The stored format is `pbkdf2-sha256$v=1$<iterations>$<salt>$<hash>`, with a fixed floor of 600,000 iterations and a cap of 2,000,000. Salt is 16 bytes and the derived key is 32 bytes, both unpadded base64url. Passwords are capped at 1,024 bytes. Verification is constant time and rehashes on a successful login when the floor has moved.

There is no `HttpOnly` cookie. The token lives in page memory, so a reload loses the session unless the app logs in again, and XSS can read it. Do not put the token in a cookie to imitate the server-mode client: a synthetic `Response` cannot set `HttpOnly`, so the flag would be a lie.

Email-driven auth is not mounted: no verification, login alerts, OTP, passwordless login, password reset, or email change. A Node or Bun database with scrypt or Argon2id rows cannot be verified here, so start browser auth collections with their own users. The browser client SDK default cookie mode does not work against the in-tab backend; use the bridge directly, or a server-mode client with an explicit bearer token.

## Build and host

Mira does not copy assets into your build output. The example is a Vite React app, the same layout `npm create vite@latest` produces. Worker URLs come from Vite `import.meta.glob` with the `?worker&url` query, so the page holds no driver import and the emitted URL is a normal string:

```ts
const workerUrls = import.meta.glob<string>("./*worker.ts", {
  eager: true,
  query: "?worker&url",
  import: "default"
})
```

A static `import url from "./worker?worker&url"` is the same Vite feature. Set `worker: { format: "es" }` in `vite.config.ts` so the module workers keep their imports. Vite emits one chunk per worker, and a SQLite page never loads PGlite while a PGlite page never loads SQLite WASM.

**Vite and engine assets.** Vite follows the engine packages internal `new URL(..., import.meta.url)` references and emits `wa-sqlite-*.wasm`, `pglite-*.wasm`, `pglite-*.data`, and `initdb-*.wasm` next to the chunk that loads them. Do not copy or rename those files; the hashed names are part of the emitted graph. Mark `node:module` external in `build.rollupOptions.external`; PGlite import is behind its `ENVIRONMENT_IS_NODE` guard, and the driver Node-only `node:fs` branches never run in the browser.

**Other bundlers.** Emit `wa-sqlite.wasm` from the engine package installed with `@effect/sql-sqlite-wasm` next to the emitted SQLite worker. Emit `pglite.wasm`, `pglite.data`, and `initdb.wasm` next to the PGlite request-worker chunk, and mark `node:module` external. Keep those stable names; the Vite path uses hashed names because Vite rewrites the URL itself. PGlite resolves its fixed names relative to its emitted chunk, so do not rename or hash the files: version the deployment path instead.

The engine payload is about 15 MiB raw (`pglite.wasm` 8.7 MiB, `pglite.data` 6.0 MiB, `initdb.wasm` 0.3 MiB; 5.3 MiB gzipped and 4.2 MiB brotli in total). Mira does not repack or tree-shake these files. Compression and caching are the levers this slice has, and `pglite.data` is fetched on every cold load, not once per profile.

Host contract:

1. Choose any per-deploy unique build id and upload the whole build under `/v/<id>/`, then verify it. Never write into a live build directory.
2. Serve that prefix with `cache-control: public, max-age=31536000, immutable`, `Vary: Accept-Encoding`, and per-encoding `.br` and `.gz` siblings for files over 1 KiB. Precompress at build time and honor `q` values; do not brotli the 8.7 MiB WASM file on every request.
3. Keep `/` and `build-id.json` on `no-cache` with a strong ETag. The entry document loads the Vite entry from `./v/<id>/assets/...` through a `<base href="./v/<id>/">`, so a reload revalidates the document and picks up a new build. Never serve HTML or the build pointer as immutable.
4. Answer 404 for an id whose directory is absent. A production host may keep the previous directory for at least one deploy window so in-flight pages keep working.
5. Serve the app at the origin root, or strip a subpath prefix at the proxy. Source maps are excluded from the id and not loaded in production, so disable them for release.
6. Serve `.js` and `.mjs` as `text/javascript`, `.wasm` as `application/wasm`, and the PGlite data file as `application/octet-stream`. Workers use module type: `new Worker(url, { type: "module" })`.

The plan carries preset timeouts: `readyTimeoutMs` 60,000 and `disposeTimeoutMs` 15,000 for the PGlite kinds, against 20,000 and 5,000 for every other kind. `createBrowserClient` uses the plan value unless you pass overrides yourself, and `client.timeouts` reports the effective pair. A custom PGlite-backed preset must pass both overrides.

## Continue

- [Browser storage](/docs/runtime/browser/storage/): persist the database, file limits, quotas, eviction, and Reset.
- [Browser security](/docs/runtime/browser/security/): the threat model, CSP, and hosting rules for the same origin.
- [PGlite](/docs/database/pglite/): the server PGlite preset and offline backup, for contrast with the browser preset.
