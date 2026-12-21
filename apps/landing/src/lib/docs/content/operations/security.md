Secure CORS, admin access, and proxy deployment before you expose a Mira server. The defaults are for local development, so production needs explicit origins, protected superadmin credentials, and correct database grants. Session claims and token checks are on [Sessions and manager access](/docs/core/sessions/).

## At a glance

- A superadmin token bypasses rules, hidden fields, and protected-file checks, so it can read and change every record. [Admin bypass](#admin-bypass)
- The generic `_superadmin` create routes are denied for anonymous and non-admin callers, and the boot token rejects an empty stored token, an empty supplied token, or a mismatch.

## CORS

```ts
.cors({
  allowedOrigins: ["https://app.example.com"],
  credentials: true,
  exposedHeaders: ["Retry-After"]
})
```

Add `.cors(...)` to the builder from [operations](/docs/operations/).

A custom `.cors()` config uses these defaults:

- Omitted or empty `allowedOrigins` sends `Access-Control-Allow-Origin: *`.
- One listed origin is always echoed with `Vary: Origin`.
- Several origins are echoed only when the request origin is listed.
- A predicate echoes the request origin only when it returns true.
- `allowedMethods` defaults to `GET`, `HEAD`, `PUT`, `PATCH`, `POST`, and `DELETE`.
- `allowedHeaders` defaults to reflecting the request `Access-Control-Request-Headers`.
- `exposedHeaders` and `maxAge` are unset in a custom config. The built-in `defaultCorsConfig` exposes `Retry-After`.
- `credentials` defaults to false and requires explicit origins.

Without `.cors()`, the built-in `defaultCorsConfig` is different: it reflects every requesting origin and sends credentials, so a separately hosted frontend with cookie sessions works in development.

That default is for development. Any website can issue credentialed requests with the user's cookie. Set explicit `allowedOrigins` for production.

`credentials: true` combined with a wildcard origin throws. Omitted, empty, and `"*"` origin lists are all rejected with credentials, and validation fails at boot.

- A custom config must list `Retry-After` in `exposedHeaders` for browser clients to read the header.
- CORS headers appear on error responses.
- Preflights return `204`.

## Admin bypass

Admin bypass is the dashboard's `_superadmin` collection. A valid token for it gets `admin: true` on collection routes and protected file downloads, skipping rules and hidden fields. It can read and change every record.

The collection's `create` rule is denied by default, so anonymous and non-admin generic single and bulk create on `_superadmin` return `403`. Dashboard registration and add-superadmin routes create records with an explicit admin context. Plugin-declared auth admin collections that explicitly keep a public `create` rule still boot for compatibility, but Mira logs one startup warning per effective auth admin collection with that rule. The warning names plugin-author remediation (remove the public create rule and use a plugin route calling `CollectionService` with an admin context) and operator remediation (shadow through app config collections with a safe definition or disable the plugin). Non-auth definitions in `adminCollections` do not receive this warning, and public update, delete, list, view, and manage rules are not covered. [Dashboard](/docs/plugins/dashboard/) owns the collection and registration; [Dashboard API](/docs/plugins/dashboard-api/) owns the routes.

## Proxy

### Client IP

`clientIp` uses `HttpServerRequest.remoteAddress`. It does not trust `X-Forwarded-For` or `X-Real-IP`, which are spoofable without a trusted-proxy configuration. Behind a plain L7 proxy every user shares the proxy bucket. Preserve the peer address at the socket level; there is no `trustProxy` option.

A missing peer address skips the IP policy and logs `rate_limit.ip_unavailable`. It never collapses all callers into one `"unknown"` bucket. IPv4-mapped IPv6 collapses to IPv4, and IPv6 buckets by `/64`.

### Public URL

Set `application_url` to the public base URL behind your proxy. Password reset and email-change links default from `applicationUrl`, and after a port fallback `updateBoundPort` rewrites the in-process URL port so plugin logs and links point at the real address.

## Deployment

### Secrets

Protect `_config`, especially `jwt_secret`. [Configuration](/docs/operations/configuration/) owns the key and its rotation effects.

### Grants

Runtime and migration roles, the grant union, and telemetry grants are on [MySQL and MariaDB](/docs/database/mysql/).

### Stores

Run migrations on one instance or as a deploy step. [Migrations](/docs/database/migrations/) owns the locks and dialect behavior; [Configuration](/docs/operations/configuration/) owns `migrateAtStartup`.

Multi-instance deployments need a shared database or a shared `RateLimitStore`. [Configuration](/docs/operations/configuration/) owns the store defaults and fail-open behavior.

## Production checklist

- Use explicit `allowedOrigins`. Never combine `credentials: true` with `"*"`, an omitted list, or an empty list.
- List `Retry-After` in `exposedHeaders` for custom CORS configs.
- Audit existing `_superadmin` rows after upgrading and remove any unrecognized accounts.
- Treat dashboard bootstrap logs as sensitive because the registration URL contains the raw boot token; finish registration before exposing the server and restart if the token may have leaked.
- Limit superadmin tokens to people who should have full data access.
- Protect `_config` and `jwt_secret`.
- Grant runtime plus migration privileges, or run `Migrator` separately.
- Preserve the real peer address behind a proxy.
- Use a shared rate-limit store when more than one instance serves traffic.

## Continue

- [Auth collections](/docs/core/auth/): credential checks, manager access, and session invalidation.
- [Access rules](/docs/core/rules/): how rules deny ordinary callers and how admin context differs.
- [Dashboard](/docs/plugins/dashboard/): first-boot registration, config endpoints, and superadmin routes.
- [Configuration](/docs/operations/configuration/): `_config` keys, editable keys, and boot order.
- [Migrations](/docs/database/migrations/): migration locks, destructive steps, and replica boots.
- [HTTP API](/docs/reference/http-api/): admin routes, file tokens, and status codes.
