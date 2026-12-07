# Design Draft: In-Tab Browser Backend Scope (#32)

- **Issue:** [#32](https://github.com/GetterSethya/mira/issues/32)
- **Epic:** [#28](https://github.com/GetterSethya/mira/issues/28)
- **Related:** [#39](https://github.com/GetterSethya/mira/issues/39) SQLite WASM, [#33](https://github.com/GetterSethya/mira/issues/33) support matrix, [#41](https://github.com/GetterSethya/mira/issues/41) telemetry seam
- **Author:** Getter Sethya
- **Date:** 2026-12-01
- **Status:** Proposed
- **Predecessor:** [#32](https://github.com/GetterSethya/mira/issues/32)
- **Reviews:** Six Goldfish reports and four council rounds. The decision and scores are recorded in the #32 discussion and in `.council/runs/browser-32-scope-20261130/decision.md` on the authoring workstation.

> **Superseded for files (#90).** The file-upload exclusion in this #32 scope is replaced by [`docs/designs/browser-opfs-files.md`](./browser-opfs-files.md), which adds OPFS-backed file storage, record-addressed file routes, protected file tokens, a per-app file budget with `clearFiles`, and the safe-rendering contract. The rest of this #32 scope still applies; this document is kept as the record of what #32 decided.

> **Superseded for the security posture (#112).** The "in-tab demo, no security boundary, do not use real data" posture is replaced by the local-first framing in [`docs/designs/browser-in-tab-threat-model.md`](./browser-in-tab-threat-model.md): the device user owns the data, the origin is the trust boundary, and the runtime does not isolate same-origin code from the user. The concrete exposures (XSS, bearer token, database, signing secret) are unchanged. Do not load untrusted scripts into the origin. Lines below that say "not for production data" or describe the old banner are historical.

> **Superseded for multiple apps per origin (#111).** The "one Mira app per origin" lines below are replaced by [`docs/designs/browser-multi-app-origin.md`](./browser-multi-app-origin.md): several PGlite databases can share an origin with per-database locks, while SQLite OPFS stays one open database per origin behind its origin-wide lock.

## Overview

This document settles the browser scope for Mira. The author has chosen server-in-browser with a minimal first slice. The evidence in the six Goldfish reports changes what "minimal" can mean, so this revision narrows the capability to an **in-tab backend**: a Mira app that runs its routes and SQLite database inside one Chromium tab, owned by the page, with no network listener and no security boundary against the device user.

The v1 host is a dedicated request worker plus a dedicated SQLite OPFS worker. Auth is bearer-based. `HttpOnly` cookies are impossible without a real origin server, so the slice does not pretend to offer them. The base slice runs on an in-memory database; OPFS, password login, and persisted telemetry are increments that each require a named spike to pass.

## Goals

1. Prove that one Mira app can boot, migrate, serve generated routes, and run collection CRUD in Chromium without Node or Bun.
2. Keep the existing collection, rule, migration, and cursor behavior on a WASM SQLite database.
3. Ship a base slice that depends only on memory SQLite, not on the OPFS, auth, or telemetry spikes: handler, memory database, one collection with public list and create rules, and a worker bridge.
4. Turn each remaining unknown into a binary spike with an observed value.
5. Record confirmed blockers as sub-issues under #32.
6. Keep the Node and Bun entries and bundles free of browser-only dependencies.

Success for Stage 1 is a scope that a fresh reader can implement or reject without asking which host, database mode, or auth model is meant.

## Non-Goals

- Node or Bun parity in the browser.
- A multi-user trust boundary. The page owns the data and the signing secret.
- A network listener, multi-client service, or hosted product.
- File uploads, SMTP, thumbnails, the dashboard SPA, and crons in v1.
- Multi-tab writes in v1.
- Firefox and Safari in v1.
- PostgreSQL, libSQL, MySQL, or PGlite in the browser for v1.
- Browser-to-server sync, offline replication, or a hosted backend.

## Users and Critical User Journeys

**User:** a developer who wants a local-first demo, docs playground, or test harness that uses Mira collections and rules without running a server.

**CUJ-1: first boot and CRUD**

- Given a Chromium tab on localhost or HTTPS,
- When the developer opens the example page,
- Then the worker builds the app, runs migrations on an in-memory SQLite database, and the page can create and list a post through the bridge.

**CUJ-2: persistence, when the OPFS increment passes**

- Given an OPFS database that has been created once,
- When the page reloads,
- Then the rows are still present, a second tab shows a deliberate blocked state, and the developer can log in again if auth is enabled.

**CUJ-3: rules, when the auth increment passes**

- Given a public list rule and an owner-only update rule,
- When an anonymous caller lists and an authenticated owner updates,
- Then the list succeeds, the anonymous update is denied, and the owner update succeeds.

## Current State

Verified against the worktree:

- `Mira.builder()` requires a platform, a database, a storage preset, and collections (`packages/mira/src/app/builder.ts:410`).
- `MiraPlatform` requires `CryptoService`, `FileSystem`, `Path`, `HttpServerFactory`, `AuthService`, `MailTransport`, `runMain`, and an optional thumbnail layer (`packages/mira/src/app/types.ts:22-54`).
- `MiraApp` exposes `buildServiceLayer`, `buildLayer`, and `serve`. `buildLayer` resolves `HttpServerFactory` and ends in `HttpRouter.serve` (`packages/mira/src/app/app.ts:415-441`). There is no `fetch` method.
- `makeCollectionRouter` mounts collection, auth, file, schema, and telemetry routes unconditionally (`packages/mira/src/http/router.ts:1029-1059`).
- `/api/_schema` and `/api/_telemetry/*` require a session from a plugin-declared admin collection (`packages/mira/src/http/router.ts:967-998`). Without the dashboard plugin the admin set is empty, so an authenticated non-admin gets 403 and a missing or invalid token gets 401.
- `RepositoryLive.create` uses `Buffer.from(...).toString("base64url")` (`packages/mira/src/repository/repository.ts:114-117`), and `AppConfigLive` uses `Buffer.from(...).toString("hex")` for the JWT secret (`packages/mira/src/config/config.ts:82-85`).
- Every SQLite preset applies `PRAGMA journal_mode = WAL` (`packages/mira/src/databases/pragmas.ts:94-109`). The SQLite telemetry setup also runs WAL, `synchronous`, and `busy_timeout`, and cleanup runs `wal_checkpoint(TRUNCATE)` (`packages/mira/src/dialect/dialect-sqlite.ts:1031-1034`).
- Shared telemetry reuses the app `SqlClient` and `Dialect` (`packages/mira/src/telemetry/layer.ts:75-102`).
- The browser client uses the `mira_token` cookie, `credentials: "include"`, and `ensureSession()` (`packages/client/src/client/auth.ts:12-18`, `packages/client/src/client/factory.ts:151-153`). Its default browser mode never sends a bearer token.
- `HttpRouter.toWebHandler` exists in `effect@4.0.0` and returns `{ handler, dispose }`. It is marked unstable.
- `@effect/sql-sqlite-wasm@4.0.0` peers on `effect@^4.0.0` and `@effect/wa-sqlite >=0.1.2 <0.2.0`. The compatible wa-sqlite release is `0.1.2`.
- No browser entry, browser platform, or SQLite WASM preset exists.

## Constraints

| Constraint | Reality | Consequence |
|---|---|---|
| Network listener | A browser cannot bind a port. | Requests enter through a worker bridge. `serve()` is not available. |
| Secure context | Web Crypto and OPFS require HTTPS or localhost. | Every spike and the example run on `https://` or `http://localhost`. |
| OPFS ownership | `FileSystemSyncAccessHandle` exists only in dedicated workers. | The database owner is a dedicated worker. A Service Worker can only proxy to it. |
| Cookies | `Set-Cookie` is a forbidden response header on a synthetic `Response`. | No browser-only host can mint an `HttpOnly` cookie. |
| Password hashing | Web Crypto has PBKDF2, not scrypt or Argon2id. | A browser adapter is required, and existing scrypt rows need a migration or reset. |
| Storage durability | OPFS survives reloads but is subject to eviction. | Call `navigator.storage.persist()` and document denial and eviction. #92 ships the eviction marker, warning, and Reset; partial eviction, cleared markers, and in-session eviction remain limits. |
| Node globals | `Buffer` is used on the create and config paths. | A `node:` import scan is not enough; the boot path must run. |
| WASM journal | The OPFS VFS is a rollback-journal VFS with no shared-memory API. | The browser preset must not assume WAL and must report the real journal mode. |
| Package entry | The root entry re-exports the Node platform and all database presets. | The browser surface needs its own `./browser` subpath. |
| Admin routes | `_schema` and telemetry reads require a plugin-declared admin collection. | They are excluded from v1 or need an explicit admin story. |

## Security Model

There is no security boundary against same-origin code or the device user.

- The page, the worker, the database, and the JWT secret share one origin. `AppConfigLive` stores the secret in `_config` next to the data.
- Any script in the origin can call the same APIs, read the OPFS database, and mint a token with the stored secret.
- Cross-origin frames and openers are isolated by the browser. The bridge is a `MessagePort` created by the page, so it adds no window-level listener that another origin could drive.
- Rules and auth model users and guard the app's own logic. They do not protect data from the device user and cannot support multi-tenant isolation.
- `HttpOnly` is not available. A bearer token lives in memory or in a page-accessible store, so XSS can read it.
- The support matrix and docs must call this an in-tab backend, not a server, and must state the missing boundary.

### Browser-only database

v1 never promises that a browser-created database can be opened by Node or Bun.

- The database is origin-local and browser-only. Export is not a v1 capability. It is a future sub-issue, `Browser: add a SQLite export path`, because the OPFS VFS is an access-handle pool, not a single file.
- A Node or Bun database cannot be used as-is: the browser cannot verify scrypt or Argon2id rows, and any copied database carries its own signing secret. Import is a separate policy issue, not a v1 feature.
- If portability becomes a requirement, it is a separate issue with its own provenance marker and rotation design.
- The browser builder rejects collection names that collide with `_config`, `_collections`, `_migrations`, `_revoked_tokens`, `_auth_generations`, `_auth_challenges`, `_rate_limits`, `logs`, `spans`, or any `_telemetry_*` table.

## Scope Decision

### v1 host: dedicated workers, page bridge

- One dedicated **request worker** builds the Mira service layer and serves requests.
- One dedicated **SQLite worker** owns the OPFS VFS and connection. The page creates a `MessageChannel`, transfers one port to the SQLite worker and one to the request worker, and spawns the SQLite worker first. `createBrowserApp` accepts `sqlitePort: MessagePort`; the SQLite client inside the request worker talks over that port. A `Worker` is not structured-cloneable. Memory mode does not start the SQLite worker.
- The page owns a small bridge: it sends a serialized request and receives a serialized response. It also exposes `dispose()` to close the workers.
- A Service Worker is not a v1 host. It cannot own OPFS and cannot set cookies. A routing shim in front of the request worker is deferred and separately justified.
- The browser app refuses to boot on a hostname other than `localhost`, `127.0.0.1`, or `[::1]` unless `allowPublicOrigin: true`. The check runs in the page bootstrap before `createBrowserApp`, and a second check refuses when `window.isSecureContext` is false. `allowPublicOrigin` is an accident guard, not a security boundary. The page shows a persistent banner: in-tab demo, no security boundary, do not use real data.
- v1 supports one Mira app per origin. The driver's OPFS pool is origin-wide, so a second app on the same origin would collide even with a different `appId`.

### v1 auth: bearer only

- The base slice mounts no auth routes. The auth increment mounts `POST /api/collections/:name/auth-with-password`, `GET /api/auth/me`, `POST /api/auth/logout`, and `POST /api/auth/logout-all`.
- The login response body carries the token. The page stores it in memory.
- The v1 example calls the bridge directly. The server-mode client with `setToken` is a later option once a worker transport exists. The client's `.raw()` path hardcodes `FetchHttpClient`; only `.toEffect()` accepts a custom `HttpClient`.
- A reload loses the session unless the app persists the token. The v1 example logs in again. A non-`HttpOnly` cookie or `localStorage` persistence is a future option with an explicit XSS trade-off.
- Email-dependent auth routes are not mounted in v1.

### v1 password format: PBKDF2-SHA256, browser-only

- New browser hashes use `pbkdf2-sha256$v=1$<iterations>$<salt>$<hash>`. Iterations match `^[0-9]{1,7}$` with a fixed floor of 600,000 and a cap of 2,000,000. The salt is 16 bytes and the hash is 32 bytes, both unpadded base64url. Passwords are capped at 1,024 bytes before `deriveBits`. Parsing requires exactly five parts and rejects anything else. The verifier compares in constant time and exposes `needsRehash` when the floor moves.
- The fixed floor wins over the 150 ms target. S5 records the cost; if the floor exceeds 150 ms on the reference device, the floor stays and the time budget is adjusted, because the security floor is not device-dependent.
- On a successful login, the auth service calls `needsRehash` and rewrites the hash when the floor has moved.
- There is no Node or Bun verifier in v1. The format is versioned so a future portability issue can add one.
- Existing scrypt and Argon2id rows cannot be verified in the browser. A browser app starts with its own users.
- PBKDF2 is chosen over Argon2id because an Argon2 WASM adapter would block the single request worker.
- The iteration floor is fixed, recorded in the hash, capped at a maximum, parsed strictly, and compared in constant time. S5 records the floor and the cost.

### v1 database: WASM SQLite, memory base, OPFS increment

- The preset is `SqliteWasmDatabase({ mode: "memory" })` in the base slice.
- `mode: "opfs"` arrives after S2b and S3 pass. It uses the driver's OPFS worker and `@effect/wa-sqlite@0.1.2`.
- The preset owns its pragma policy. It does not inherit `withSqlitePragmas` unchanged. It reports the actual `journal_mode`, and it does not claim WAL.
- The normal demo passes `migrations: { allowDestructive: false }`. The #89 rebuild verification passes `true` only on the boots that change a column, and only against a disposable verification database. The S2b harness set it directly.
- OPFS mode uses an origin-wide Web Lock named `mira-browser-db` with `navigator.locks.request(name, { ifAvailable: true }, ...)`. The page acquires the lock before it starts the SQLite worker and releases it on `pagehide` or `dispose`. The SQLite worker never acquires the lock. A second tab shows a blocked state and does not start the worker. The #89 verification derives a lock name from its disposable verification database; that is a test-harness exception, not a supported multi-app mode, and concurrent coexistence with a demo tab is not tested.
- On a bfcache `pageshow` with `event.persisted`, the page disposes the worker and shows a reload prompt. It never keeps the database open after a restore.
- If OPFS fails or is evicted, the app does not silently fall back to memory. The marker, visible warning, and Reset ship in #92; see `docs/designs/browser-opfs-eviction.md`. The page writes `mira:opfs-initialized:<appId>` with the configured `databaseName` after the first successful OPFS boot, opens no database when a marker exists without a database (or app files survive with neither), and Reset re-probes under the Web Lock before deleting `opfs/`, `files/<appId>/`, and the marker. Reset creates a fresh schema.

### v1 storage: browser storage preset

- **Files are superseded by #90.** `docs/designs/browser-opfs-files.md` replaces this preset. `BrowserStorage` is now a factory: it uses OPFS in OPFS mode and an in-memory tree in memory mode, with a 32 MiB per-app budget and `clearFiles`. A collection with a file field mounts `GET /api/files/:collection/:id/:filename` and `POST /api/files/token`, and the browser refuses a schema without a `mimeTypes` allowlist or with an active type.
- `makeCollectionRouter` still takes the browser feature set with `auth`, `files`, `emailAuth`, `adminRoutes`, and `telemetryRoutes` flags. The browser app now sets `files` from `hasFileFields`.
- `LocalFileStorage` and `S3CompatibleStorage` are still not in the browser.

### v1 packaging and peers

- The browser entry is a `./browser` subpath of `@gettersethya/mira`.
- Optional peers: `@effect/sql-sqlite-wasm@4.0.0` and `@effect/wa-sqlite@0.1.2`. `effect@4.0.0` is already the package peer. The WASM SQLite packages are dev dependencies for tests and are not pulled into Node or Bun installs.
- The app's bundler serves the wa-sqlite WASM file and both worker entries. Mira does not copy those assets into `dist`.
- `apps/example-browser` is a workspace package with its own `tsconfig.json`, build script, and browser-only dev dependencies. It joins `pnpm -r typecheck` and the root lint sweep.

### v1 admin routes: excluded

- Mounted collection routes: list, view, create, update, delete, and `POST`/`PATCH`/`DELETE /api/collections/:name/bulk`. A collection with a file field also mounts `GET /api/files/:collection/:id/:filename` and `POST /api/files/token` (#90).
- Mounted auth routes, only when `auth: "bearer"`: `POST /api/collections/:name/auth-with-password`, `GET /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/logout-all`.
- Omitted routes: `POST /api/collections/:name/auth-with-password/verify-otp`, `POST /api/collections/:name/auth-with-password/resend-otp`, `POST /api/collections/:name/auth-with-otp/request`, `POST /api/collections/:name/auth-with-otp`, `POST /api/collections/:name/verify-email/request`, `POST /api/collections/:name/verify-email`, `POST /api/collections/:name/request-email-change`, `POST /api/collections/:name/confirm-email-change`, `POST /api/collections/:name/password-reset/request`, `POST /api/collections/:name/password-reset`, `GET /api/collections/:name/auth-config`, `/api/_schema`, `/api/_telemetry/logs`, and `/api/_telemetry/spans`. The OTP verify and resend routes are omitted with email OTP; password login uses only the password body.
- The browser builder rejects auth collections when `auth: "off"`. It rejects `loginOtp: "required"`, `verification: true`, passwordless login, and email-change options until the email increment exists. File fields are supported per #90, with a stricter `mimeTypes` allowlist and active-type rejection. There is no plugin input, and the facade exposes no `extend`.
- Schema introspection is not exposed in v1. The example imports its own collection definitions. Persisted telemetry is opt-in and read through the store, not the admin HTTP routes.

### v1 platform surface: separate browser app, not `MiraPlatform`

- `createBrowserApp({ appId, allowPublicOrigin, sqlitePort?, database, collections, rules?, telemetry?, migrations?, auth? })` builds a `BrowserPlatform` value that satisfies `MiraPlatform`, so the existing builder internals can be reused without changing the platform contract for existing authors. `sqlitePort` is required when the database mode is `opfs` and omitted in memory mode.
- `allowPublicOrigin` defaults to `false`. The factory reads `self.location.hostname` and refuses anything other than `localhost`, `127.0.0.1`, or `[::1]` unless the flag is true.
- It returns a `BrowserApp` facade with `fetch(request: Request): Promise<Response>`, `dispose(): Promise<void>`, `telemetry.logs(query: TelemetryListQuery)` and `telemetry.spans(query: TelemetryListQuery)`, and no `serve()` or `extend()`. The facade wraps the internal `MiraApp`, so a plugin cannot replace the browser services or add an admin collection after construction.
- `appId` is required, matches `[a-z0-9-]{1,32}`, rejects reserved names, and is only a label in the banner and the database key. v1 supports one app per origin because the driver's OPFS pool is origin-wide.
- `auth` is `"off"` by default. The auth increment sets `auth: "bearer"`, which mounts the bearer routes and the PBKDF2 adapter. There is no CORS option: the browser path has no CORS middleware, and `serve()` keeps today's CORS behavior.
- The platform provides Web Crypto, an `AuthService` that dies with a tagged `BrowserAuthUnsupported` defect in the base slice, a no-op `MailTransport`, and `FileSystem.layerNoop`/`Path.layer`. The PBKDF2 adapter arrives with the auth increment. `BrowserStorage` is an app storage preset passed to the builder, not a platform service.
- `httpServerFactory` is a deliberate capability guard: `makeLayer()` throws `BrowserServeUnsupportedError`. The browser docs and example use `buildWebHandler()`, not `serve()`. This is not a fake server; it is a typed refusal at the only call site that needs a listener.
- `runMain` exists to satisfy the type and is never called by the browser API.
- `MiraPlatform` is unchanged.

### v1 handler: `buildWebHandler()`

- `MiraApp` gains `buildWebHandler()` that returns `{ handler, dispose }` using `HttpRouter.toWebHandler`.
- `serve()` and `buildWebHandler()` share the same route assembly. The route builder is extracted from `buildLayer`. `buildWebHandler()` does not install CORS; `serve()` keeps its existing CORS and IP-annotation middleware. `HttpRouter.middleware` is only for browser-side response headers if `toWebHandler` needs it.
- The driver, `toWebHandler`, and the request worker all participate in `dispose`.

### v1 bridge contract

- The page client is `createBrowserClient({ appId, requestWorkerUrl, sqliteWorkerUrl })`. It returns a `BrowserClient` that owns the two workers, the `MessageChannel`, the Web Lock, and the worker-side `BrowserApp` facade, and exposes `fetch`, `dispose`, and `telemetry`.
- The page posts `{ id, method, url, headers, body }`; the worker replies `{ id, status, headers, body }` or `{ id, error: { tag, message } }`.
- The bridge is a `MessagePort` created when the page spawns the worker. There is no `window` message listener, so a cross-origin frame or opener cannot reach the backend. Messages are schema-validated on both sides.
- The browser path has no CORS middleware. The deferred Service Worker shim inherits same-origin only. `serve()` keeps the server default.
- The bridge carries telemetry queries as `{ id, type: "telemetry", target: "logs" | "spans", query }` and returns the store result.
- The memory console telemetry adapter writes to `console` and does not import `chalk`; the Node console layer stays out of the browser graph.
- The worker posts a `ready` message after the app layer and migrations complete. A boot or migration failure posts `{ error }` with the tag and message and stops the worker.
- A worker `onerror` or `messageerror` before `ready` fails the boot immediately with `BrowserBridgeError`. If no `ready` arrives within 20 seconds, the boot fails with `BrowserBootError`. The page does not wait for the 30-second request timeout.
- Worker `onerror` and `messageerror` reach the page as `BrowserBridgeError`. The page forwards worker console logs to the page console, but redacts `authorization` headers and login response bodies. A request has a default 30-second timeout.
- Bodies are JSON or `ArrayBuffer`; streaming is not supported in v1. The bridge enforces the 10 MB limit by measuring the body buffer, because a synthetic `Request` has no `content-length`.
- `AbortSignal` on the page sends a `cancel` control message with the request id; the worker interrupts the matching fiber. A response that arrives after cancellation is dropped by id, and the page never reuses an in-flight id.
- `dispose()` is ordered: send `drain`, stop accepting new requests, wait for in-flight requests, close the SQLite connection, release the Web Lock, then terminate both workers. The page resolves only after the `closed` ack. `terminate()` alone is not a close.
- The Web Lock uses an abortable callback: `navigator.locks.request("mira-browser-db", { ifAvailable: true }, async (lock) => { ... })`. The callback resolves on dispose; that is the release. A second tab retries `ifAvailable` every 2 seconds and offers a Retry control. The lock is released if the SQLite worker dies. A third tab can acquire after the first closes.
- One request per app instance is allowed in v1. A second request waits for the first. This avoids concurrent writers and makes the bridge deterministic.
- The token lives in memory only. The example never writes it to `localStorage`, `sessionStorage`, or a cookie, and renders server data with `textContent`, not `innerHTML`.

### v1 build, assets, and serving

- The example and spikes use esbuild with `bundle: true`, `platform: "browser"`, `format: "esm"`, and sourcemaps. `page.ts` is the entry; a handwritten `index.html` with `<script type="module" src="./page.js">` is copied to `dist/`. Workers are created with `new Worker(url, { type: "module" })`.
- The one-shot static server is `node scripts/serve-dist.ts --port 4173`. It serves `.js` and `.mjs` as `text/javascript`, `.wasm` as `application/wasm`, gzip for text assets, no compression for WASM, and the CSP header from S8. No watch process.
- The package gains `typecheck:browser` (`tsc --noEmit -p` for the page and worker projects) and runs it as part of `typecheck`. The root lint config ignores `.egm` so spike files never enter the gate.
- Worker URLs use `new URL("./request-worker.js", import.meta.url)` and `new URL("./sqlite-worker.js", import.meta.url)`.
- The copy step places `wa-sqlite.wasm` from `@effect/wa-sqlite@0.1.2` next to the emitted workers in `dist/`, because `wa-sqlite.mjs` resolves `new URL("wa-sqlite.wasm", import.meta.url)`. `wa-sqlite.mjs` is bundled by esbuild, so it is not copied separately.
- The example pins `@effect/wa-sqlite@0.1.2` exactly. It joins the workspace lockfile in Stage 3; spike packages stay isolated. If 0.1.2 lacks an API the driver uses, the fallback is a pnpm override with a relaxed peer range, or defer the OPFS increment to #39. S2a checks this before OPFS work starts.
- `file://` is unsupported because OPFS and Web Crypto require a secure context.
- `performance.mark("mira-boot-start")` is recorded before the first `new Worker`, and `performance.mark("mira-ready")` after the first list response, for both modes.

## Deliverables

### Base slice, independent of uncertain platform features

1. `packages/mira/src/app/app.ts`: extract route assembly, add `buildWebHandler()`, and add the router feature set used by the browser app.
2. `packages/mira/src/browser/index.ts` as the `./browser` source, exported as `./dist/browser/index.js`; page and worker `tsconfig` projects with `DOM` and `WebWorker`, `tsc -p` plus `tsc-alias -p` for each, and exact excludes in `tsconfig.json` and `tsconfig.build.json` for `src/browser/**`, `src/platforms/browser.ts`, `src/storage/browser.ts`, `src/databases/sqlite-wasm.ts`, and `src/http/bridge.ts`. Add optional `peerDependencies` for `@effect/sql-sqlite-wasm@4.0.0` and `@effect/wa-sqlite@0.1.2`, with `peerDependenciesMeta` marking both optional and dev dependencies for tests. Do not add DOM libraries to the NodeNext project.
3. `packages/mira/src/platforms/browser.ts`: Web Crypto, an `AuthService` that dies with a tagged `BrowserAuthUnsupported` defect for the base slice, no-op mail, `FileSystem.layerNoop`, `Path.layer`, and the throwing `HttpServerFactory` guard. The PBKDF2 `AuthService` is part of the auth increment. `CryptoService` uses `crypto.getRandomValues`, never `Math.random`; two fresh memory boots produce different secrets, while an OPFS boot reuses the stored one.
4. `packages/mira/src/storage/browser.ts`: `BrowserStorage`.
5. `packages/mira/src/databases/sqlite-wasm.ts`: memory mode first.
6. `packages/mira/src/http/bridge.ts`: request and response serialization, cancellation, and `dispose`.
7. `packages/mira/src/repository/repository.ts` and `packages/mira/src/config/config.ts`: replace `Buffer` with a pure base64url encoder and a pure hex encoder. Do not reuse `generateId()`, because it changes the record ID alphabet.
8. A runnable example under `apps/example-browser/` with a page, a request worker, one collection with public list and create rules, and an optional OPFS variant with a SQLite worker.
9. Docs: setup, HTTPS/localhost, worker and WASM assets, quotas, eviction, CSP, and the unsupported list.
10. A build check that the root and Bun entries do not import `./browser` or the browser SQLite packages, that the browser entry does not import `databases/index.js`, and that `check-exports` covers the new subpath. The package `typecheck` runs both browser projects, and the type-aware lint includes `src/browser`. The root lint ignores `.egm`.

### Gated increments

| Increment | Gate | If the gate fails |
|---|---|---|
| OPFS persistence and Web Lock | S2b and S3 | Memory-only slice, blocker for OPFS |
| Bearer auth and PBKDF2 | S4 and S5 | No password login, blocker for auth |
| Shared telemetry, opt-in | S6 | Console-only telemetry, blocker for persistence |
| Service Worker routing shim | none, deferred | Not in v1 |
| Firefox and Safari | none, deferred | Chromium-only v1 |

### Explicitly excluded from v1

- File uploads, S3 storage, thumbnails, SMTP, email auth flows, dashboard SPA, crons, multi-tab writes, `HttpOnly` cookies, admin HTTP routes, cross-browser support.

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

Page storage: bearer token in memory (v1)
Page lock: Web Locks "mira-browser-db" (OPFS only)
```

Trust boundary: none. The page owns every component.

## Alternatives Considered

### Service Worker as the host

Run the handler inside a Service Worker and intercept `/api/*`.

- **Pros:** transparent `fetch()`.
- **Cons:** cannot own an OPFS database because sync access handles are dedicated-worker only; cannot set `HttpOnly` cookies from a synthetic response; adds install, update, and cache lifecycle.
- **Reason for rejection:** it cannot meet the two features that justified it.

### Service Worker plus dedicated worker

Keep the database in a dedicated worker and add a Service Worker only as a router.

- **Pros:** transparent `fetch()` for same-origin calls.
- **Cons:** still cannot set `HttpOnly`; two message hops; lifecycle cost; no auth benefit.
- **Reason for rejection:** deferred as a routing shim, not part of v1.

### Cookie auth with `document.cookie` or Cookie Store API

- **Pros:** the existing browser client keeps working.
- **Cons:** no `HttpOnly`; XSS can read the session; Cookie Store API is Chromium-only.
- **Reason for rejection:** it trades the main security property of the current cookie for client compatibility. Bearer in memory is the smaller honest step.

### Memory-only database

- **Pros:** smallest possible slice.
- **Cons:** loses data on reload; does not satisfy #39.
- **Reason for rejection:** memory is the base slice, but OPFS is a required increment for a useful demo.

### PGlite in the browser

- **Pros:** PostgreSQL dialect and an existing WASM engine.
- **Cons:** Mira's preset imports `node:fs` and `node:os` and uses a single-writer file lock; a browser preset is a separate packaging and dialect story; the bundle is larger; #39 already specifies SQLite WASM with `sqliteDialect` parity.
- **Reason for rejection for v1:** it is a second database port, not a smaller one. Revisit if SQLite WASM fails S2.

### Argon2id via WASM

- **Pros:** matches Bun's preferred hash.
- **Cons:** runs on the JavaScript thread and blocks the only request worker during hashing.
- **Reason for rejection for v1:** PBKDF2 in Web Crypto is non-blocking and available.

### Separate browser package

- **Pros:** strongest isolation from the server graph.
- **Cons:** new release and versioning surface; the existing `./postgres` and `./mysql` subpaths already prove the subpath pattern.
- **Reason for rejection:** a `./browser` subpath with optional peers is enough for v1.

## Non-Functional Requirements

| Requirement | Threshold | How it is measured |
|---|---|---|
| Cold boot, memory mode | <= 2.5 s on Chrome 158, 1 collection | S0 times `mira-boot-start` to the first list response |
| Cold boot, OPFS | <= 3.0 s on Chrome 158, same schema | S2b times `mira-boot-start` to the first list response |
| Warm boot, OPFS | <= 1.5 s | S2b times a second boot on the same database |
| First load, memory mode | <= 2.5 MB transfer size | S7a sums gzip JS and raw WASM |
| First load, OPFS | <= 4 MB transfer size | S7b sums gzip JS and raw WASM |
| Second tab blocked state | <= 500 ms after open | S3 times the blocked message |
| List of 1,000 rows | <= 300 ms locally | S2a seeds 1,000 rows and times one page |
| Demo dataset | <= 20 MB in OPFS; `estimate()` is reported at boot | S3 |
| Request body | <= 10 MB | S1 |
| No Node globals at runtime | zero `ReferenceError` on boot and create | S0 boots and creates a record |
| No Node-only packages in the worker bundle | deny list empty | S0 scans every worker the build emits |
| Secure context | HTTPS or localhost | S8 |
| CSP | allows workers and WASM, no `new Function` | S8 |

If a threshold is exceeded, the spike records the actual value and the gap becomes a blocker. The threshold is not silently raised.

## Spike Plan

All spikes run in Chromium. The installed baseline is Chrome 158.0.8127.37 and Edge 158.0.4370.45. Chromium 121+ is the policy floor because sync access handles and Web Locks exist there; the tested build is Chrome 158, so 121 is a policy claim, not a measured floor. Each spike has its own `package.json` under `.egm/browser-32-scope-2026-12-01/spikes/` with its own lockfile, excluded from the pnpm workspace, so `@effect/sql-sqlite-wasm@4.0.0`, `@effect/wa-sqlite@0.1.2`, and the browser driver never enter the repo lockfile.

The harness is Playwright `1.65.1` driving the installed Chrome through `channel: "chrome"`. If Playwright cannot attach, the fallback is a small Chrome DevTools Protocol script. Every spike records the exact browser build, the install command, the command log, console output, DOM text assertions, and the bundle metafile where relevant. Headless screenshots are optional because the eco reviewer model cannot read images; assertions are text-based. Each spike is timeboxed to one working day. A spike that exceeds the box stops and reports what blocked it. Reports live under the local, gitignored `.egm` folder and are summarized in a comment on #32 so the evidence survives outside the workstation.

| ID | Question | Pass condition | Failure means |
|---|---|---|---|
| S0 | Can the full app boot in a request worker with memory SQLite and serve one create and one list through the bridge? | The page, request worker, and exactly one `wa-sqlite.wasm` at the exact URL the driver requests return 200, with no hashed duplicate; `.js` and `.mjs` are `text/javascript` and `.wasm` is `application/wasm`; `mira-boot-start` to the first list response is within 2.5 s; create and list use the public rules; a non-loopback hostname without `allowPublicOrigin` does not spawn the workers; a boot that never posts `ready` fails with `BrowserBootError` within 20 s; no `ReferenceError` is raised; the memory build emits the page and request worker, the OPFS build adds the SQLite worker, and the entry bundles contain no `node:` specifier, no `Buffer`, no unguarded `process`, no `setImmediate`, no `global`, no `__dirname`, no `nodemailer`, no `@cf-wasm/photon/node`, and no Node SQL driver (`@effect/platform-node`, `@effect/sql-sqlite-node`, `@effect/sql-pg`, `@effect/sql-mysql2`, `@effect/sql-libsql`, `@effect/sql-pglite`); a lazy Photon chunk may exist but is never fetched. | The slice is not viable; fix the boot path before other spikes. |
| S1 | Does `buildWebHandler()` return a `Request` to `Response` handler that serves a GET and a POST? | `GET /api/collections/posts` returns 200 with `{ items, nextCursor }`; `POST /api/collections/posts` returns 201 with the created `id`; a body over 10 MB is rejected by the bridge; an aborted request is cancelled and an error reply is marshalled as `{ tag, message }`; `dispose()` closes the layer, and a request after `dispose()` rejects. If `toWebHandler` cannot serve a `Request`, the fallback is `HttpRouter.toHttpEffect` plus a small adapter. | The handler seam needs a different design; the core premise is at risk. |
| S2a | Does `@effect/sql-sqlite-wasm@4.0.0` memory mode match `sqliteDialect` for migrations, CRUD, cursor, `RETURNING`, booleans, and `_config`? | The boot creates `_config`, `_collections`, and `_migrations`; create, view, list, update, and delete round-trip; cursor pagination returns the expected rows; delete returns the deleted row; booleans round-trip; 1,000 seeded rows return one 100-row page in 300 ms or less; the preset applies and reads back `journal_mode=memory`, `foreign_keys=OFF`, `busy_timeout=5000`, `synchronous=NORMAL`. | Dialect or version gap; the slice shrinks. |
| S2b | Does the real boot path work twice against the same OPFS database, including the table rebuild and CRUD? | Cold boot (`mira-boot-start` to first list) is <= 3.0 s and warm boot is <= 1.5 s; create, update, delete, filter, and a 1,000-row list (<= 300 ms) pass; a column add and a column drop rebuild the table; row count, indexes, and views survive; TypeScript rejects `updateValues` with a `never` diagnostic; the OPFS journal mode is asserted as `delete`; `SQLITE_FULL` and `SQLITE_IOERR` on a write map to typed errors. | Migrations at boot are not viable; OPFS is cut. |
| S3 | Does OPFS persist across reload and browser restart, and does the Web Lock block a second tab? | The lock uses `navigator.locks.request("mira-browser-db", { ifAvailable: true })`; rows survive reload; boot records `estimate()` and `persisted()`; `persist()` is granted or denied; a 20 MB seeded dataset stays within the budget; a quota-exceeded write maps to a typed error; an evicted database shows the warning and does not write until Reset; the second tab shows the blocked message within 500 ms and retries every 2 seconds with a Retry control; reload with the second tab open stays blocked; closing the first tab lets the second boot; a force-killed first tab lets the second retry successfully; a SQLite-worker or request-worker death releases the lock; a bfcache restore disposes the worker and shows the reload prompt. A second Mira app on the same origin is unsupported and documented. | OPFS is unusable or the multi-tab story grows; OPFS is cut. |
| S4 | Does bearer auth work end to end in Chrome, including the documented reload behavior? | Login through the bridge, a follow-up request with the bearer token, `/api/auth/me`, an owner rule, logout, and the per-recipient login budget pass; a wrong password is rejected; the filtered `Set-Cookie` header does not fail the response; the per-IP budget is skipped and documented; the example matches the documented reload behavior. | Auth is cut from v1 and the slice is labelled a demo. |
| S5 | Does PBKDF2 produce a usable browser hash, how strong is it, and how long does it take? | A browser-created hash verifies directly, and after reload when OPFS is enabled; a wrong password is rejected; a hash with 1,000 iterations is rejected as below the floor; the format carries a version, the fixed 600,000 floor, and a 16-byte salt; the measured cost at the floor is recorded; malformed rows and an iteration count above the cap are rejected; the verifier uses a fixed-length XOR accumulator with no early return, tested with equal and unequal buffers. | A verification failure cuts auth; a cost above 150 ms is documented as a trade-off and the floor stays fixed. |
| S6 | Does shared telemetry work when opt-in without breaking boot or the quota? | Logs and spans are readable through `BrowserApp.telemetry` after reload; cold boot with telemetry is no more than 500 ms slower than without it; the browser telemetry path skips WAL setup and omits the checkpoint on the rollback-journal VFS; a manual retention call deletes old rows; log rows are capped at 10,000 and spans at 5,000 at write time; `QuotaExceededError` from telemetry is handled and surfaced. | Telemetry is console-only; persistence is cut. |
| S7a | What is the memory build cost, including the page, request worker, and WASM? | The esbuild memory build stays at or below 2.5 MB transfer size, counting gzip JS and raw WASM; the request worker loads in Chrome; the entry bundles contain no `@cf-wasm/photon/node` and the lazy Photon chunk is never fetched. | The memory base slice exceeds its budget; packaging needs a different strategy. |
| S7b | What is the OPFS build cost, including both workers and the WASM? | The esbuild OPFS build stays at or below 4 MB transfer size, counting gzip JS and raw WASM; both workers load in Chrome. | OPFS packaging needs a different strategy; OPFS is cut. |
| S8 | Does the app run under a strict CSP and secure context? | The app loads and serves one request over localhost with `Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'`, uses external CSS with no inline styles, asserts the `frame-ancestors` header, and runs with no COOP/COEP headers. The schema compiler stays off and no `new Function` path runs. | A COOP/COEP requirement, a CSP conflict, or a `new Function` dependency is a blocker; the hosting requirements are larger than the slice admits. |
| S9 | Does the example survive a reload with the behavior of the increments that passed? | For base memory, reload shows a fresh memory database with a visible notice. With OPFS, rows survive. With auth, the session matches S4. With OPFS, the second tab shows the blocked state. | The example is not a usable demonstration. |

S0 runs first. S1 and S2a follow. S2b, S3, S4, and S5 unlock the increments. S6, S7a, S7b, and S8 are measured after the base slice works. S9 verifies the example for whichever increments passed.

## Blockers and Sub-Issues

### Slice blockers with proposed sub-issue titles

These become sub-issues under #32 only when a spike fails or a decision proves unworkable.

| Blocker | Confirming spike | Proposed title |
|---|---|---|
| Node globals on the create and config paths | S0 | `Browser: remove Buffer from the create and config paths` |
| No handler seam or browser app surface | S0, S1 | `Browser: add buildWebHandler and createBrowserApp` |
| Mandatory storage and always-mounted file routes | S0 | `Browser: add BrowserStorage and omit file routes` |
| PBKDF2 verification or cost | S5 | `Browser: add the PBKDF2 password adapter` |
| OPFS single-tab and eviction | S3 | `Browser: add Web Locks and persistence guidance` |
| Admin-only schema and telemetry routes | design review | `Browser: exclude admin HTTP routes from v1` |
| Telemetry boot cost and quota | S6 | `Browser: bound telemetry boot cost and quota use` |
| Browser export, peers, and assets | S0, S7a, S7b | `Browser: add the ./browser entry and asset plan` |
| WAL assumptions on the OPFS VFS | S2a, S2b | `Browser: give SqliteWasmDatabase its own pragma policy` |
| Bearer auth increment | S4 | `Browser: add the bearer auth increment` |
| CSP and host configuration | S8 | `Browser: add the CSP and host configuration` |

### Known gaps outside v1

These are constraints, not slice blockers, and do not need a spike or a sub-issue under #32: S3 storage, SMTP and email flows, thumbnails, dashboard SPA hosting, crons, multi-tab writes, `HttpOnly` cookies, and Firefox/Safari support. File storage is no longer a gap: it ships in #90, with its limits, budget, and clearFiles recovery recorded in `docs/designs/browser-opfs-files.md`. The eviction marker, warning, and Reset ship in #92; see `docs/designs/browser-opfs-eviction.md`. Usage display and automatic reclamation remain follow-ups.

## Acceptance Criteria

### Stage 1, scope

1. The v1 host is recorded as the dedicated request worker plus the SQLite worker. No open host question remains.
2. The auth model is recorded as bearer-only, with no `HttpOnly` cookie claim.
3. The database decisions are recorded: memory base, OPFS increment, browser pragma policy, `@effect/wa-sqlite@0.1.2`.
4. The storage, admin-route, and handler decisions are recorded.
5. The six Goldfish reports are resolved or explicitly rejected with a reason in `reviews/actions.md`.
6. The council scores the document at 90 or higher on the rubric below, with no unresolved blocker finding.
7. #32 is updated with the decision and links to this document.
8. `apps/landing/src/lib/docs/support-matrix.ts` is updated, then regenerated:
   - `runtimes` Browser row `notes`: "Server runtime scoped as an in-tab backend in #32; Chromium 121+ policy floor, tested on 158; not shipped; no security boundary; not for production data. Client SDK remains supported." The `status` stays `Limited`.
   - `databases` SQLite WASM row: `status`, `node`, and `bun` stay `Not supported`; `tested` becomes "Planned in #39 after the #32 scope decision".
   - `notSupported`: replace "Browsers get the client SDK, not the Mira server. The scope decision is #32, and IndexedDB persistence follows it." with "Browsers get the client SDK today. An in-tab server runtime is scoped in #32 and not shipped; it has no security boundary and is not for production data; OPFS is the planned persistence path." Also change the SQLite WASM bullet to "#39 follows the #32 scope decision".
   - The rendered sentence in `renderSupportMatrix()` ("Browsers run the client SDK, not the server (#32)") becomes "Browsers run the client SDK today; the in-tab server runtime is scoped in #32 and not shipped."
   - `runtimeFeatures`: keep the Browser cells `Not supported` for server features, and keep the Client SDK cell `Supported`. The auth cell stays "Client SDK only".
   - Run `pnpm --filter @gettersethya/mira-landing docs:matrix` and `pnpm --filter @gettersethya/mira-landing check:docs`.
9. No package, example, or app source changes except the named documentation data file and its generated page.

### Council rubric

Four reviewers score independently: builder, skeptic, operator, and red team. Each gives a score out of 100.

| Dimension | Points | What earns the points |
|---|---|---|
| Scope clarity | 20 | In and out lists are unambiguous, the host and auth are decided, and a reader can implement without asking. |
| Technical feasibility | 25 | The platform contract, handler seam, storage, admin routes, and SQLite WASM story match the code and browser facts. |
| Risk and blocker coverage | 20 | Each risky claim has a binary spike, and blockers have titles and failure branches. |
| Decision completeness | 20 | No unresolved choice is hidden in open questions, options, or "or" lists. |
| Acceptance and testability | 15 | Acceptance criteria are observable, the matrix change is named, and the stage 2 go rule is explicit. |

Mean score >= 90, and zero blocker findings. Any blocker finding fails the round regardless of the mean. There is no score cap that lets a blocker through.

### Stage 2, spikes

1. Every spike has a report at `spikes/S<id>.md` with the browser version, the commands, the observed values, and the pass or fail result.
2. A pass condition that is not fully met is a fail. There is no "partial pass".
3. Every failed spike becomes a sub-issue under #32 with the proposed title, reproduction, and observed value.
4. Stage 2 may build a throwaway prototype for the missing seams (`buildWebHandler`, `createBrowserApp`, `SqliteWasmDatabase` memory, `BrowserStorage`, the bridge, and the example). The prototype is pushed as a draft PR that runs the same lint, typecheck, test, and docs gates as production code, and the spike report records its commit SHA. The spike folder itself is CI-ignored and never published.
5. Go rule, evaluated per branch after that branch's spikes:

   | Branch | Required passes | Ships when the row passes |
   |---|---|---|
   | Base, memory | S0 (memory mode), S1, S2a, S7a <= 2.5 MB, S8 | Base slice |
   | OPFS | Base row plus S2b, S3, S7b <= 4 MB | Base plus OPFS |
   | Auth | Base row plus S4, S5, S7a on the composed build; plus S2b and S3 when auth data persists | Base plus auth |
   | Telemetry | Base row plus S2b, S3, S6, S7a on the composed build | Base plus telemetry |

   Implementation starts when the base row passes. Each increment ships only when its own row passes. A failed row becomes a sub-issue and the increment is omitted from v1. S9 verifies the example and is not a go gate.
6. No production source is merged in Stage 2. A prototype change that Stage 3 needs is captured as a sub-issue, the draft PR commit SHA, and a diff in the report.

### Stage 3, implementation

Stage 3 is the base slice and the passing increments. It is out of scope for this document. Its acceptance is the example CUJs on Chrome 158 plus the shared collection-service tests in a headless browser.

## Risks

- The request worker and the SQLite worker may be slow enough that a list request misses the NFR. S2a and S9 measure it before the design is fixed.
- The OPFS VFS may not support the table rebuild, or may be too slow on a cold boot. S2b is the decisive test.
- A browser PBKDF2 hash may be weaker than the current scrypt default. S5 records the cost and the iteration count, and the docs state the trade-off.
- The client SDK's browser cookie mode will not work against the in-tab backend. Apps that need it must stay on a real server or use the server-mode client with a bearer token.
- The WASM bundle may exceed the 4 MB budget once Effect and the server graph are included. S7b may force a thinner entry or a separate package.
- Chromium-only support may hide a Safari failure that changes the design. The docs state the limit and do not imply cross-browser support.
- The admin route exclusion may make the example harder to inspect. The example imports its collection definitions; telemetry reads are a later increment.

## Deferred Questions

These do not block Stage 1 and are resolved by a named spike:

1. PBKDF2 cost at the fixed 600,000 floor: S5 records the measured time. The floor is not tuned per device.
2. Exact bundle budget above the 4 MB ceiling: S7b, with a hard fail above the ceiling.
3. Whether Edge needs its own CI run: Stage 3, after Chrome passes.

## Additional Resources

- [#32 Browser runtime support and scope decision](https://github.com/GetterSethya/mira/issues/32)
- [#39 sqlite-wasm database support](https://github.com/GetterSethya/mira/issues/39)
- [Support matrix source](../../apps/landing/src/lib/docs/support-matrix.ts)
- [SQLite WASM package](https://www.npmjs.com/package/@effect/sql-sqlite-wasm)
- [wa-sqlite package](https://www.npmjs.com/package/@effect/wa-sqlite)
- [Fetch standard: forbidden response-header names](https://fetch.spec.whatwg.org/#forbidden-response-header-name)
- [MDN: FileSystemSyncAccessHandle](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemSyncAccessHandle)
