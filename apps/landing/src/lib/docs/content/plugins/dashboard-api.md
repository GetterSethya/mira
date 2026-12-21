The dashboard plugin mounts a management API under `/_dashboard/api/`: registration, superadmins, config, email test, crons, and generated client snippets.

## Routes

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

## Auth

Auth routes take the token from `Authorization: Bearer` then the `mira_token` cookie. They verify it against `AppConfig.jwtSecret` and accept only `col === "_superadmin"`. Anything else is `401`.

## Superadmins

`POST /_dashboard/api/register` takes `{ email, password, name, token }`. A missing or non-string `token` field returns `400 bad_request`; an empty stored token, empty supplied token, or mismatch returns `403 invalid_token` before the bootstrap query; an existing superadmin returns `403 already_bootstrapped`; a bootstrap lookup failure propagates without creating a record; success returns `201` with `{ id, email }`. `serve()` arms the token through `onBootstrap`; an embedder using `buildWebHandler()` calls `setRegisterToken(generateRegisterToken())` from `@gettersethya/mira-dashboard` before registration. The token stays stored after success until process restart.

`POST /_dashboard/api/superadmin/create` takes `{ email, password }`, rejects duplicates with `409 email_taken`, and returns `201` with `{ id, email }`.

`DELETE /_dashboard/api/superadmin/:id` returns `204` when more than one superadmin remains. With one or zero remaining it returns `409 last_superadmin` for any id. Downstream delete failures are swallowed.

## Config

`GET /_dashboard/api/config` returns `{ appName, applicationUrl, port, values, editable, readOnly, secret, storage, email }`. `values` drops `cron_state` and the legacy S3 and email keys.

`storage` is the live `FileStorage.describe()` result (local directory or S3 endpoint, bucket, and region). `email` is the live `EmailService.describe()` result (transport, host, port, TLS, From, and auth presence). Neither contains credentials.

`editable` is only `app_name`, `application_url`, `port`, and `log_retention_days`. `readOnly` holds `jwt_secret`, and `secret` names `jwt_secret`. Config writes cannot change `jwt_secret`, so they cannot silently invalidate every session, but the value is still returned to authenticated superadmins.

`PUT /_dashboard/api/config` accepts `{ values: Record<string, string> }`. Any key outside the allowlist rejects the whole request with `400 not_editable`. Accepted keys upsert into `_config`, but the running process keeps resolved values, so changes apply after restart. S3 and email backends are selected in code with `.storage(...)` and `.email(...)`, not from this API.

## Email test

`POST /_dashboard/api/email/test` sends to the authenticated superadmin's own address only.

- `202`: accepted, with `{ ok: true }`.
- `400 no_email`: the superadmin record has no email address.
- `403 forbidden`: the body `to` differs from the superadmin's address.
- `503 email_not_configured`: no transport is configured.
- `503 rate_limit_unavailable`: the limiter store is down.
- `502 email_unavailable`: delivery fails.
- `429 rate_limited`: the five-per-hour per-superadmin limit, with `retryAfterSeconds` and `Retry-After`. A shared send-budget block looks the same to the UI.

The settings page exposes this as a separate Email diagnostics card and shows the remaining wait.

## Template preview

The collection schema dialog includes an email tab for auth collections. It reads `GET /_dashboard/api/email/templates?collection=<name>` with superadmin session auth and shows all six effective templates with a `source` badge (`builtin`, `global`, or `collection`), the subject, the plain text, and the HTML source.

The preview uses fixed sentinel inputs (`user@example.invalid`, `203.0.113.10`, sample tokens, and a fixed timestamp), never live challenge data. It returns no recipient, no live reset link, and no SMTP configuration, and it works while the transport is disabled. The response `transportEnabled` flag tells the UI whether mail can actually be sent. HTML is displayed as escaped source text, never rendered.

Settings, then App, shows the live storage and email descriptions read-only. There are no editable SMTP fields in the dashboard. Change the builder and restart.

## Crons

`GET /_dashboard/api/crons` returns every cron's state with ISO dates and errors normalised to strings or `null`. `POST /_dashboard/api/crons/:name/run` calls `runNow(name)`, returning `204` on success and `404` for an unknown name. Last-run state persists across restarts, but live status starts as standby on boot.

## Connect sheet generation

Each collection page has a Connect action that builds copyable snippets and a TypeScript file from the live schema. The logic is plain functions in the plugin package, testable without a browser.

`generateCollectionFile(schemas, options?)` emits a client-side `mira.generated.ts` module with collection definitions, `PostsRecord` / `PostsCreate` / `PostsUpdate` aliases, and a `collections` map. Its header marks it as client-only: it carries collection and field definitions but not server rules or indexes.

It orders collections dependency-first by relation target with a cycle fallback, skips system fields, keeps non-system hidden fields as `{ hidden: true }`, appends `.view()` inside view collections, and escapes view SQL. It imports only used symbols from `@gettersethya/mira-client`. A missing relation target downgrades to text with a comment.

`resolveSubset(schemas, rootName)` returns the root plus the transitive closure of its relation targets, dependency-first. `pascalCase(name)` produces deterministic identifiers and prefixes a leading digit with `_`.

`sdkSections`, `fetchSections`, and `curlSections` cover reads, auth, and writes. View collections get list/getOne plus a read-only note and no mutations. Auth create bodies include `email`, `password`, and `passwordConfirm`. Install commands come from `installCommand(manager, packages)` for `pnpm`, `npm`, `yarn`, or `bun`; `npm` uses `install` and the others `add`.
