# Mira browser example

A runnable, in-tab Mira backend built as a standard Vite app. A dedicated
request worker serves the generated collection routes with SQLite WASM in memory
or OPFS, or PGlite in memory or IndexedDB. SQLite OPFS uses a second worker;
PGlite runs in the request worker. The page talks to the request worker through
the `@gettersethya/mira/browser/client` bridge.

The demo uses two collections:

- `users` - an auth collection with public create (register).
- `posts` - a base collection with public list/view, an authenticated create,
  an owner-only update and delete, and an optional protected file field.

## Requirements

- Node 24 or newer.
- pnpm 10.
- Google Chrome 121 or newer. The in-tab backend uses Web Locks and OPFS,
  which are Chromium-only in v1.
- A secure context. `http://localhost`, `http://127.0.0.1`, and `http://[::1]`
  work; `file://` and a plain `http://` LAN host do not.

## Run

```sh
pnpm install
pnpm --filter mira-example-browser dev
```

This is a Vite React project, the same layout `npm create vite@latest` produces.
The app is `index.html` plus `src/main.tsx`, `src/App.tsx`, `src/Demo.tsx`,
`src/style.css`, and `vite.config.ts`. Each worker is collected with Vite's
`import.meta.glob("*.ts", { query: "?worker&url" })`, so Vite emits one chunk per
worker and the React page stays driver-free.

Build and preview:

```sh
pnpm --filter mira-example-browser build
pnpm --filter mira-example-browser preview
```

The data layer is the typed client: `createMiraClient` with `collectionAdapter`,
consumed through TanStack Query `useQuery` and `useMutation`.

## What it shows

- `http://127.0.0.1:5173/` uses **SQLite WASM on OPFS**. Rows survive a reload
  and one tab owns the database.
- `?mode=memory` uses **memory SQLite**.
- `?preset=pglite` uses **PGlite on IndexedDB**.
- `?preset=pglite&mode=memory` uses **memory PGlite**.
- Register, log in, create a post, upload and read a protected attachment, read
  persisted telemetry, and use Reset after a storage eviction.
- `?appId=` and `?db=` name the app and database; `?maxUpload=` and
  `?maxStore=` lower the file budgets.

## Hosting

This is a plain Vite build. Any static host that serves `dist/` with the Vite
asset MIME types and a CSP that allows module workers and `wasm-unsafe-eval`
works. The optional compressed, versioned, immutable host from #110 is documented
in [`docs/designs/browser-pglite-assets.md`](../../docs/designs/browser-pglite-assets.md).

The repository's browser end-to-end suite does not live here. It builds its own
fixture under `packages/mira/tests/browser/e2e/fixture` and drives it with
Playwright, so this example stays a demo.
