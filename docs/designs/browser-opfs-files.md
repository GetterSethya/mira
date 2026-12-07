# Browser OPFS File Storage and File Routes (#90)

- **Author:** Getter Sethya
- **Status:** Approved
- **Date:** 2026-12-04
- **Issue:** [#90](https://github.com/GetterSethya/mira/issues/90)
- **Parent:** [#32](https://github.com/GetterSethya/mira/issues/32)
- **Scope amendment:** this design moves file uploads into the in-tab browser backend. `docs/designs/browser-runtime-scope.md` excluded them from v1; that document gets a superseded-by-#90 banner for files.
- **Evidence:** the local EGM artifact directory `.egm/browser-opfs-files-2026-12-04/` holds the concepts brief, the spike report, and the review reports. They are not committed; the measurements they produced are summarized here.

> **Superseded for multiple apps per origin (#111).** Lines below that keep one app per origin are replaced by [`docs/designs/browser-multi-app-origin.md`](./browser-multi-app-origin.md).

## Overview

The in-tab browser backend runs a Mira app inside one Chromium tab. A dedicated request worker serves the generated HTTP routes; a dedicated SQLite worker owns the OPFS database. The backend currently refuses every file operation: `BrowserStorage` dies with a `FileStorageError`, `createBrowserApp` rejects any collection with a file field, and the router mounts no `/api/files/*` route.

This design makes file storage real in that backend. Files live in the browser's Origin Private File System (OPFS) under `files/<appId>/`, next to the SQLite driver's `opfs/` directory. A record stores the bare generated key, such as `4f1c….png`. The browser storage resolves that key under the app namespace. The existing record-addressed file routes serve the bytes, protected files keep the five-minute file token and view rule, and the page receives bytes through the existing page-to-worker bridge.

The browser database can also run in memory. A memory database uses an in-memory file tree, so rows and files share one lifetime and a reload cannot leave OPFS bytes without records. OPFS is used only when the database is OPFS-backed.

This is a scope amendment to [#32](https://github.com/GetterSethya/mira/issues/32). The #32 record excluded file uploads from v1 and said they did not need a sub-issue. #90 is that sub-issue. The platform spikes show OPFS file access works in the request worker next to the SQLite pool, the bridge can carry binary bodies, and the handler seam already parses multipart. The old document is marked superseded for files.

The security position does not change. There is no boundary against same-origin code or the device user. Rules, file tokens, and view rules guard the application's own logic. They do not isolate users on a shared device. A record authored by one app user can still be displayed to another app user with the view rule, so the rendering rules in this design are part of the feature, not decoration.

## The Problem

A browser app that wants an avatar, attachment, or image has no way to store or serve it. The failure is not a missing convenience. A collection with `Field.file()` cannot boot, and the file routes are deliberately unmounted. A developer must give up the in-tab backend or run a real server.

The hard parts are not writing bytes. They are serving bytes without a network origin, parsing uploads inside the bridge, authenticating protected files, enforcing limits, keeping the file namespace separate from the SQLite database, mapping quota, and cleaning up across two stores that cannot share a transaction.

The spikes answered four platform questions. The spike IDs are local to this document; they are not the #32 S0-S9 spikes. "Amazon S3" below is the storage service, not a spike.

| Spike | Question | Observed |
|---|---|---|
| Spike 1 | Can the request worker use OPFS while SQLite owns its pool? | Yes. `files/` and `opfs/` coexist, bytes survive reload, and `getDirectory()` hangs when called at module top level. |
| Spike 2 | Does the bridge carry binary and multipart bodies? | Yes, in both directions. The 10 MiB cap is enforced. |
| Spike 2b | Does a `text/plain` response keep its bytes? | No. Invalid UTF-8 becomes U+FFFD, so the response path must be bytes. |
| Spike 3 | Does `toWebHandler` parse multipart and serve bytes? | Yes, with no listener. |
| Spike 4 | Is a quota failure catchable and survivable? | Yes. `QuotaExceededError` on write; the worker continues. |

Four constraints shape the plan:

- A no-op thumbnail layer alone does not remove the Photon import edge from the browser graph. The main builder must import only the no-op layer; `NodePlatform` supplies the lazy Photon layer. The browser entry must not reach the Photon module.
- The builder always needs a storage layer, even when no collection declares a file field.
- A fixed total file budget with no reclamation becomes a permanent 507 wall after one orphan. The budget ships only with the explicit `clearFiles` recovery and a per-upload usage walk.
- The browser key extension came from the client filename, so an `image/png` upload named `x.html` served as HTML. The browser extension now comes from the validated MIME type. A Blob URL is used only as an `<img>` source or a download anchor, never as a page navigation.

## Goals

1. A browser app with a file field and an OPFS database uploads a multipart file, reads it back through the bridge, lists it, and deletes it.
2. The same app reloads and reads the same bytes, and the record still points at the same key.
3. A file uploaded in memory database mode round-trips within the session. After a reload, the record and the file are both gone; memory mode never writes OPFS files.
4. A protected file download without a session or file token returns 403. A valid token returns the bytes. Protected fields require bearer auth and a view rule.
5. An upload over the effective collection budget or the browser file limit returns 413 before the record is committed, and no partial key remains.
6. A write that hits the OPFS quota or the per-app file budget returns a typed `FileStorageError` with a quota marker (HTTP 507), leaves no partial key, and the worker keeps serving. The app can clear its file namespace to reclaim the budget without clearing the database.
7. A single-record delete deletes the file keys it references. A single-record update deletes the replaced key. A multipart create/update rejected before the row write (rule, validation, auth, not-found, or read-only) deletes the keys it uploaded; a post-write failure, interruption, or timeout leaves them as an orphan rather than deleting a committed record's bytes. A bulk update or delete that fails partway leaves its files readable until the record outcome is known.
8. Text, JSON, and binary bodies are byte-identical through the bridge in both directions, for the content types the bridge oracle generates.
9. The browser source does not import the Photon thumbnail module, and the example request-worker bundle contains no `@cf-wasm/photon`, `files-sdk`, `nodemailer`, or `node:` specifier.
10. Untrusted bytes are never rendered as HTML. Images display in `<img>`, text displays with `textContent`, and the only Blob URL uses are an `<img>` source and a download anchor; the page never uses a Blob URL as a page navigation, frame, or `window.open` target.
11. An oracle owns the `FileStorage` policy laws and the bridge byte-fidelity law; unit tests cover the factory, the adapters, the route cleanup, and the bulk path.

## Non-Goals

- Amazon S3 or any remote storage in the browser.
- Thumbnails and image transforms. `?thumb=` is ignored and the browser platform supplies a no-op thumbnail service.
- A background sweeper, boot-time reconciliation, or automatic reclamation. #92 ships the eviction marker, warning, and Reset; usage display and automatic reclamation remain follow-ups. #90 ships a per-app file budget and an explicit `clearFiles` recovery.
- Cross-tab writes, a second Mira app on one origin, or multi-app isolation. One app owns one origin.
- Export or import of OPFS bytes with the database.
- Firefox and Safari. Chromium is the tested host.
- Files above the browser upload ceiling or the 10 MiB bridge cap.
- A background orphan sweeper or a boot-time reconciliation.
- A Service Worker route, a blob URL as the stored value, or a fetchable `url()`.
- Transactional cleanup across SQLite and OPFS.
- Content-addressed storage or inline SQLite BLOBs.
- Validating that a JSON body's file-field string refers to an existing key. JSON writes keep the server's current trust rule.
- Storing a MIME metadata sidecar. In the browser, the served type is derived from the key extension, which is derived from the validated upload type; the server keeps the sanitized original extension.

## Decisions

These are the design decisions. The 32 MiB file budget ships with the explicit `clearFiles` recovery. #92 ships the eviction marker, warning, Reset, and `files/<appId>/` clearing; usage reporting and automatic reclamation remain a follow-up.

| Decision | Rule | Consequence |
|---|---|---|
| File gate | Infer file support from `hasFileFields`. There is no public `files: true` option. | One fact decides the fields, the routes, the tree, and the thumbnail default. A test can force the router feature through the internal builder. |
| Storage host | OPFS lives in the request worker. The SQLite worker keeps its driver protocol. | No third worker or second bridge. A future file worker can replace the tree adapter. |
| Memory mode | A memory database uses an in-memory tree. | Files die with the rows. No OPFS writes without an OPFS database. |
| Module split | `src/storage/file-store.ts` is the DOM-free policy; `src/storage/memory-tree.ts` is the DOM-free Map tree; `src/browser/storage.ts` is the factory; `src/browser/opfs-tree.ts` is the OPFS adapter. | The policy and memory tree are shared and testable in Node; the OPFS adapter and page path are e2e. The shared barrel does not export them. |
| Upload limit | One ceiling, `maxUploadBytes`, default 9 MiB. The effective request budget is `min(64 MiB, ceiling, 1 MiB + Σ per-file max)`. | A schema whose sum cannot fit the ceiling is rejected at boot. The worker owns enforcement; the page preflights the ceiling. |
| Total file budget | A per-app cap, `maxStoreBytes`, default 32 MiB. The effective cap is the smaller of that value and one quarter of the reported origin quota when `estimate()` returns one. Usage is measured by walking `files/<appId>/` before each upload. `BrowserApp.clearFiles()` deletes the app's file namespace and resets usage. | The cap reduces the chance that a burst of uploads starves SQLite; it is a policy cap, not a reservation. A small origin can still be exhausted, and the residual is accepted until a reclamation follow-up. The 507 reason names `clearFiles`, which deletes referenced files too. |
| Download identity | The record stores the key. The page resolves `buildFileUrl(collection, id, filename, token?)` (or `BrowserClient.fetchFile`) through the bridge. `BrowserStorage.url(key)` returns the key and is not fetchable. | Four names stay distinct: storage key, record filename, route URL, storage identifier. |
| Thumbnail backend | The main builder uses the no-op layer when no collection has a file field. When a collection has a file field, it uses the platform layer: `NodePlatform` supplies lazy Photon, `BunPlatform` supplies its native layer, `BrowserPlatform` supplies the no-op. `app.ts` imports only the no-op; it never imports Photon. | The browser source graph does not reach Photon. A Node app with no file field still avoids the Photon cost. A custom platform that omitted `thumbnailLayer` gets the no-op when a file field exists. |
| Key extension | The browser extension comes from the validated MIME type, not the client filename; unknown types use `bin`. The server sanitizes the original extension to one alphanumeric segment and keeps the media type. | A browser `image/png` upload always serves as `image/png`; a `.html` filename cannot override the allowlist. A server upload keeps `mp4`, `mp3`, `wav`, `css`, or `js` instead of being downgraded to `bin`. |
| Active types | Browser file fields require a non-empty `mimeTypes` allowlist and may not allow `text/html`, `application/xhtml+xml`, `image/svg+xml`, `application/javascript`, `text/javascript`, `application/xml`, or `text/xml`. The browser file route also serves any of those as `application/octet-stream`. | The browser app rejects a schema that could render as HTML, SVG, JavaScript, or XML, and a key set by JSON or a custom storage call cannot serve as an active type. The server keeps its current permissive behavior. |
| Rendering | Images display in `<img>`; text displays with `textContent`; everything else downloads through an `<a download>`. Never `innerHTML`, `iframe`, `window.open`, or top-level navigation; a Blob URL is only an `<img>` source or a download anchor. | The page controls the display type. The library cannot sanitize bytes. |
| Cleanup scope | Cleanup is bound to the `svc.create`/`svc.update` effect. Parse failures stay in the parser. Post-service failures never delete. Record delete stays in the collection service. | A committed record never loses the keys this request uploaded. |
| Bulk cleanup | Bulk update/delete collect the `afterCommit` effects from `updateOne`/`deleteOne` and run them after their own `sql.withTransaction` commits. | A rolled-back bulk entry does not lose bytes. A caller that nests a bulk method inside a wider transaction is outside the guarantee. This is a shared correctness fix, not oracle-owned. |
| Eviction | #90 ships the storage, the budget, and `clearFiles` as the file-side recovery. #92 ships the eviction marker, warning, and Reset, and Reset deletes `files/<appId>/`. File usage display remains a follow-up. | A crash orphan consumes the budget until `clearFiles` and shared origin quota until the origin is cleared or reclamation ships. |

## Critical User Journeys

### CUJ 1: upload and read a file

- **Given:** a browser app with `posts.attachment: Field.file({ mimeTypes: ["image/png", "text/plain"] })`, an OPFS database, and a signed-in user with a view rule.
- **When:** the page posts a multipart create with a title and an attachment.
- **Then:** the response is 201, the record stores the bare key, `BrowserClient.fetchFile("posts", id, key, { token })` returns the same bytes, and the page displays an image in `<img>` or text with `textContent`.

### CUJ 2: reload

- **Given:** the CUJ 1 record and bytes in OPFS.
- **When:** the page reloads and signs in again.
- **Then:** the record still points at the same key, the same bytes are readable, and the SQLite database still reports its rollback-journal mode.

### CUJ 3: memory mode

- **Given:** a browser app with `database: { mode: "memory" }` and a file field.
- **When:** the page uploads and reads a file, then reloads.
- **Then:** the upload and read work in the session; after reload the record and the file are both gone.

### CUJ 4: protected file

- **Given:** a record with `Field.file({ protected: true, mimeTypes: ["image/png"] })`, `auth: "bearer"`, and a view rule.
- **When:** the page requests the file with no token, then with a file token from `POST /api/files/token`.
- **Then:** the first request is 403, the second is 200 with the same bytes, and an expired or wrong-collection token is 403.

### CUJ 5: oversize upload

- **Given:** a file larger than the 8 MiB default file limit or the effective collection budget.
- **When:** the page submits it.
- **Then:** the page rejects it before building the multipart body, or the worker returns 413 when the multipart budget is crossed. The store has no partial key. The 9 MiB request-body ceiling still bounds the whole multipart body.

### CUJ 6: quota or file budget failure

- **Given:** an origin whose OPFS quota is smaller than the upload, as in a DevTools override, or a file tree at the 32 MiB `maxStoreBytes` budget.
- **When:** the page uploads.
- **Then:** the response is 507 `{ error: "insufficient_storage", reason }`, no partial key remains, and a following small upload succeeds. For the budget, `BrowserApp.clearFiles()` deletes `files/<appId>/` and the small upload succeeds without clearing the database. For the real quota, the user frees origin space or uses the Reset that ships in #92.

### CUJ 7: delete, replace, and failed write

- **Given:** a record with an attachment.
- **When:** the record is deleted, its attachment is replaced, or a multipart create is denied by a rule.
- **Then:** the old key is deleted after the row change, the replaced key is deleted after commit, and the denied create deletes the key it uploaded. A JSON body that sets a file field to an arbitrary string is not treated as an uploaded key.

### CUJ 8: bulk rollback

- **Given:** a bulk update or delete with two entries, where the second entry fails.
- **When:** the transaction rolls back.
- **Then:** the first entry's record and bytes both remain.

### CUJ 9: safe rendering

- **Given:** a file whose bytes are HTML but whose field allows only `image/png`.
- **When:** the page downloads it.
- **Then:** the key ends in `.png`, the response type is `image/png`, the page uses `<img>` and does not execute the bytes, and the field's allowlist is not bypassed by the filename.

### CUJ 10: thumbnails stay off

- **Given:** an image attachment and a `?thumb=200x200` request.
- **When:** the page downloads it.
- **Then:** the original bytes are returned; no Photon module is loaded and no thumbnail key is written.

## Technical Plan (Architecture)

### The shape

```text
Page (main thread)
  createBrowserClient
    |  MessagePort bridge
    v
Request worker
  createBrowserApp
    hasFileFields
      ├─ BrowserStorage({ appId, tree })
      │    └─ BrowserFileStore  (key contract, quota, errors)
      │         ├─ OpfsFileTree      when database.mode === "opfs"
      │         └─ MemoryFileTree    when database.mode === "memory"
      ├─ routerFeatures.files = true
      └─ buildWebHandler({ maxUploadBytes })
SQLite worker (existing)
  └─ OPFS pool under opfs/
OPFS root
  ├─ opfs/                     SQLite pool (driver-owned)
  └─ files/<appId>/            Mira file tree
       └─ <uuid>.<safeExt>     a record's file
```

The request worker hosts file storage because it already builds the app and the `FileStorage` layer, and Spike 1 observed async OPFS handles working there while the SQLite worker owns its synchronous access-handle pool. The SQLite worker keeps its driver protocol. A third worker would add a lifecycle and a bridge without a capability this change needs.

### Components and responsibilities

| Component | Owns | Does not own |
|---|---|---|
| `src/storage/file-store.ts` | Key contract, app namespace, `FileStorage` adapter, quota mapping, stream handling | DOM or OPFS calls |
| `src/browser/storage.ts` | `BrowserStorage` factory, tree selection, appId validation | File semantics |
| `src/browser/opfs-tree.ts` | Lazy OPFS root, handles, writable streams, entries | Key validation |
| `src/storage/memory-tree.ts` | The same tree port over a `Map`; DOM-free | Persistence |
| `src/storage/quota.ts` | `isQuotaError` shared by telemetry and file storage | Error mapping |
| `src/http/bridge.ts` | Byte-exact request and response codec | File semantics |
| `src/http/files.ts` | Multipart parsing, budget helper, key generation, uploaded-key tracking | Where bytes live |
| `src/http/router.ts` | Route assembly, cleanup of uploaded keys after a failed service call | Storage internals |
| `src/http/file-serve.ts` | Record lookup, token and view rule, MIME, download error mapping | Upload parsing |
| `src/browser/guards.ts` | Pure construction guards for file fields, protected fields, MIME allowlists, and the aggregate cap | DOM or file I/O |
| `src/browser/app.ts` | Tree choice, router limits, app facade, calls the guards | File I/O |
| `src/platforms/browser.ts` | No-op thumbnail layer | Photon |
| `src/platforms/node.ts` | Lazy Photon thumbnail layer | Browser code |

The browser-only modules (`storage.ts`, `guards.ts`, `opfs-tree.ts`, `app.ts`, `client.ts`) live under `src/browser/` and are exported only from `@gettersethya/mira/browser`. The DOM-free policy and memory tree live in `src/storage/`, but they are not exported from `src/storage/index.ts` or the Node entry and are not in the server bundle. They import `FileStorage` and `FileStorageError` directly from `@/storage/storage.js`, never through `@/storage/index.js`, so the local and S3 presets and their dependencies stay out of the browser chunk. The old `src/storage/browser.ts` is deleted; the shared storage barrel does not export a browser preset.

### Key and namespace contract

A file key is a slash-separated string. Every segment is non-empty, is not `.` or `..`, contains no `\`, no NUL, and no `..` anywhere, and the key has no leading or trailing slash. In the browser, a record key is one segment: `<uuid>.<safeExt>`, where `safeExt` comes from the validated MIME type through a fixed map:

| MIME | Extension |
|---|---|
| `image/jpeg` | `jpg` |
| `image/png` | `png` |
| `image/webp` | `webp` |
| `image/gif` | `gif` |
| `image/avif` | `avif` |
| `application/pdf` | `pdf` |
| `text/plain` | `txt` |
| `application/json` | `json` |
| anything else | `bin` |

The browser backend does not use the client filename for the extension; it uses the validated MIME map above. The server keeps the sanitized original extension, so an existing media type such as `mp4`, `mp3`, `wav`, `css`, or `js` is not downgraded to `bin`. The record stores the bare key. The browser backend maps it to the internal path `files/<appId>/<key>` and strips that prefix from every `list` result. Public keys stay relative to the app namespace: `upload("a.png")`, `read("a.png")`, `list("prefix/")`.

The thumbnail cleanup path calls `list("_thumbs/<key>/")` on every record delete. The browser never writes `_thumbs`; `list` returns `[]` for a missing prefix and creates no directory. `_thumbs` is a compatibility no-op, not a supported cache.

`appId` is a stable file scope and a future namespace. The `files/` prefix already keeps the tree out of the SQLite pool, so `appId` is not a collision guard against the driver. Changing `appId` orphans that scope's files. One Mira app owns one origin.

### The tree port

`src/storage/file-store.ts` defines a structural port so the policy is testable in Node and the adapters are replaceable:

```ts
interface FileWriter {
  write(chunk: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

interface FileNode {
  size(): Promise<number>
  read(): Promise<Uint8Array>
  openWriter(): Promise<FileWriter>
  delete(): Promise<void>
}

interface DirectoryNode {
  directory(name: string, create: boolean): Promise<DirectoryNode>
  file(name: string, create: boolean): Promise<FileNode>
  remove(name: string, recursive: boolean): Promise<void>
  entries(): AsyncIterable<readonly [string, "file" | "directory"]>
}

interface FileTree {
  root(): Promise<DirectoryNode>
  /** Origin quota in bytes when the tree can report one. */
  quota?(): Promise<number | undefined>
}
```

The port is an adapter target, not a type the DOM handles already are. The OPFS adapter maps `getDirectoryHandle`, `getFileHandle`, `createWritable`, `getFile().size`, `removeEntry`, and `entries`. The memory adapter maps a `Map<string, Uint8Array>`. The port is DOM-free so the Node oracle and unit tests can compile the policy under `lib: ["ES2022"]`.

### Browser storage factory

```ts
interface BrowserStorageOptions {
  readonly appId: string
  /** Test seam. The app supplies the OPFS or memory tree. */
  readonly tree: FileTree
  /** Per-app file budget. Default 32 MiB; measured by walking the app tree. */
  readonly maxStoreBytes?: number
}

const BrowserStorage: (options: BrowserStorageOptions) => MiraStorage
```

`createBrowserApp` chooses the tree from the database mode and always constructs the storage layer, even when no collection has a file field. The builder requires a storage layer, and the tree opens nothing until the first operation. The OPFS tree opens `navigator.storage.getDirectory()` lazily on the first operation and caches the promise. It never touches OPFS at module or layer construction, because Spike 1 showed a top-level `getDirectory()` hangs the worker.

`FileStorage` is provided with `Layer.succeed`. The policy measures the app tree's usage by walking it before each upload; it keeps no cached counter. The browser quota remains the total-space enforcement, and the 32 MiB budget is the file-tree guard.

### Upload, read, list, delete

- **upload(key, stream, mimeType)** validates the key, walks the stream chunk by chunk into a new writer, and returns the key. On a writer error it calls `abort`, deletes the partial node, and fails with `FileStorageError`. Upstream stream errors (such as the parser's `PayloadTooLargeError`) pass through unchanged, matching the local preset.
- **read(key)** returns the bytes, or `FileStorageNotFound` when no node exists.
- **exists(key)** returns false for a missing node and a `FileStorageError` for an I/O failure.
- **delete(key)** is idempotent; a missing key succeeds.
- **list(prefix)** walks the prefix directory recursively, returns file keys relative to the app root with `/` separators, and returns `[]` when the prefix is missing.
- **url(key)** returns the key unchanged. It is an opaque storage identifier, not a fetchable URL. The shared `FileStorage.url` doc says the return is backend-specific and may not be fetchable.
- **clear()** walks the app tree, deletes every node, and returns the deleted count. The app exposes it as `BrowserApp.clearFiles()`. It is destructive: it deletes every file under `files/<appId>/`, including files referenced by surviving records. Those records then return 404. It is a recovery action for a full budget, not an orphan-only sweep, and the example asks for confirmation before it runs.

Before an upload, the policy walks `files/<appId>/` and sums the node sizes. It computes `effectiveCap = min(maxStoreBytes, quota === undefined ? maxStoreBytes : floor(quota / 4))`, where `quota` comes from `tree.quota()` when the tree can report the origin quota. A tiny reported quota yields a tiny cap. An effective cap of 0 rejects every upload with 507 until the reported origin quota rises; `clearFiles` only reclaims usage when the cap is above zero. There is no floor, and the 507 reason names `clearFiles`. It writes the stream while counting bytes; if `usage + written` would exceed `effectiveCap`, it aborts the writer, deletes the partial node, and fails with `FileStorageError({ quota: true, reason: "file store budget exceeded; clear files to reclaim space" })`. An overwrite of the same key subtracts that node's current size; a record replacement uses a new generated key, so the old file and the new file both count until the old key is deleted after the update commits. A replacement that does not fit beside the old file returns 507 even though the post-commit usage would fit; the user deletes the old attachment first or calls `clearFiles`, then uploads again. The walk is per upload, so no counter can drift. The request worker serializes requests, so two uploads cannot race the walk.

### Errors and HTTP status

`FileStorageError` gains an optional `quota: boolean` marker. `http/errors.ts` maps it as follows:

| Failure | Typed error | Status |
|---|---|---|
| Request body over the effective multipart budget | `PayloadTooLargeError` | 413 |
| OPFS quota or per-app file budget during a write | `FileStorageError { quota: true }` | 507 |
| Other storage I/O on an upload or record route | `FileStorageError { quota: false }` | 502 |
| Storage I/O on a download read | `FileStorageError { quota: false }` | 502 |
| Missing key or record | `FileStorageNotFound` / route 404 | 404 |
| Bridge body over 10 MiB | `BridgeBodyTooLargeError` | request: page-side; response: worker-side error envelope |

The 507 body is `{ error: "insufficient_storage", reason }`. The 502 body is `{ error: "storage_error", reason }`. The download route maps `FileStorageError` through the same table instead of turning it into a generic 500. The local disk preset keeps 502 for a disk-full error because it does not set the quota marker; the 507 mapping is for the browser OPFS quota and file budget.

### Upload ceiling and effective budget

`DEFAULT_BROWSER_MAX_UPLOAD_BYTES` is `9 * 1024 * 1024` bytes, the request-body ceiling: the server's 8 MiB default file plus 1 MiB of multipart framing. `DEFAULT_BROWSER_MAX_FILE_BYTES` is `8 * 1024 * 1024`, the coarse per-file preflight value. `DEFAULT_BROWSER_FILE_OVERHEAD_BYTES` is `1 * 1024 * 1024`, equal to `CONTENT_OVERHEAD_BYTES`; a unit test asserts the equality. All are defined in `src/browser/config.ts` and re-exported by the browser entry and the page client. The effective file limit is the smaller of the field's `x-maxSize` and `maxUploadBytes - CONTENT_OVERHEAD_BYTES`. The bridge cap is `MAX_BRIDGE_BODY_BYTES = 10 * 1024 * 1024`. The global multipart ceiling is `GLOBAL_MAX_UPLOAD_BYTES = 64 * 1024 * 1024`. The framing allowance is `CONTENT_OVERHEAD_BYTES = 1 * 1024 * 1024`. The default total file budget is `DEFAULT_BROWSER_MAX_STORE_BYTES = 32 * 1024 * 1024`, also in `config.ts`.

`createBrowserApp` accepts `maxUploadBytes?: number`, defaults to the ceiling, and validates `0 < maxUploadBytes <= MAX_BRIDGE_BODY_BYTES`.

A single helper in `src/http/files.ts` owns the arithmetic:

```ts
uploadBudget(schema, maxUploadBytes?) =
  Math.min(
    GLOBAL_MAX_UPLOAD_BYTES,
    maxUploadBytes ?? GLOBAL_MAX_UPLOAD_BYTES,
    CONTENT_OVERHEAD_BYTES + Σ (x-maxSize ?? DEFAULT_MAX_FILE_SIZE)
  )
```

The parser, the browser construction guard, the public browser docs, and the example preflight use this helper or its exported values. The construction guard rejects a browser schema unless `CONTENT_OVERHEAD_BYTES + Σ (x-maxSize ?? DEFAULT_MAX_FILE_SIZE) <= maxUploadBytes`. A collection with two default 8 MiB fields is rejected at boot: the browser cannot carry both in one request under the 9 MiB ceiling. The error names the fields and the ceiling.

`RouterFeatures` stays a set of boolean mount switches. `WebHandlerOptions` gains `routerLimits?: RouterLimits`, and `makeCollectionRouter` takes that same `RouterLimits` object: `{ maxUploadBytes?: number; safeFileTypes?: boolean; rejectFileStrings?: boolean }`. `#buildRoutes(routerFeatures, limits)` passes it through, and `makeFileServeRoute` receives `safeFileTypes`. The browser app sets the whole object only when it has file fields, using a conditional spread so `exactOptionalPropertyTypes` stays satisfied. `safeFileTypes` makes the file serve route replace an active MIME with `application/octet-stream`.

The page preflight compares `File.size` to the published ceiling. The worker enforces the effective collection budget. A file under the ceiling but over a smaller collection budget is rejected by the worker with 413. The page preflight is a coarse allocation guard, not the authority.

### Download path

There are four distinct things, and the design names them separately:

1. **Storage key:** the bare value stored in the record, such as `4f1c….png`.
2. **Record filename:** the same string in the `:filename` route segment.
3. **Route URL:** `buildFileUrl(baseUrl, collection, id, filename, token?)` from `@gettersethya/mira-client`, which produces `/api/files/<collection>/<id>/<filename>` and appends `?token=` for a protected field.
4. **Storage identifier:** `FileStorage.url(key)`, which returns the bare key. It is not fetchable.

`BrowserClient` gains `fetchFile(collection, id, filename, opts?: { token?: string; thumb?: string }): Promise<Response>`. It builds the route URL, resolves it against the page origin, and calls the existing bridge fetch. It is a stateless URL-and-fetch helper: it does not mint or cache tokens. The caller mints a token once with `POST /api/files/token` (the example does this), or uses the server client's `makeFileFields` in a server app. The browser page has one resolver. A page that does not use the browser client uses `buildFileUrl` and its own bridge fetch; the public browser docs show both.

For a protected field, the caller mints a token with `POST /api/files/token` and passes it to `fetchFile`. The token is a five-minute HS256 JWT with `typ: "file"`, `sub`, `col`, and `filecol`. The serve route also enforces the collection `view` rule.

The file route keeps its record-addressed shape and its `content-disposition: attachment` header. The page reads the bytes and follows the rendering contract below. Content type is derived from the key extension: in the browser that extension comes from the validated upload MIME; on the server it is the sanitized original extension.

### Rendering untrusted bytes

`Response.blob()` and `URL.createObjectURL` do not carry `content-disposition` or `nosniff`; the Blob URL serves the blob's own type. The page is the only layer that can keep the bytes from executing on the app origin.

- An image field may render with `<img src=blobUrl>` only when the response type is `image/jpeg`, `image/png`, `image/webp`, `image/gif`, or `image/avif`. SVG is excluded.
- A text field renders with `element.textContent = await response.text()`. It never uses `innerHTML`.
- Every other type is offered as a download through an `<a download href=blobUrl>` link. The page never opens the Blob URL in the tab, never uses it in an `iframe`, and never calls `window.open` with it.
- The example's file field allows only `image/png`, `image/jpeg`, `image/webp`, and `text/plain`, and demonstrates these three branches.
- The library does not sanitize bytes. The public browser docs state the contract and the example is the reference.

The threat model includes another app user: a lower-privileged user can author a record, and a higher-privileged user with the view rule can display it on the same app origin. "No boundary against same-origin code" does not cover that path, which is why the rendering rule is part of the feature.

### Bridge byte fidelity

Both directions always carry `Uint8Array` bodies:

- `encodeRequest` reads `arrayBuffer()`, copies the body through the shared `copyBody` helper, and returns bytes for every content type. `decodeRequest` rebuilds the `Request`; `Request.json()` and `Request.text()` still work.
- `encodeResponse` reads `arrayBuffer()`, copies through `copyBody`, and returns bytes. `decodeResponse` rebuilds the `Response`; `Response.json()` and `Response.text()` still work.

This removes the text/JSON string round trip. The B1 oracle owns `copyBody` and checks exact bytes, the cap edge, and the over-cap size/limit; `tests/http/bridge.test.ts` covers the GET/HEAD, 204/304, header, status, and invalid-body codec branches.

### Create, update, and delete cleanup

There are four cleanup moments, each with one owner:

1. **Parse failure or interruption.** `processMultipartUpload` records every key it creates, deletes them on its own failure, and returns `{ body, uploadedKeys }` on success. `uploadedKeys` contains only keys that were fully written and not already deleted for an over-limit part.
2. **Pre-write service rejection after a successful parse.** The create and update routes pipe the `svc.create` or `svc.update` effect through an `Effect.tapError` whose predicate matches only the pre-write rejection tags (`ForbiddenError`, `ValidationError`, `NotFoundError`, `AuthError`, `ReadOnlyError`), then `catchCollectionErrors`. A bare `tapError` is not enough: it also fires on `BatchMutationTimeoutError`, `BatchMutationConflictError`, `BatchMutationClosedError`, and `SqlError`, and the row may already exist for those. An interruption, a timeout, a defect, or a post-write failure does not delete the keys; the safe failure is an orphan, never a committed record with missing bytes. Cleanup is bound to the service call, not the whole route. A failure after a successful service call, such as the auth-email verification branch, does not delete the keys because the record owns them.
3. **Record delete and replaced key.** `CollectionService` deletes the record first and then the file keys, or deletes the replaced key after the update commit. The cleanup is best-effort; a failed delete leaves an orphan.
4. **Bulk update and delete.** The bulk executors run the single-record executors with `deferCleanup: true`, change `updateOne`/`deleteOne` to return their `afterCommit` effects, and run the collected effects after `sql.withTransaction` commits. A failed entry rolls back the rows and runs no file cleanup. This is a shared correctness fix. The guarantee covers the bulk method's own transaction: a caller that nests `updateMany`/`deleteMany` inside a wider transaction is outside it, and the browser routes do not nest them. The bulk methods do not reuse the mutation batcher.

The remaining crash windows are stated limits: a worker death between a successful upload and the record commit leaves an orphan; a worker death or failed delete between the row change and the file delete leaves bytes behind. The row is authoritative; a record may reference a missing key after an eviction, a failed store, or an explicit `clearFiles`, and the download returns 404.

A JSON create or update may set a file field to an arbitrary string. The server does not check that the key exists or that the record owns it. The download then returns 404, or serves whatever key the string names if the field and view rule allow it. The browser app is stricter: it sets `rejectFileStrings`, so a JSON create or update, a bulk JSON record or patch, or a multipart text part with a file-field name returns 422. File values enter only through multipart file parts. That closes the browser path where one user copies another record's key into their own record and deletes it, and where a protected key copied into a public field could be downloaded without a token.

### Thumbnails

`MiraPlatform.thumbnailLayer` stays optional. The main builder uses `ThumbnailServiceNoopLive` when no collection has a file field, and `platform.thumbnailLayer ?? ThumbnailServiceNoopLive` when one does. `app.ts` imports only the no-op, never Photon. `NodePlatform` sets `thumbnailLayer: ThumbnailServicePhotonLive` from the lazy module; `BunPlatform` keeps its native layer; `BrowserPlatform` sets the no-op layer explicitly. The browser source graph therefore does not reach `thumbnail/lazy.ts` or `@cf-wasm/photon/node`, and a Node app with no file field still avoids the Photon cost.

The no-op service reports `supported() === false`, so `file-serve.ts` takes its original-bytes branch for every `?thumb=` request. No thumbnail key is written. The example build guard and a source scan of `src/browser/**` both check the absence of Photon.

### Security and trust

There is no boundary against same-origin code or the device user. The page, both workers, the database, the file tree, and the JWT secret share one origin. Any script in the origin can read `files/<appId>/` and mint a token with the stored secret.

- File keys are UUIDv4 values with 122 random bits, not sequences.
- Key validation rejects traversal, absolute paths, backslashes, NUL, and `..` anywhere before any tree call.
- In the browser, the key extension comes from the validated upload MIME, so the filename cannot override the field's allowlist. The server sanitizes the original extension.
- Browser file fields require a `mimeTypes` allowlist and may not include `text/html`, `application/xhtml+xml`, `image/svg+xml`, `application/javascript`, `text/javascript`, `application/xml`, or `text/xml`. The browser file route also serves any of those as `application/octet-stream` with `content-disposition: attachment` and `nosniff`, so a key set by JSON or a custom storage call cannot become HTML, SVG, JavaScript, or XML. PDF and JSON are allowed but are displayed as downloads or text, not as active documents.
- Protected fields require `auth: "bearer"` and a collection `view` rule. A public view rule still lets any signed-in user mint a token and read any record's file in that collection; "protected" means bearer plus view rule, not a device boundary.
- The page rendering contract keeps untrusted bytes out of HTML, SVG, iframes, and top-level navigation.
- A browser JSON body, a bulk JSON record, and a multipart text part with a file-field name all return 422. File values enter only through multipart file parts, so one user cannot copy another record's key into their own record and delete it, or copy a protected key into a public field. The server keeps its current trust rule.
- The browser path never sets a cookie; the token is in memory.
- An eviction or a cleared OPFS loses bytes and rows together. There is no export in this slice.

### Performance and durability

- The bridge buffers a whole request and response. The 10 MiB cap bounds both. The page preflight avoids allocating for a selection over the ceiling.
- The request worker serializes every request. A file transfer blocks other requests for its duration. This slice does not add concurrency; the public browser docs state the limit.
- OPFS writes are chunked through `createWritable`; the store aborts and deletes a partial node on failure.
- `list` is recursive. The browser never writes thumbnail keys; a missing prefix returns `[]`.
- Files and SQLite share one origin quota. The 32 MiB per-app file budget, capped at one quarter of the reported origin quota, reduces the chance that a burst of uploads starves SQLite; it is a policy cap, not a reservation. A small origin can still be exhausted, and the next record write can fail as a generic `SqlError` 500. `clearFiles` frees the app's bytes after an orphan or a failed delete; a crash orphan still consumes quota until the app clears files or a reclamation follow-up ships. The residual shared-quota risk is accepted until that follow-up.
- Eviction removes files and rows together, but files make eviction more likely because they share the quota.

### Compatibility and rollback

This change includes shared correctness fixes because the browser file path exposes them. They are listed here so the server blast radius is explicit:

- **Bridge bodies are bytes in both directions.** The bridge is browser-only; the server bundle does not include it. The page `Request` and `Response` APIs are unchanged.
- **Failed multipart create/update deletes its uploaded keys.** This is a server and browser fix; it removes an orphan class.
- **Bulk update/delete defers file cleanup to after commit.** This is a server and browser fix; a rolled-back bulk entry no longer loses bytes.
- **`FileStorageError` carries an optional `quota` marker and maps to 507.** Existing implementations that omit the marker keep the 502 mapping.
- **The browser file key extension comes from the validated MIME; the server sanitizes the original extension.** Existing stored keys keep working; browser uploads use the safe extension, and server uploads keep their media type. The record still stores a single segment. A suffix with a separator or no safe characters becomes `bin`.
- **`makeFileKey` gains an optional MIME argument and an options object.** The one-argument form stays valid for the server path. The function is exported from the internal `src/http/index.ts` barrel, not the package root; the parser is the only in-repo caller.
- **The thumbnail default changes from Photon to no-op.** `NodePlatform` and `BunPlatform` supply their backends explicitly. A custom platform that omitted `thumbnailLayer` now gets the no-op when a file field exists; it must set the field to restore Photon. A custom platform built on the exported `NodePlatformLayer` must set `thumbnailLayer: ThumbnailServicePhotonLive` for the same reason. A collection with no file field still gets the no-op on every platform.
- **`BrowserStorage` changes from a constant to a factory.** It is exported only from the browser subpath; the example and docs are updated.
- **The browser file field rules are stricter than the server.** A browser app must declare a `mimeTypes` allowlist without active types, and a protected field must have a view rule. The public browser docs state the divergence.

A rollback removes the file field and reverts the commit. Files already written stay in OPFS until the origin is cleared. The old `browser-runtime-scope.md` is marked superseded for files, not deleted.

## Alternatives Considered

### Alternative A: Service Worker file route

Run the request handler in a Service Worker and intercept same-origin `/api/files/*` requests.

- **Pros:** transparent `fetch`, direct embedding, a normal URL.
- **Cons:** a Service Worker cannot own the OPFS database, so a second worker is still needed; install, update, and cache lifecycle; scope and base-path constraints; still no `HttpOnly` cookies; a third worker and a second request path.
- **Reason for Rejection:** it adds a lifecycle and a routing surface without removing the bridge the app already needs.

### Alternative B: Blob URL as the stored value

Store a `blob:` URL in the record and render it directly.

- **Pros:** no download route and no bridge response.
- **Cons:** page-lifetime and origin-lifetime, not durable; bypasses the view rule and file token; cannot survive a reload; leaks memory; not a stable record value.
- **Reason for Rejection:** it trades auth and durability for a shorter display path.

### Alternative C: Key-addressed download route

Add `GET /api/files/key/:key` that serves bytes from the storage key alone.

- **Pros:** `url(key)` becomes fetchable; no record lookup.
- **Cons:** no collection or record, so it cannot enforce the record's view rule or the protected-field token; scanning every collection duplicates the record lookup; the random key becomes a capability.
- **Reason for Rejection:** it weakens the access boundary the record-addressed route exists to enforce.

### Alternative D: OPFS access in the SQLite worker

Put file storage in the SQLite worker.

- **Pros:** one OPFS owner; no second handle tree.
- **Cons:** the worker protocol belongs to the SQL driver and its pooled filenames are private; its handles are synchronous; adding file I/O couples two contracts.
- **Reason for Rejection:** the request worker can open its own async handles, as Spike 1 showed, without touching the pool.

### Alternative E: A third dedicated file worker

Add a worker only for file bytes.

- **Pros:** strongest isolation.
- **Cons:** a third entry URL, boot step, protocol, disposal order, and test surface.
- **Reason for Rejection:** it adds a lifecycle for no capability this slice needs; the tree port leaves the door open.

### Alternative F: OPFS files in both database modes

Use the OPFS tree even when the database is memory-only.

- **Pros:** one file backend; files survive a reload.
- **Cons:** rows die on reload while bytes remain; no record can reference them; every memory run adds unreachable bytes.
- **Reason for Rejection:** it guarantees orphans. The memory tree matches the database lifecycle.

### Alternative G: Forbid file fields in memory mode

Keep memory mode file-free.

- **Pros:** no second backend; no orphan risk.
- **Cons:** rejects the issue's memory-mode acceptance case; a demo without persistence cannot show files.
- **Reason for Rejection:** it removes a supported journey.

### Alternative H: An explicit `files: true` option

Keep the file routes off unless the caller passes `files: true`.

- **Pros:** explicit opt-in; a caller can define a file field with the routes off.
- **Cons:** two sources of truth; the caller can mount routes with no field or define a field with no route.
- **Reason for Rejection:** `hasFileFields` is the one fact that decides fields, routes, tree, and thumbnails.

### Alternative I: Bridge-only upload cap

Rely only on the 10 MiB bridge cap.

- **Pros:** one limit.
- **Cons:** a body over the cap throws `BridgeBodyTooLargeError` on the page, not a domain 413; a schema can declare more than the transport; the bridge buffers before it checks.
- **Reason for Rejection:** the issue asks for a separate cap and a domain error before storage.

### Alternative J: No total file budget

Rely only on the real OPFS quota.

- **Pros:** no second limit; no accounting; the real environment is the enforcement.
- **Cons:** a burst of uploads can consume the quota the SQLite writer needs, so the next record write fails as a generic `SqlError` 500; there is no in-app guard and no recovery except clearing the origin.
- **Reason for Rejection:** the 32 MiB budget bounds file growth and `clearFiles` recovers it. The budget is a policy cap, not a quota reservation, and the docs say so.

### Alternative K: Custom `mira-opfs://` URL

Return `mira-opfs://<appId>/<key>` from `url()`.

- **Pros:** carries the app namespace; looks like a URI.
- **Cons:** `fetch`, `Request`, and `<img>` cannot address it; a Service Worker cannot intercept it; it is a one-way door.
- **Reason for Rejection:** the bare key is stable and the storage instance is already app-scoped.

### Alternative L: Unserved origin-relative path

Return `/__mira/files/<appId>/<key>` from `url()`.

- **Pros:** a future Service Worker or route can intercept the same shape.
- **Cons:** it looks fetchable and returns 404; it needs a reserved prefix and base-path handling.
- **Reason for Rejection:** a key with a documented resolver is less misleading.

### Alternative M: Hook-based file cleanup

Delete uploaded keys from an `onRecordCreate`/`onRecordUpdate` error hook.

- **Pros:** one hook path.
- **Cons:** the hook does not own the request bytes; it races the service cleanup; it cannot see a parse that succeeded but whose keys the service never accepted.
- **Reason for Rejection:** the router is the only layer that knows which keys this request uploaded.

### Alternative N: Cleanup by scanning the final body

After a failed create/update, delete every string in a file field.

- **Pros:** no parser return-shape change.
- **Cons:** a text field can carry a key; deleting it could remove a file the record already owns.
- **Reason for Rejection:** it can delete live data.

### Alternative O: Boot-time reconciliation

On each boot, list `files/<appId>/` and delete unreferenced keys older than a grace window.

- **Pros:** reclaims orphans without a timer.
- **Cons:** the page holds the `mira-browser-db` Web Lock, not the request worker; the worker would need a new lock flag or a second lock; memory mode takes no lock; it reads every collection and file field; it adds a boot cost and a deletion policy.
- **Reason for Rejection for #90:** it is a separate ownership and reclamation design. Reset ships in #92; automatic reclamation remains a follow-up.

### Alternative P: Keep `BrowserStorage` in `src/storage/browser.ts`

Keep the browser preset in the shared storage directory.

- **Pros:** no file move.
- **Cons:** the shared barrel is re-exported by the Node entry; a browser-only OPFS implementation there risks leaking into the server bundle; every browser tsconfig lists it explicitly.
- **Reason for Rejection:** `src/browser/` is included by the browser projects automatically and exported only from the browser subpath.

### Alternative Q: Store content type as metadata

Write a sidecar metadata node per key and make the serve route read it.

- **Pros:** the declared MIME is preserved; a content-addressed key keeps its type.
- **Cons:** doubles the node count; needs its own cleanup and listing filter; the shared serve route derives MIME from the extension and `FileStorage.read` returns only bytes; it widens the contract for one backend.
- **Reason for Rejection for #90:** the safe extension map plus active-type rejection closes the type-confusion path without a metadata store.

### Alternative R: Public files only, no tokens

Ship only unprotected file fields.

- **Pros:** smaller slice; no auth dependency.
- **Cons:** contradicts the issue's protected-download acceptance and the server parity a file field promises.
- **Reason for Rejection:** the issue asks for protected files, and the token route works with a bearer session.

### Alternative S: Inline small files in SQLite or content addressing

Store small files as BLOBs, or deduplicate by content hash.

- **Pros:** small files commit atomically; content addressing dedupes.
- **Cons:** BLOBs bloat the database and serialize behind the single writer; a hash key carries no extension; both change the storage contract and the serve path.
- **Reason for Rejection for #90:** out of scope.

### Alternative T: Allow HTML and SVG file fields

Let a browser app serve any MIME type and render it.

- **Pros:** maximum flexibility; no allowlist requirement.
- **Cons:** a lower-privileged user can author HTML and a higher-privileged user can display it on the app origin, which holds the JWT secret and OPFS; persisting MIME or forcing octet-stream does not stop a consumer from retyping the Blob.
- **Reason for Rejection:** the rendering contract is the only reliable boundary. Active types are refused in the browser.

### Alternative U: Make `MiraPlatform.thumbnailLayer` required

Force every platform to supply a thumbnail layer.

- **Pros:** removes the implicit default and the import edge by construction; a compile error for a missing layer.
- **Cons:** a breaking change to an exported public interface; every custom platform must change.
- **Reason for Rejection:** inverting the default to no-op and setting Photon explicitly on `NodePlatform` removes the browser import edge without breaking the type. The behavior change for custom platforms is recorded in Compatibility.

### Alternative V: Keep the budget without a recovery action

Keep 32 MiB and rely on the browser's site-data controls to recover.

- **Pros:** no new control message or app method.
- **Cons:** one orphan or failed delete permanently blocks uploads with 507; the only recovery also destroys the database; the user cannot tell which bytes are unreferenced.
- **Reason for Rejection:** the explicit `clearFiles` action is the smallest recovery that does not destroy the database. #92 ships Reset, which deletes `files/<appId>/` along with the database and the marker; a richer usage display remains a follow-up.

## Non-Functional Requirements

### Security and privacy

- No trust boundary inside the origin. The device user owns the data and the origin is the trust boundary; the public browser docs and the example banner say so.
- Path containment: every segment is checked before a tree call.
- Protected files: bearer plus view rule; five-minute `typ: "file"` token; the serve route enforces the view rule.
- Active types are refused on the browser path. The browser key extension is canonicalized from the validated type; the server sanitizes the original extension. Untrusted bytes are never rendered as HTML.
- Random UUID keys; no enumeration.
- Quota failure is a typed 507, not a crash.

### Performance and capacity

- Whole-body bridge: 10 MiB cap. Page preflight on `File.size`.
- One request at a time; a file transfer blocks other requests. Documented.
- OPFS writes are chunked; partial nodes are deleted.
- No thumbnails; no Photon WASM.
- A per-upload usage walk; no cached counter and no boot scan.

### Durability and rollout

- OPFS eviction is a browser decision. Files and rows share the origin quota.
- A crash orphan consumes the app's budget until `clearFiles` and shared origin quota until the origin is cleared or a reclamation follow-up ships.
- The change is opt-in by declaring a file field. A rollback removes the field and reverts the commit.
- Shared correctness fixes are listed in Compatibility and ship with the feature.

## Detailed Implementation Plan

The plan is split into a shared correctness commit and the browser feature. The shared commit lands first so each fix is reviewable and the browser feature builds on a stable base. The oracle owns the pure key, list-prefix, and budget rules and the bridge body helper; the store plumbing, adapters, page client, shared fixes, and codec branch plumbing are unit and Chrome e2e tested.

### Shared correctness commit

#### 1. `packages/mira/src/http/bridge.ts` (Modify)

- **Type / Scope:** Browser page/worker codec.
- **Proposed Changes:** `encodeRequest` and `encodeResponse` always return `Uint8Array` bodies after the 10 MiB check, copied through the shared `copyBody` helper. `decodeRequest` and `decodeResponse` rebuild the `Request` and `Response` from bytes. Remove the text/JSON string branch in both directions. Keep the headers, status, and cancellation contract. Add the `clear-files` inbound control message and its result envelope for the browser file budget recovery. Update `tests/http/bridge.test.ts` in this commit: the request and response JSON bodies are bytes, not strings, and the GET/HEAD, 204/304, header, status, and invalid-body branches are asserted there.
- **Why:** a text file with invalid UTF-8 must not change. B1 covers `copyBody` and the cap, the codec branches stay unit-tested, and the clear action has a typed bridge message.

#### 2. `packages/mira/src/http/files.ts` (Modify)

- **Type / Scope:** Multipart parsing and key generation.
- **Proposed Changes:**
  - Export `DEFAULT_MAX_FILE_SIZE`, `GLOBAL_MAX_UPLOAD_BYTES`, `CONTENT_OVERHEAD_BYTES`, and `uploadBudget(schema, maxUploadBytes?)` with the three-way minimum.
  - `makeFileKey(originalFilename, mimeType?, options?: { safeExtension?: boolean })`: the browser path (`safeExtension: true`) uses the MIME map; the server sanitizes the original extension to one alphanumeric segment. The one-argument form stays valid and uses the server path. Both paths return one segment; a suffix with a separator or no safe characters becomes `bin`.
  - `processMultipartUpload(request, schema, name, options?: { maxUploadBytes?: number; safeFileTypes?: boolean; rejectFileStrings?: boolean })` returns `{ body, uploadedKeys }` and passes `safeExtension: options?.safeFileTypes` to `makeFileKey`. Track `uploadedKeys` separately from `createdKeys`; a key enters `uploadedKeys` only after a successful write and is removed if an over-limit part is deleted. A duplicate file part for the same field returns `ValidationError` 422 and the parse cleanup removes every created key. When `rejectFileStrings` is set, a non-file part whose key is a file field returns `ValidationError` 422 and the parse cleanup removes every created key; a file field cannot be set by a text part.
  - Keep the `content-length` pre-check, per-file `x-maxSize`, drain-then-delete, and parse-failure cleanup.
- **Why:** one budget formula and one key generator; the route needs the keys that survive the parse.

#### 3. `packages/mira/src/http/router.ts` (Modify)

- **Type / Scope:** Route assembly and cleanup.
- **Proposed Changes:**
  - `getBody` returns `{ body, uploadedKeys }`; JSON returns `uploadedKeys: []`; multipart passes `maxUploadBytes`, `safeFileTypes`, and `rejectFileStrings`.
  - Add `RouterLimits = { maxUploadBytes?: number; safeFileTypes?: boolean; rejectFileStrings?: boolean }` as a separate argument to `makeCollectionRouter`; pass it to `makeFileServeRoute`. Keep `RouterFeatures` boolean-only.
  - Add `WebHandlerOptions.routerLimits?: RouterLimits` in `src/app/app.ts`; `#buildRoutes(routerFeatures, limits)` passes the object to `makeCollectionRouter`; `buildWebHandler` passes `routerLimits` when set; `buildLayer` passes no limits and keeps the server defaults. Use conditional spreads, never an explicit `undefined`.
  - Create and update destructure the body; the service call is piped through an `Effect.tapError` with a predicate that matches only the pre-write rejection tags (`ForbiddenError`, `ValidationError`, `NotFoundError`, `AuthError`, `ReadOnlyError`) before `catchCollectionErrors`. Post-service failures and interruptions do not delete. A bare `tapError` is not enough: it also fires on `BatchMutationTimeoutError`, `BatchMutationConflictError`, `BatchMutationClosedError`, and `SqlError`; those leave the keys because the row may exist.
  - When `rejectFileStrings` is set, a JSON create/update, each record or patch in a bulk create/update, and a multipart text part whose key is a file field return `ValidationError` 422. A multipart file part for a file field is the only way to set it. The bulk check uses the same helper as the single route, so the bulk JSON path cannot bypass it.
  - Add a `deleteUploadedKeys` helper that ignores each delete.
- **Why:** a denied or failed multipart create/update must not leave its uploaded keys; a committed record must not lose them.

#### 4. `packages/mira/src/http/file-serve.ts` (Modify)

- **Type / Scope:** Download error mapping.
- **Proposed Changes:** stop turning `FileStorageError` into a defect at the three `orDie` sites: the thumbnail cache `exists`/`read`, the original-file `read`, and the trailing `serveFile` pipe. Remove the trailing `orDie`, keep `FileStorageNotFound` and missing records at 404, and let the route map `FileStorageError` quota to 507 and other to 502. When `safeFileTypes` is set, replace an active MIME (`text/html`, `application/xhtml+xml`, `image/svg+xml`, `application/javascript`, `text/javascript`, `application/xml`, `text/xml`) with `application/octet-stream`. Match every file field whose stored value equals the filename, and require a token if any matching field is protected; do not stop at the first match. Keep the existing thumbnail branch; the no-op service skips it.
- **Why:** the error table must be true on the download path, not only on uploads.

#### 5. `packages/mira/src/storage/storage.ts` (Modify)

- **Type / Scope:** Shared file storage contract.
- **Proposed Changes:** add `quota?: boolean` to `FileStorageError`. Document that `quota: true` means insufficient local storage. Update the `url()` doc: the return is a backend-specific identifier, not necessarily fetchable; local returns `/files/<key>`, the browser returns the key.
- **Why:** the HTTP layer distinguishes 507 from 502 without widening every implementation's error channel.

#### 6. `packages/mira/src/http/errors.ts` (Modify)

- **Type / Scope:** HTTP error mapping.
- **Proposed Changes:** `FileStorageError` with `quota === true` maps to 507 `{ error: "insufficient_storage", reason }`; otherwise 502 `{ error: "storage_error", reason }`.
- **Why:** a local storage quota is actionable and is not a bad gateway.

#### 7. `packages/mira/src/storage/quota.ts` (Create)

- **Type / Scope:** Shared quota classifier.
- **Proposed Changes:** move `isQuotaError` from `telemetry/quota.ts` to this module. `telemetry/quota.ts` re-exports it, and `telemetry/sql-store.ts` imports from the shared module. The file store imports the same function.
- **Why:** one classifier for DOM `QuotaExceededError`, code 22, `SQLITE_FULL`, and disk-full messages.

#### 8. `packages/mira/src/collection-service/collection-service.ts` (Modify)

- **Type / Scope:** Bulk cleanup.
- **Proposed Changes:** run `updateMany` and `deleteMany` with `deferCleanup: true`, collect each `afterCommit` effect, and run them after `sql.withTransaction` commits. A failed transaction runs no file cleanup. Keep single-record cleanup after commit as it is.
- **Why:** a rolled-back bulk entry must not lose bytes for a record that survives.

#### 9. `packages/mira/src/app/app.ts`, `src/app/types.ts`, `src/platforms/node.ts`, `src/platforms/browser.ts` (Modify)

- **Type / Scope:** Thumbnail default.
- **Proposed Changes:** `app.ts` imports only `ThumbnailServiceNoopLive`. It uses `hasFileFields ? (platform.thumbnailLayer ?? ThumbnailServiceNoopLive) : ThumbnailServiceNoopLive`; remove the Photon import. `NodePlatform` sets `thumbnailLayer: ThumbnailServicePhotonLive` from `@/thumbnail/lazy.js`. `BrowserPlatform` sets the no-op layer from `@/thumbnail/types.js`. `BunPlatform` keeps its native layer. `MiraPlatform.thumbnailLayer` stays optional; a custom platform built on the exported `NodePlatformLayer` must set `thumbnailLayer` or it gets the no-op. Compatibility records the default change for custom platforms. The existing `thumbnail-wiring` and `photon-lazy` tests keep passing because a collection with no file field still gets the no-op on Node.
- **Why:** the browser source graph no longer reaches `thumbnail/lazy.ts`, and the public type stays compatible.

#### 10. `packages/mira/scripts/check-exports.ts` (Modify)

- **Type / Scope:** Package guard.
- **Proposed Changes:** scan `src/browser/**` for `thumbnail/lazy`, `@cf-wasm/photon`, `files-sdk`, `nodemailer`, and `node:` imports; fail on a match. Keep the existing server-entry browser-token guard.
- **Why:** the library source, not only the example bundle, must stay free of Photon and Node-only imports.

### Browser feature commit

#### 11. `packages/mira/src/storage/file-store.ts` (Create)

- **Type / Scope:** Pure file storage policy; oracle-owned.
- **Proposed Changes:**
  - Export `FileWriter`, `FileNode`, `DirectoryNode`, `FileTree`, `BrowserFileStore`, and `makeBrowserFileStore({ appId, tree, maxStoreBytes })`. `BrowserStorageOptions` belongs to `storage.ts`.
  - Implement `parseKey`, `resolve`, and the segment rules: non-empty, not `.` or `..`, no `\`, no NUL, no `..` anywhere, no leading or trailing slash.
  - Implement `upload`, `read`, `exists`, `delete`, `list`, `clear`, and `url`.
  - Map missing nodes to `FileStorageNotFound`, quota to `FileStorageError({ quota: true })` using the shared `isQuotaError` from `@/storage/quota.js`, other I/O to `FileStorageError({ quota: false })`. Preserve upstream stream errors.
  - `list` strips the internal prefix and returns logical keys; a missing prefix returns `[]`; `_thumbs` is never written.
  - `upload` walks the app tree, sums the node sizes, computes `effectiveCap = min(maxStoreBytes, quota === undefined ? maxStoreBytes : floor(quota / 4))`, and aborts when `usage + written > effectiveCap`; it deletes the partial node and returns the quota-marked `FileStorageError`. An overwrite of the same key subtracts that node's current size; a record replacement uses a new key, so both files count until the old key is deleted after the update commits.
  - `clear` deletes every node under the app root and returns the count.
  - `url(key)` returns `key`.
- **Why:** one place owns the key contract, namespace, and error mapping. The policy is Node-testable and the oracle's subject.

#### 12. `packages/mira/src/browser/storage.ts` (Create)

- **Type / Scope:** Storage factory.
- **Proposed Changes:** export `makeBrowserStorage({ appId, tree, maxStoreBytes })` returning `{ storage: MiraStorage, store: BrowserFileStore }`, and `BrowserStorage(options): MiraStorage` as the public wrapper. The internal function validates `appId`, defaults `maxStoreBytes` to `DEFAULT_BROWSER_MAX_STORE_BYTES`, and builds the `FileStorage` service with `Layer.succeed`. `createBrowserApp` uses `makeBrowserStorage` so it keeps the store reference for `clearFiles`. The app chooses the tree; the factory does not know the database mode and does not define the upload ceiling.
- **Why:** the storage module stays a pure seam and the tree injection is the only selector.

#### 13. `packages/mira/src/browser/opfs-tree.ts` (Create)

- **Type / Scope:** OPFS adapter.
- **Proposed Changes:** `makeOpfsFileTree(): FileTree` opens `navigator.storage.getDirectory()` lazily inside `root()`, caches the promise, and maps the directory and file handles, `createWritable`, `getFile().size`, `removeEntry`, and `entries`. A rejected root promise is cleared so a later retry can succeed. `quota()` reads `navigator.storage.estimate().quota` and returns `undefined` when the API is absent. `openWriter` returns `{ write, close, abort }`; the policy deletes the partial node on failure. Surface the `QuotaExceededError` name and message.
- **Why:** the only module that touches the DOM OPFS API; a future file worker can replace it.

#### 14. `packages/mira/src/storage/memory-tree.ts` (Create)

- **Type / Scope:** In-memory tree.
- **Proposed Changes:** `makeMemoryFileTree(): FileTree` over a `Map<string, Uint8Array>`. Derive directories; implement `size`, `read`, `openWriter`, `delete`, `remove`, and `entries`; `quota()` returns `undefined`. `openWriter` buffers chunks; `close` stores; `abort` discards.
- **Why:** memory database mode gets the same `FileStorage` semantics without OPFS writes.

#### 15. `packages/mira/src/storage/browser.ts` (Delete)

- **Type / Scope:** Old fail-closed preset.
- **Proposed Changes:** delete the file. Its export moves to `src/browser/storage.ts`.
- **Why:** the shared storage directory must not carry a browser OPFS implementation.

#### 16. `packages/mira/src/browser/app.ts` (Modify), `packages/mira/src/browser/guards.ts` (Create)

- **Type / Scope:** Browser app construction and facade, with DOM-free guards.
- **Proposed Changes:**
  - `guards.ts` exports `assertBrowserFileCollections({ collections, auth, hasFileFields, maxUploadBytes, storageAvailable })`; it throws `BrowserUnsupportedFeatureError` for protected without bearer or view rule, a missing `mimeTypes` allowlist, an active type, a schema over the ceiling, or a missing OPFS capability. It imports only types and the host error; no DOM.
  - `app.ts` calls the guard after `applyRulesToCollections` and passes `storageAvailable` from `navigator.storage`.
  - Compute `hasFileFields`. Use `assertAppId` from `config.ts`; remove the local copy. Remove the old `assertSupportedCollections` block that rejects every file field, and call the new guard instead.
  - Add `maxUploadBytes?: number` and `maxStoreBytes?: number` to `CreateBrowserAppConfig`.
  - When `hasFileFields`, require `auth: "bearer"` for any `x-protected` field and a `view` rule on the applied collection (after `applyRulesToCollections`). Require a non-empty `mimeTypes` allowlist, reject active types, reject a JSON body that sets a file field (the route limit `rejectFileStrings`), and reject a schema whose `CONTENT_OVERHEAD_BYTES + Σ effective max` exceeds `maxUploadBytes`.
  - When `hasFileFields` and `database.mode === "opfs"`, check `navigator.storage.getDirectory` exists and fail boot with `BrowserUnsupportedFeatureError` if not.
  - Always construct `makeBrowserStorage({ appId, tree, maxStoreBytes })`, choosing `makeOpfsFileTree()` or `makeMemoryFileTree()`; pass `storage` to the builder and keep `store` for `clearFiles`.
  - Set `routerFeatures.files = hasFileFields`.
  - Pass `routerLimits: { maxUploadBytes, safeFileTypes: true, rejectFileStrings: true }` to `buildWebHandler` via a conditional spread.
  - Remove any `files` public option; `hasFileFields` is the gate.
  - Add `clearFiles(): Promise<{ deleted: number }>` to the `BrowserApp` facade; it calls the store's `clear`.
- **Why:** one fact decides the feature; the guards prevent a booted app that can never download or render its files, cannot copy another record's key through JSON, or cannot recover from a full file budget.

#### 17. `packages/mira/src/browser/client.ts` (Modify)

- **Type / Scope:** Page client.
- **Proposed Changes:** add `fetchFile(collection, id, filename, opts?: { token?: string; thumb?: string }): Promise<Response>`; build the URL with `buildFileUrl` and call the existing bridge fetch. Add `clearFiles(): Promise<{ deleted: number }>` that sends the clear-files control message. Add optional `maxUploadBytes` and `maxStoreBytes` to `BrowserClientConfig` and the worker init message, so a page can lower the limits and the worker uses the same numbers. Re-export `DEFAULT_BROWSER_MAX_UPLOAD_BYTES`, `DEFAULT_BROWSER_MAX_FILE_BYTES`, `DEFAULT_BROWSER_FILE_OVERHEAD_BYTES`, and `DEFAULT_BROWSER_MAX_STORE_BYTES` from `./config.js` so the page does not import the worker entry.
- **Why:** one resolver for the record-to-bytes path, one recovery action, and one pair of limit values across the page and the worker.

#### 18. `packages/mira/src/browser/worker.ts` (Modify)

- **Type / Scope:** Request worker init.
- **Proposed Changes:** read optional `maxUploadBytes` and `maxStoreBytes` from the init message and pass them to `createApp`. Handle the `clear-files` control message on the same serial queue chain as requests, so it cannot race an upload or the usage walk; call `app.clearFiles()` and post `{ type: "clear-files-result", id, result }`. Keep the appId and port contract.
- **Why:** the page config reaches the app construction.

#### 19. `packages/mira/src/browser/config.ts` (Create), `packages/mira/src/browser/index.ts` (Modify)

- **Type / Scope:** Browser constants and entry.
- **Proposed Changes:** `config.ts` exports `DEFAULT_BROWSER_MAX_UPLOAD_BYTES`, `DEFAULT_BROWSER_MAX_FILE_BYTES`, `DEFAULT_BROWSER_FILE_OVERHEAD_BYTES`, `DEFAULT_BROWSER_MAX_STORE_BYTES`, `APP_ID_PATTERN`, and `assertAppId` with no imports, so `storage.ts` and `guards.ts` can validate without importing `app.ts`. `index.ts` exports `BrowserStorage`, `BrowserStorageOptions`, and all four constants from `./config.js` (`DEFAULT_BROWSER_MAX_UPLOAD_BYTES`, `DEFAULT_BROWSER_MAX_FILE_BYTES`, `DEFAULT_BROWSER_FILE_OVERHEAD_BYTES`, `DEFAULT_BROWSER_MAX_STORE_BYTES`), plus the new `fetchFile`/`clearFiles` surface through `BrowserClient`. Remove the old `@/storage/browser.js` re-export.
- **Why:** the constants are importable from the page client without pulling the worker entry, and the browser entry is the only public home for the storage factory.

#### 20. `packages/mira/tsconfig.json`, `tsconfig.build.json`, `tsconfig.browser.json`, `tsconfig.browser.worker.json`, `tsconfig.browser.build.json` (Modify)

- **Type / Scope:** Build configuration.
- **Proposed Changes:** remove `src/storage/browser.ts`; keep `app.ts`, `client.ts`, and `opfs-tree.ts` in the browser and worker projects; keep `src/browser` excluded from the Node project. `src/browser/storage.ts` and `src/browser/guards.ts` are DOM-free and are pulled into the main program by the `tests/storage` imports; `src/storage/file-store.ts`, `src/storage/memory-tree.ts`, and `src/storage/quota.ts` are in the main project; remove `src/http/bridge.ts` from the main `exclude` list so it is in the main program for lint and typecheck (the server build still excludes it). No `tests/browser` or `tsconfig.browser-tests.json` is needed: the unit and oracle tests live in `tests/storage` and import only DOM-free modules; the OPFS adapter and the page client are covered by the Chrome smoke.
- **Why:** the pure policy, factory, guards, and bridge typecheck and lint in the Node project; the browser-only modules stay in the browser projects; the test tree never pulls DOM globals into `lib: ["ES2022"]`.

#### 21. `packages/mira/tests/storage/file-store.oracle.ts` (Create)

- **Type / Scope:** Oracle; owns `src/storage/file-store.ts` and `src/http/bridge.ts`.
- **Proposed Changes:** five `oracleProperty` laws:
  - **F1 round trip:** for every app, legal key, and generated byte array up to 64 KiB, upload makes the key exist, read returns the same bytes, list includes it, delete makes it absent and `read` `FileStorageNotFound`. A fixed history uploads a 1 MiB array.
  - **F2 namespace isolation:** two app stores never see, list, or delete each other's keys; `list` never returns the internal `files/<appId>/` prefix.
  - **F3 key safety:** for every unsafe key (empty, `.`, `..`, a segment with `..`, backslash, NUL, leading/trailing slash), operations fail with the typed error and the fake tree records no path outside the app root.
  - **F4 quota and budget containment:** a write that rejects with `QuotaExceededError`, or one that would exceed `maxStoreBytes` or the tree's reported quota fraction, fails with `FileStorageError({ quota: true })`, leaves no partial key, and a later small upload succeeds after `clear` or after the tree has room. An overwrite of the same key near the cap subtracts the old node and succeeds; a new-key replacement near the cap returns 507 until the old key is deleted or `clear` runs.
  - **F5 list and surface semantics:** with one key under `a/` and one at the root, `list("a/")` returns only the nested key with the prefix stripped, and `list("")` returns both keys; `list("missing/")`, `list("_thumbs/<key>/")`, and a trailing-slash prefix that names a file such as `list("root-key/")` return `[]` with the fake tree's touched-path log showing no directory creation. `url(key)` returns the key; `exists` is true after upload and false after delete; `delete` is idempotent; `clear` returns the deleted count and leaves the tree empty. On a generic tree I/O failure, `upload`, `read`, `exists`, `delete`, and `list` each fail with `FileStorageError`; a missing `read` stays `FileStorageNotFound`, a missing `exists` is `false`, a missing-prefix `list` is `[]`, and deleting a missing key succeeds. Calibrations: a list that ignores a present prefix, a list that returns the internal `files/<appId>/` prefix, a list that creates the missing prefix directory, and a policy that returns success or `FileStorageNotFound` on a generic I/O error.
  - **B1 bridge body fidelity:** for every generated byte array up to 64 KiB, the shared `copyBody` helper returns a distinct array with the exact bytes; a fixed 10 MiB cap-edge history passes, and an over-cap history throws `BridgeBodyTooLargeError` with its size and limit. The request/response header, status, GET/HEAD, 204/304, and invalid-body branches are covered by `tests/http/bridge.test.ts`, not by this law.
  - `owns`: `src/storage/file-store.ts#isValidKey`, `src/storage/file-store.ts#listSegments`, `src/storage/file-store.ts#effectiveCap`, `src/http/bridge.ts#copyBody`. Model: an independent `Map` keyed by `(appId, key)` and a touched-path log. Fake tree in the oracle file. The pure key, list-prefix, and budget rules plus the body helper are law-covered; the store methods, adapters, page client, cleanup, and bulk path are unit and Chrome e2e limits.
- **Why:** the policy and the bridge are the reusable contracts the feature relies on. The factory, adapters, cleanup, and bulk path are explicit limits covered by unit and e2e tests.

#### 22. `packages/mira/tests/storage/file-store.test.ts` (Create), `packages/mira/tests/storage/browser-storage.test.ts` (Create)

- **Type / Scope:** Unit tests.
- **Proposed Changes:**
  - `tests/storage/file-store.test.ts` (DOM-free): `makeBrowserFileStore` round trip, memory tree; two keys, one under `a/` and one at the root, with `list("a/")` returning only the nested key and `list("")` returning both; `list("missing/")`, `list("_thumbs/<key>/")`, and `list("root-key/")` returning `[]` with no directory created; a list that ignores the prefix, returns the internal prefix, or creates the directory fails; `exists` before/after delete; delete idempotence; unsafe keys; quota mapping; budget walk and clear count; a same-key overwrite near the cap; a new-key replacement near the cap returning 507; a fake tree that throws a generic I/O error on `upload`, `read`, `exists`, `delete`, and `list`, each mapping to `FileStorageError` while a missing `read` stays `FileStorageNotFound`, a missing `exists` is `false`, a missing-prefix `list` is `[]`, and deleting a missing key succeeds; `url(key) === key`; the `maxStoreBytes` default; and `DEFAULT_BROWSER_MAX_FILE_BYTES === DEFAULT_MAX_FILE_SIZE` plus `DEFAULT_BROWSER_FILE_OVERHEAD_BYTES === CONTENT_OVERHEAD_BYTES`.
  - `tests/storage/browser-storage.test.ts` (DOM-free): `BrowserStorage` factory and appId validation, and the `assertBrowserFileCollections` guards for protected without bearer or view rule, missing `mimeTypes`, active type, schema over the ceiling, and missing OPFS capability. The JSON and multipart text-part rejection is a route check, covered in `file-cleanup.test.ts`, not in the guard test.
  - The OPFS adapter and the page client (`fetchFile`, `clearFiles`) are covered by the Chrome smoke and quota smoke, not by a Node unit test.
- **Why:** the policy, factory, and guards are DOM-free and testable in the Node project; the DOM adapters and the page path are e2e.

#### 23. `packages/mira/tests/http/upload-limits.test.ts` (Modify)

- **Type / Scope:** HTTP limits.
- **Proposed Changes:** add a `maxUploadBytes` case: a body over the effective budget returns 413 and writes no key; a body under it succeeds; a declared content-length over the budget is rejected before reading; a schema over the ceiling is rejected at construction. Add a `makeFileKey` test: the server path keeps a sanitized original extension (`x.mp4` -> `.mp4`) and turns `x.a/b` into one segment ending `.bin`; the browser `safeFileTypes` path uses the MIME map (`image/png` named `x.html` -> `.png`, unknown -> `.bin`). Add a duplicate multipart file field case: 422 and no key remains.
- **Why:** the new limit is a shared behavior and needs a server-level test.

#### 24. `packages/mira/tests/http/file-cleanup.test.ts` (Create)

- **Type / Scope:** Route and bulk cleanup.
- **Proposed Changes:** with a recording `FileStorage`, a multipart create denied by a rule deletes its uploaded key; a failed update deletes the new key and leaves the old one; a successful create whose later route step fails keeps the key; a typed pre-write failure deletes, while a post-write `SqlError`, a `BatchMutationTimeoutError`, a `BatchMutationConflictError`, a `BatchMutationClosedError`, a decode defect, and an interruption each keep the key; a JSON body with a non-empty file field is rejected 422; a multipart text part named for a file field is rejected 422 and stores no key; a bulk JSON create/update with a file-field string is rejected 422; a bulk update/delete failing on the second entry leaves the first entry's bytes readable; a successful bulk mutation deletes the files after commit; a protected key copied into a public field still requires a token (with `file-serve.test.ts`).
- **Why:** the cleanup seam and the bulk path are where the data-loss risk lives.

#### 25. `packages/mira/tests/http/bridge.test.ts` (Modify)

- **Type / Scope:** Codec tests.
- **Proposed Changes:** request and response bodies round-trip as bytes for text, JSON, and binary content; invalid UTF-8 under `text/plain` is preserved; the 10 MiB cap still rejects in both directions. This test update lands in the shared correctness commit with item 1, so that commit is green.
- **Why:** the unit suite shows the fix next to the oracle.

#### 26. `packages/mira/tests/http/file-serve.test.ts` (Modify)

- **Type / Scope:** Download errors.
- **Proposed Changes:** a stub `FileStorage.read` failure maps to 502; a quota-marked failure maps to 507; a missing key remains 404; with `safeFileTypes`, a `.html` key serves as `application/octet-stream`, and without it the server keeps `text/html`; a key that appears in both a public and a protected field requires a token.
- **Why:** the error table must be true on downloads.

#### 27. `packages/mira/tests/telemetry/quota.test.ts` (Modify)

- **Type / Scope:** Quota classifier.
- **Proposed Changes:** keep the existing shape cases and point the import at `@/storage/quota.js` (or the `@/telemetry/quota.js` re-export).
- **Why:** the classifier moved but its cases stay.

#### 28. `packages/mira/tests/app/web-handler.test.ts` (Modify)

- **Type / Scope:** Handler seam.
- **Proposed Changes:** add a `files: true` case with a stub `FileStorage` and a file field, proving the two file routes are mounted and a multipart create reaches the service. Keep the `files: false` 404 case.
- **Why:** the router feature is the public seam the browser app sets.

#### 29. `packages/mira/vitest.oracle.config.ts` (Modify)

- **Type / Scope:** Oracle runner.
- **Proposed Changes:** include `tests/storage/*.oracle.ts` alongside `tests/collection-service/*.oracle.ts`.
- **Why:** the new oracle must run in `pnpm test:oracles`.

#### 30. `package.json` (Modify)

- **Type / Scope:** Root scripts.
- **Proposed Changes:** add `packages/mira/tests/storage/file-store.oracle.ts`, `packages/mira/src/storage/file-store.ts`, `packages/mira/src/storage/quota.ts`, and `packages/mira/src/http/bridge.ts` to `lint:oracles`. The pure policy and the bridge are now in the main TypeScript project, so the project-service parser resolves them.
- **Why:** the oracles ESLint preset must lint the new oracle and changed production files.

#### 31. `AGENTS.md` (Modify)

- **Type / Scope:** Agent instructions.
- **Proposed Changes:** add the file-storage gap-check command:
  `pnpm exec oracle-gaps --package packages/mira --source src/storage/file-store.ts,src/http/bridge.ts --config vitest.oracle.config.ts --test-timeout 150000 --seed 20261204`.
- **Why:** the oracle block lists every oracle's gap check.

### Example and docs

#### 32. `apps/example-browser/src/collections.ts` (Modify)

- **Type / Scope:** Example schema.
- **Proposed Changes:** add `attachment: Field.file({ required: false, protected: true, mimeTypes: ["image/png", "image/jpeg", "image/webp", "text/plain"] })` to `Posts`; add `delete: R.field("author").eq(R.authId(Users))` to `postRules`.
- **Why:** the example needs a real file field that demonstrates the safe allowlist and protected token, and the delete journey needs a delete rule or the route returns 403.

#### 33. `apps/example-browser/src/request-worker.ts` (Modify)

- **Type / Scope:** Example worker.
- **Proposed Changes:** use the init `appId` from `createApp({ appId, port })`; pass optional `maxUploadBytes` and `maxStoreBytes` from the init message. Remove the hardcoded appId.
- **Why:** the file namespace and the page identity must agree.

#### 34. `apps/example-browser/index.html` (Modify)

- **Type / Scope:** Example UI.
- **Proposed Changes:** add a Files section with a file input, upload, read, read-without-token, delete-record, and clear-files buttons, plus `#file-status` and `#file-content`.
- **Why:** the acceptance journey is visible and the smoke can drive it.

#### 35. `apps/example-browser/src/page.ts` (Modify)

- **Type / Scope:** Example page.
- **Proposed Changes:**
  - Fix `apiFetch`: set `content-type: application/json` only for a string body, so `FormData` keeps its boundary.
  - Add `attachment: Schema.optional(Schema.NullOr(Schema.String))` to `PostSchema` and `CreatedPostSchema`, so the key survives decoding.
  - Import `DEFAULT_BROWSER_MAX_FILE_BYTES` and `DEFAULT_BROWSER_FILE_OVERHEAD_BYTES` from `@gettersethya/mira/browser/client`; the page preflight uses `DEFAULT_BROWSER_MAX_FILE_BYTES`, or `maxUploadBytes - DEFAULT_BROWSER_FILE_OVERHEAD_BYTES` when the page overrides the ceiling. Read optional `maxUpload` and `maxStore` query parameters, pass the same `maxUploadBytes` and `maxStoreBytes` to `createBrowserClient` so the worker init receives them.
  - Add a clear-files action that confirms it deletes every file under the app, including live attachments, then calls `client.clearFiles()` and shows the deleted count.
  - Upload a `FormData` with `title`, `body`, `author`, and `attachment`.
  - Use `client.fetchFile("posts", id, key, { token })`; mint the token with `POST /api/files/token`.
  - Render an image with `<img>` only for the allowed image types; render text with `textContent`; offer a download through `<a download>` for everything else; a Blob URL is only an `<img>` source or a download anchor, never a page navigation, frame, or `window.open`.
  - Delete the post and show that a later read is 404.
- **Why:** the example is the reference for the record-to-bytes resolver and the safe rendering contract.

#### 36. `apps/example-browser/scripts/smoke.ts` (Modify)

- **Type / Scope:** Browser smoke.
- **Proposed Changes:** after login, create two posts, one with a PNG and one with the text file; read both; reload, log in again, read again; read a protected file without a token and expect 403; submit a file over the 8 MiB file limit and expect the page rejection and no record; load a page with `maxStore=2097152`, upload two 1.5 MiB files in two posts, expect the second to return 507, click clear files, upload again and expect 201; delete a post and expect 404.
- **Why:** real OPFS persistence, protected rejection, oversize rejection, and delete cleanup in Chrome.

#### 37. `apps/example-browser/scripts/file-quota.ts` (Create)

- **Type / Scope:** Browser quota smoke.
- **Proposed Changes:** launch Chrome with CDP; navigate; wait for `Ready (OPFS)`; then read `Storage.getUsageAndQuota` and set the override to the finished boot usage plus 1 MiB (or run the file store in memory mode with an injected quota tree). Upload a 2 MiB file, assert 507 `insufficient_storage`, then upload 16 KiB and assert 201. Do not set a quota below the SQLite boot footprint; the override must follow the boot, not precede it.
- **Why:** the real `QuotaExceededError` path is not reachable from Vitest.

#### 38. `apps/example-browser/package.json` (Modify)

- **Type / Scope:** Example scripts.
- **Proposed Changes:** add `"file-quota": "node scripts/file-quota.ts"`.
- **Why:** CI and local runs need one command.

#### 39. `.github/workflows/browser-smoke.yml` (Modify)

- **Type / Scope:** CI.
- **Proposed Changes:** run `pnpm --filter mira-example-browser file-quota` after the existing smoke. Keep the `verify:rebuild` step.
- **Why:** the real quota path and worker survival run in CI.

#### 40. `apps/example-browser/scripts/build.ts` (Modify)

- **Type / Scope:** Bundle guard.
- **Proposed Changes:** set `metafile: true` and assert the request-worker input graph has no `@cf-wasm/photon`, `files-sdk`, `nodemailer`, or `node:` input; also scan every emitted `dist/*.js` for a dynamic Photon chunk. Keep the existing SQLite-in-page guard.
- **Why:** the bundle is the only place that proves the browser worker is free of Node-only modules.

#### 41. `apps/example-browser/README.md` (Modify)

- **Type / Scope:** Example docs.
- **Proposed Changes:** document the file field, the allowlist, the 9 MiB request-body ceiling, the 8 MiB default file limit, the effective collection budget, the 32 MiB budget with `clearFiles`, the JSON and multipart text-part rejection, the protected token, the memory-mode lifecycle, the OPFS namespace, the rendering contract, and the quota smoke.
- **Why:** the example is the runnable reference.

#### 42. `apps/landing/src/lib/docs/content/browser.md` (Modify)

- **Type / Scope:** Public docs.
- **Proposed Changes:**
  - Replace the "Files and uploads" limit with a Files section.
  - Document the key/record/namespace split, the 9 MiB request-body ceiling, the 8 MiB default file limit, the effective collection budget, the 32 MiB file budget and `clearFiles`, 413/507/502, protected fields requiring bearer plus a view rule, the `mimeTypes` allowlist and active-type rejection, the browser JSON and multipart text-part file-field rejection, extension-derived content type, memory-mode lifecycle, the rendering contract, the OPFS namespace, and the #92 eviction and reclamation dependency.
  - Update the mounted-routes sentence and the bridge body sentence (bytes in both directions).
  - Update the `BrowserStorage` limit sentence that says it refuses every operation.
  - Update the HTTP API status table and budget formula in `apps/landing/src/lib/docs/content/http-api.md`: include `maxUploadBytes`, the effective collection budget, and the 507 `insufficient_storage` row.
  - Keep the no-security-boundary warning and add the cross-user record-authoring note.
- **Why:** the public page is the source of truth for what the browser backend does.

#### 43. `apps/landing/src/lib/docs/support-matrix.ts` (Modify)

- **Type / Scope:** Support matrix.
- **Proposed Changes:** update the Browser row notes, the "Browser server runtime" not-supported sentence, and the "Local and S3 storage" feature row so the Browser cell is OPFS file storage, limited, with the #92 eviction/reclamation dependency. Run `pnpm --filter @gettersethya/mira-landing docs:matrix`.
- **Why:** the generated support page must match the new capability.

#### 44. `docs/designs/browser-runtime-scope.md` (Modify)

- **Type / Scope:** Scope record.
- **Proposed Changes:** add a banner at the top: files are superseded by `docs/designs/browser-opfs-files.md` (#90). Update the storage section, the mounted/omitted routes, and the known gaps to point at this design. Keep the rest of the #32 scope.
- **Why:** the old record must not claim files are excluded after this ships.

#### 45. `docs/designs/browser-opfs-files.md` (Create)

- **Type / Scope:** Design record.
- **Proposed Changes:** this document.
- **Why:** the design is part of the change and the pull request evidence.

#### 46. `CHANGELOG.md` (Modify)

- **Type / Scope:** Release notes.
- **Proposed Changes:** under `## [Unreleased]`, add the browser file storage, the bridge byte fix in both directions, the failed-upload cleanup, the bulk after-commit cleanup, the quota marker and 507 mapping, the per-app file budget and `clearFiles`, the safe browser key extension, the JSON file-field rejection in the browser, the protected-field matching fix, and the thumbnail default change. Update the existing browser-slice sentence that says the slice omits files; do not only append a new bullet.
- **Why:** the release helper reads this section.

### Verification Plan

- **Build order:** `pnpm --filter @gettersethya/mira-collection build`, `pnpm --filter @gettersethya/mira-client build`, `pnpm --filter @gettersethya/mira build`, then `pnpm --filter mira-example-browser build`.
- **Typecheck:** `pnpm --filter @gettersethya/mira typecheck` (Node, browser DOM, browser WebWorker) and `pnpm --filter mira-example-browser typecheck`.
- **Unit:** `pnpm --filter @gettersethya/mira test` for the storage, router, cleanup, bridge, file-serve, quota, and handler tests.
- **Oracle:** `pnpm test:oracles` and `pnpm lint:oracles`.
- **Gap check:** `pnpm exec oracle-gaps --package packages/mira --source src/storage/file-store.ts,src/http/bridge.ts --config vitest.oracle.config.ts --test-timeout 150000 --seed 20261204`. Zero gaps.
- **Browser smoke:** `pnpm --filter mira-example-browser smoke` in Chrome with the one-shot static server.
- **Quota smoke:** `pnpm --filter mira-example-browser file-quota` in Chrome with CDP.
- **Docs:** `pnpm --filter @gettersethya/mira-landing docs:matrix`, `pnpm --filter @gettersethya/mira-landing docs:api`, and `pnpm --filter @gettersethya/mira-landing check:docs`.
- **CI:** the `Browser smoke` workflow and the `Oracles` job. The repository `ci.yml` keeps its lint, typecheck, and test jobs.
- **Lint:** the repository lint gate. Send no new warning; do not add a suppression.

## Future Improvements

- **#92 follow-ups.** Usage display and automatic reclamation. The eviction marker, warning, Reset, and `files/<appId>/` clearing ship in `docs/designs/browser-opfs-eviction.md`. A follow-up can expose `navigator.storage.estimate()` and the persist result.
- **Boot reconciliation.** With #92 and a page-to-worker lock flag, reclaim unreferenced bytes older than a grace window.
- **Chunked bridge.** A begin/chunk/end protocol would remove the 10 MiB file ceiling and the whole-body memory cost.
- **Service Worker route.** A normal URL for downloads, with the same record and token rules.
- **Export.** A copy-out path for files and the database.
- **Content addressing or inline small files.** Deduplicate bytes or commit small files with the record.
- **Concurrent file reads.** Move read-only file requests off the single request queue.
- **A dedicated file worker.** The tree port already isolates the policy.

## Additional Resources

- [Issue #90](https://github.com/GetterSethya/mira/issues/90)
- [Issue #32](https://github.com/GetterSethya/mira/issues/32)
- [Issue #92](https://github.com/GetterSethya/mira/issues/92)
- `docs/designs/browser-runtime-scope.md`, `docs/designs/browser-telemetry-opfs.md`, `docs/designs/browser-table-rebuild-opfs.md`
- `apps/landing/src/lib/docs/content/browser.md`
- `packages/mira/src/browser/*`, `packages/mira/src/http/{bridge,files,file-serve,file-token,router}.ts`
- `.egm/browser-opfs-files-2026-12-04/` (local evidence: concepts brief, spike report, review reports)
