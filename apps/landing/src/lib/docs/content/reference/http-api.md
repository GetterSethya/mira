Every Mira collection gets a generated REST surface, plus shared auth, file, schema, and telemetry routes that enforce the action's rule before touching data. Use this page to look up a route, a status code, an upload limit, or a file rule.

## Route table

| Method | Path | Purpose | Success |
|---|---|---|---|
| `GET` | `/api/collections/:name` | List records | `200` |
| `POST` | `/api/collections/:name` | Create a record (JSON or multipart) | `201` |
| `POST` | `/api/collections/:name/bulk` | Create records in one transaction | `201` |
| `PATCH` | `/api/collections/:name/bulk` | Update records in one transaction | `200` |
| `DELETE` | `/api/collections/:name/bulk` | Delete records in one transaction | `200` |
| `GET` | `/api/collections/:name/:id` | View one record | `200` |
| `PATCH` | `/api/collections/:name/:id` | Update a record | `200` |
| `DELETE` | `/api/collections/:name/:id` | Delete a record | `204` |
| `POST` | `/api/collections/:name/auth-with-password` | Log in. May return an OTP challenge | `200` |
| `POST` | `/api/collections/:name/auth-with-password/verify-otp` | Complete login OTP | `200` |
| `POST` | `/api/collections/:name/auth-with-password/resend-otp` | Reissue login OTP | `202` |
| `POST` | `/api/collections/:name/auth-with-otp/request` | Request a passwordless code | `202` |
| `POST` | `/api/collections/:name/auth-with-otp` | Complete passwordless login | `200` |
| `POST` | `/api/collections/:name/verify-email/request` | Request or resend a verification code | `202` |
| `POST` | `/api/collections/:name/verify-email` | Verify an email address | `200` |
| `POST` | `/api/collections/:name/request-email-change` | Send a confirmation link to a new address | `202` |
| `POST` | `/api/collections/:name/confirm-email-change` | Complete an email change by token | `200` |
| `POST` | `/api/collections/:name/password-reset/request` | Request a reset link | `202` |
| `POST` | `/api/collections/:name/password-reset` | Complete a password reset | `200` |
| `GET` | `/api/collections/:name/auth-config` | Public auth capability flags | `200` |
| `POST` | `/api/auth/logout` | Revoke the presented token | `204` |
| `POST` | `/api/auth/logout-all` | Revoke every session for the user | `204` |
| `GET` | `/api/auth/me` | Return the authenticated record | `200` |
| `GET` | `/api/files/:collection/:id/:filename` | Serve an uploaded file | `200` |
| `POST` | `/api/files/token` | Mint a short-lived file token | `200` |
| `GET` | `/api/_schema` | Collection schema introspection | `200` |
| `GET` | `/api/_telemetry/logs` | Read persisted logs | `200` |
| `GET` | `/api/_telemetry/spans` | Read persisted spans | `200` |

Unknown collections return `404`. View collections reject create, update, and delete with `405 read_only`. Login against a non-auth collection is also `405`.

`/api/_schema` and both telemetry routes require a session belonging to a plugin-declared admin collection. An app with no admin plugin has an empty admin set, so every authenticated session gets `403`. Missing or invalid tokens get `401`.

The schema payload lists each collection's name, kind, fields, required names, indexes, auth flags, and view query. The telemetry routes accept `filter`, `after`, and `limit`, and spans also accept `traceId`; paginated results run newest-first (a `traceId` lookup returns that trace in created order) and they return `400` rather than `422` for a bad filter.

## Sessions

Send `Authorization: Bearer <token>`. If the header is absent, Mira uses the `mira_token` cookie. [Auth and sessions](/docs/core/auth/) owns credential checks, session lifetime, and token invalidation.

## List parameters

`GET /api/collections/:name` accepts one query model:

| Parameter | Accepts | Notes |
|---|---|---|
| `filter` | URL-encoded JSON `FilterNode` | ANDed with the collection's `list` rule |
| `sort` | one field name | unknown names are ignored and the default order stays |
| `order` | `asc` or `desc` | defaults to `asc`; only applies when `sort` is set |
| `select` | comma-separated field names | allowlist; unknown or hidden names are dropped |
| `expand` | comma-separated relation names | one `LEFT JOIN` per relation |
| `after` | non-negative safe integer or canonical decimal string | the opaque `seqId` cursor; pass the previous `nextCursor` back unchanged |
| `limit` | integer | defaults to `30` and is clamped to `100` |

The response is `{ items, nextCursor }`. [Querying and pagination](/docs/core/querying/) owns the full parameter table, filter semantics, cursor behavior, and caching.

### Raw filter JSON

The `filter` parameter is one JSON-encoded `FilterNode`:

- comparison: `{ "op": "eq", "field": "status", "value": "published" }`, where `op` is `eq`, `neq`, `gt`, `gte`, `lt`, or `lte`
- membership: `{ "op": "in", "field": "status", "values": ["draft", "review"] }`
- pattern: `{ "op": "like", "field": "title", "value": "%effect%" }`
- null check: `{ "op": "null", "field": "deletedAt" }` or `{ "op": "not_null", "field": "deletedAt" }`
- combinator: `{ "op": "and", "left": <node>, "right": <node> }`, and the same for `or`
- negation: `{ "op": "not", "node": <node> }`

