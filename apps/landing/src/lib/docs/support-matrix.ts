export type SupportLevel = "Supported" | "Limited" | "Not supported"

export interface RuntimeRow {
  readonly name: string
  readonly status: SupportLevel
  readonly version: string
  readonly notes: string
  readonly evidence: ReadonlyArray<string>
}

export interface DatabaseRow {
  readonly name: string
  readonly status: SupportLevel
  readonly node: SupportLevel
  readonly bun: SupportLevel
  readonly browser: SupportLevel
  readonly tested: string
  readonly install: string
  readonly packages: ReadonlyArray<string>
  readonly sourceFile: string
  readonly browserSourceFile?: string
  readonly evidence: ReadonlyArray<string>
}

export interface FeatureRow {
  readonly feature: string
  readonly cells: ReadonlyArray<string>
}

export const runtimes: ReadonlyArray<RuntimeRow> = [
  {
    name: "Node.js",
    status: "Supported",
    version: "20+, tested on 24",
    notes: "`NodePlatform`: HTTP server, local and S3 storage, thumbnails, SMTP email.",
    evidence: ["24"]
  },
  {
    name: "Bun",
    status: "Supported",
    version: "1.3.14+, tested on 1.4.2",
    notes: "`BunPlatform`: native SQLite, HTTP, hashing, UUIDv7, and images; Node mail transport.",
    evidence: ["1.4.2"]
  },
  {
    name: "Deno",
    status: "Not supported",
    version: "-",
    notes: "No platform adapter, entry point, or CI coverage. Tracked in #31.",
    evidence: []
  },
  {
    name: "Browser",
    status: "Limited",
    version: "-",
    notes: "Local-first in-tab backend (#32/#39); Chromium 121+ policy floor, tested on 158; the origin is the trust boundary, with no isolation from same-origin script or the device user. SQLite WASM (OPFS) and PGlite (IndexedDB) presets. Multiple PGlite databases can share an origin with per-database locks; SQLite OPFS is one open database per origin (#111). Storage Buckets and partitioned origins do not isolate same-origin script (#112). Persisted telemetry is opt-in (#88). Files are OPFS-backed (#90), limited to 32 MiB per app with an explicit clearFiles recovery. Eviction detection, the warning, and Reset ship in #92 for SQLite WASM; PGlite eviction is #108. Usage display and reclamation remain follow-ups. Client SDK remains supported.",
    evidence: []
  }
]

export const databases: ReadonlyArray<DatabaseRow> = [
  {
    name: "SQLite",
    status: "Supported",
    node: "Supported",
    bun: "Supported",
    browser: "Not supported",
    tested: "Bundled; tested on Node 24 and Bun 1.4.2",
    install: "Bundled",
    packages: ["@effect/sql-sqlite-node", "@effect/sql-sqlite-bun"],
    sourceFile: "packages/mira/src/databases/sqlite.ts",
    evidence: []
  },
  {
    name: "libSQL / Turso",
    status: "Supported",
    node: "Supported",
    bun: "Supported",
    browser: "Not supported",
    tested: "`@libsql/client` 0.18.0; sqld v0.24.33",
    install: "Bundled",
    packages: ["@effect/sql-libsql", "@libsql/client"],
    sourceFile: "packages/mira/src/databases/libsql.ts",
    evidence: ["0.18.0", "v0.24.33"]
  },
  {
    name: "PostgreSQL",
    status: "Supported",
    node: "Supported",
    bun: "Supported",
    browser: "Not supported",
    tested: "15+ policy; tested on 17.12 and 18.7",
    install: "Bundled",
    packages: ["@effect/sql-pg"],
    sourceFile: "packages/mira/src/databases/postgres.ts",
    evidence: ["17.12", "18.7"]
  },
  {
    name: "PGlite",
    status: "Supported",
    node: "Supported",
    bun: "Supported",
    browser: "Supported",
    tested: "`@electric-sql/pglite` 0.5.17; PostgreSQL 18.7; browser IndexedDB on Chrome 158",
    install: "Optional peers",
    packages: ["@effect/sql-pglite", "@electric-sql/pglite"],
    sourceFile: "packages/mira/src/databases/pglite.ts",
    browserSourceFile: "packages/mira/src/databases/pglite-browser.ts",
    evidence: ["0.5.17", "18.7"]
  },
  {
    name: "MySQL 8.4+",
    status: "Supported",
    node: "Supported",
    bun: "Supported",
    browser: "Not supported",
    tested: "8.4.13 tested; 8.4+ supported",
    install: "Bundled",
    packages: ["@effect/sql-mysql2"],
    sourceFile: "packages/mira/src/databases/mysql.ts",
    evidence: ["8.4.13"]
  },
  {
    name: "MariaDB",
    status: "Supported",
    node: "Supported",
    bun: "Supported",
    browser: "Not supported",
    tested: "11.4.13 tested; 11.4.6+ supported",
    install: "Bundled",
    packages: ["@effect/sql-mysql2"],
    sourceFile: "packages/mira/src/databases/mysql.ts",
    evidence: ["11.4.13"]
  },
  {
    name: "SQLite WASM",
    status: "Limited",
    node: "Not supported",
    bun: "Not supported",
    browser: "Supported",
    tested: "`@effect/sql-sqlite-wasm` 4.0.0; Chrome 158; OPFS",
    install: "Browser-only peers + WASM assets",
    packages: ["@effect/sql-sqlite-wasm", "@effect/wa-sqlite"],
    sourceFile: "packages/mira/src/databases/sqlite-wasm.ts",
    browserSourceFile: "packages/mira/src/databases/sqlite-wasm.ts",
    evidence: ["4.0.0"]
  }
]

