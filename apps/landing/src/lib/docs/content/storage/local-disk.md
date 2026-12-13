Store and serve uploads from a directory on the server's own disk. Local disk is the default for development: one config value, no bucket to create, and files you can inspect with ordinary filesystem tools.

## Configure local disk

```ts
import { LocalFileStorage } from "@gettersethya/mira"

.storage(LocalFileStorage({ directory: "./uploads" }))
```

`directory` is the storage root: every key is resolved against it, and the local layer rejects absolute paths and keys that escape the root. The dashboard storage description shows the live local directory and contains no credentials.

## Directories and permissions

Uploads create parent directories automatically, so the root does not need subdirectories prepared in advance. The process running Mira needs:

- write access for uploads, deletes, and thumbnail cache entries
- read access to serve files back

Keep the directory writable by only that process. Prefer a dedicated subdirectory over a shared project folder so application code and uploaded bytes stay separate.

Deletes are forced: removing a key that no longer exists is not an error. Listing and reading are confined to the same root, so a crafted key cannot reach files outside the directory.

## Serving files

`url()` returns `/files/<key>` synchronously. Downloads go through the file route: an unprotected file field is served directly, while a protected field needs a short-lived file token or an admin session and stays filtered by the collection `view` rule. See [files and uploads](/docs/core/files/) for the route and token rules and [security](/docs/operations/security/) for the admin bypass.

## Backups

Database backups do not include uploaded files. Back up the storage directory, or the volume it lives on, on the same schedule as the database, including `_thumbs`. Restore both together, so records and the files they reference stay consistent.

If you later move to several instances, put this directory on shared storage or switch to the [S3-compatible](/docs/storage/s3/) backend. Each instance otherwise sees only its own disk.

## Thumbnails

The file-serving route generates resized variants and caches them best-effort at `_thumbs/<filename>/<spec>` inside this same directory. The [Storage](/docs/storage/#thumbnails) page owns the thumbnail specs and fallback behavior.

## Continue

- [Storage](/docs/storage/): compare local disk with S3-compatible storage.
- [S3-compatible](/docs/storage/s3/): endpoint, bucket, region, credentials, and public URLs.
- [Files and uploads](/docs/core/files/): file fields, multipart uploads, and protected reads.
- [Security](/docs/operations/security/): protected file downloads and the admin bypass.
- [HTTP API](/docs/reference/http-api/): file routes, file tokens, and thumbnail parameters.
