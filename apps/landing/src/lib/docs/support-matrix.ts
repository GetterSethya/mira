export type SupportLevel = "Supported" | "Limited" | "Not supported"

export interface RuntimeRow {
  readonly name: string
  readonly status: SupportLevel
  readonly version: string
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
  readonly cells: Readonly<Record<string, string>>
}

export const runtimes: ReadonlyArray<RuntimeRow> = [
  {
    name: "Node.js",
    status: "Supported",
    version: "20+, tested on 24",
    evidence: ["24"]
  },
  {
    name: "Bun",
    status: "Supported",
    version: "1.3.14+, tested on 1.4.2",
    evidence: ["1.4.2"]
  },
  {
    name: "Browser",
    status: "Limited",
    version: "Chromium 121+, tested on 158",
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
    browser: "Not supported",
    tested: "`@electric-sql/pglite` 0.5.17; PostgreSQL 18.7 on Node and Bun",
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
  },
  {
    name: "PGlite (browser)",
    status: "Supported",
    node: "Not supported",
    bun: "Not supported",
    browser: "Supported",
    tested: "`@electric-sql/pglite` 0.5.17; PostgreSQL 18.7; IndexedDB on Chrome 158",
    install: "Adapter only",
    packages: ["@effect/sql-pglite"],
    sourceFile: "packages/mira/src/databases/pglite.ts",
    browserSourceFile: "packages/mira/src/databases/pglite-browser.ts",
    evidence: ["0.5.17", "18.7"]
  }
]

export const runtimeFeatures: ReadonlyArray<FeatureRow> = [
  {
    feature: "HTTP server",
    cells: {
      "Node.js": "Supported",
      Bun: "Supported",
      Browser: "Not supported"
    }
  },
  {
    feature: "Storage",
    cells: {
      "Node.js": "Local and S3",
      Bun: "Local and S3",
      Browser: "OPFS files, limited"
    }
  },
  {
    feature: "Thumbnails",
    cells: {
      "Node.js": "Supported",
      Bun: "Supported",
      Browser: "Not supported"
    }
  },
  {
    feature: "SMTP email",
    cells: {
      "Node.js": "Supported",
      Bun: "Supported",
      Browser: "Not supported"
    }
  },
  {
    feature: "Dashboard plugin",
    cells: {
      "Node.js": "Supported",
      Bun: "Supported",
      Browser: "Not supported"
    }
  },
  {
    feature: "Auth flows and sessions",
    cells: {
      "Node.js": "Supported",
      Bun: "Supported",
      Browser: "Bearer auth in-tab, no cookie sessions"
    }
  },
  {
    feature: "SQL database presets",
    cells: {
      "Node.js": "Supported",
      Bun: "Supported",
      Browser: "SQLite WASM, PGlite (browser)"
    }
  },
  {
    feature: "Client SDK",
    cells: {
      "Node.js": "Supported",
      Bun: "Supported",
      Browser: "Supported"
    }
  },
  {
    feature: "Persisted telemetry",
    cells: {
      "Node.js": "Supported",
      Bun: "Supported",
      Browser: "Opt-in (OPFS/IndexedDB)"
    }
  }
]

export const databaseFeatures: ReadonlyArray<FeatureRow> = [
  {
    feature: "Migrations at boot",
    cells: {
      SQLite: "Supported, table rebuild",
      "libSQL / Turso": "Supported, table rebuild",
      PostgreSQL: "Supported, transactional",
      PGlite: "Supported, transactional",
      "MySQL 8.4+": "Supported, statement model",
      MariaDB: "Supported, statement model",
      "SQLite WASM": "Supported, table rebuild",
      "PGlite (browser)": "Supported, transactional"
    }
  },
  {
    feature: "Shared telemetry",
    cells: {
      SQLite: "Supported",
      "libSQL / Turso": "Supported",
      PostgreSQL: "Supported",
      PGlite: "Supported",
      "MySQL 8.4+": "Supported",
      MariaDB: "Supported",
      "SQLite WASM": "Supported",
      "PGlite (browser)": "Supported"
    }
  },
  {
    feature: "Dedicated telemetry",
    cells: {
      SQLite: "Supported",
      "libSQL / Turso": "Supported",
      PostgreSQL: "Supported, separate database",
      PGlite: "Limited, memory only",
      "MySQL 8.4+": "Supported, separate database",
      MariaDB: "Supported, separate database",
      "SQLite WASM": "Not supported",
      "PGlite (browser)": "Not supported"
    }
  },
  {
    feature: "SQL rate-limit store",
    cells: {
      SQLite: "Supported, single node",
      "libSQL / Turso": "Supported, single node",
      PostgreSQL: "Supported, row-locked",
      PGlite: "Supported, single process",
      "MySQL 8.4+": "Supported, row-locked",
      MariaDB: "Supported, row-locked",
      "SQLite WASM": "Supported, single process",
      "PGlite (browser)": "Supported, single process"
    }
  },
  {
    feature: "Cursor `seqId` type",
    cells: {
      SQLite: "number",
      "libSQL / Turso": "number",
      PostgreSQL: "decimal string",
      PGlite: "decimal string",
      "MySQL 8.4+": "number, string above 2^53",
      MariaDB: "number, string above 2^53",
      "SQLite WASM": "number",
      "PGlite (browser)": "decimal string"
    }
  },
  {
    feature: "Booleans",
    cells: {
      SQLite: "`0`/`1`",
      "libSQL / Turso": "`0`/`1`",
      PostgreSQL: "native `BOOLEAN`",
      PGlite: "native `BOOLEAN`",
      "MySQL 8.4+": "`0`/`1`",
      MariaDB: "`0`/`1`",
      "SQLite WASM": "`0`/`1`",
      "PGlite (browser)": "native `BOOLEAN`"
    }
  },
  {
    feature: "Delete result",
    cells: {
      SQLite: "`RETURNING`",
      "libSQL / Turso": "`RETURNING`",
      PostgreSQL: "`RETURNING`",
      PGlite: "`RETURNING`",
      "MySQL 8.4+": "`affectedRows`",
      MariaDB: "`affectedRows`",
      "SQLite WASM": "`RETURNING`",
      "PGlite (browser)": "`RETURNING`"
    }
  }
]

