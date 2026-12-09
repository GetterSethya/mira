The generated API reference lists every public symbol in every Mira package with its signature, documentation comment, and source location. Use it when a guide names an export and you need the exact type.

[Open the generated API reference](/api/)

## Start with these exports

These names cover the path through most guides. Each line is a starting point; the generated reference is the exhaustive list.

- **App:** `Mira`, `MiraBuilder`, `MiraApp`, `MiraPlatform`, `MiraDatabase`, `MiraStorage`
- **Collections:** `BaseCollection`, `AuthCollection`, `ViewCollection`, `Field`, `Index`
- **Querying:** `Filter`, `FilterBuilder`, `filterNodeToWhereClause`
- **Rules:** `Rule`, `defineRule`, `applyRulesToCollections`
- **Client:** `createMiraClient`, `CollectionClient`, `BrowserAuth`, `ServerAuth`
- **Adapter:** `collectionAdapter`, `createCollectionAdapter`, `withCollections`
- **Runtime:** `NodePlatform`, `SqliteDatabase`, `LibsqlDatabase`, `PostgresDatabase`, `PgliteDatabase`, `MysqlDatabase`, `MysqlConfigError`, `mysqlDialect`, `PgliteConfigError`, `PgliteDataDirLockedError`, `PgliteCloseError`, `forceUnlockPglite`, `BunPlatform`, `BunSqliteDatabase`
- **Operations:** `SmtpEmail`, `RateLimiter`, `ThumbnailService`, `makeTelemetryLayer`

## Source and contracts

The reference is generated from `packages/*/src`. TypeDoc follows the source entry points, so a missing export is a missing API, not a documentation gap. The hand-written guides cover the decisions and trade-offs; this page and the generated site are the exhaustive index of names, signatures, and comments.

| Package | Entry point | What it owns |
|---|---|---|
| [`@gettersethya/mira-collection`](/api/modules/_gettersethya_mira-collection.html) | `packages/collection/src/index.ts` | Collection builders, fields, indexes, filter DSL, rule DSL, and inferred record types. Isomorphic. No server-only dependencies. |
| [`@gettersethya/mira-client`](/api/modules/_gettersethya_mira-client.html) | `packages/client/src/index.ts` | Typed client SDK, browser and server auth helpers, file clients, and schema types. Re-exports the collection package. |
| [`@gettersethya/mira`](/api/modules/_gettersethya_mira.html) | `packages/mira/src/index.ts` | Server library: `Mira.builder()`, platform presets, SQLite, libSQL, PostgreSQL, PGlite, MySQL, MariaDB, storage, HTTP routing, auth, email, rate limits, thumbnails, and plugins. |
| [`@gettersethya/mira/bun`](/api/modules/_gettersethya_mira.index.bun.html) | `packages/mira/src/index.bun.ts` | The Bun entry point: `BunPlatform`, `BunSqliteDatabase`, `LibsqlDatabase`, `TursoDatabase`, `PostgresDatabase`, `PgliteDatabase`, `MysqlDatabase`, `BunPortablePlatform`, native crypto, Argon2id, and `Bun.Image` thumbnail services. |
| [`@gettersethya/mira-tanstack-adapter`](/api/modules/_gettersethya_mira-tanstack-adapter.html) | `packages/tanstack-adapter/src/index.ts` | Framework-agnostic TanStack Query adapter. Produces plain query and mutation option objects for React, Svelte, Solid, or Vue. |
| [`@gettersethya/mira-dashboard`](/api/modules/_gettersethya_mira-dashboard.html) | `packages/dashboard/src/index.ts` | Admin dashboard plugin: `MiraDashboard`, the superadmin collection, the registration route, and the schema-driven UI assets. |

The generated HTML is published alongside the docs under `/api/`. It is rebuilt with:

```bash
pnpm --filter @gettersethya/mira-landing docs:api
```

The landing build runs the same command automatically, so the reference cannot drift from the source unless the landing build itself is skipped.
