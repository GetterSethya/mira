Store uploaded files on local disk for development, or in an S3-compatible bucket for shared deployments. The builder selects the backend, and file keys stay opaque in both cases.

## At a glance

- Local disk is the default for development, and an S3 bucket must already exist before you select S3-compatible storage. [S3-compatible storage](#s3-compatible-storage)
- The builder call is the source of truth. Setting `use_s3` in `_config` does not swap the backend.

## Local disk

```ts
import { LocalFileStorage } from "@gettersethya/mira"

.storage(LocalFileStorage({ directory: "./uploads" }))
```

Local disk storage is the default choice for development. Keys are opaque strings. Local storage confines every key to the root, rejecting absolute or escaping paths. Uploads create parent directories, deletes are forced, and `url()` returns `/files/<key>` synchronously.

The dashboard storage description shows the live local directory and contains no credentials. Keep the directory on backed-up storage, because database backups do not include uploaded files.

## S3-compatible storage

Works with AWS S3, MinIO, RustFS, R2, and other compatible services:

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

Every field accepts a plain value or an Effect `Config`, resolved once at build, so a missing variable fails at startup rather than on first upload. Path-style is the default. Set `forcePathStyle: false` for virtual-host style and `publicBaseUrl` for a CDN. Create the bucket before startup. No `@aws-sdk/*` package is involved.

The `_config` table also carries `use_s3` and `s3_*` legacy keys, but the current storage layer is activated by `.storage(S3CompatibleStorage(...))`, not by those rows. Use the builder call as the source of truth. Do not assume setting `use_s3` swaps the backend. An incomplete `use_s3=true` row logs a warning and yields no S3 config instead of crashing boot.

The dashboard storage description shows the live S3 endpoint, bucket, and region. It contains no credentials.

## Thumbnails

`ThumbnailServicePhotonLive` is wired into the foundation layer and supports JPEG, PNG, and WebP through `@cf-wasm/photon`. The file-serving route accepts a `thumb` spec in `WxH[tbf]` form.

- `t` is cover, `b` is contain, and `f` is fill. No suffix defaults to cover.
- A `0` axis scales proportionally. `0x0` returns the source size.
- Unknown specs serve the original.
- Results are cached best-effort at `_thumbs/<filename>/<spec>`.
- A resize failure falls back to the original.

The app hardcodes the Photon layer. `ThumbnailServiceNoopLive` exists internally for tests and is not a public builder option.

Protected files still need a file token or an admin session. See [security](/docs/operations/security/).

## Continue

- [Configuration](/docs/operations/configuration/): builder order, `_config` keys, and boot behavior.
- [Security](/docs/operations/security/): protected file downloads and admin bypass.
- [HTTP API](/docs/reference/http-api/): file routes, file tokens, and thumbnail parameters.
