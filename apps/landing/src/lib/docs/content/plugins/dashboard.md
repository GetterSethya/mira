The dashboard plugin adds a browser admin UI and a management API to a Mira server you already run. It contributes the `_superadmin` auth collection, token-gated first-boot registration, config and cron endpoints, and a per-collection Connect sheet.

## At a glance

- The plugin needs a running Mira server and `@gettersethya/mira-dashboard`.
- Registration stays open only while no superadmin exists, and the boot token is never stored. [First-boot registration](#first-boot-registration)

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

## The _superadmin collection

`MiraDashboard` declares `adminCollections: [SuperAdminCollection]`. The app merges it into the served set and passes its name as the router's admin allowlist, so a `_superadmin` session gets `admin: true` on `/api/collections/*` and protected file downloads. That request skips rule enforcement and hidden-field stripping, so treat a superadmin token as a root credential.

The collection is auth-kind with `email`, `password`, and `name`. Its rules grant list, view, update, and delete only to `_superadmin` actors. `create` is public at the rule level.

The registration token gates `POST /_dashboard/api/register`, but the public `create` rule leaves the generic `POST /api/collections/_superadmin` route able to create a superadmin. Keep that route unreachable during first boot or override the rule.

The browser-safe definition imports only `@gettersethya/mira-client`, and rules attach server-side so Node-only code stays out of the SPA bundle.

## First-boot registration

On every boot `onBootstrap` generates a fresh 32-byte hex token and checks `_superadmin` with an admin context:

- Empty collection: publish the token in memory and log `Register at: <applicationUrl>/_dashboard/register?token=<token>`.
- Non-empty collection: log the dashboard URL and leave the in-memory token alone.

The token is single-process, module-level state and is never persisted, so a restart loses it. `generateRegisterToken()` uses random bytes. Because the token is published only while the collection is empty, a restart after bootstrapping mints nothing usable. Finish registration before exposing the server, and remove the rows and restart to retry. Never share the registration URL with someone who should not become an administrator.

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

The body requires `email`, `password`, `name`, and `token`. Success returns `201` with `{ id, email }`. A wrong token is `403 invalid_token`, and an already-populated collection is `403 already_bootstrapped`. The record is created through `CollectionService` with `admin: true`, so hashing and validation follow the normal auth path.

## Dashboard API and config

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/_dashboard/api/bootstrap-status` | no | Whether any superadmin exists |
| `POST` | `/_dashboard/api/register` | token | Create the first superadmin |
| `POST` | `/_dashboard/api/superadmin/create` | yes | Add another superadmin |
| `GET` | `/_dashboard/api/superadmin` | yes | List up to 500 superadmins |
| `DELETE` | `/_dashboard/api/superadmin/:id` | yes | Delete a superadmin |
| `GET` | `/_dashboard/api/config` | yes | Read the config snapshot plus live storage and email descriptions |
| `PUT` | `/_dashboard/api/config` | yes | Update editable application keys |
| `POST` | `/_dashboard/api/email/test` | yes | Send a test email to the authenticated superadmin |
| `GET` | `/_dashboard/api/crons` | yes | List cron state |
| `POST` | `/_dashboard/api/crons/:name/run` | yes | Run a cron immediately |

Auth routes take the token from `Authorization: Bearer` then the `mira_token` cookie. They verify it against `AppConfig.jwtSecret` and accept only `col === "_superadmin"`. Anything else is `401`.

`POST /_dashboard/api/superadmin/create` takes `{ email, password }`, rejects duplicates with `409 email_taken`, and returns `201` with `{ id, email }`. `DELETE /_dashboard/api/superadmin/:id` returns `204` for an unknown id and `409 last_superadmin` when one or zero remain. Success returns `204`, and downstream delete failures are swallowed.

`GET /_dashboard/api/config` returns `{ appName, applicationUrl, port, values, editable, readOnly, secret, storage, email }`. `values` drops `cron_state` and the legacy S3 and email keys. `storage` is the live `FileStorage.describe()` result (local directory or S3 endpoint, bucket, and region), and `email` is the live `EmailService.describe()` result (transport, host, port, TLS, From, and auth presence); neither contains credentials. `editable` is only `app_name`, `application_url`, `port`, and `log_retention_days`. `readOnly` holds `jwt_secret`, and `secret` names `jwt_secret`. Config writes cannot change `jwt_secret`, so they cannot silently invalidate every session, but the value is still returned to authenticated superadmins.

`PUT /_dashboard/api/config` accepts `{ values: Record<string, string> }`. Any key outside the allowlist rejects the whole request with `400 not_editable`. Accepted keys upsert into `_config`, but the running process keeps resolved values, so changes apply after restart. S3 and email backends are selected in code with `.storage(...)` and `.email(...)`, not from this API.

`POST /_dashboard/api/email/test` sends to the authenticated superadmin's own address only. It returns `503 email_not_configured` when no transport is configured and `502 email_unavailable` when delivery fails. The five-per-hour per-superadmin limit returns `429 rate_limited` with `retryAfterSeconds` and `Retry-After`; a shared send-budget block looks the same to the UI. The settings page exposes this as a separate Email diagnostics card and shows the remaining wait.

The login page also handles the auth-email flows when the `_superadmin` collection enables them. It accepts `authWithPassword`'s `otpRequired` challenge, offers a passwordless code request when advertised by `GET /api/collections/_superadmin/auth-config`, and links to the public `/forgot-password` and `/_dashboard/reset-password` pages. Login alerts use the same SMTP transport when `loginAlerts` is true. See [Email](/docs/email/) for transport setup.

`GET /_dashboard/api/crons` returns every cron's state with ISO dates and errors normalised to strings or `null`. `POST /_dashboard/api/crons/:name/run` calls `runNow(name)`, returning `204` on success and `404` for an unknown name. Last-run state persists across restarts, but live status starts as standby on boot.

## Connect sheet and generated snippets

Each collection page has a Connect action that builds copyable snippets and a TypeScript file from the live schema. Open a collection from the dashboard, choose Connect, and switch between the SDK, raw `fetch`, and generated-types tabs. The logic is plain functions in the plugin package, testable without a browser.

`generateCollectionFile(schemas, options?)` emits a client-side `mira.generated.ts` module with collection definitions, `PostsRecord` / `PostsCreate` / `PostsUpdate` aliases, and a `collections` map. Its header marks it as client-only: it carries collection and field definitions but not server rules or indexes. It orders collections dependency-first by relation target with a cycle fallback, skips system fields, keeps non-system hidden fields as `{ hidden: true }`, appends `.view()` inside view collections, and escapes view SQL. It imports only used symbols from `@gettersethya/mira-client`. A missing relation target downgrades to text with a comment.

`resolveSubset(schemas, rootName)` returns the root plus the transitive closure of its relation targets, dependency-first. `pascalCase(name)` produces deterministic identifiers and prefixes a leading digit with `_`.

`sdkSections`, `fetchSections`, and `curlSections` cover reads, auth, and writes. View collections get list/getOne plus a read-only note and no mutations. Auth create bodies include `email`, `password`, and `passwordConfirm`. Install commands come from `installCommand(manager, packages)` for `pnpm`, `npm`, `yarn`, or `bun`; `npm` uses `install` and the others `add`.

## Continue

- [Hooks](/docs/hooks/): observe or rewrite the requests the dashboard sends.
- [Cron](/docs/cron/): schedule jobs and read their state in the dashboard.
- [Security and deployment](/docs/operations/security/): treat a superadmin token as a root credential.
- [HTTP API and files](/docs/reference/http-api/): look up the dashboard routes alongside the rest of the HTTP surface.
