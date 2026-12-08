# Browser PGlite Asset Delivery and First-Boot Budget (#110)

- **Author:** Getter Sethya
- **Status:** Implemented
- **Date:** 2026-12-08
- **Issue:** [#110](https://github.com/GetterSethya/mira/issues/110)
- **Parent:** [#39](https://github.com/GetterSethya/mira/issues/39)
- **Related:** [#32](https://github.com/GetterSethya/mira/issues/32), [#105](https://github.com/GetterSethya/mira/pull/105), [#108](https://github.com/GetterSethya/mira/issues/108), [#111](https://github.com/GetterSethya/mira/issues/111), [#112](https://github.com/GetterSethya/mira/issues/112)
- **Evidence:** `.egm/pglite-assets-110-2026-12-08/` (local-only) holds the draft, the reviews, the spike server, the measurement script, and the RED/GREEN logs. This document carries the durable summary.

--------------------------------------------------------------------------------

## Decision

- **The preset timeouts are plan data.** `planBrowserDatabase` gives
  `pglite-memory` and `pglite-idb` a ready timeout of 60 000 ms and a dispose
  timeout of 15 000 ms. Every other builtin or custom kind, including a custom
  kind whose name starts with `pglite`, keeps 20 000 ms and 5 000 ms. A custom
  PGlite-backed preset must pass `readyTimeoutMs` / `disposeTimeoutMs`.
- **Durability is the two persistent kinds.** `isDurableBrowserKind` is true for
  `sqlite-wasm-opfs` and `pglite-idb`, and false for every other builtin or
  custom kind and for `undefined`.
- **The client resolves once.** `resolveBrowserBudget` returns the caller's
  explicit value, then the plan value, then the 20 000 / 5 000 fallback. The
  budget is the ready timeout plus the dispose ack timeout. It does not throw
  when the plan is absent. The storage probe keeps its own 20 000 ms budget; the
  boot timeout does not extend it.
- **The asset filenames stay stable.** PGlite resolves `pglite.wasm`,
  `pglite.data`, and `initdb.wasm` with `new URL(..., import.meta.url)` relative
  to its emitted chunk. Versioning comes from the deployment path, not from
  renamed files and not from an asset loader.
- **A build is a physical directory.** The repo e2e fixture is a Vite app; its
  harness runs a postbuild after `vite build`. It emits a content-addressed id, moves
  every subresource into `dist/v/<id>/`, and leaves only the entry document and
  `build-id.json` at the root. `/v/<id>/...` maps to that directory and is
  served with `cache-control: public, max-age=31536000, immutable`. The id is
  computed after compression, over the exact files that will be served
  (excluding the entry document and source maps), so the URL and the bytes
  cannot diverge.
  Any directory under `v/` is served immutably; uploading the build is
  the deploy step's job.
- **The entry document is never immutable.** `/` serves `dist/index.html` with
  `no-cache` and a strong ETag, and the document loads the Vite entry from
  `./v/<id>/assets/...` through `<base href="./v/<id>/">`. A reload revalidates the document (usually 304) and then uses the immutable
  subresources. The build directory is the authority: any directory under `v/`
  is served, and an id whose directory is gone answers 404, so a returning
  user always has a revalidated path to the new id.
- **Deploy order is part of the contract.** Upload the whole `v/<newid>/`
  directory first and verify it, then switch the entry document and
  `build-id.json` last. Never write into a live id directory. A host may retain
  the previous `v/<id>/` for at least one deploy window (typically one release)
  so in-flight pages keep working; the example build wipes `dist/`, so old ids
  disappear on a rebuild. `verify:host` proves a retained directory is still
  served; the duration itself is a host policy.
- **Compression happens at build time.** The build writes a `.br` and a `.gz`
  sibling for every compressible file above 1 KiB, and the server picks the
  highest-quality encoding from `Accept-Encoding` (q-values respected). The
  server does no per-request brotli work on the 8.7 MiB WASM file.
- **`pglite.data` is fetched on every cold load.** It is not a once-per-profile
  download; only the HTTP cache makes a reload free.

## Spike and host evidence

Windows, installed Chrome headless, emitted
`packages/mira/tests/browser/e2e/fixture/dist/`. The size table is from the
spike; the boot rows are from the e2e host check on the shipped fixture (the
earlier spike measured 24.3-24.4 s cold on the same profile).

| Asset | Raw MiB | gzip MiB | brotli MiB |
|---|---:|---:|---:|
| `pglite.wasm` | 8.70 | 3.15 | 2.84 |
| `pglite.data` | 5.95 | 2.03 | 1.27 |
| `initdb.wasm` | 0.28 | 0.13 | 0.11 |
| PGlite total | 14.93 | 5.31 | 4.22 |
| `wa-sqlite.wasm` (not fetched by PGlite) | 0.57 | 0.28 | 0.26 |

| Run | Cache | Ready | Server transfer |
|---|---|---|---:|
| Cold, fresh profile, 2 Mbps / 40 ms | disabled | 22.7-23.1 s | 4.53 MiB over 7 requests |
| Warm, same profile, new browser process | enabled | 2.5 s | 0 bytes, 0 asset requests |
| Cold, fresh profile, unthrottled | disabled | 4.5-4.8 s | 4.53 MiB over 7 requests |

The 4.53 MiB is the whole page: three PGlite assets (4.22 MiB brotli) plus
JavaScript chunks. The three assets account for 3 of the 7 requests. The boot
rows are ranges across three runs on this machine. Asset bytes are counted at
the server because PGlite fetches them inside the request worker, and worker
resources do not appear in the page's
`PerformanceResourceTiming` timeline.

The cold number is above the old flat 20 000 ms client default. Before the
client rebuild, the example host reproduced the defect exactly:
`BrowserBootError: The request worker did not become ready within 20000 ms`.

## Oracle evidence

- Laws: L7 (per-kind plan timeouts), L8 (resolution order, never throws), and
  L9 (durability flag), all in
  `packages/mira/tests/storage/database-plan.oracle.ts`.
- RED: on unchanged production, `browser-database/boot-budget` failed at
  `readyTimeoutMs` (observed `undefined`, owed `60_000`); 14 of 123 tests in
  the file failed. L8 could not be red because its function did not exist; its
  evidence is the first-GREEN crash gaps plus the `resolver-throws`
  calibration.
- GREEN: gate seed 20261205, all 6 oracle files pass, 194 tests in the file,
  70 mutants, 70 killed, 0 gaps, 0 unowned warnings.
- L9 had no RED because the earlier gap run left the function unowned (L9 now owns it); its
  evidence is the three durability mutants that run left surviving and the
  later run kills.
- Calibrations: L7 has six (PGlite at 20 s, SQLite OPFS at 60 s, SQLite memory
  at 60 s, PGlite dispose at 5 s, custom at 60 s, `pglite-custom` at 60 s);
  L8 has eight (plan ignored, ready override ignored, dispose override ignored,
  zero override dropped, no-plan override ignored, swapped overrides, fallback
  raised, resolver throws); L9 has three (PGlite IDB reported ephemeral, SQLite
  memory reported durable, undefined reported durable).

## Laws

- **L7:** For every browser database kind, the plan's ready and dispose
  timeouts are 60 000 and 15 000 ms for the two PGlite kinds, and 20 000 and
  5 000 ms for every other builtin or custom kind.
- **L8:** For every plan or no plan and every ready and dispose override, the
  resolved timeout is the override when given, otherwise the plan value when a
  plan exists, otherwise 20 000 / 5 000 ms, and the resolver does not throw.
- **L9:** For every browser database kind or `undefined`,
  `isDurableBrowserKind` is true for `sqlite-wasm-opfs` and `pglite-idb` only,
  and false for every other builtin or custom kind.

## Limits

- The payload size is the published PGlite engine build. Mira does not repack
  or tree-shake it; a smaller payload is an upstream engine change.
- 60 000 ms is a ceiling, not a guarantee. A slower link still fails boot; the
  error names the effective budget. The 15 000 ms dispose value is the value
  the example passed explicitly before #110; the drain holds the app and
  database locks until the ack or that timeout.
- A custom kind receives 20 000 / 5 000. A custom PGlite-backed preset must
  override both, because the plan cannot know what a string kind boots.
- The recorded numbers depend on this machine, the installed Chrome, and the
  2 Mbps / 40 ms profile. The script records the method; the docs record the
  ranges.
- The versioned directory and deploy order are conventions. A CDN or object
  store can implement the same contract, but any intermediary must preserve
  `Vary: Accept-Encoding` and keep per-encoding variants, or immutable caching
  can serve the wrong encoding. This change ships only the Node example.
- The fixture build ships source maps and excludes them from the build id; a
  map-only change can therefore reuse an id. Disable source maps in a production
  build.
- Host headers, compression, the unknown-id 404, and 304 revalidation are covered
  by the e2e `verify:host` HTTP script and the measurement script, not by the
  oracle gap check.
- The example does not answer 406 when a client refuses identity and offers no
  supported encoding; it serves identity. That edge is a host recipe detail, not
  a Mira promise.
- `isDurableBrowserKind` is owned by L9; the storage layer that consumes it is
  a unit limit.
- Browser support is still Chromium-only, as the rest of the browser slice.
