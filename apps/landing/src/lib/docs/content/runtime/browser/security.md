Treat the browser origin as the trust boundary for a local-first in-tab backend. Same-origin script can reach the database, the files, and the signing secret, so start from what Mira does not defend against.

## At a glance

- The page, the request worker (and the SQLite worker in OPFS mode), the database, and the JWT signing secret share one origin, with the secret in the `_config` table next to the data. [Security model](#security-model)
- A bearer token in page memory and a password before submit are both visible to XSS, and there is no `HttpOnly` protection.

## Security model

```text
Page + request worker (+ SQLite worker) + database + JWT secret = one origin
XSS in the origin can call the bridge, read the store, and mint tokens
Rules guard app logic; they do not sandbox the device user
```

The in-tab backend is a local-first runtime: the device user owns the data, and the origin is the trust boundary. It is not a multi-tenant server, and it does not defend the user from code running in the same origin.

- **XSS.** Any script in the origin can call the same bridge, read the OPFS database or the IndexedDB store, and mint a token with the stored secret. Memory presets keep the data in worker memory, where the same script can reach it through the bridge.
- **Signing secret.** Reading `_config` is enough to mint a token for any user. The password is not a barrier once the origin is compromised.
- **Password.** XSS can read the password in the page before it is submitted. TLS protects it in transit, not from script on the page.
- **Database.** Script in the origin can read, change, or delete the durable stores directly, not only through the collection routes.
- Rules and auth guard the app's own logic, not the device user: the runtime does not sandbox the device user, and on a shared device it does not isolate users from each other.

Show a persistent banner: local-first in-tab runtime, the origin is the trust boundary, do not load untrusted scripts. This slice is for local-first apps, docs playgrounds, and test harnesses.

## Threat model

- **Same-origin script** is the main threat. The page, the workers, and the backend share one origin, so a compromised dependency, injected script, or compromised app user who can get script into the page has the same access as the app itself.
- **Another app user** can author a record. A higher-privileged user with the view rule can display it on the same app origin, so the rendering contract for untrusted bytes is part of the feature: never render user bytes as HTML (`innerHTML`, an `iframe`, `window.open`, or top-level navigation), render allowed images only in an `img` element, text with `textContent`, and every other type through a download anchor. The library does not sanitize bytes.
- **Cross-origin frames and openers** cannot read this origin's DOM or storage. The bridge is a `MessagePort` created by the page, so there is no window-level message listener another origin could drive. A hostile opener can still navigate the tab, but that does not read this origin's data.
- **Shared device.** The runtime does not isolate users from each other on one device. Local-first data stays on that device and in that origin profile.
- **Session.** The bearer token lives in page memory, so a reload loses the session unless the app logs in again, and any script in the origin can read it while the tab is open.

## CSP and hosting

```text
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; connect-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'
```

Send this policy on the document response. `worker-src 'self'` allows the module workers. `wasm-unsafe-eval` permits the WASM instance used by SQLite. Do not add `unsafe-eval`: the in-tab backend does not run `new Function`, and the schema compiler stays off. Use external CSS; the policy above does not allow inline styles.

No COOP or COEP header is required. Do not turn on cross-origin isolation just for this slice. Serve from HTTPS or localhost, send the policy on the document response, and keep the WASM files same-origin. A `file://` page is unsupported because OPFS and Web Crypto need a secure context. For versioned immutable caching of those files, follow the hosting contract on the [Browser setup](/docs/runtime/browser/setup/) page.

## Isolation options

None of the storage options removes the same-origin exposure:

- **Storage Buckets.** Buckets separate OPFS, IndexedDB, and expiry per name, but the page can list, reopen, read, and delete any of them. The probe saw the same origin quota for a bucket, so use buckets for organization and eviction, not isolation.
- **Partitioned origins.** Storage partitioning separates third-party embeds by top-level site. This slice does not rely on it, and it does nothing against XSS in the app's own page, where the page and its workers share one origin.
- **Separate origin.** Serving the backend from another origin through a cross-origin iframe is the only real boundary: XSS cannot read the database or the signing secret. The page can still call the API as the user, so it remains a confused deputy, and it needs a second origin.

The recommendation is to keep the local-first model: the origin is the trust boundary. A deployment that must protect data from page XSS, such as a hosted or multi-user app, should move the backend to its own origin as a follow-up.

## Continue

- [Browser runtime](/docs/runtime/browser/): what the in-tab backend is, its architecture, and its limits.
- [Browser setup](/docs/runtime/browser/setup/): workers, WASM assets, and the versioned hosting contract.
- [Browser storage](/docs/runtime/browser/storage/): quotas, eviction detection, and Reset inside the same origin.
