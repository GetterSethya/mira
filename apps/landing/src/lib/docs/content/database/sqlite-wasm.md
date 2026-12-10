Run SQLite as WebAssembly in the browser. The in-tab backend persists rows in OPFS through a dedicated SQLite worker, or keeps them in memory in the request worker.

## At a glance

- Browser only. Node and Bun are not supported. [Details](#support)
- One SQLite OPFS database can be open per origin, behind an origin-wide lock.
- Rows persist in OPFS, or are lost on reload in memory mode; there is no export or import path.

## Start SQLite WASM

```ts
import { browserStorage, BrowserPlatform, makeBrowserApp, Mira, startRequestWorker } from "@gettersethya/mira/browser"
import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"
import { Posts } from "./collections.js"

startRequestWorker(self, {
  build: (init) =>
    makeBrowserApp(
      Mira.builder()
        .platform(BrowserPlatform)
        .database(SqliteWasmDatabase.fromWorker(init))
        .storage(browserStorage.fromWorker(init))
        .collections([Posts])
        .build(),
      init
    )
})
```

Install the adapter in the app:

```bash
pnpm add @effect/sql-sqlite-wasm
```

`@effect/wa-sqlite` is the engine peer, and pnpm installs it; add it explicitly only if peer auto-install is off or your build resolves the asset itself.

`SqliteWasmDatabase.fromWorker(init)` reads the page `databaseKind` and `databaseName` from the descriptor. Vite emits the `wa-sqlite` WASM asset next to the chunk that loads it; other bundlers emit `wa-sqlite.wasm` next to the SQLite worker. The [browser setup](/docs/runtime/browser/setup/) page owns the worker, the descriptor, and the asset graph.

## Persistence and limits

SQLite WASM on OPFS keeps the database in a driver-managed `opfs/` directory. Uploads use the same OPFS app namespace; [browser storage](/docs/runtime/browser/storage/) owns the file budget and the clear recovery.

The driver shares one access-handle pool per origin, so only one SQLite OPFS database can be open at a time. A second tab fails with `BrowserLockUnavailableError`. The [browser runtime](/docs/runtime/browser/) page owns the lock model.

Schema changes use the same migrator and the SQLite table-rebuild path. [Browser storage](/docs/runtime/browser/storage/) owns the rebuild, the autoincrement high-water mark, and the destructive gate.

## Support

The Limited status reflects the one-open-database-per-origin lock and the missing export path; the browser runtime itself is supported.

<!-- docs:matrix:start database-sqlite-wasm -->
| Fact | SQLite WASM |
| --- | --- |
| Status | Limited |
| Node | Not supported |
| Bun | Not supported |
| Browser | Supported |
| Tested | `@effect/sql-sqlite-wasm` 4.0.0; Chrome 158; OPFS |
| Install | Browser-only peers + WASM assets |
| Migrations at boot | Supported, table rebuild |
| Shared telemetry | Supported |
| Dedicated telemetry | Not supported |
| SQL rate-limit store | Supported, single process |
| Cursor `seqId` type | number |
| Booleans | `0`/`1` |
| Delete result | `RETURNING` |
<!-- docs:matrix:end database-sqlite-wasm -->

## Continue

- [Browser setup](/docs/runtime/browser/setup/): the worker, the descriptor, and the WASM assets.
- [Storage and eviction](/docs/runtime/browser/storage/): OPFS persistence, quotas, eviction, and Reset.
- [PGlite](/docs/database/pglite/): the IndexedDB preset for a browser app that wants a PostgreSQL dialect.
