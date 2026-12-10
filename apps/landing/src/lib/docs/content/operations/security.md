Lock down sessions, CORS, and admin access before you expose a Mira server. The defaults favor local development, so production needs explicit origins, protected superadmin credentials, and correct database grants.

## At a glance

- A superadmin token is a root credential. It bypasses collection rules and hidden-field stripping, and it can download protected files. [Admin bypass](#admin-bypass)
- A single-role deployment needs the union of the runtime and migration grants. Separate the roles only when migrations run as their own step.
- The default CORS config reflects every requesting origin with credentials. Replace it in production.

## JWT and CORS

```ts
.cors({
  allowedOrigins: ["https://app.example.com"],
  credentials: true,
  exposedHeaders: ["Retry-After"]
})
```

Add `.cors(...)` to the builder from [operations](/docs/operations/). A session is a signed JWT with `typ: "session"`, HS256, and a 72-hour expiry. It carries the user id in `sub`, the collection in `col`, a token id in `jti`, a password fingerprint in `pwf`, and a per-user generation in `gen`.

Every request resolves the token against the `TokenStore`. The `jti` must not be revoked, the auth record must still exist, `pwf` must match the current stored hash, and `gen` must match the current generation. Any store error denies the request, so authentication fails closed. Because `pwf` is derived from the password hash, changing a password invalidates every token minted before the change. Logout revokes the presented token id. Logout-all bumps the generation, so tokens minted before it are rejected afterwards.

The token is read from the `Authorization: Bearer` header first, then from the `mira_token` cookie. Login sets that cookie as `httpOnly`, `sameSite: "strict"`, and `path: "/"` for 72 hours.

`jwt_secret` is 48 random bytes as hex, generated on first boot, persisted in `_config`, and held as `Redacted<string>`, so tokens survive restarts. Config writes cannot change `jwt_secret`, so they cannot silently invalidate every session. The value is still returned to authenticated superadmins by the dashboard config API, so protect those sessions.

CORS uses `allowedOrigins`, `allowedMethods`, `allowedHeaders`, `exposedHeaders`, `maxAge`, and `credentials`.

- Omitted or empty `allowedOrigins` sends `Access-Control-Allow-Origin: *`.
- One listed origin is always echoed with `Vary: Origin`.
- Several origins are echoed only when the request origin is listed.
- A predicate echoes the request origin only when it returns true.
- `allowedMethods` defaults to `GET`, `HEAD`, `PUT`, `PATCH`, `POST`, and `DELETE`.
- `allowedHeaders` defaults to reflecting the request `Access-Control-Request-Headers`.
- `exposedHeaders` and `maxAge` are unset by default. The default config exposes `Retry-After`.
- `credentials` defaults to false and requires explicit origins.

When `.cors()` is never called, `defaultCorsConfig` reflects every requesting origin and sends credentials, so a separately hosted frontend with cookie sessions works in development. That default is development-first. Any website can issue credentialed requests with the user's cookie. Lock it down with explicit `allowedOrigins` for production.

`credentials: true` combined with a wildcard origin throws. Omitted, empty, and `"*"` origin lists are all rejected with credentials, and validation fails at boot rather than per request. A custom config must list `Retry-After` in `exposedHeaders` for browser clients to read the header. CORS headers appear on error responses too, and preflights answer `204`.

## Admin bypass

`MiraDashboard` declares `adminCollections: [SuperAdminCollection]`. The app merges it into the served set, deduped by name with app config taking precedence, and passes its name as the router admin allowlist. A valid JWT whose `payload.col` is in that set yields `RequestCtx.admin = true`.

A `_superadmin` session gets `admin: true` on `/api/collections/*` and protected file downloads, skipping rule enforcement and hidden-field stripping. Treat a superadmin token as a root credential. Protect superadmin credentials, and never hand the registration URL to someone who should not become an administrator.

The collection is auth-kind with `email`, `password`, and `name`. Rules grant list, view, update, and delete only to `_superadmin` actors. `create` is public at the rule level.

The registration token gates `POST /_dashboard/api/register`, but the public `create` rule leaves the generic `POST /api/collections/_superadmin` route able to create a superadmin. Keep that route unreachable during first boot, or override the rule.

On every boot, `onBootstrap` generates a fresh 32-byte hex token and checks `_superadmin` with an admin context. While the collection is empty, it publishes the token in memory and logs the register URL under `/_dashboard/register?token=<token>`. The token is module-level state, never persisted, so a restart loses it. Finish registration before exposing the server. To retry, remove the rows and restart. Registration creates a record but does not log you in.

Dashboard auth routes take the token from `Authorization: Bearer` first, then the `mira_token` cookie. They verify it against `AppConfig.jwtSecret` and accept only `col === "_superadmin"`. Anything else is `401`.

`/api/_schema` and the telemetry routes require a session belonging to a plugin-declared admin collection. An app with no admin plugin has an empty admin set, so every authenticated session gets `403`. Missing or invalid tokens get `401`.

Protected file fields need a `token` query parameter: a 5-minute file JWT whose `filecol` matches the collection, plus a passing `view` rule. Missing, invalid, or cross-collection tokens return `403`, as does a collection without a view rule. Admin-collection tokens bypass the rule.

## Single-role deployment

If one role runs both the server and collection migrations with `migrateAtStartup: true`, grant the union. This is the simplest deployment and the one the tests exercise. MySQL and MariaDB example:

```sql
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, CREATE VIEW, SHOW VIEW
  ON mira.* TO 'mira'@'%';
```

The runtime role must keep `CREATE`, `ALTER`, and `INDEX` because the internal stores re-run their guarded bootstrap on every boot. `migrateAtStartup: false` skips collection migrations only. The internal config, token, rate-limit, auth-challenge, and cron stores still run idempotent DDL at boot.

Separate the roles only when a deploy step runs the migrator:

- Runtime role `mira_app`: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `CREATE`, `ALTER`, and `INDEX` on `mira.*`.
- Migration role `mira_migrator`: the runtime grants plus `DROP`, `CREATE VIEW`, and `SHOW VIEW` on `mira.*`.
- Dedicated telemetry database `mira_logs`: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `CREATE`, `ALTER`, and `INDEX` for `mira_app`.

Use `mira_migrator` for `Migrator` and `mira_app` for the server only when `migrateAtStartup: false`. With the default `migrateAtStartup: true`, a single-role deployment needs the migration grants too.

The MySQL and MariaDB dialect does not enable `NO_BACKSLASH_ESCAPES`, and user data is always bound. Do not enable that mode on an app connection.

## Proxy and deployment

`clientIp` uses `HttpServerRequest.remoteAddress`. It does not trust `X-Forwarded-For` or `X-Real-IP`, which are spoofable without a trusted-proxy configuration. Behind a plain L7 proxy every user shares the proxy bucket. Preserve the peer address at the socket level, or plan a `trustProxy` option.

A missing peer address skips the IP policy and logs `rate_limit.ip_unavailable`. It never collapses all callers into one `"unknown"` bucket. IPv4-mapped IPv6 collapses to IPv4, and IPv6 buckets by `/64`.

Set `application_url` to the public base URL behind your proxy. Password reset and email-change links default from `applicationUrl`, and after a port fallback `updateBoundPort` rewrites the in-process URL port so plugin logs and links point at the real address.

Run collection migrations on one instance or as a deploy step for remote SQLite and libSQL, where the write transaction serializes its own DDL. On PostgreSQL, `migrate` takes a transaction-scoped advisory lock, so replicas serialize. `plan` and `status` take a non-blocking preview lock and fail with `MigrationBusyError` while a migration runs. See [migrations](/docs/database/migrations/).

Use a shared database or a shared `RateLimitStore` for multi-instance deployments. The SQL store is single-node on SQLite, libSQL, and PGlite, and row-locked on PostgreSQL, MySQL, and MariaDB. See [configuration](/docs/operations/configuration/) for store defaults and fail-open and fail-closed behavior.

## Production checklist

- Replace the default CORS config with explicit `allowedOrigins`. Never combine `credentials: true` with `"*"`, an omitted list, or an empty list.
- List `Retry-After` in `exposedHeaders` for custom CORS configs, or browser clients cannot read rate-limit retry headers.
- Finish `_superadmin` registration before exposing the server. Keep the generic `POST /api/collections/_superadmin` route unreachable during first boot, or override its public `create` rule.
- Treat every superadmin token as a root credential. It skips rules, hidden-field stripping, and protected-file `view` checks, and dashboard config reads return `jwt_secret` to authenticated superadmins.
- Protect `_config`, especially `jwt_secret`. Tokens survive restarts because the secret persists, and changing it changes the HMAC key space used by sessions and rate-limit buckets.
- Grant the union of runtime and migration privileges to a single role, or run `Migrator` as a separate deploy step with `migrateAtStartup: false`.
- Preserve the real peer address behind a proxy. Do not trust `X-Forwarded-For` or `X-Real-IP` without a trusted-proxy configuration, or one spoofed header can poison every IP bucket.
- Use a shared rate-limit store when more than one instance serves traffic.

## Continue

- [Auth collections](/docs/core/auth/): credential checks, manager access, and session invalidation.
- [Access rules](/docs/core/rules/): how rules deny ordinary callers and how admin context differs.
- [Dashboard](/docs/plugins/dashboard/): first-boot registration, config endpoints, and superadmin routes.
- [Configuration](/docs/operations/configuration/): `_config` keys, editable keys, and boot order.
- [Migrations](/docs/database/migrations/): migration locks, destructive steps, and replica boots.
- [HTTP API](/docs/reference/http-api/): admin routes, file tokens, and status codes.
