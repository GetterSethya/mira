Host the browser build behind a versioned prefix so a reload picks up a new build without breaking open tabs. Vite handles the worker graph; the host serves immutable assets and a revalidated entry document.

## Build output

Mira does not copy assets into your build output. The example is a Vite React app, the same layout `npm create vite@latest` produces. Worker URLs come from Vite `import.meta.glob` with the `?worker&url` query, so the page holds no driver import and the emitted URL is a normal string:

```ts
const workerUrls = import.meta.glob<string>("./*worker.ts", {
  eager: true,
  query: "?worker&url",
  import: "default"
})
```

A static `import url from "./worker?worker&url"` is the same Vite feature. Set `worker: { format: "es" }` in `vite.config.ts` so the module workers keep their imports. Vite emits one chunk per worker, and a SQLite page never loads PGlite while a PGlite page never loads SQLite WASM.

## Vite and engine assets

Vite follows the engine packages' internal `new URL(..., import.meta.url)` references and emits `wa-sqlite-*.wasm`, `pglite-*.wasm`, `pglite-*.data`, and `initdb-*.wasm` next to the chunk that loads them. Do not copy or rename those files; the hashed names are part of the emitted graph.

Mark `node:module` external in `build.rollupOptions.external`. The PGlite import is behind its `ENVIRONMENT_IS_NODE` guard, and the driver's Node-only `node:fs` branches never run in the browser.

## Other bundlers

Emit `wa-sqlite.wasm` from the engine package installed with `@effect/sql-sqlite-wasm` next to the emitted SQLite worker. Emit `pglite.wasm`, `pglite.data`, and `initdb.wasm` next to the PGlite request-worker chunk, and mark `node:module` external.

Keep those stable names. The Vite path uses hashed names because Vite rewrites the URL itself. PGlite resolves its fixed names relative to its emitted chunk, so do not rename or hash the files; version the deployment path instead.

## Host contract

1. Choose a per-deploy unique build id, upload the whole build under `/v/<id>/`, and verify it. Never write into a live build directory.
2. Serve that prefix with `cache-control: public, max-age=31536000, immutable`, `Vary: Accept-Encoding`, and per-encoding `.br` and `.gz` siblings for files over 1 KiB. Precompress at build time and honor `q` values; do not brotli the 8.7 MiB WASM file on every request.
3. Keep `/` and `build-id.json` on `no-cache` with a strong ETag. The entry document loads the Vite entry from `./v/<id>/assets/...` through a `<base href="./v/<id>/">`, so a reload revalidates the document and picks up a new build. Never serve HTML or the build pointer as immutable.
4. Answer 404 for an id whose directory is absent. A production host may keep the previous directory for at least one deploy window so in-flight pages keep working.
5. Serve the app at the origin root, or strip a subpath prefix at the proxy. Source maps are excluded from the id and not loaded in production, so disable them for release.
6. Serve `.js` and `.mjs` as `text/javascript`, `.wasm` as `application/wasm`, and the PGlite data file as `application/octet-stream`. Workers use module type: `new Worker(url, { type: "module" })`.

## Engine payload

Mira does not repack or tree-shake the engine files. Compression and caching are the levers available, and `pglite.data` is fetched on every cold load, not once per profile.

## Preset timeouts

The plan includes preset timeouts: `readyTimeoutMs` 60,000 and `disposeTimeoutMs` 15,000 for the PGlite kinds, against 20,000 and 5,000 for every other kind. `createBrowserClient` uses the plan value unless you pass overrides yourself, and `client.timeouts` reports the effective pair. A custom PGlite-backed preset must pass both overrides.
