Give a collection a file field, send the bytes with a multipart create or update, and serve them back from a storage backend. The record keeps only a generated key; the bytes live in storage you configure.

## At a glance

- Browser apps work differently: a browser file field rejects HTML, SVG, and script MIME types, and the browser app file budget is 32 MiB. [Browser differences](#browser-differences)

## File fields

```ts
import { BaseCollection, Bytes, Field } from "@gettersethya/mira"

export const Posts = BaseCollection.define("posts", {
  title: Field.text({ required: true }),
  cover: Field.file({
    required: false,
    maxSize: Bytes.fromMB(5),
    mimeTypes: ["image/jpeg", "image/png", "image/webp"],
    protected: true
  })
})
```

`Field.file` stores a filename string, never the bytes. `maxSize` takes `Bytes.fromKB`, `fromMB`, `fromGB`, or `fromTB` and defaults to 8 MiB per field. `mimeTypes` is an allowlist checked on upload. `protected: true` makes every read need a file token. An upload that breaks the size or type returns `422`.

## Uploads and storage keys

There is no separate upload endpoint. Send `multipart/form-data` to the create or update route; a multipart create returns `201` and an update returns `200`.

```bash
curl -X POST http://localhost:8080/api/collections/posts \
  -H "Authorization: Bearer $MIRA_TOKEN" \
  -F 'title=Hello from curl' \
  -F 'cover=@./cover.png'
```

The stored key is `<uuid>.<extension>`, or `.bin` when the type has no extension, and that key is all the record keeps. A failed upload deletes every key it allocated.

The multipart budget is `min(64 MiB, maxUploadBytes, 1 MiB overhead plus the sum of each file field's max)`, with each file field defaulting to 8 MiB. At most 64 parts, non-file parts cap at 64 KiB, and a JSON body over 32 MiB is rejected before it is read. Over the budget or too many parts returns `413`; a bad field or a file over its own limit returns `422`.

Choose the backend with `.storage(...)`: `LocalFileStorage({ directory: "./uploads" })` for disk, or `S3CompatibleStorage` for S3, MinIO, RustFS, or R2. Keys are opaque, and local storage confines them to its root. The [Storage](/docs/operations/storage/) page covers both backends.

## Protected reads

Files are served from `GET /api/files/:collection/:id/:filename`. The filename must be plain (no `/`, `\`, `..`, or NUL) and must exactly match a file field on the record, or the route returns `404`. An unprotected field is served directly.

A protected field needs a short-lived token. Mint one for the current session:

```bash
curl -X POST http://localhost:8080/api/files/token \
  -H "Authorization: Bearer $MIRA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"collection":"posts"}'
```

The response is `{ token, expiresAt }`. The token lasts five minutes, carries the collection in `filecol`, and still runs the record's `view` rule. Pass it as `?token=`: a missing, invalid, or cross-collection token returns `403`, and so does a collection without a view rule.

Add `?thumb=200x200t` for a resized variant. Specs are `WxH`, `WxHt` for cover, `WxHb` for contain, and `WxHf` for fill; results cache at `_thumbs/<filename>/<spec>` and a resize failure serves the original. The [HTTP API](/docs/reference/http-api/) lists the route, and [Storage](/docs/operations/storage/) covers thumbnail support.

## Browser differences

A browser file field must declare a non-empty `mimeTypes` allowlist, and it may not allow `text/html`, `application/xhtml+xml`, `image/svg+xml`, `application/javascript`, `text/javascript`, `application/xml`, or `text/xml`. Those HTML, SVG, and script types are rejected, and the file route serves any of them as `application/octet-stream`.

Files live in OPFS under `files/<appId>/`. The request ceiling is 9 MiB and the per-app file budget is 32 MiB, lowered to a quarter of the reported origin quota when `navigator.storage.estimate()` reports one. Exhausting either returns `507 insufficient_storage`, and `clearFiles()` deletes the app's namespace, including bytes that surviving records still reference.

File values enter only through multipart file parts. A JSON create or update that sets a file field returns `422`, the key extension comes from the validated MIME rather than the client filename, and `?thumb=` is ignored so the original bytes are returned.

Render untrusted bytes on the page: an allowed image goes in an image element, text goes through `textContent`, and every other type goes behind a download link. Never use `innerHTML`, an `iframe`, or top-level navigation. [Browser storage](/docs/runtime/browser/storage/) covers OPFS and quotas, and [Browser security](/docs/runtime/browser/security/) covers the origin model.

## Continue

- [Storage](/docs/operations/storage/): local disk, S3-compatible storage, and thumbnails.
- [Writes and files](/docs/client-sdk/writes/): the client calls that upload and fetch.
- [HTTP API](/docs/reference/http-api/): routes, upload limits, and status codes.
- [Browser storage](/docs/runtime/browser/storage/): OPFS files, quotas, and eviction.
