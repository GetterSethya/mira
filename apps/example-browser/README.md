# Mira browser example

A runnable, in-tab Mira backend: one dedicated request worker serves the
generated collection routes, and (in OPFS mode) a second dedicated worker owns
the SQLite database. The page talks to the request worker through the
`@gettersethya/mira/browser/client` bridge.

The example defines two collections:

- `users` - an auth collection with public create (register).
- `posts` - a base collection with public list/view, an authenticated create,
  and an owner-only update. `posts.author` is a relation to `users`.

## Requirements

- Node 24 or newer (the build, serve, and smoke scripts run as TypeScript).
- pnpm 10.
- Google Chrome 121 or newer. The smoke test uses `channel: "chrome"` and the
  in-tab backend uses Web Locks and OPFS, which are Chromium-only in v1.
- A secure context. Browsers treat `http://localhost`, `http://127.0.0.1`, and
  `http://[::1]` as secure. `file://` and a plain `http://` LAN host do not work.

## Build

From the repository root:

```sh
pnpm --filter mira-example-browser build
```

or run the script directly:

```sh
node apps/example-browser/scripts/build.ts
```

The build bundles `src/page.ts` and both workers with esbuild, copies
`index.html`, and copies the `wa-sqlite.wasm` asset from `@effect/wa-sqlite`
next to the emitted workers in `dist/`. `wa-sqlite.mjs` resolves the WASM file
with `new URL("wa-sqlite.wasm", import.meta.url)`, so the asset has to live in
`dist/` itself.

## Serve

```sh
pnpm --filter mira-example-browser serve
```

This is a one-shot static server on `http://127.0.0.1:4173/` with no watch mode.
It serves `.js`/`.mjs` as `text/javascript`, `.wasm` as `application/wasm`, and
sends the strict CSP from the #32 S8 spike:

```text
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';
worker-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'
```

Any other static server works if it sends the same MIME types and CSP and serves
from `dist/`.

## Memory vs OPFS

- `http://127.0.0.1:4173/` uses **OPFS**. The page creates the SQLite worker,
  acquires the origin-wide `mira-browser-db` Web Lock, and the rows survive a
  reload. Only one tab can own the database at a time; a second tab shows a
  blocked state and does not start the worker.
- `http://127.0.0.1:4173/?mode=memory` uses **memory SQLite**. No SQLite worker
  is created and every reload starts with an empty database.

OPFS data belongs to the origin and can be evicted by the browser under storage
pressure. The example does not treat eviction as a fallback to memory: a missing
database after a previous boot is a fresh schema, not a silent downgrade. Call
`navigator.storage.persist()` when you need a stronger durability request.
Telemetry lives in the same database, so eviction removes app data and telemetry
together.

## Telemetry

The request worker enables `telemetry: { mode: "shared" }`. Logs and spans are
written to the same OPFS database as the posts and are capped at 10,000 logs and
5,000 spans. Use the **Read telemetry** button to show the log and span counts;
the read flushes the queue first, so it includes the request you just made. Use
**Run retention** to delete rows older than now. One retention call deletes at
most 1,000 rows from each table.

A quota-limited telemetry write is dropped with a console error and does not
stop the app. If the shared store cannot initialize because the origin is full,
the app falls back to console telemetry and keeps serving.

The bearer token lives in a module variable in `page.ts` only. It is never
written to `localStorage`, `sessionStorage`, or a cookie, so a reload logs you
out and you log in again. That is deliberate: the browser host cannot mint an
`HttpOnly` cookie.

## Smoke test

```sh
pnpm --filter mira-example-browser smoke
```

The smoke test starts the static server on port 4173, launches the installed
Chrome through `playwright-core`, and asserts by visible text:

1. the app boots and the in-tab banner is visible;
2. an anonymous list succeeds;
3. an anonymous create is denied;
4. register and login work;
5. an authenticated create succeeds and the post appears in the list;
6. telemetry reads return log rows and survive a reload;
7. after a reload in OPFS mode, logging in again shows the same post.

It uses no screenshots. Run `build` first; the smoke test serves `dist/`.

## OPFS table rebuild verification

```sh
pnpm --filter mira-example-browser verify:rebuild
```

The request worker selects a collection set from the `schema` query parameter
(`v1`, `v2`, or `broken`) only when `verify=1`. The SQLite worker selects the
database file from the `db` parameter; when `db` is absent outside verification it
uses the demo file. In verification mode the page derives a `verify-*` name instead.

The script uses two OPFS databases. The first boots v1 and then v2. The v2 boot
changes `rebuild_items.note` from text to integer, which takes the SQLite table
rebuild path. The script inserts the text note `"42"`, a `NULL` note, and a third
row, deletes the third row to leave a sequence gap, and asserts the note becomes the
number `42`. It checks two rows, the `title` index, the `published_items` view, the
`sqlite_sequence` high-water mark, the stored schema type, the absence of a leftover
scratch table, and `PRAGMA journal_mode = delete` before and after the rebuild. It
then inserts a fourth row and checks that the sequence high-water is 4, not the
deleted 3.

The second database starts at v1 and then boots the `broken` set. The type change
is still present, so the rebuild starts, and the new unique index on `title`
collides with the duplicate titles from v1. That boot fails, and the next v1 boot
proves the transaction rolled back: the rows, the index, the view, the `TEXT`
column, and the sequence high-water mark are all still there.

`window.__miraVerify` exists only when the page has `verify=1`. It is a test hook in
the example, not part of the `@gettersethya/mira` API.

## Unsupported in the browser slice

- File uploads and file fields.
- Email auth flows: verification, OTP, passwordless login, login alerts, and
  email change.
- `/api/_schema`, the admin-gated telemetry routes, and the dashboard admin
  surface. The browser reads telemetry through `BrowserClient.telemetry` and a
  private worker route, not those admin routes.
- `HttpOnly` cookies, and any multi-user trust boundary. The page owns the
  database and the signing secret.
- Multi-tab writes and a Service Worker routing shim.
- Firefox and Safari.
- Opening the OPFS database from Node or Bun, or exporting it. The OPFS VFS is
  an access-handle pool, not one portable file.
- Crons, SMTP, thumbnails, and S3-compatible storage.

## Security

This is an in-tab demo, not a server. The page, the request worker, the SQLite
worker, and the JWT secret share one origin. Any script in that origin can call
the same APIs, read the database, and mint a token. Rules and auth guard the
app's own logic; they do not protect data from the device user. Do not put real
data in it.