export const runtimeFeatures: ReadonlyArray<FeatureRow> = [
  {
    feature: "HTTP server",
    cells: ["Supported", "Supported", "Not supported", "Not supported"]
  },
  {
    feature: "Local, OPFS, and S3 storage",
    cells: ["Supported", "Supported", "Not supported", "OPFS files, limited"]
  },
  {
    feature: "Thumbnails",
    cells: ["Supported", "Supported", "Not supported", "Not supported"]
  },
  {
    feature: "SMTP email",
    cells: ["Supported", "Supported", "Not supported", "Not supported"]
  },
  {
    feature: "Dashboard plugin",
    cells: ["Supported", "Supported", "Not supported", "Not supported"]
  },
  {
    feature: "Auth flows and sessions",
    cells: ["Supported", "Supported", "Not supported", "Client SDK only"]
  },
  {
    feature: "SQL database presets",
    cells: ["Supported", "Supported", "Not supported", "SQLite WASM, PGlite"]
  },
  {
    feature: "Client SDK",
    cells: ["Supported", "Supported", "Not supported", "Supported"]
  },
  {
    feature: "Persisted telemetry",
    cells: ["Supported", "Supported", "Not supported", "Opt-in (OPFS/IndexedDB)"]
  }
]

export const databaseFeatures: ReadonlyArray<FeatureRow> = [
  {
    feature: "Migrations at boot",
    cells: [
      "Supported, table rebuild",
      "Supported, table rebuild",
      "Supported, transactional",
      "Supported, transactional",
      "Supported, statement model",
      "Supported, statement model",
      "Supported, table rebuild",
      "Supported, transactional"
    ]
  },
  {
    feature: "Shared telemetry",
    cells: [
      "Supported",
      "Supported",
      "Supported",
      "Supported",
      "Supported",
      "Supported",
      "Supported",
      "Supported"
    ]
  },
  {
    feature: "Dedicated telemetry",
    cells: [
      "Supported",
      "Supported",
      "Supported, separate database",
      "Limited, memory only",
      "Supported, separate database",
      "Supported, separate database",
      "Not supported",
      "Not supported"
    ]
  },
  {
    feature: "SQL rate-limit store",
    cells: [
      "Supported, single node",
      "Supported, single node",
      "Supported, row-locked",
      "Supported, single process",
      "Supported, row-locked",
      "Supported, row-locked",
      "Supported, single process",
      "Supported, single process"
    ]
  },
  {
    feature: "Cursor `seqId` type",
    cells: [
      "number",
      "number",
      "decimal string",
      "decimal string",
      "number, string above 2^53",
      "number, string above 2^53",
      "number",
      "decimal string"
    ]
  },
  {
    feature: "Booleans",
    cells: [
      "`0`/`1`",
      "`0`/`1`",
      "native `BOOLEAN`",
      "native `BOOLEAN`",
      "`0`/`1`",
      "`0`/`1`",
      "`0`/`1`",
      "native `BOOLEAN`"
    ]
  },
  {
    feature: "Delete result",
    cells: [
      "`RETURNING`",
      "`RETURNING`",
      "`RETURNING`",
      "`RETURNING`",
      "`affectedRows`",
      "`affectedRows`",
      "`RETURNING`",
      "`RETURNING`"
    ]
  }
]