```json
{
  "op": "and",
  "left": { "op": "eq", "field": "status", "value": "published" },
  "right": { "op": "like", "field": "title", "value": "%effect%" }
}
```

Malformed JSON or a node that does not decode returns `422`. Build the string with a JSON encoder, then percent-encode it:

```bash
curl -G "http://localhost:8080/api/collections/posts" \
  -H "Authorization: Bearer $MIRA_TOKEN" \
  --data-urlencode 'filter={"op":"eq","field":"status","value":"published"}' \
  --data-urlencode 'sort=created' \
  --data-urlencode 'order=desc' \
  --data-urlencode 'select=id,title' \
  --data-urlencode 'limit=10'
```

`--data-urlencode` matters: an unencoded brace or quote breaks the request before the parser sees it.

## Writes and uploads

Create and update accept JSON or `multipart/form-data`; file fields go through those routes. There is no separate upload endpoint. A multipart create returns `201`; an update returns `200`.

```bash
curl -X POST http://localhost:8080/api/collections/posts \
  -H "Authorization: Bearer $MIRA_TOKEN" \
  -F 'title=Hello from curl' \
  -F 'cover=@./cover.png'
```

Files are stored as `<uuid>.<extension>` (or `.bin`), and a failed upload deletes every allocated key. On the browser backend the extension comes from the validated upload MIME, not the client filename, so an `image/png` upload named `x.html` still serves as `image/png`.

Multipart limits are fixed:

- Budget: `min(64 MiB, maxUploadBytes, 1 MiB overhead + Σ x-maxSize)`, defaulting each file field to 8 MiB. The browser backend sets `maxUploadBytes` to 9 MiB; the server build leaves it unset.
- At most 64 parts. Non-file fields cap at 64 KiB.
- JSON `Content-Length` over 32 MiB is rejected before reading.

Over-budget or too many parts returns `413`. A bad field, unusable part, or a file over its field limit returns `422`. A chunked JSON body without `Content-Length` is not rejected by the pre-read size check.

On the browser backend only, an OPFS quota or the 32 MiB per-app file budget returns `507 insufficient_storage`. `BrowserApp.clearFiles()` deletes the app's file namespace and reclaims the budget without clearing the database; it also deletes files that surviving records still reference.

File field constraints such as `x-maxSize`, `x-mimeTypes`, and `x-protected` are defined with the collection. [Files and uploads](/docs/core/files/) owns the field model and the storage rules.

## File serving

`GET /api/files/:collection/:id/:filename` requires a plain `filename` (no `/`, `\`, `..`, NUL) that exactly matches a file field on the record. Otherwise `404`.

Unprotected fields are served directly. Protected fields need a `token` query parameter: a 5-minute file JWT whose `filecol` matches the collection, plus a passing `view` rule. Missing, invalid, or cross-collection tokens return `403`, as does a collection without a view rule. Admin-collection tokens bypass the rule.

Mint a file token for the current session:

```bash
curl -X POST http://localhost:8080/api/files/token \
  -H "Authorization: Bearer $MIRA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"collection":"posts"}'
```

The response is `{ token, expiresAt }`. The request needs a live session, and the issuer record must still exist. A missing body or `collection` field returns `422`; an unknown collection returns `404`. Set `MIRA_TOKEN` from the login response and use the returned file token as `FILE_TOKEN`.

Add `thumb` for a resized variant, for example `?token=$FILE_TOKEN&thumb=200x200t`. Specs are `WxH`, `WxHt` (cover), `WxHb` (contain), and `WxHf` (fill). Unknown specs serve the original. Results cache at `_thumbs/<filename>/<spec>`, and resize failures fall back to the original.

## Status codes

Domain errors map to a fixed set of responses:

| Status | Cause |
|---|---|
| `400` | Bad telemetry filter or query parameter |
| `401` | Missing or invalid session where an admin session is required |
| `403` | Rule denial, failed credentials, missing or invalid file token |
| `404` | Record, collection, file, or route target not found |
| `405` | Write against a view collection, or login against a non-auth collection |
| `409` | Email change target became taken in the meantime |
| `413` | JSON body, multipart budget, or part count over its limit |
| `422` | Schema validation failure, malformed JSON, bad filter, bad multipart field, a file over its own field limit, or an unchanged email change |
| `429` | Auth email request/cooldown limit (`rate_limited`) or an exhausted OTP attempt budget (`too_many_attempts`). Includes `retryAfterSeconds` and `Retry-After` |
| `500` | SQL error or an unexpected defect |
| `502` | Storage backend failure, or a dashboard test email the transport rejected |
| `503` | `email_not_configured`, `email_unavailable`, or `rate_limit_unavailable` |
| `507` | Browser OPFS quota or per-app file budget exhausted (`insufficient_storage`) |

Errors are JSON with an `error` string and, where useful, `message`, `issues`, `retryAfterSeconds`, or `scope`. CORS headers appear on errors too.

The default CORS config exposes `Retry-After`. A custom config must list it in `exposedHeaders` for browser clients to read the header. Collection and auth handlers emit server spans and annotate auth results as `anonymous`, `invalid_token`, or `authenticated`; file and logout routes are not guaranteed to carry the same annotations.
