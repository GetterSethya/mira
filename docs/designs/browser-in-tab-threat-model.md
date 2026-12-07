# Browser In-Tab Threat Model and Storage Isolation (#112)

- **Author:** Getter Sethya
- **Status:** Recorded security limit
- **Date:** 2026-12-07
- **Issue:** [#112](https://github.com/GetterSethya/mira/issues/112)
- **Parent:** [#39](https://github.com/GetterSethya/mira/issues/39)
- **Related:** [#32](https://github.com/GetterSethya/mira/issues/32), [#90](https://github.com/GetterSethya/mira/issues/90), [#92](https://github.com/GetterSethya/mira/issues/92), [#108](https://github.com/GetterSethya/mira/issues/108), [#109](https://github.com/GetterSethya/mira/issues/109), [#111](https://github.com/GetterSethya/mira/issues/111)
- **Evidence:** `.egm/browser-threat-model-2026-12-07/` (local-only, gitignored) holds the draft, the isolation spike, and the raw probe output. The spike results are summarized inline below.

--------------------------------------------------------------------------------

## Overview

The browser runtime is a local-first in-tab backend, not a multi-tenant
server. The page, the request worker, the SQLite worker in OPFS mode, the
database, and the JWT signing secret share one origin. The origin is the trust
boundary: the runtime cannot distinguish code in it from the device user, who
controls the data. This record states the threat model, lists what each asset
exposes, and evaluates the three isolation options in the issue: Storage
Buckets, partitioned origins, and a separate origin.

The conclusion: none of the storage options is a boundary inside the origin. A
separate origin is the only real boundary, and it is a follow-up for
deployments that need one, not part of the local-first default.

## Assets and actors

Assets:

- The SQLite WASM database in OPFS, the PGlite store in IndexedDB, or a memory
  preset's in-worker data.
- The uploaded file bytes under `files/<appId>/`.
- The JWT signing secret in the `_config` table next to the data.
- The bearer token held in page memory.
- The user's password while it is typed and sent to the login route.
- Telemetry rows in the same database.

Actors:

- **Same-origin script.** An XSS payload, a malicious dependency, a browser
  extension with page access, or any script the page loads. It runs with the
  page's full origin privileges.
- **The device user.** Owns the browser profile and can read anything the
  origin stored, or open devtools.
- **Another app user.** Can author records. A privileged viewer can render them
  on the same origin, which is why untrusted bytes follow the safe-rendering
  contract.
- **A cross-origin attacker.** A page or frame on another origin.

## Exposure

| Asset | Same-origin script | Device user | Another app user | Cross-origin attacker |
|---|---|---|---|---|
| Database (OPFS or IndexedDB) | Read, write, delete | Read, write, delete | Only through rules | No |
| Database (memory) | Read, write through the bridge | Read, write through the bridge | Only through rules | No |
| File bytes | Read, write, delete | Read, write, delete | Through the view rule and a short-lived file token | No |
| Signing secret | Read and mint any token | Read | No | No |
| Bearer token | Read while in memory | Read | No | No |
| Password | Read in the page before submission | Read | No | No |
| Telemetry | Read, write | Read, write | No | No |

- The bridge is a `MessagePort` the page creates. There is no `window` message
  listener, so a cross-origin frame or opener cannot drive the backend, though
  an opener can still navigate the tab.
- Clickjacking: another origin must not be able to frame the app and trick the
  user into destructive UI. The in-tab page requires `frame-ancestors 'none'`.
  The separate-origin follow-up reverses this: the backend origin must permit
  the app origin.
- Rules and auth guard the app's own logic: who may read or write a record
  through the API. The device user owns the data and is not an attacker the
  runtime sandboxes, so they do not isolate users from each other on a shared
  device. They cannot defend against script that already runs in the origin.
- `allowPublicOrigin` and the hostname check are accident guards, not
  boundaries.
- The bearer token has no `HttpOnly` protection because a synthetic `Response`
  cannot set the cookie. XSS can read it, and the signing secret is worse: it
  can mint a token without the password.

The supported posture is local-first: the device user owns the data, and the
origin is the trust boundary. Use it for single-user data on a device you
control, with only scripts you trust in the origin. The page shows a persistent
banner saying so.

## Isolation options

### 1. Storage Buckets

The Storage Buckets API lets one origin keep several named buckets, each with
its own OPFS directory, IndexedDB factory, Cache storage, an `estimate()` view of
the shared origin quota, and an expiration policy.

Spike result (Chrome 158): a bucket is isolated from the default bucket for
data, but the page can list every bucket, reopen any of them by name, read their
contents, and delete them. The result is summarized above; raw output is in the
local-only `.egm/browser-threat-model-2026-12-07/spikes/`.

- **Boundary gained:** none against same-origin script. Cookies and
  `localStorage` are not bucketed at all; the in-tab backend uses bearer auth,
  not cookies, but a host page may store other state there.
- **Real use:** separate organization and eviction for the database, files, and
  telemetry, and `setExpires` for temporary data. The probe reported the same
  origin quota for a bucket, so do not promise separate quota.
- **Recommendation:** do not present it as isolation. It is an organizational
  and eviction tool. No security follow-up.

### 2. Partitioned origins

The web platform's storage partitioning keys third-party storage by the
top-level site, so an embedded frame from another site is meant to get a
separate partition per embedder. It exists to stop cross-site tracking, not to
separate a page from its own workers.

Spike result: in the headless Chrome 158 harness, a `b.test` iframe inside
`a.test` could still read and write the top-level `b.test` OPFS and IndexedDB
data. The platform documents storage partitioning as tracking protection, but
API coverage varies by browser and version. This harness observed none for
OPFS or IndexedDB, so the probe neither confirms nor refutes production
partitioning, and the app does not rely on it for security either way.

Partitioning cannot help against XSS in the app's own page: the page and its
workers are first-party on one origin and share one partition.

- **Boundary intended:** the platform aims to isolate cross-site embeds, but
  this harness observed none and this app does not rely on it. It gives no
  boundary against same-origin code.
- **Recommendation:** no. Related mechanisms (`Origin-Agent-Cluster`,
  COOP/COEP cross-origin isolation) address Spectre-style side channels and
  window isolation, not same-origin storage access. They are not a substitute
  for this limit.

### 3. Separate origin

Serve the backend (the worker, database, and signing secret) from a different
origin than the page that renders app content. A dedicated worker must be
same-origin with its document, so this means a host document on the second
origin that the user-facing page embeds in a cross-origin iframe, with a
`postMessage` channel between page and backend. Moving the whole app, including
the rendering page, to one second origin gains nothing: page and backend would
still share an origin.

- **Boundary gained:** a real same-origin-policy boundary. XSS in the page
  cannot read the database or the signing secret, cannot mint a token directly,
  and cannot delete the store.
- **What it does not fix:** the page still holds a channel to the backend, so
  XSS can call the API as the signed-in user (a confused deputy). The backend
  iframe must validate `event.origin` on every message, scope `frame-ancestors`
  to the app origin, avoid `document.domain` relaxation, and keep the bearer
  token inside the iframe; otherwise a hostile page with a window handle can
  drive it and read the token. It also needs a second HTTPS origin with its own
  CSP, which the in-tab backend does not have, and it complicates the file and
  token flows.
- **Recommendation:** the only option that is a genuine boundary. Record it as
  a follow-up for a hosted deployment, not for the local-first default.

## Recommendation

1. Keep the local-first model: the device user owns the data, and the origin is
   the trust boundary. The banner says so.
2. Do not advertise Storage Buckets or partitioned origins as isolation. Use
   buckets only for organization and eviction if a need appears.
3. If a deployment must protect data from page XSS, for example a hosted or
   multi-user app, open a follow-up to host the backend on its own origin behind
   a cross-origin iframe, and document the confused-deputy limit. The first step
   is a spike proving a cross-origin iframe can host the request worker and move
   page-to-backend messaging to a page-to-iframe `postMessage` channel.
   The constraints are a second HTTPS origin, a `postMessage` channel, and the
   file and token flows. The backend origin must send a CSP that allows its
   worker and WASM, and a `frame-ancestors` policy that permits the host page
   origin; the guide's tested `frame-ancestors 'none'` cannot be reused. The
   acceptance test has parts: (a) XSS in the page has no direct handle on the
   signing secret, OPFS, or IndexedDB; (b) XSS can reach data only through the
   authenticated API, which is the documented confused-deputy limit; (c) XSS
   cannot mint an arbitrary session JWT directly from the signing secret, and
   cannot delete the OPFS or IndexedDB store directly. API-issued file tokens
   and API deletes remain reachable through the authenticated backend, as
   documented. The iframe channel must expose only authenticated HTTP
   requests. Host-level operations such as `clearFiles`, telemetry reads, and
   reset or eviction need an explicit user-authorized message or must move
   inside the iframe, and reset/eviction ownership is part of the follow-up. The
   test asserts no unauthenticated host operation is reachable. Login must run
   its password or passkey ceremony inside the backend iframe; a one-time
   exchange may carry only a short-lived single-use code, never credentials, so
   the page never receives the session bearer token. The test also asserts XSS
   cannot obtain it, or the gap is recorded as a limit. Add a negative check for
   direct storage access so the gate is testable.

## Limits

- The spike ran in headless Chrome 158 through Playwright. Browser behavior for
  partitioning can change, and the docs state the principle, not a version.
- A browser extension with page access, or the device user, is outside every
  option here.
- The in-tab backend is local-first. This record documents the trust boundary;
  it does not promise isolation from same-origin script.