export const notSupported: ReadonlyArray<string> = [
  "**Deno server runtime.** There is no platform adapter, entry point, or CI job. Tracked in #31.",
  "**Browser server runtime as a public server.** Browsers run the client SDK and an in-tab backend. The backend has no network listener and runs local-first, with the origin as the trust boundary; it is not a multi-tenant server. It ships SQLite WASM (OPFS) and PGlite (IndexedDB) presets. PostgreSQL, MySQL/MariaDB, and libSQL are not available in the browser: their drivers need a raw TCP/TLS socket, and libSQL's web client is remote-only.",
  "**PGlite eviction without a surviving marker.** Detection, the version check, and Reset ship in #108: a marker with a missing `idb://` store is an eviction and a version mismatch fails boot with a typed error carrying Reset. If the store and marker are both cleared, the next boot is a first boot. Quota failures surface as typed errors (#109).",
  "**Durable browser presets without the page Web Lock.** `createBrowserApp` refuses a durable preset when the page did not send `lockHeld`; use `browserSqliteWasm()` or `browserPglite()`.",
  "**Two PGlite processes on one `dataDir`.** The preset takes a sibling lock file; the second process fails with `PgliteDataDirLockedError`.",
  "**Dedicated telemetry on file-backed PGlite.** A second instance on the same `dataDir` is unsafe, so the layer refuses it. Use shared storage or `memory://`.",
  "**PGlite as a production database for concurrent processes.** One connection, no pool, no replication, no high availability, and no online migration. Use PostgreSQL for those.",
  "**MySQL 8.0 through 8.3 and MariaDB before 11.4.6.** The preset fails at boot; the floor is MySQL 8.4 and MariaDB 11.4.6.",
  "**`RETURNING` on MySQL and MariaDB.** Deletes report `affectedRows` on both engines.",
  "**Identifiers over 64 code points on MySQL and MariaDB.** Rate-limit buckets over 512 code points are also rejected there."
]

