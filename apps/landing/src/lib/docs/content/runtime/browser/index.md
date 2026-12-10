Run a Mira app inside one Chromium tab with the same collections, rules, migrations, and cursor behavior as the server runtimes. The in-tab backend binds no port and owns no network listener.

## At a glance

- Chromium 121+ is the policy floor and Chrome 158 is the tested build; Firefox and Safari are not supported in this slice.
- There is no `serve()`, no Service Worker, and no `HttpOnly` cookie, and the origin is the trust boundary. [Details](#security-model)

## What the in-tab backend is

```text
Page (main thread)
  |  postMessage request and response
Request worker (dedicated)
  |  Mira builder + BrowserPlatform + buildWebHandler()
  |  CollectionService, Repository, Dialect, Telemetry
  |  PGlite in-process; SQLite worker only in OPFS mode
OPFS database or IndexedDB store
```

An in-tab backend is a real `MiraApp` built with the public builder and adapted by `makeBrowserApp`. It runs in a dedicated request worker and exposes `fetch(request)` returning a `Promise<Response>`. The adapter calls `MiraApp.buildWebHandler()`, which wraps `HttpRouter.toWebHandler`, so the same route assembly as a Node or Bun app handles list, view, create, update, delete, and bulk requests.

There is no `serve()` and no `extend()`. `BrowserPlatform` deliberately throws `BrowserServeUnsupportedError` if a listener is requested, because a browser cannot bind a port. There is also no Service Worker in this slice: it cannot own an OPFS database and it cannot mint an `HttpOnly` cookie.

Several PGlite apps can share one origin. PGlite uses a separate IndexedDB store and a per-database Web Lock (`mira-browser-db-<databaseName>`) for each logical database, so different PGlite databases boot side by side while two tabs of one database still exclude each other. SQLite WASM on OPFS is different: the driver access-handle pool is shared and exclusive per origin, so only one SQLite OPFS database can be open at a time and its lock stays origin-wide. A second SQLite tab fails immediately with `BrowserLockUnavailableError` ("already open in another tab") and its workers never start. Every client also holds an app lock (`mira-browser-app-<appId>`), so a second tab of the same app id is refused even under a different database name. A SQLite app and a PGlite app still do not share an origin: cross-family exclusion is checked by the boot probes, so open one family first.

## Architecture

The page owns the request worker and, for SQLite OPFS, the SQLite worker and the `MessageChannel`. It transfers one port to the request worker and one to the SQLite worker, and it acquires the Web Lock before starting either worker. PGlite needs no second worker; it runs inside the request worker.

The request worker owns the Mira service layer and serializes requests: one request per app instance runs at a time. The SQLite worker owns the OPFS access-handle pool. Memory mode starts no SQLite worker and moves no OPFS data.

The bridge sends method, URL, header pairs, and a byte body in both directions. A `Request` object is not structured-cloneable, so the worker rebuilds one per message. Text, JSON, and binary bodies are byte-identical through the bridge. Streaming is not supported, and the body limit is 10 MiB on both sides.

Mounted routes are list, view, create, update, delete, and `POST`, `PATCH`, and `DELETE /api/collections/:name/bulk`. A collection with a file field also mounts `GET /api/files/:collection/:id/:filename` and `POST /api/files/token`. With bearer auth, the four password session routes are also mounted. Schema introspection is not exposed in the browser: import your collection definitions in the app.

Console telemetry is the default. To keep logs and spans across reloads, opt in with `.telemetry(browserSharedTelemetry())`: the shared store creates `logs` and `spans` in the application database, capped at 10,000 log rows and 5,000 span rows, oldest first. Read persisted telemetry through `BrowserClient.telemetry`, not the admin HTTP routes, which stay unmounted.

## Requirements and limits

| Requirement | Detail |
|---|---|
| Secure context | HTTPS or localhost. Web Crypto, OPFS, and Web Locks are unavailable elsewhere, so a `file://` page is unsupported. |
| Hostname | `localhost`, `127.0.0.1`, or `[::1]`. `allowPublicOrigin: true` suppresses the hostname check only; it is an accident guard, not a boundary. |
| Browser | Chromium 121+ is the policy floor because sync access handles and Web Locks exist there. The tested build is Chrome 158. |
| Database | Origin-local and browser-only. SQLite WASM persists in OPFS; PGlite persists in IndexedDB. There is no export or import path, and OPFS is an access-handle pool, not a single file. |
| App id | `appId` must match `[a-z0-9-]{1,32}` and is used as the database label and diagnostic name. |

Chromium-only support is a documented limit, not a claim of cross-browser parity. Also not available in this slice: S3-compatible storage (`BrowserStorage` is OPFS-backed, or an in-memory tree in memory mode), thumbnails (the browser platform supplies the no-op thumbnail service, so original bytes are returned), SMTP and email-driven auth, the dashboard SPA and admin HTTP routes including `/api/_schema` and `/api/_telemetry/*`, and crons. One tab owns each database through its Web Lock and one tab owns each app id.

## Support

The browser is a limited runtime: the client SDK is supported, and the server surface is not. The table records what the in-tab backend provides.

<!-- docs:matrix:start runtime-browser -->
| Fact | Browser |
| --- | --- |
| Status | Limited |
| Version | Chromium 121+, tested on 158 |
| HTTP server | Not supported |
| Storage | OPFS files, limited |
| Thumbnails | Not supported |
| SMTP email | Not supported |
| Dashboard plugin | Not supported |
| Auth flows and sessions | Bearer auth in-tab, no cookie sessions |
| SQL database presets | SQLite WASM, PGlite (browser) |
| Client SDK | Supported |
| Persisted telemetry | Opt-in (OPFS/IndexedDB) |
<!-- docs:matrix:end runtime-browser -->

## Security model

The in-tab backend is a local-first runtime: the device user owns the data and the origin is the trust boundary. It is not a multi-tenant server, and it does not defend the user from code running in the same origin. Show a persistent banner that says so, and do not load untrusted scripts: this slice is for local-first apps, docs playgrounds, and test harnesses. The full threat model, CSP, and isolation options are on the [Browser security](/docs/runtime/browser/security/) page.

## Continue

- [Browser setup](/docs/runtime/browser/setup/): install a preset, start the workers, and host the WASM assets.
- [Browser storage](/docs/runtime/browser/storage/): OPFS and IndexedDB persistence, files, quotas, eviction, and Reset.
- [Client SDK](/docs/client-sdk/): the client that targets a real server, and the server mode with an explicit bearer token.
