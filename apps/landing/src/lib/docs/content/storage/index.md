Pick where uploaded files live: a directory on this server's disk, or a bucket in an S3-compatible object store. Both backends sit behind the same `.storage(...)` builder step and the same opaque file keys, so the choice is about where the bytes live, not how records reference them.

## At a glance

- An S3-compatible backend needs a bucket that already exists. [S3-compatible storage](#s3-compatible-storage)
- The builder, not `use_s3` in `_config`, picks the backend.

## Choose a backend

```ts
import { Config } from "effect"
import { LocalFileStorage, S3CompatibleStorage } from "@gettersethya/mira"

.storage(LocalFileStorage({ directory: "./uploads" }))

// or, with a bucket that already exists:

.storage(
  S3CompatibleStorage({
    endpoint: Config.String("S3_ENDPOINT"),
    bucketName: Config.String("S3_BUCKET_NAME"),
    regionName: Config.String("S3_REGION_NAME").pipe(Config.withDefault("us-east-1")),
    accessKey: Config.Redacted("S3_ACCESS_KEY"),
    secret: Config.Redacted("S3_SECRET")
  })
)
```

Local disk keeps files in one directory on one machine, which is enough until you run more than one instance or outgrow the disk. An S3-compatible bucket keeps files in shared object storage that every instance can read and write. Neither choice changes collection definitions, upload routes, or file keys.

| Question | Local disk | S3-compatible |
|---|---|---|
| Where the bytes live | A directory on the server filesystem | A bucket in AWS S3, MinIO, RustFS, R2, or another compatible store |
| Shared by instances | No, unless the directory is itself shared storage | Yes, point every instance at the same bucket |
| Setup before boot | None, uploads create parent directories | The bucket must already exist |
| Backup unit | The directory, separately from the database | The bucket, under the provider's own backup or versioning |

## Local disk

```ts
import { LocalFileStorage } from "@gettersethya/mira"

.storage(LocalFileStorage({ directory: "./uploads" }))
```

Keys are opaque strings, confined to the configured root. Uploads create parent directories, deletes are forced, and `url()` returns `/files/<key>` synchronously. The dashboard storage description shows the live local directory and contains no credentials. Keep the directory on backed-up storage, because database backups do not include uploaded files. The [Local disk](/docs/storage/local-disk/) page covers directories, permissions, serving URLs, and backups.

## S3-compatible storage

```ts
import { Config } from "effect"
import { S3CompatibleStorage } from "@gettersethya/mira"

.storage(
  S3CompatibleStorage({
    endpoint: Config.String("S3_ENDPOINT"),
    bucketName: Config.String("S3_BUCKET_NAME"),
    regionName: Config.String("S3_REGION_NAME").pipe(Config.withDefault("us-east-1")),
    accessKey: Config.Redacted("S3_ACCESS_KEY"),
    secret: Config.Redacted("S3_SECRET")
  })
)
```

Every field accepts a plain value or an Effect `Config`, resolved once at build, so a missing variable fails at startup rather than on first upload. Path-style addressing is the default. The dashboard storage description shows the live S3 endpoint, bucket, and region, and contains no credentials. The [S3-compatible](/docs/storage/s3/) page covers the endpoint, bucket, region, credentials, and public base URL.

## Thumbnails

`ThumbnailServicePhotonLive` is the Node platform's thumbnail layer and supports JPEG, PNG, and WebP through `@cf-wasm/photon`. The file-serving route accepts a `thumb` spec in `WxH[tbf]` form.

- `t` is cover, `b` is contain, and `f` is fill. No suffix defaults to cover.
- A `0` axis scales proportionally. `0x0` returns the source size.
- Unknown specs serve the original.
- Results are cached best-effort at `_thumbs/<filename>/<spec>` in the same storage backend.
- A resize failure falls back to the original.

The platform supplies the thumbnail layer: Node uses `ThumbnailServicePhotonLive`, Bun uses `ThumbnailServiceBunLive`, and the browser uses `ThumbnailServiceNoopLive`. An app with no file fields also uses the no-op layer, which is not a public builder option.

Protected files still need a file token or an admin session. See [security](/docs/operations/security/).

## Continue

- [Local disk](/docs/storage/local-disk/): directories, permissions, serving URLs, and backups.
- [S3-compatible](/docs/storage/s3/): endpoint, bucket, region, credentials, and public URLs.
- [Files and uploads](/docs/core/files/): file fields, multipart uploads, and protected reads.
- [Configuration](/docs/operations/configuration/): builder order, `_config` keys, and boot behavior.
- [HTTP API](/docs/reference/http-api/): file routes, file tokens, and thumbnail parameters.
