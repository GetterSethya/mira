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
  readonly tested: string
  readonly install: string
  readonly packages: ReadonlyArray<string>
  readonly sourceFile: string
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
    notes: "Server runtime scoped as an in-tab backend in #32; Chromium 121+ policy floor, tested on 158; not shipped; no security boundary; not for production data. Persisted telemetry on OPFS is opt-in in #88. Files are OPFS-backed (#90), limited to 32 MiB per app with an explicit clearFiles recovery. Eviction detection, the warning, and Reset ship in #92; usage display and reclamation remain a follow-up. Client SDK remains supported.",
    evidence: []
  }
]

export const databases: ReadonlyArray<DatabaseRow> = [
  {
    name: "SQLite",
    status: "Supported",
    node: "Supported",
    bun: "Supported",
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
    tested: "`@electric-sql/pglite` 0.5.17; PostgreSQL 18.7",
    install: "Optional peers",
    packages: ["@effect/sql-pglite", "@electric-sql/pglite"],
    sourceFile: "packages/mira/src/databases/pglite.ts",
    evidence: ["0.5.17", "18.7"]
  },
  {
    name: "MySQL 8.4+",
    status: "Supported",
    node: "Supported",
    bun: "Supported",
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
    tested: "11.4.13 tested; 11.4.6+ supported",
    install: "Bundled",
    packages: ["@effect/sql-mysql2"],
    sourceFile: "packages/mira/src/databases/mysql.ts",
    evidence: ["11.4.13"]
  },
  {
    name: "SQLite WASM",
    status: "Not supported",
    node: "Not supported",
    bun: "Not supported",
    tested: "Planned in #39 after the #32 scope decision",
    install: "-",
    packages: [],
    sourceFile: "",
    evidence: []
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
    cells: ["Supported", "Supported", "Not supported", "Not supported"]
  },
  {
    feature: "Client SDK",
    cells: ["Supported", "Supported", "Not supported", "Supported"]
  },
  {
    feature: "Persisted telemetry",
    cells: ["Supported", "Supported", "Not supported", "Opt-in (OPFS)"]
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
      "Supported, statement model"
    ]
  },
  {
    feature: "Shared telemetry",
    cells: ["Supported", "Supported", "Supported", "Supported", "Supported", "Supported"]
  },
  {
    feature: "Dedicated telemetry",
    cells: [
      "Supported",
      "Supported",
      "Supported, separate database",
      "Limited, memory only",
      "Supported, separate database",
      "Supported, separate database"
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
      "Supported, row-locked"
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
      "number, string above 2^53"
    ]
  },
  {
    feature: "Booleans",
    cells: ["`0`/`1`", "`0`/`1`", "native `BOOLEAN`", "native `BOOLEAN`", "`0`/`1`", "`0`/`1`"]
  },
  {
    feature: "Delete result",
    cells: [
      "`RETURNING`",
      "`RETURNING`",
      "`RETURNING`",
      "`RETURNING`",
      "`affectedRows`",
      "`affectedRows`"
    ]
  }
]

export const notSupported: ReadonlyArray<string> = [
  "**Deno server runtime.** There is no platform adapter, entry point, or CI job. Tracked in #31.",
  "**Browser server runtime.** Browsers get the client SDK today. An in-tab server runtime is scoped in #32 and not shipped; it has no security boundary and is not for production data; OPFS is the persistence path, persisted telemetry is opt-in in #88, and files are OPFS-backed with a 32 MiB per-app budget and an explicit clearFiles recovery. Eviction detection, the warning, and Reset ship in #92; usage display and reclamation remain a follow-up.",
  "**SQLite WASM.** No package dependency and no preset yet. #39 follows the #32 scope decision.",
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
    ["Database", "Status", "Node", "Bun", "Tested", "Install"],
    databases.map((row) => [row.name, row.status, row.node, row.bun, row.tested, row.install])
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

Node and Bun run the server. Deno has no platform adapter yet (#31). Browsers run the client SDK today; the in-tab server runtime is scoped in #32 and not shipped. Its OPFS file storage is limited to 32 MiB per app with an explicit clearFiles recovery, and eviction detection, the warning, and Reset ship in #92; usage display and reclamation remain a follow-up.

## Databases

${databaseTable()}

Every backend except PGlite is bundled with \`@gettersethya/mira\`. PGlite needs its two driver packages in the app because they are optional peers.

## Feature compatibility

Runtime features depend on the platform adapter. Database behavior depends on the dialect.

### Runtime features

${featureTable(["Node", "Bun", "Deno", "Browser"], runtimeFeatures)}

Bun reuses the same builder and collection code. The dashboard core and its bootstrap route work on Bun; the SQLite-backed telemetry pages need a Bun SQLite preset. SMTP goes through \`nodemailer\` and Bun's \`node:net\` and TLS implementation.

### Database behavior

${featureTable(
  ["SQLite", "libSQL", "PostgreSQL", "PGlite", "MySQL 8.4+", "MariaDB"],
  databaseFeatures
)}

SQLite and libSQL rebuild a table when a column type, nullability, or default changes. PostgreSQL and PGlite run the whole plan in a transaction. MySQL and MariaDB commit DDL implicitly, so they guard each statement against the catalog, take a session lock, and write metadata last.

## Install and wire a backend

Install the base package once. The same package works on Node and Bun; pick the runtime in the install tabs.

\`\`\`install
pnpm add @gettersethya/mira effect@4.0.0
\`\`\`

PGlite is the only backend that needs extra packages:

\`\`\`install
pnpm add @effect/sql-pglite @electric-sql/pglite
\`\`\`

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

## Not supported combinations

${bulletList(notSupported)}

## Where this comes from

This page is generated from \`apps/landing/src/lib/docs/support-matrix.ts\`. The docs check compares the generated page with the data file, verifies that every listed package appears in \`packages/mira/package.json\`, that every supported preset has a source file, and that the version strings appear in the package manifest or \`.github/workflows/ci.yml\`. Run \`pnpm --filter @gettersethya/mira-landing docs:matrix\` after changing the data.

## Next

- [Server and operations](../server/): builder configuration, storage, migrations, telemetry, and backups.
- [Bun runtime](../bun/): the Bun entry, native services, and per-backend Bun smokes.
- [Getting started](../getting-started/): the one-file app this matrix configures.
`
}
