Pick the runtime your app process runs in before you wire a database or storage backend. Node and Bun serve real HTTP traffic; the browser runtime runs Mira inside one tab with no listener.

## At a glance

- Node 20+ (tested on 24) is the default server path, and Bun 1.3.14+ (tested on 1.4.2) runs the same builder with native services. [Choose a runtime](#choose-a-runtime)
- The browser runtime is Limited and Chromium-only, with no port, no network listener, and the origin as the trust boundary.

## Choose a runtime

```ts
import { LocalFileStorage, Mira, NodePlatform, SqliteDatabase } from "@gettersethya/mira"

const app = Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "data.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Posts])
  .build()

app.serve()
```

The Node entry point is the package root with `NodePlatform`. On Bun you swap the platform and database presets and keep the rest of the builder. In the browser there is no `serve()`: a dedicated request worker builds the app with `BrowserPlatform` and exposes a `fetch` handler instead.

| Runtime | Choose it when | Entry point and platform | Status |
|---|---|---|---|
| Node | You want the default tested server path with local or S3 storage, thumbnails, SMTP email, and the dashboard plugin. | `@gettersethya/mira` with `NodePlatform` | Supported, 20+, tested on 24 |
| Bun | You want the same builder with native filesystem, HTTP server, SQLite, hashing, UUIDv7, and images. | `@gettersethya/mira/bun` with `BunPlatform` | Supported, 1.3.14+, tested on 1.4.2 |
| Browser | The app must run local-first inside one Chromium tab and keep data on the device. | `@gettersethya/mira/browser` with `BrowserPlatform`, no `serve()` | Limited, Chromium 121+, tested on Chrome 158 |

Node and Bun support SQLite, libSQL and Turso, PostgreSQL 15+, PGlite on PostgreSQL 18.7, MySQL 8.4+, and MariaDB 11.4.6+. The browser supports only the SQLite WASM presets (OPFS or memory) and the browser PGlite presets (IndexedDB or memory). PostgreSQL, MySQL and MariaDB drivers need a raw TCP and TLS socket, and the libSQL web client is remote-only, so none of them run in a tab. A browser database is origin-local and is not promised to open in Node or Bun, and there is no export or import path. See [Databases](/docs/database/) for the preset pages. Deno is not supported: there is no platform adapter, entry point, or CI job (#31).

## Node quick start

```install
pnpm add @gettersethya/mira effect@4.0.0
```

Four builder steps are required before `build()` exists: `platform`, `database`, `storage`, and `collections`. Email, rate limits, rules bindings, crons, telemetry, CORS, and migration options are optional steps on the same builder.

Auto-migration runs while the layer graph initializes, so the plan completes before the server binds. `serve()` accepts an optional `port` and `maxPortAttempts` (default 10). On a busy port it retries upward and reports the bound port to `AppConfig`, keeping `applicationUrl` accurate. There is no config file: `AppConfig` seeds a `_config` table on first boot, existing rows win, and the `jwt_secret` row is 48 random bytes as hex, persisted so tokens survive restarts.

## Continue

- [Bun runtime](/docs/runtime/bun/): the Bun entry point, native services, and password behavior when you move between runtimes.
- [Browser runtime](/docs/runtime/browser/): how the in-tab backend works and what it cannot do.
- [Databases](/docs/database/): SQLite and libSQL, PostgreSQL, PGlite, and MySQL presets for Node and Bun.
- [Configuration](/docs/operations/configuration/): the `_config` table, ports, and boot-time settings.
