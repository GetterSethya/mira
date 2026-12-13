Store browser uploads in OPFS under the app namespace, enforce MIME and size limits, and serve protected files. Browser files use the same `Field.file()` builder as the server.

## File fields

A browser app that declares a `Field.file()` collection field stores uploads in the Origin Private File System under `files/<appId>/`. SQLite WASM keeps its database in the sibling `opfs/` directory; PGlite keeps rows in IndexedDB and files in OPFS.

The record stores a bare generated key, and the browser storage maps that key under the app namespace:

```ts
cover: Field.file({
  required: false,
  protected: true,
  mimeTypes: ["image/png", "image/jpeg", "image/webp", "text/plain"]
})
```

[Files and uploads](/docs/core/files/) owns the key, filename, URL, and storage-identifier distinction. `appId` is the file scope; changing it orphans the files in that scope.

## Limits and status

- Request-body ceiling: 9 MiB (`DEFAULT_BROWSER_MAX_UPLOAD_BYTES`).
- Collection multipart budget: the minimum of 64 MiB, `maxUploadBytes`, and 1 MiB plus the sum of per-file maximums. Each file field defaults to 8 MiB.
- Page preflight: `File.size` is checked against 8 MiB (`DEFAULT_BROWSER_MAX_FILE_BYTES`), or `maxUploadBytes` minus 1 MiB (`DEFAULT_BROWSER_FILE_OVERHEAD_BYTES`) when the page lowers the ceiling.
- A schema whose per-file maximums cannot fit the ceiling is rejected at boot.
- Over the effective request budget: `413`, before the record commits and with no partial key.
- OPFS quota or per-app file budget: `507 { error: "insufficient_storage", reason }`, with no partial key and the worker still serving.
- Other storage I/O: `502 { error: "storage_error", reason }`.
- Missing key or record: `404`.

The per-app file budget is 32 MiB (`DEFAULT_BROWSER_MAX_STORE_BYTES`), lowered to one quarter of the reported origin quota when `navigator.storage.estimate()` reports one. Usage is measured by walking `files/<appId>/` before each upload.

`BrowserApp.clearFiles()` and the page Clear all files action delete `files/<appId>/` and reset usage. That is destructive: it also deletes files that surviving records still reference, and those reads return 404. It does not clear the database.

## Protected files

A protected field requires `auth: "bearer"` and a collection `view` rule. Mint a five-minute token with `POST /api/files/token` and pass it to `BrowserClient.fetchFile(collection, id, key, { token })`. A missing, invalid, or cross-collection token returns `403`, as does a collection without a view rule. A token still enforces the view rule. Render untrusted bytes as [Browser security](/docs/runtime/browser/security/) describes.

## Allowlist and rejection

A browser file field must declare a non-empty `mimeTypes` allowlist. It may not allow `text/html`, `application/xhtml+xml`, `image/svg+xml`, `application/javascript`, `text/javascript`, `application/xml`, or `text/xml`. The file route serves any of those as `application/octet-stream`.

The key extension comes from the validated upload MIME, not the client filename, so an `image/png` upload named `x.html` still serves as `image/png`.

The browser app rejects a JSON create or update, a bulk JSON record, or a multipart text part named for a file field with `422`. File values enter only through multipart file parts. That divergence is deliberate: it stops one user copying another record key into their own record or a public field.

## Memory mode and thumbnails

A memory database uses an in-memory file tree, and a reload loses the rows and the files together. A durable preset uses OPFS for files. `?thumb=` is ignored: the browser platform supplies the no-op thumbnail service, so the original bytes are returned and no thumbnail key is written.