const table = (headers: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) =>
  [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`)
  ].join("\n")

const bulletList = (items: ReadonlyArray<string>) => items.map((item) => `- ${item}`).join("\n")

const runtimeTable = () =>
  table(
    ["Runtime", "Status", "Version", "Notes"],
    runtimes.map((row) => [row.name, row.status, row.version, row.notes])
  )

const databaseTable = () =>
  table(
    ["Database", "Status", "Node", "Bun", "Browser", "Tested", "Install"],
    databases.map((row) => [
      row.name,
      row.status,
      row.node,
      row.bun,
      row.browser,
      row.tested,
      row.install
    ])
  )

const featureTable = (headers: ReadonlyArray<string>, rows: ReadonlyArray<FeatureRow>) =>
  table(
    ["Feature", ...headers],
    rows.map((row) => [row.feature, ...row.cells])
  )

export function renderSupportMatrix() {
  return `This page is the single place to compare runtimes and databases before you install anything. It records what the package ships, what CI tests, and which combinations are deliberately unsupported.

## Runtimes

${runtimeTable()}

Node and Bun run the server. Deno has no platform adapter yet (#31). Browsers run the client SDK and the in-tab backend: SQLite WASM on OPFS and PGlite on IndexedDB, with no network listener and the origin as the trust boundary. Several PGlite databases can share an origin; SQLite OPFS is one open database per origin (#111). Its OPFS file storage is limited to 32 MiB per app with an explicit clearFiles recovery, and eviction detection, the warning, and Reset ship in #92; usage display and reclamation remain a follow-up.

## Databases

${databaseTable()}

Every backend except PGlite and SQLite WASM is bundled with \`@gettersethya/mira\`. PGlite and SQLite WASM need their optional peers in the app; SQLite WASM is browser-only.

## Feature compatibility

Runtime features depend on the platform adapter. Database behavior depends on the dialect.

### Runtime features

${featureTable(["Node", "Bun", "Deno", "Browser"], runtimeFeatures)}

Bun reuses the same builder and collection code. The dashboard core and its bootstrap route work on Bun; the SQLite-backed telemetry pages need a Bun SQLite preset. SMTP goes through \`nodemailer\` and Bun's \`node:net\` and TLS implementation.

### Database behavior

${featureTable(
  [
    "SQLite",
    "libSQL",
    "PostgreSQL",
    "PGlite",
    "MySQL 8.4+",
    "MariaDB",
    "SQLite WASM",
    "PGlite (browser)"
  ],
  databaseFeatures
)}

SQLite, libSQL, and SQLite WASM rebuild a table when a column type, nullability, or default changes. PostgreSQL, PGlite, and PGlite (browser) run the whole plan in a transaction. MySQL and MariaDB commit DDL implicitly, so they guard each statement against the catalog, take a session lock, and write metadata last.

## Install and wire a backend

Install the base package once. The same package works on Node and Bun; pick the runtime in the install tabs.

\`\`\`install
pnpm add @gettersethya/mira effect@4.0.0
\`\`\`

PGlite and SQLite WASM need their adapter package; the engine comes with it:

\`\`\`install
pnpm add @effect/sql-pglite
# or, for the browser SQLite WASM preset:
pnpm add @effect/sql-sqlite-wasm
\`\`\`

\`@electric-sql/pglite\` is a dependency of \`@effect/sql-pglite\`; the browser preset needs only the adapter. Add the engine explicitly for the Node PGlite preset or if your bundler cannot resolve the transitive package. \`@effect/wa-sqlite\` is a peer of \`@effect/sql-sqlite-wasm\` that pnpm installs; add it explicitly only if peer auto-install is off or your build resolves the asset itself.

Each wiring snippet uses \`NodePlatform\` and the root entry. On Bun, import \`BunPlatform\` and the same preset names from \`@gettersethya/mira/bun\`.

### SQLite

\`\`\`ts
import { Mira, NodePlatform, SqliteDatabase } from "@gettersethya/mira"

Mira.builder()
  .platform(NodePlatform)
  .database(SqliteDatabase({ filename: "./mira.db" }))
\`\`\`

On Bun, import \`BunPlatform\` and \`BunSqliteDatabase\` from \`@gettersethya/mira/bun\`. Use \`":memory:"\` for tests.

### libSQL

\`\`\`ts
import { LibsqlDatabase, Mira, NodePlatform } from "@gettersethya/mira"
import { Redacted } from "effect"

Mira.builder()
  .platform(NodePlatform)
  .database(LibsqlDatabase({
    url: "libsql://your-db.turso.io",
    authToken: Redacted.make(process.env.TURSO_AUTH_TOKEN ?? "")
  }))
\`\`\`

Local files use \`url: "file:./mira.db"\`. \`TursoDatabase\` is an alias. A \`syncUrl\` turns the preset into an embedded replica and sets \`migrateAtStartup: false\`; migrate the primary and sync before starting.

### PostgreSQL

\`\`\`ts
import { Mira, NodePlatform, PostgresDatabase } from "@gettersethya/mira"
import { Redacted } from "effect"

Mira.builder()
  .platform(NodePlatform)
  .database(PostgresDatabase({
    url: Redacted.make(process.env.DATABASE_URL ?? "")
  }))
\`\`\`

### PGlite

\`\`\`ts
import { Mira, NodePlatform, PgliteDatabase } from "@gettersethya/mira"

Mira.builder()
  .platform(NodePlatform)
  .database(PgliteDatabase({ dataDir: "./pglite-data" }))
\`\`\`

Omit \`dataDir\` or use \`"memory://"\` for an ephemeral database. The offline backup CLI is \`mira-pglite-backup\`; see [server](../server/) for backup, verify, restore, and journal recovery.

### MySQL and MariaDB

\`\`\`ts
import { Mira, MysqlDatabase, NodePlatform } from "@gettersethya/mira"
import { Redacted } from "effect"

Mira.builder()
  .platform(NodePlatform)
  .database(MysqlDatabase({
    url: Redacted.make(process.env.MYSQL_URL ?? "")
  }))
\`\`\`

The same preset covers MySQL 8.4+ and MariaDB 11.4.6+. Use a separate database, not a schema, for dedicated telemetry.

### Browser presets

The in-tab backend has its own entry and two preset subpaths:

\`\`\`ts
import { createBrowserApp, startRequestWorker } from "@gettersethya/mira/browser"
import { SqliteWasmDatabase } from "@gettersethya/mira/browser/sqlite-wasm"
// or:
import { PgliteBrowserDatabase } from "@gettersethya/mira/browser/pglite"
\`\`\`

The page imports \`createBrowserClient\` and \`browserSqliteWasm\`/\`browserPglite\` from \`@gettersethya/mira/browser/client\`. Serve \`wa-sqlite.wasm\` for SQLite WASM, or \`pglite.wasm\`, \`pglite.data\`, and \`initdb.wasm\` for PGlite, next to the emitted worker or preset chunk. A PGlite bundle marks \`node:module\` external; the browser docs have the full worker setup.

## Not supported combinations

${bulletList(notSupported)}

## Where this comes from

This page is generated from \`apps/landing/src/lib/docs/support-matrix.ts\`. The docs check compares the generated page with the data file, verifies that every listed package appears in \`packages/mira/package.json\`, that every supported preset has a source file, that every browser preset has an existing \`browserSourceFile\`, and that the version strings appear in the package manifest or \`.github/workflows/ci.yml\`. Run \`pnpm --filter @gettersethya/mira-landing docs:matrix\` after changing the data.

## Next

- [Server and operations](../server/): builder configuration, storage, migrations, telemetry, and backups.
- [Bun runtime](../bun/): the Bun entry, native services, and per-backend Bun smokes.
- [Getting started](../getting-started/): the one-file app this matrix configures.
`
}
