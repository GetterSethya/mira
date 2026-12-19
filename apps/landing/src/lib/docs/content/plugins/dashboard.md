The dashboard plugin adds a browser admin UI and a management API to a Mira server you already run. It contributes the `_superadmin` auth collection, token-gated first-boot registration, config and cron endpoints, and a per-collection Connect sheet.

## At a glance

- The plugin needs a running Mira server and `@gettersethya/mira-dashboard`.
- Registration stays open only while no superadmin exists, and the boot token is never persisted. [First-boot registration](#first-boot-registration)
- The public `_superadmin` create route can create a superadmin; block it or override its `create` rule. [Superadmin and first boot](#superadmin-and-first-boot)

## Install and extend

```install
pnpm add @gettersethya/mira-dashboard
```

```ts
import {
  LocalFileStorage,
  Mira,
  NodePlatform,
  SqliteDatabase
} from "@gettersethya/mira"
import { MiraDashboard } from "@gettersethya/mira-dashboard"
import { Posts, Users } from "./collections.js"

const app = Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "data.db" }))
  .storage(LocalFileStorage({ directory: "./uploads" }))
  .collections([Posts, Users])
  .build()
  .extend(MiraDashboard)

app.serve()
```

The core and its bootstrap route work on Node and Bun. This example uses `NodePlatform`; on Bun, use `BunPlatform` and `BunSqliteDatabase`.

`extend()` returns the same app. Plugin routes merge after the built-in collection routes under `/_dashboard/`, and the SPA is served from the package's `ui/dist`, falling back to `index.html` for client-side routes.

## Superadmin and first boot

`MiraDashboard` declares `adminCollections: [SuperAdminCollection]`. The app merges it into the served set and passes its name as the router's admin allowlist.

A `_superadmin` session gets `admin: true` on `/api/collections/*` and protected file downloads. That request skips rule enforcement and hidden-field stripping, so a superadmin token can read and change every record.

The collection is auth-kind with `email`, `password`, and `name`. Its rules grant list, view, update, and delete only to `_superadmin` actors. `create` is public at the rule level.

The registration token gates `POST /_dashboard/api/register`, but the public `create` rule leaves the generic `POST /api/collections/_superadmin` route able to create a superadmin. Keep that route unreachable during first boot or override the rule.

The browser-safe definition imports only `@gettersethya/mira-client`, and rules attach server-side so Node-only code stays out of the SPA bundle.

### First-boot registration

On every boot `onBootstrap` generates a fresh 32-byte hex token and checks `_superadmin` with an admin context:

- Empty collection: publish the token in memory and log `Register at: <applicationUrl>/_dashboard/register?token=<token>`.
- Non-empty collection: log the dashboard URL and leave the in-memory token alone.

The token is single-process, module-level state and is never persisted, so a restart loses it. `generateRegisterToken()` uses random bytes. After bootstrapping, a restart creates no usable token because the collection is no longer empty.

Finish registration before exposing the server. To retry, remove the rows and restart. Never share the registration URL with someone who should not become an administrator.

Registration creates a record but does not log you in. Log in with the new superadmin through the normal auth route.

Check whether registration is still open:

```bash
curl -s http://localhost:8080/_dashboard/api/bootstrap-status
```

The response is `{ bootstrapped, message? }`, and `message` appears only while the collection is empty. Register with:

```bash
curl -X POST http://localhost:8080/_dashboard/api/register \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"secret","name":"Admin","token":"<token>"}'
```

The body requires `email`, `password`, `name`, and `token`.

- Success returns `201` with `{ id, email }`.
- A wrong token returns `403 invalid_token`.
- An already-populated collection returns `403 already_bootstrapped`.

The record is created through `CollectionService` with `admin: true`, so hashing and validation follow the normal auth path.

## Dashboard API

The plugin mounts `/_dashboard/api/*` for registration, superadmins, config, email test, crons, and template preview. [Dashboard API](/docs/plugins/dashboard-api/) lists every route, auth rule, status code, and editable key.

## Login email flows

The login page handles these auth-email flows when the `_superadmin` collection enables them:

- `authWithPassword`'s `otpRequired` challenge.
- A passwordless code request when `passwordless` is enabled and `GET /api/collections/_superadmin/auth-config` advertises `emailConfigured: true`.
- The public `/forgot-password` and `/_dashboard/reset-password` pages.
- Login alerts over the same SMTP transport when `loginAlerts` is true.

See [Email](/docs/email/) for transport setup.

## Connect sheet

Each collection page has a Connect action that builds copyable snippets and a TypeScript file from the live schema. Open a collection, choose Connect, and switch between the SDK, raw `fetch`, and generated-types tabs. [Dashboard API](/docs/plugins/dashboard-api/) owns the generated file shape and codegen rules.

## Continue

- [Hooks](/docs/hooks/): observe or rewrite the requests the dashboard sends.
- [Cron](/docs/cron/): schedule jobs and read their state in the dashboard.
- [Security and deployment](/docs/operations/security/): the superadmin bypass scope and production settings.
- [HTTP API and files](/docs/reference/http-api/): look up the dashboard routes alongside the rest of the HTTP surface.