export interface RuntimeSupportBlock {
  readonly id: string
  readonly file: string
  readonly runtime: string
  readonly render: () => string
}

export interface DatabaseSupportBlock {
  readonly id: string
  readonly file: string
  readonly databases: ReadonlyArray<string>
  readonly render: () => string
}

export type SupportBlock = RuntimeSupportBlock | DatabaseSupportBlock

type DatabaseColumn = {
  readonly name: string
  readonly label: string
}

const table = (headers: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) =>
  [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`)
  ].join("\n")

function databaseAt(name: string) {
  const row = databases.find((candidate) => candidate.name === name)
  if (row === undefined) throw new Error(`support matrix: no database ${name}`)
  return row
}

function runtimeAt(name: string) {
  const row = runtimes.find((candidate) => candidate.name === name)
  if (row === undefined) throw new Error(`support matrix: no runtime ${name}`)
  return row
}

function runtimeBlock(name: string) {
  const runtime = runtimeAt(name)
  const rows: Array<Array<string>> = [
    ["Status", runtime.status],
    ["Version", runtime.version],
    ...runtimeFeatures.map((row) => [row.feature, row.cells[name] ?? "Not supported"])
  ]

  if (name !== "Browser") {
    const databaseNames = databases
      .filter((row) => (name === "Bun" ? row.bun : row.node) === "Supported")
      .map((row) => row.name)
      .join(", ")
    rows.push(["Databases", databaseNames])
  }

  return table(["Fact", runtime.name], rows)
}

function databaseBlock(columns: ReadonlyArray<DatabaseColumn>) {
  const values = (read: (row: DatabaseRow) => string) =>
    columns.map((column) => read(databaseAt(column.name)))

  return table(
    ["Fact", ...columns.map((column) => column.label)],
    [
      ["Status", ...values((row) => row.status)],
      ["Node", ...values((row) => row.node)],
      ["Bun", ...values((row) => row.bun)],
      ["Browser", ...values((row) => row.browser)],
      ["Tested", ...values((row) => row.tested)],
      ["Install", ...values((row) => row.install)],
      ...databaseFeatures.map((feature) => [
        feature.feature,
        ...columns.map((column) => feature.cells[column.name] ?? "Not supported")
      ])
    ]
  )
}

export const supportBlocks: ReadonlyArray<SupportBlock> = [
  {
    id: "runtime-bun",
    file: "runtime/bun.md",
    runtime: "Bun",
    render: () => runtimeBlock("Bun")
  },
  {
    id: "runtime-browser",
    file: "runtime/browser/index.md",
    runtime: "Browser",
    render: () => runtimeBlock("Browser")
  },
  {
    id: "database-sqlite-libsql",
    file: "database/sqlite-libsql.md",
    databases: ["SQLite", "libSQL / Turso"],
    render: () =>
      databaseBlock([
        { name: "SQLite", label: "SQLite" },
        { name: "libSQL / Turso", label: "libSQL / Turso" }
      ])
  },
  {
    id: "database-sqlite-wasm",
    file: "database/sqlite-wasm.md",
    databases: ["SQLite WASM"],
    render: () => databaseBlock([{ name: "SQLite WASM", label: "SQLite WASM" }])
  },
  {
    id: "database-postgresql",
    file: "database/postgresql.md",
    databases: ["PostgreSQL"],
    render: () => databaseBlock([{ name: "PostgreSQL", label: "PostgreSQL" }])
  },
  {
    id: "database-pglite",
    file: "database/pglite.md",
    databases: ["PGlite", "PGlite (browser)"],
    render: () =>
      databaseBlock([
        { name: "PGlite", label: "PGlite (Node and Bun)" },
        { name: "PGlite (browser)", label: "PGlite (browser)" }
      ])
  },
  {
    id: "database-mysql",
    file: "database/mysql.md",
    databases: ["MySQL 8.4+", "MariaDB"],
    render: () =>
      databaseBlock([
        { name: "MySQL 8.4+", label: "MySQL 8.4+" },
        { name: "MariaDB", label: "MariaDB" }
      ])
  }
]
