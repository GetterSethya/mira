Run a Mira app inside one Chromium tab. The **in-tab backend** keeps the collection, rule, migration, and cursor behavior you already use, but it binds no port and owns no network listener. A dedicated request worker builds the app, serves its generated collection routes through `buildWebHandler()`, and talks to WASM SQLite through a second worker when OPFS is enabled.

This page records the browser slice from [#32](https://github.com/GetterSethya/mira/issues/32). Read it with the [support matrix](../support-matrix/), which stays the canonical runtime and database table.

## What the in-tab backend is

An in-tab backend is a `BrowserApp` created by `createBrowserApp`. It runs in a dedicated request worker and exposes `fetch(request): Promise<Response>`. Internally that facade calls `MiraApp.buildWebHandler()`, which wraps `HttpRouter.toWebHandler`, so the same route assembly as a Node or Bun app handles list, view, create, update, delete, and bulk requests.

There is no `serve()` and no `extend()`. `BrowserPlatform` deliberately throws `BrowserServeUnsupportedError` if a listener is requested, because a browser cannot bind a port. There is also no Service Worker in this slice: it cannot own an OPFS database, and it cannot mint an `HttpOnly` cookie.

One Mira app per origin is supported. The driver's OPFS pool and the default `mira-browser-db` Web Lock are origin-wide, so a second app on the same origin would collide even with a different `appId`.

## Runnable example

`apps/example-browser` in the repository is the runnable demo for this page. It uses OPFS by default, falls back to memory with `?mode=memory`, and includes registration, login, owner-ruled posts, a protected attachment field, the safe rendering branches, and the file controls. Build it with `pnpm --filter mira-example-browser build`, serve `apps/example-browser/dist` over localhost, and run the Playwright smoke test with `pnpm --filter mira-example-browser smoke` or the quota test with `pnpm --filter mira-example-browser file-quota`.

## Architecture

```text
Page (main thread)
  |  postMessage request / response
  v
Request worker (dedicated)
  |  createBrowserApp
  |  buildWebHandler() -> HttpRouter.toWebHandler
  |  CollectionService, Repository, Dialect, Telemetry
  |
  |  SQLite client messages
  v
SQLite worker (dedicated)
  |  OpfsWorker + AccessHandlePoolVFS
  v
OPFS database (or memory VFS)
```

The page owns both workers and creates the `MessageChannel`. It transfers one port to the request worker and, in OPFS mode, one to the SQLite worker. It also acquires the Web Lock before starting the database worker.

The request worker owns the Mira service layer and serializes requests. One request per app instance runs at a time. The SQLite worker owns the OPFS access-handle pool. Memory mode starts no SQLite worker and moves no OPFS data.

The bridge sends method, URL, header pairs, and a byte body in both directions. A `Request` object is not structured-cloneable, so the worker rebuilds one per message. Text, JSON, and binary bodies are byte-identical through the bridge. Streaming is not supported, and the body limit is 10 MiB on both sides.

## Requirements

| Requirement | Detail |
|---|---|
| Secure context | HTTPS or `http://localhost`. Web Crypto, OPFS, and Web Locks are unavailable elsewhere. |
| Hostname | `localhost`, `127.0.0.1`, or `[::1]`. `allowPublicOrigin: true` suppresses the hostname check only; it is an accident guard, not a boundary. |
| Browser | Chromium 121+ is the policy floor because sync access handles and Web Locks exist there. The tested build is Chrome 158. `channel: "chrome"` is the CI path. |
| Database | Origin-local and browser-only. A browser database is not promised to open in Node or Bun, and there is no export or import path in this slice. |
| App id | `appId` must match `[a-z0-9-]{1,32}` and is used as the database label and diagnostic name. |

Firefox and Safari are not supported in this slice. Chromium-only support is a documented limit, not a claim of cross-browser parity.

## Setup

Install the Mira package, Effect, and the two optional browser peers:

```install
pnpm add @gettersethya/mira effect@4.0.0 @effect/sql-sqlite-wasm@4.0.0 @effect/wa-sqlite@0.1.2
```

The browser entry is `@gettersethya/mira/browser`. Do not import the root entry or `@gettersethya/mira/bun` in browser code: they carry the Node or Bun platform and database presets.

The request worker builds the app. The caller passes the transferred port only in OPFS mode:

```ts
// request-worker.ts
import { createBrowserApp, startRequestWorker } from "@gettersethya/mira/browser"
import { Posts } from "./collections.js"
import { postsRules } from "./rules.js"

startRequestWorker(self, {
  createApp: ({ port }) =>
    createBrowserApp({
      appId: "example",
      database: port === undefined ? { mode: "memory" } : { mode: "opfs", worker: port },
      collections: [Posts],
      rules: [postsRules]
    })
})
```

The SQLite worker is a small entry that hands its port to the driver:

```ts
// sqlite-worker.ts
import { startSqliteWorker } from "@gettersethya/mira/browser"

startSqliteWorker(self, { dbName: "example" })
```

The page creates the client. Omitting `sqliteWorkerUrl` selects memory mode. Supplying it starts the SQLite worker and takes the Web Lock before boot:

```ts
// page.ts
import { createBrowserClient } from "@gettersethya/mira/browser/client"

const client = await createBrowserClient({
  appId: "example",
  requestWorkerUrl: new URL("./request-worker.js", import.meta.url),
  sqliteWorkerUrl: new URL("./sqlite-worker.js", import.meta.url)
})

await client.ready

const response = await client.fetch(
  new Request(new URL("/api/collections/posts", location.origin))
)
```

`client.ready` resolves when the request worker has created the app. `client.fetch` waits for it, so either await it once during bootstrap or let the first request wait. The first request also resolves the service layer and runs migrations, so it can take longer than later requests.

The worker entry imports `@gettersethya/mira/browser`. The page imports `@gettersethya/mira/browser/client`: it carries only the bridge client and error types, so the page bundle does not pull the Mira service graph or the SQLite driver.

`createBrowserApp` also accepts `migrations` and `auth`. `migrations` forwards `allowDestructive` and the boot log level. An auth collection requires `auth: "bearer"`; see [Auth](#auth).

### Memory and OPFS modes

| Mode | Configuration | Behavior |
|---|---|---|
| Memory | `{ mode: "memory" }` and no `sqliteWorkerUrl` | No SQLite worker. Rows are lost on reload. |
| OPFS | `{ mode: "opfs", worker: port }` and a `sqliteWorkerUrl` | The page creates the SQLite worker and `MessageChannel`, takes the Web Lock, and hands the port to the request worker. Rows survive reloads until eviction. |

The in-tab backend never switches an OPFS configuration to memory on its own. If OPFS fails, the page must show a warning and stop writing until the user resets, rather than silently pretending the database is durable.

### Schema changes

Changing an existing column's type has no in-place SQLite form, so the migrator rebuilds the table through a scratch table. The text-to-integer branch is verified on OPFS: rows, indexes, views, the autoincrement high-water mark, and the absence of a leftover scratch table survive the rebuild, the connection still reports `PRAGMA journal_mode = delete` afterwards, and a failed rebuild rolls back to the previous table. Nullability and default changes use the same rebuild path but are not the case this check drives. Pass `allowDestructive: true` on the boot that applies the change. Run the check with `pnpm --filter mira-example-browser verify:rebuild`.

### Worker and WASM assets

Mira does not copy assets into your build output. Your bundler emits the page and both worker entries, and the page references them with `new URL("./request-worker.js", import.meta.url)` and `new URL("./sqlite-worker.js", import.meta.url)`.

Copy `wa-sqlite.wasm` from `@effect/wa-sqlite@0.1.2` next to the emitted workers. The bundled `wa-sqlite.mjs` resolves the binary with `new URL("wa-sqlite.wasm", import.meta.url)`, so the file must sit at that exact relative path. Emit one copy, not a hashed duplicate.

Serve `.js` and `.mjs` as `text/javascript` and `.wasm` as `application/wasm`. The workers use module type, so `new Worker(url, { type: "module" })` is the expected construction.

## Auth

Auth is bearer-only. Set `auth: "bearer"` on `createBrowserApp` to mount password login, `/api/auth/me`, logout, and logout-all. Log in through the bridge and keep the returned token in memory:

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

A browser app that declares a `Field.file()` collection field stores uploads in the Origin Private File System. The bytes live under `files/<appId>/`, next to the SQLite driver's `opfs/` directory, and the record stores a bare generated key such as `4f1c….png`. The browser storage maps that key under the app namespace; the serve route resolves it per record.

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

**Key, record, and namespace.** Four names stay distinct: the storage key (the bare value in the record), the record filename (the same value in the `:filename` segment), the route URL (`buildFileUrl(...)` or `BrowserClient.fetchFile(...)`), and the storage identifier (`FileStorage.url(key)`, which returns the key and is not fetchable). `appId` is the file scope; changing it orphans that scope's files. One Mira app owns one origin.

**Limits and status.** The request-body ceiling is 9 MiB (`DEFAULT_BROWSER_MAX_UPLOAD_BYTES`). A collection's effective multipart budget is `min(64 MiB, maxUploadBytes, 1 MiB + Σ per-file max)`, defaulting each file field to 8 MiB. The page preflights `File.size` against 8 MiB (`DEFAULT_BROWSER_MAX_FILE_BYTES`), or `maxUploadBytes - 1 MiB` (`DEFAULT_BROWSER_FILE_OVERHEAD_BYTES`) when it lowers the ceiling. A schema whose per-file maximums cannot fit the ceiling is rejected at boot.

- Over the effective request budget: `413`, before the record commits and with no partial key.
- OPFS quota or per-app file budget: `507 { error: "insufficient_storage", reason }`, with no partial key and the worker still serving.
- Other storage I/O: `502 { error: "storage_error", reason }`.
- Missing key or record: `404`.

The per-app file budget is 32 MiB (`DEFAULT_BROWSER_MAX_STORE_BYTES`), lowered to one quarter of the reported origin quota when `navigator.storage.estimate()` reports one. Usage is measured by walking `files/<appId>/` before each upload. `BrowserApp.clearFiles()` and the page's **Clear all files** action delete `files/<appId>/` and reset usage. That is destructive: it also deletes files that surviving records still reference, and those reads return 404. It does not clear the database. #92 owns automatic eviction detection, usage display, and Reset.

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

**Memory mode.** A memory database uses an in-memory file tree. An upload and read work within the session, and a reload loses the rows and the files together. OPFS is used only when the database is OPFS-backed.

**Thumbnails.** `?thumb=` is ignored. The browser platform supplies the no-op thumbnail service, so the original bytes are returned and no thumbnail key is written.

**Rendering untrusted bytes.** The page is the only layer that can keep bytes from executing on the app origin. Render an allowed image only in `<img>`, text with `element.textContent`, and every other type through an `<a download>` link. Never use `innerHTML`, an `iframe`, `window.open`, or top-level navigation, and use a Blob URL only as an `<img>` source or a download anchor. SVG is not an image type here. The library does not sanitize bytes.

## Security model

There is no security boundary against same-origin code or the device user.

- The page, both workers, the SQLite database, and the JWT secret share one origin. `AppConfig` keeps the signing secret in the `_config` table next to the data.
- Any script in the origin can call the same bridge, read the OPFS database, and mint a token with the stored secret.
- Rules and auth guard the app's own logic. They do not isolate users from each other on a shared device and cannot provide multi-tenant isolation.
- A bearer token in memory is visible to XSS. There is no `HttpOnly` protection.
- Another app user can author a record. A higher-privileged user with the view rule can display it on the same app origin, so the rendering contract in [Files](#files) is part of the feature: untrusted bytes are never rendered as HTML.
- Cross-origin frames and openers are isolated by the browser. The bridge is a `MessagePort` created by the page, so it adds no window-level message listener another origin could drive.

Show a persistent banner: in-tab demo, no security boundary, do not use real data. This slice is for local-first demos, docs playgrounds, and test harnesses, not production data.

## Limits

| Not available | Detail |
|---|---|
| S3-compatible storage | No S3 backend in the browser slice. `BrowserStorage` is OPFS-backed, or an in-memory tree in memory mode. |
| Thumbnails | No image pipeline in the browser slice. |
| SMTP and email auth | No mail transport, verification, reset, OTP, login alerts, or email change. |
| Dashboard SPA and admin HTTP routes | No dashboard plugin, `/api/_schema`, or `/api/_telemetry/*`. |
| Crons | No scheduled jobs or retention cron. |
| Multi-tab writes | One tab owns the OPFS database through the Web Lock. A second tab shows a blocked state. |
| Firefox and Safari | Chromium only. |
| Persisted telemetry | Opt-in with `telemetry: { mode: "shared" }`. Logs and spans share the app's OPFS database and are capped at 10,000 logs and 5,000 spans. Reads use `BrowserClient.telemetry`, not the admin HTTP routes. |
| Browser export and import | No portable database file. OPFS is an access-handle pool, not a single file. |
| OPFS table rebuild | Verified by `pnpm --filter mira-example-browser verify:rebuild`: rows, indexes, views, and the autoincrement high-water mark survive an `alterColumn` rebuild, the connection still reports `PRAGMA journal_mode = delete`, and a failed rebuild rolls back. |

Schema introspection is not exposed. Import your collection definitions in the app. Persisted telemetry is read through `BrowserClient.telemetry`, which calls an internal route inside the worker; the admin HTTP telemetry routes stay unmounted in the browser.

## Persisted telemetry

Console telemetry is the default. To keep logs and spans across reloads, opt in when you build the app:

```ts
createBrowserApp({
  appId: "example",
  database: { mode: "opfs", worker: port },
  collections: [Posts],
  rules: [postAccess],
  telemetry: { mode: "shared" }
})
```

The shared store creates `logs` and `spans` in the same OPFS database as application data. It does not create a second connection or a second database.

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
- If the origin is evicted, the next boot starts from an empty database and the migrator recreates the schema. The app never falls back to memory. A marker, visible warning, and Reset flow are tracked in [#92](https://github.com/GetterSethya/mira/issues/92).

Mounted routes are list, view, create, update, delete, and `POST`/`PATCH`/`DELETE /api/collections/:name/bulk`. A collection with a file field also mounts `GET /api/files/:collection/:id/:filename` and `POST /api/files/token`. With `auth: "bearer"`, the four password session routes are also mounted.

## Quotas and eviction

OPFS survives reloads, but it is still subject to browser quota and eviction. Treat durability as a request, not a guarantee.

- Call `navigator.storage.persist()` during bootstrap. A granted request makes eviction less likely; a denial does not block the app.
- Call `navigator.storage.estimate()` at boot and log or display the usage and quota. A demo dataset should stay well below the reported quota.
- If a write fails with a quota error, surface it and stop the write. Do not retry in a loop and do not switch to memory. Telemetry follows the same rule: it drops the failed batch and keeps the app serving.
- `navigator.storage.estimate()` is a guide, not an enforcement point. DevTools quota overrides may not be reflected there, so treat a failed write as the source of truth.
- If OPFS is missing or fails to open, the page should show a visible warning and disable writes until the user clicks Reset. That flow is tracked in [#92](https://github.com/GetterSethya/mira/issues/92) and is not in the current slice.
- If the database disappears after it was initialized, the page should report an eviction instead of a first boot. The marker and warning are part of [#92](https://github.com/GetterSethya/mira/issues/92).

The client does not silently fall back to memory. Memory mode is chosen only when the page omits `sqliteWorkerUrl` and the request worker receives no port.

The page also releases the Web Lock on `pagehide` or `dispose`. On a bfcache `pageshow` with `event.persisted`, dispose the worker and show a reload prompt instead of keeping the database open after a restore.

## CSP and hosting

The tested policy from S8 is:

```text
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; connect-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'
```

`worker-src 'self'` allows the two module workers. `wasm-unsafe-eval` permits the WASM instance used by SQLite. Do not add `unsafe-eval`: the in-tab backend does not run `new Function`, and the schema compiler stays off. Use external CSS; the policy above does not allow inline styles.

No COOP or COEP header is required. Do not turn on cross-origin isolation just for this slice.

Serve from HTTPS or `http://localhost`, send the policy on the document response, and keep the WASM file same-origin. A `file://` page is unsupported because OPFS and Web Crypto need a secure context.

## Support and issues

- [#32](https://github.com/GetterSethya/mira/issues/32): browser runtime support and the scope decision.
- [#88](https://github.com/GetterSethya/mira/issues/88): persisted shared telemetry on OPFS and quota handling.
- [#90](https://github.com/GetterSethya/mira/issues/90): OPFS-backed file storage and file routes.
- [#92](https://github.com/GetterSethya/mira/issues/92): OPFS eviction marker, warning, and Reset.
- [Support matrix](../support-matrix/): the canonical runtime and database status, including the Browser row.

The browser runtime is `Limited` in the support matrix: the client SDK is supported today, while the in-tab backend is scoped in #32 and not shipped for production use.

## Next

- [Server and operations](../server/) for the Node and Bun builder the browser app reuses.
- [Client SDK and TanStack](../client-sdk/) for the cookie-based client that targets a real server, and the server mode with an explicit token.
- [HTTP API and files](../http-api/) for the generated routes the in-tab backend serves and the file routes it serves.
