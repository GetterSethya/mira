Run a Mira app inside one Chromium tab with the same collections, rules, migrations, and cursor behavior as the server runtimes. The in-tab backend binds no port and owns no network listener.

## At a glance

- The runtime is Chromium-only, needs 121+, and must be served over HTTPS or localhost. [Requirements and limits](#requirements-and-limits)
- There is no `serve()` and no network listener.
- Any script on the page can read all app data. [Security model](#security-model)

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

An in-tab backend is a real `MiraApp` built with the public builder and adapted by `makeBrowserApp`. It runs in a dedicated request worker and exposes `fetch(request)` returning an `Effect<Response, BrowserBootError>`. The adapter calls `MiraApp.buildWebHandler()`, which wraps `HttpRouter.toWebHandler`, so the same route assembly as a Node or Bun app handles list, view, create, update, delete, and bulk requests.

There is no `serve()` and no `extend()`. `BrowserPlatform` throws `BrowserServeUnsupportedError` if a listener is requested; a browser cannot bind a port. There is also no Service Worker in the browser runtime: it cannot own an OPFS database and it cannot set an `HttpOnly` cookie.

### Workers and locks

| Worker | Owns |
|---|---|
| Page | The request worker, the SQLite worker, and the `MessageChannel`. Transfers one port to each and acquires the Web Lock first. |
| Request worker | The Mira service layer. One request per app instance runs at a time. |
| SQLite worker | The OPFS access-handle pool. Starts only in OPFS mode. |

Lock names, the second-tab failure, and cross-family exclusion are on [Browser setup](/docs/runtime/browser/setup/).

### Bridge and routes

The bridge sends method, URL, header pairs, and a byte body in both directions. A `Request` object is not structured-cloneable, so the worker rebuilds one per message. Text, JSON, and binary bodies are byte-identical through the bridge. Streaming is not supported, and the body limit is 10 MiB on both sides.

Mounted routes are list, view, create, update, delete, and `POST`, `PATCH`, and `DELETE /api/collections/:name/bulk`. A collection with a file field also mounts `GET /api/files/:collection/:id/:filename` and `POST /api/files/token`. With bearer auth, the four password session routes are also mounted. Schema introspection is not exposed in the browser: import your collection definitions in the app.

## Requirements and limits

| Requirement | Detail |
|---|---|
| Secure context | HTTPS or localhost. Web Crypto, OPFS, and Web Locks are unavailable elsewhere, so a `file://` page is unsupported. |
| Hostname | `localhost`, `127.0.0.1`, or `[::1]`. `allowPublicOrigin: true` suppresses the hostname check; it guards against an accidental public origin. |
| Browser | Chromium 121+ is the policy floor because sync access handles and Web Locks exist there. |
| Database | Origin-local and browser-only. SQLite WASM persists in OPFS; PGlite persists in IndexedDB. There is no export or import path, and OPFS is an access-handle pool. |
| App id | `appId` must match `[a-z0-9-]{1,32}` and is used as the database label and diagnostic name. |

Chromium is the only supported browser family. These features are not available in the browser runtime:

- S3-compatible storage. [Storage](/docs/storage/s3/) owns the server backend.
- Thumbnails. [Browser files](/docs/runtime/browser/files/) owns the no-op thumbnail service.
- SMTP and email-driven auth. [Email](/docs/email/) owns the transport.
- The dashboard SPA and admin HTTP routes, including `/api/_schema` and `/api/_telemetry/*`. [Dashboard](/docs/plugins/dashboard/) owns the admin surface.
- Crons. [Cron](/docs/cron/) owns scheduling.

## Telemetry

Console telemetry is the default. To keep logs and spans across reloads, opt in with `.telemetry(browserSharedTelemetry())`: the shared store creates `logs` and `spans` in the application database, capped at 10,000 log rows and 5,000 span rows, oldest first. Read persisted telemetry through `BrowserClient.telemetry`; the admin HTTP routes stay unmounted.

## Security model

The origin is the trust boundary, and the runtime does not defend against same-origin script. [Browser security](/docs/runtime/browser/security/) owns the threat model, banner, CSP, and isolation options.

## Support

::: support runtime-browser
:::

## Continue

- [Browser setup](/docs/runtime/browser/setup/): install a preset and start the request worker.
- [Browser hosting](/docs/runtime/browser/hosting/): build output, engine assets, and the versioned host contract.
- [Browser auth](/docs/runtime/browser/auth/): bearer login and browser password storage.
- [Browser storage](/docs/runtime/browser/storage/): OPFS and IndexedDB persistence, quotas, eviction, and Reset.
- [Browser files](/docs/runtime/browser/files/): uploads, limits, allowlists, protected reads, and thumbnails.
- [Browser security](/docs/runtime/browser/security/): the threat model, CSP, and isolation options.
- [Client SDK](/docs/client-sdk/): the client that targets a real server, and the server mode with an explicit bearer token.
