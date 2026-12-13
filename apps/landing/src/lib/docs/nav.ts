import { disqualifierAnchor } from "./disqualifiers.ts"

export type DocsKind = "task" | "concept" | "reference" | "generated"

export type DocsPage = {
  readonly path: string
  readonly title: string
  readonly kind: DocsKind
  readonly summary: string
  readonly contracts: ReadonlyArray<string>
  readonly sourceFolders: ReadonlyArray<string>
  readonly disqualifierAnchor?: string
  readonly children?: ReadonlyArray<DocsPage>
}

type Pointers = {
  readonly contracts: ReadonlyArray<string>
  readonly sourceFolders: ReadonlyArray<string>
}

const source = {
  gettingStarted: {
    contracts: [
      "packages/mira/EGM.md",
      "packages/collection/src/collection/EGM.md",
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/http/EGM.md"
    ],
    sourceFolders: [
      "packages/collection/src/collection",
      "packages/mira/src/app",
      "packages/mira/src/http",
      "packages/mira/src/databases",
      "packages/mira/src/platforms",
      "packages/mira/src/storage"
    ]
  },
  howMiraWorks: {
    contracts: [
      "packages/collection/src/collection/EGM.md",
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/http/EGM.md",
      "packages/mira/src/collection-service/EGM.md",
      "packages/mira/src/repository/EGM.md",
      "packages/mira/src/migrator/EGM.md",
      "packages/mira/src/dialect/EGM.md",
      "packages/mira/src/rule/EGM.md"
    ],
    sourceFolders: [
      "packages/collection/src/collection",
      "packages/mira/src/app",
      "packages/mira/src/http",
      "packages/mira/src/collection-service",
      "packages/mira/src/repository",
      "packages/mira/src/migrator",
      "packages/mira/src/dialect",
      "packages/mira/src/rule"
    ]
  },
  collections: {
    contracts: ["packages/collection/EGM.md", "packages/collection/src/collection/EGM.md"],
    sourceFolders: ["packages/collection/src/collection"]
  },
  fields: {
    contracts: ["packages/collection/EGM.md", "packages/collection/src/collection/EGM.md"],
    sourceFolders: ["packages/collection/src/collection"]
  },
  rules: {
    contracts: [
      "packages/collection/src/rule/EGM.md",
      "packages/mira/src/rule/EGM.md",
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/collection-service/EGM.md"
    ],
    sourceFolders: [
      "packages/collection/src/rule",
      "packages/mira/src/rule",
      "packages/mira/src/app",
      "packages/mira/src/collection-service"
    ]
  },
  auth: {
    contracts: [
      "packages/collection/src/collection/EGM.md",
      "packages/mira/src/collection-service/EGM.md",
      "packages/mira/src/http/EGM.md",
      "packages/client/src/client/EGM.md",
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/config/EGM.md",
      "packages/mira/src/hooks/EGM.md"
    ],
    sourceFolders: [
      "packages/collection/src/collection",
      "packages/mira/src/collection-service",
      "packages/mira/src/http",
      "packages/client/src/client",
      "packages/mira/src/auth",
      "packages/mira/src/email",
      "packages/mira/src/config",
      "packages/mira/src/hooks"
    ]
  },
  querying: {
    contracts: [
      "packages/collection/src/filter/EGM.md",
      "packages/mira/src/repository/EGM.md",
      "packages/mira/src/collection-service/EGM.md",
      "packages/mira/src/http/EGM.md",
      "packages/mira/src/cache/EGM.md"
    ],
    sourceFolders: [
      "packages/collection/src/filter",
      "packages/mira/src/repository",
      "packages/mira/src/collection-service",
      "packages/mira/src/http",
      "packages/mira/src/cache"
    ]
  },
  files: {
    contracts: [
      "packages/collection/src/collection/EGM.md",
      "packages/mira/src/http/EGM.md",
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/config/EGM.md",
      "packages/mira/src/storage/EGM.md",
      "packages/mira/src/thumbnail/EGM.md",
      "packages/mira/src/platforms/EGM.md",
      "packages/mira/src/browser/index.ts",
      "packages/mira/src/http/bridge.ts",
      "docs/designs/browser-runtime-scope.md"
    ],
    sourceFolders: [
      "packages/collection/src/collection",
      "packages/mira/src/http",
      "packages/mira/src/app",
      "packages/mira/src/config",
      "packages/mira/src/storage",
      "packages/mira/src/thumbnail",
      "packages/mira/src/platforms",
      "packages/mira/src/browser",
      "packages/mira/src/databases"
    ]
  },
  runtime: {
    contracts: [
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/config/EGM.md",
      "packages/mira/src/platforms/EGM.md",
      "packages/mira/src/databases/EGM.md",
      "packages/mira/src/http/EGM.md",
      "packages/mira/package.json",
      ".github/workflows/ci.yml",
      "packages/mira/src/index.ts",
      "packages/mira/src/index.bun.ts"
    ],
    sourceFolders: [
      "packages/mira/src/app",
      "packages/mira/src/config",
      "packages/mira/src/platforms",
      "packages/mira/src/databases",
      "packages/mira/src/http"
    ]
  },
  node: {
    contracts: [
      "packages/mira/src/platforms/EGM.md",
      "packages/mira/src/databases/EGM.md",
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/index.ts"
    ],
    sourceFolders: [
      "packages/mira/src/platforms",
      "packages/mira/src/databases",
      "packages/mira/src/http"
    ]
  },
  bun: {
    contracts: [
      "packages/mira/src/platforms/EGM.md",
      "packages/mira/src/databases/EGM.md",
      "packages/mira/src/app/EGM.md"
    ],
    sourceFolders: [
      "packages/mira/src/platforms",
      "packages/mira/src/databases",
      "packages/mira/src/http"
    ]
  },
  browser: {
    contracts: [
      "docs/designs/browser-runtime-scope.md",
      "docs/designs/browser-in-tab-threat-model.md",
      "packages/mira/src/browser/index.ts",
      "packages/mira/src/databases/sqlite-wasm.ts",
      "packages/mira/src/http/bridge.ts",
      "packages/mira/src/platforms/browser.ts"
    ],
    sourceFolders: [
      "packages/mira/src/browser",
      "packages/mira/src/databases",
      "packages/mira/src/platforms",
      "packages/mira/src/storage",
      "packages/mira/src/http"
    ]
  },
  database: {
    contracts: [
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/config/EGM.md",
      "packages/mira/src/databases/EGM.md",
      "packages/mira/src/migrator/EGM.md",
      "packages/mira/src/dialect/EGM.md",
      "packages/mira/package.json",
      ".github/workflows/ci.yml",
      "packages/mira/src/index.ts",
      "packages/mira/src/index.bun.ts"
    ],
    sourceFolders: [
      "packages/mira/src/app",
      "packages/mira/src/config",
      "packages/mira/src/databases",
      "packages/mira/src/migrator",
      "packages/mira/src/dialect"
    ]
  },
  serverOnly: {
    contracts: [
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/config/EGM.md",
      "packages/mira/src/storage/EGM.md",
      "packages/mira/src/migrator/EGM.md",
      "packages/mira/src/dialect/EGM.md",
      "packages/mira/src/telemetry/EGM.md",
      "packages/mira/src/thumbnail/EGM.md",
      "packages/mira/src/platforms/EGM.md"
    ],
    sourceFolders: [
      "packages/mira/src/app",
      "packages/mira/src/config",
      "packages/mira/src/storage",
      "packages/mira/src/migrator",
      "packages/mira/src/dialect",
      "packages/mira/src/telemetry",
      "packages/mira/src/thumbnail",
      "packages/mira/src/platforms"
    ]
  },
  sqliteWasm: {
    contracts: [
      "docs/designs/browser-runtime-scope.md",
      "docs/designs/browser-database-presets.md",
      "packages/mira/src/databases/sqlite-wasm.ts",
      "packages/mira/src/browser/index.ts",
      "packages/mira/src/http/bridge.ts",
      "packages/mira/src/storage/EGM.md"
    ],
    sourceFolders: [
      "packages/mira/src/databases",
      "packages/mira/src/browser",
      "packages/mira/src/platforms",
      "packages/mira/src/storage"
    ]
  },
  migrations: {
    contracts: [
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/config/EGM.md",
      "packages/mira/src/databases/EGM.md",
      "packages/mira/src/migrator/EGM.md",
      "packages/mira/src/dialect/EGM.md",
      "packages/collection/src/collection/EGM.md"
    ],
    sourceFolders: [
      "packages/mira/src/app",
      "packages/mira/src/config",
      "packages/mira/src/databases",
      "packages/mira/src/migrator",
      "packages/mira/src/dialect",
      "packages/collection/src/collection"
    ]
  },
  client: {
    contracts: ["packages/client/src/client/EGM.md", "packages/tanstack-adapter/src/EGM.md"],
    sourceFolders: ["packages/client/src/client", "packages/tanstack-adapter/src"]
  },
  clientQueries: {
    contracts: [
      "packages/client/src/client/EGM.md",
      "packages/collection/src/filter/EGM.md",
      "packages/mira/src/collection-service/EGM.md",
      "packages/mira/src/http/EGM.md"
    ],
    sourceFolders: [
      "packages/client/src/client",
      "packages/collection/src/filter",
      "packages/mira/src/collection-service",
      "packages/mira/src/http"
    ]
  },
  clientAuth: {
    contracts: [
      "packages/client/src/client/EGM.md",
      "packages/collection/src/collection/EGM.md",
      "packages/mira/src/http/EGM.md"
    ],
    sourceFolders: [
      "packages/client/src/client",
      "packages/collection/src/collection",
      "packages/mira/src/http"
    ]
  },
  clientTanstack: {
    contracts: ["packages/client/src/client/EGM.md", "packages/tanstack-adapter/src/EGM.md"],
    sourceFolders: ["packages/client/src/client", "packages/tanstack-adapter/src"]
  },
  plugins: {
    contracts: [
      "packages/mira/src/hooks/EGM.md",
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/cron/EGM.md"
    ],
    sourceFolders: [
      "packages/mira/src/hooks",
      "packages/mira/src/app",
      "packages/mira/src/cron"
    ]
  },
  dashboard: {
    contracts: ["packages/dashboard/src/EGM.md", "packages/dashboard/src/api/EGM.md"],
    sourceFolders: ["packages/dashboard/src", "packages/dashboard/src/api"]
  },
  hooks: {
    contracts: ["packages/mira/src/hooks/EGM.md", "packages/mira/src/app/EGM.md"],
    sourceFolders: ["packages/mira/src/hooks", "packages/mira/src/app"]
  },
  cron: {
    contracts: ["packages/mira/src/cron/EGM.md", "packages/mira/src/app/EGM.md"],
    sourceFolders: ["packages/mira/src/cron", "packages/mira/src/app"]
  },
  operations: {
    contracts: [
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/config/EGM.md",
      "packages/mira/src/storage/EGM.md",
      "packages/mira/src/email/index.ts",
      "packages/dashboard/src/EGM.md"
    ],
    sourceFolders: [
      "packages/mira/src/app",
      "packages/mira/src/config",
      "packages/mira/src/storage",
      "packages/mira/src/email",
      "packages/dashboard/src"
    ]
  },
  configuration: {
    contracts: [
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/config/EGM.md",
      "packages/mira/src/http/EGM.md",
      "packages/mira/src/telemetry/EGM.md",
      "packages/mira/src/email/index.ts"
    ],
    sourceFolders: [
      "packages/mira/src/app",
      "packages/mira/src/config",
      "packages/mira/src/http",
      "packages/mira/src/telemetry",
      "packages/mira/src/email"
    ]
  },
  storage: {
    contracts: [
      "packages/mira/src/storage/EGM.md",
      "packages/mira/src/thumbnail/EGM.md",
      "packages/mira/src/platforms/EGM.md"
    ],
    sourceFolders: [
      "packages/mira/src/storage",
      "packages/mira/src/thumbnail",
      "packages/mira/src/platforms"
    ]
  },
  email: {
    contracts: [
      "packages/mira/src/email/index.ts",
      "packages/mira/src/auth/EGM.md",
      "packages/mira/src/http/EGM.md",
      "packages/mira/src/hooks/EGM.md"
    ],
    sourceFolders: [
      "packages/mira/src/email",
      "packages/mira/src/auth",
      "packages/mira/src/http",
      "packages/mira/src/hooks"
    ]
  },
  security: {
    contracts: [
      "packages/mira/src/app/EGM.md",
      "packages/mira/src/config/EGM.md",
      "packages/mira/src/http/EGM.md",
      "packages/mira/src/email/index.ts",
      "packages/dashboard/src/EGM.md"
    ],
    sourceFolders: [
      "packages/mira/src/app",
      "packages/mira/src/config",
      "packages/mira/src/http",
      "packages/mira/src/email",
      "packages/dashboard/src"
    ]
  },
  reference: {
    contracts: [
      "typedoc.json",
      "packages/collection/src/index.ts",
      "packages/client/src/index.ts",
      "packages/mira/src/index.ts"
    ],
    sourceFolders: ["packages/collection/src", "packages/client/src", "packages/mira/src"]
  },
  httpApi: {
    contracts: [
      "packages/mira/src/http/EGM.md",
      "packages/mira/src/collection-service/EGM.md",
      "packages/mira/src/email/index.ts"
    ],
    sourceFolders: [
      "packages/mira/src/http",
      "packages/mira/src/collection-service",
      "packages/mira/src/email"
    ]
  },
  api: {
    contracts: [
      "typedoc.json",
      "packages/collection/src/index.ts",
      "packages/client/src/index.ts",
      "packages/mira/src/index.ts",
      "packages/mira/src/index.bun.ts",
      "packages/tanstack-adapter/src/index.ts",
      "packages/dashboard/src/index.ts"
    ],
    sourceFolders: [
      "packages/collection/src",
      "packages/client/src",
      "packages/mira/src",
      "packages/tanstack-adapter/src",
      "packages/dashboard/src"
    ]
  }
} satisfies Record<string, Pointers>

type DocsPageInput = Omit<DocsPage, "disqualifierAnchor" | "children"> & {
  readonly children?: ReadonlyArray<DocsPageInput>
}

function defineDocsPage(page: DocsPageInput): DocsPage {
  const anchor = disqualifierAnchor(page.path)
  const children = page.children?.map(defineDocsPage)

  return {
    ...page,
    ...(anchor === undefined ? {} : { disqualifierAnchor: anchor }),
    ...(children === undefined ? {} : { children })
  }
}

export const docsSections: ReadonlyArray<DocsPage> = [
  defineDocsPage({
    path: "getting-started",
    title: "Getting started",
    kind: "task",
    summary:
      "Install Mira, start a server from one file, and create and read your first record over HTTP.",
    ...source.gettingStarted,
    children: [
      {
        path: "getting-started/how-mira-works",
        title: "How Mira works",
        kind: "concept",
        summary: "Trace one request from a collection definition to a SQL row and back.",
        ...source.howMiraWorks
      }
    ]
  }),
  defineDocsPage({
    path: "core",
    title: "Core concepts",
    kind: "concept",
    summary:
      "Meet the ideas behind a Mira app: collections, fields, rules, auth, querying, and files, plus how they connect.",
    ...source.collections,
    children: [
      {
        path: "core/collections",
        title: "Collections",
        kind: "concept",
        summary:
          "Define base, auth, and view collections, their options, and the table each one generates.",
        ...source.collections
      },
      {
        path: "core/indexes-relations",
        title: "Indexes and relations",
        kind: "reference",
        summary:
          "Declare single-column, composite, and unique indexes, then store and expand relations.",
        ...source.collections
      },
      {
        path: "core/fields",
        title: "Fields",
        kind: "reference",
        summary:
          "Look up every `Field.*` builder, its common options, defaults, error kinds, system fields, and annotations.",
        ...source.fields
      },
      {
        path: "core/rules",
        title: "Access rules",
        kind: "concept",
        summary: "Attach per-action rules that decide which rows each caller can read or write.",
        ...source.rules
      },
      {
        path: "core/auth",
        title: "Auth and sessions",
        kind: "concept",
        summary: "Add users who can register, log in, and carry a session across requests.",
        ...source.auth
      },
      {
        path: "core/sessions",
        title: "Sessions and manager access",
        kind: "reference",
        summary:
          "Look up token claims, validation, logout, and the `manage` rule for auth collections.",
        ...source.auth
      },
      {
        path: "core/querying",
        title: "Querying and pagination",
        kind: "concept",
        summary:
          "Filter, sort, select, expand, and page through records without skipping rows.",
        ...source.querying
      },
      {
        path: "core/files",
        title: "Files and uploads",
        kind: "concept",
        summary:
          "Define file fields, upload multipart bodies, and serve protected downloads from a storage backend.",
        ...source.files
      }
    ]
  }),
  defineDocsPage({
    path: "runtime",
    title: "Runtime",
    kind: "task",
    summary: "Choose Node, Bun, or the browser, then open the runtime page that matches your process.",
    ...source.runtime,
    children: [
      {
        path: "runtime/node",
        title: "Node",
        kind: "task",
        summary:
          "Run the default Mira app on Node 20+ with NodePlatform, SQLite, local files, and scrypt passwords.",
        ...source.node
      },
      {
        path: "runtime/bun",
        title: "Bun",
        kind: "task",
        summary:
          "Run the same app on Bun with native filesystem, HTTP, database presets, hashing, and images.",
        ...source.bun
      },
      {
        path: "runtime/browser",
        title: "Browser",
        kind: "concept",
        summary:
          "Run a Mira app in a dedicated worker inside one Chromium tab with WASM SQLite in memory or OPFS.",
        ...source.browser,
        children: [
          {
            path: "runtime/browser/setup",
            title: "Browser setup",
            kind: "task",
            summary:
              "Install the browser preset, start the request worker, and choose a database preset.",
            ...source.browser
          },
          {
            path: "runtime/browser/hosting",
            title: "Hosting",
            kind: "reference",
            summary:
              "Build the worker and engine assets, then serve them under a versioned immutable prefix.",
            ...source.browser
          },
          {
            path: "runtime/browser/auth",
            title: "Browser auth",
            kind: "reference",
            summary:
              "Use bearer login and PBKDF2-SHA256 password storage in the in-tab backend.",
            ...source.browser
          },
          {
            path: "runtime/browser/storage",
            title: "Storage and eviction",
            kind: "task",
            summary: "Persist the database and survive quotas, eviction, and a reset.",
            ...source.browser
          },
          {
            path: "runtime/browser/files",
            title: "Browser files",
            kind: "reference",
            summary:
              "Store uploads in OPFS with MIME and size limits, protected reads, and thumbnails.",
            ...source.browser
          },
          {
            path: "runtime/browser/security",
            title: "Browser security",
            kind: "concept",
            summary:
              "Understand the same-origin trust boundary, the threat model, CSP, and isolation options.",
            ...source.browser
          }
        ]
      }
    ]
  }),
  defineDocsPage({
    path: "database",
    title: "Database",
    kind: "task",
    summary: "Compare the supported databases and pick the preset that fits your deployment.",
    ...source.database,
    children: [
      {
        path: "database/sqlite",
        title: "SQLite",
        kind: "task",
        summary: "Use local SQLite on Node or Bun with one file, WAL, and a single-process writer.",
        ...source.database
      },
      {
        path: "database/libsql",
        title: "libSQL and Turso",
        kind: "task",
        summary: "Use libSQL locally, on Turso or sqld remotely, or as an embedded replica with sync.",
        ...source.database
      },
      {
        path: "database/sqlite-wasm",
        title: "SQLite WASM",
        kind: "task",
        summary:
          "Run the browser-only SQLite WASM preset on OPFS, with its worker assets and one-database-per-origin lock.",
        ...source.sqliteWasm
      },
      {
        path: "database/postgresql",
        title: "PostgreSQL",
        kind: "task",
        summary:
          "Connect PostgreSQL, run migrations under an advisory lock, and deploy with confidence.",
        ...source.serverOnly
      },
      {
        path: "database/pglite",
        title: "PGlite",
        kind: "task",
        summary:
          "Run PostgreSQL in process with one writer, a data directory lock, and offline backup.",
        ...source.serverOnly
      },
      {
        path: "database/mysql",
        title: "MySQL and MariaDB",
        kind: "task",
        summary:
          "Connect MySQL 8.4 or MariaDB 11.4.6 with role-based grants and statement migrations.",
        ...source.serverOnly
      },
      {
        path: "database/migrations",
        title: "Migrations",
        kind: "task",
        summary:
          "Understand boot migration, destructive changes, dialect differences, and moving from SQLite.",
        ...source.migrations
      }
    ]
  }),
  defineDocsPage({
    path: "client-sdk",
    title: "Client SDK",
    kind: "task",
    summary:
      "Create a typed client, attach collections, and call handlers from the browser or the server.",
    ...source.client,
    children: [
      {
        path: "client-sdk/queries",
        title: "Queries",
        kind: "task",
        summary:
          "Read records with getList, getOne, getFirstOrNone, filters, and cursor pagination.",
        ...source.clientQueries
      },
      {
        path: "client-sdk/writes",
        title: "Writes and files",
        kind: "task",
        summary: "Create, update, and delete records, handle errors, and send file fields.",
        ...source.client
      },
      {
        path: "client-sdk/auth",
        title: "Auth",
        kind: "task",
        summary: "Register, log in, read the current user, and carry a session from the client.",
        ...source.clientAuth
      },
      {
        path: "client-sdk/tanstack",
        title: "TanStack Query",
        kind: "task",
        summary:
          "Wire Mira calls into TanStack Query keys, query options, mutations, and invalidation.",
        ...source.clientTanstack
      }
    ]
  }),
  defineDocsPage({
    path: "plugins",
    title: "Plugins",
    kind: "task",
    summary: "Add routes, collections, hooks, and admin surfaces, then compose them as one plugin.",
    ...source.plugins,
    children: [
      {
        path: "plugins/dashboard",
        title: "Dashboard",
        kind: "task",
        summary: "Install the admin dashboard and register the first superadmin.",
        ...source.dashboard
      },
      {
        path: "plugins/dashboard-api",
        title: "Dashboard API",
        kind: "reference",
        summary:
          "Look up dashboard routes, auth rules, config keys, email test codes, crons, and generated snippets.",
        ...source.dashboard
      }
    ]
  }),
  defineDocsPage({
    path: "hooks",
    title: "Hooks",
    kind: "concept",
    summary:
      "React to record, list, view, and email lifecycle events with blocking and observer hooks.",
    ...source.hooks
  }),
  defineDocsPage({
    path: "cron",
    title: "Cron",
    kind: "concept",
    summary: "Register scheduled jobs, persist their state, and observe runs and failures.",
    ...source.cron
  }),
  defineDocsPage({
    path: "storage",
    title: "Storage",
    kind: "concept",
    summary: "Compare local disk and S3-compatible storage, then pick the backend that fits your deployment.",
    ...source.storage,
    children: [
      {
        path: "storage/local-disk",
        title: "Local disk",
        kind: "task",
        summary: "Store uploads in a local directory, serve them through Mira, and back the directory up.",
        ...source.storage
      },
      {
        path: "storage/s3",
        title: "S3-compatible",
        kind: "task",
        summary: "Store uploads in an S3-compatible bucket with endpoint, region, credentials, and a public URL.",
        ...source.storage
      }
    ]
  }),
  defineDocsPage({
    path: "email",
    title: "Email",
    kind: "task",
    summary: "Select an SMTP transport, opt in per auth collection, and customize the email flows.",
    ...source.email,
    children: [
      {
        path: "email/limits",
        title: "Limits and security",
        kind: "reference",
        summary:
          "Look up challenge formats, request and send policies, budgets, plugin hooks, and client IP handling.",
        ...source.email
      }
    ]
  }),
  defineDocsPage({
    path: "operations",
    title: "Operations",
    kind: "task",
    summary: "Configure security and the runtime for a production deployment.",
    ...source.operations,
    children: [
      {
        path: "operations/configuration",
        title: "Configuration",
        kind: "task",
        summary:
          "Set the builder, boot sequence, `_config`, port, migrations, and rate limits.",
        ...source.configuration
      },
      {
        path: "operations/telemetry",
        title: "Telemetry",
        kind: "reference",
        summary:
          "Store logs and spans, choose dedicated or shared storage, batch writes, and run retention.",
        ...source.configuration
      },
      {
        path: "operations/security",
        title: "Security and deployment",
        kind: "task",
        summary:
          "Harden CORS, admin access, single-role deployments, and the production checklist.",
        ...source.security
      }
    ]
  }),
  defineDocsPage({
    path: "reference",
    title: "Reference",
    kind: "concept",
    summary: "Find the HTTP surface and the generated API reference.",
    ...source.reference,
    children: [
      {
        path: "reference/http-api",
        title: "HTTP API and files",
        kind: "reference",
        summary: "Look up every generated route, session header, upload rule, and status code.",
        ...source.httpApi
      },
      {
        path: "reference/api",
        title: "API reference",
        kind: "reference",
        summary: "Find the export, signature, and source location of any public symbol.",
        ...source.api
      }
    ]
  })
]

function flatten(pages: ReadonlyArray<DocsPage>): Array<DocsPage> {
  const flat: Array<DocsPage> = []

  for (const page of pages) {
    flat.push(page)
    if (page.children !== undefined) flat.push(...flatten(page.children))
  }

  return flat
}

export const docsPages: ReadonlyArray<DocsPage> = flatten(docsSections)

const paths = docsPages.map((page) => page.path)

if (new Set(paths).size !== paths.length) {
  throw new Error("Docs manifest has duplicate paths")
}

if (paths.some((path) => path.trim() === "")) {
  throw new Error("Docs manifest has an empty path")
}

for (const page of docsPages) {
  for (const child of page.children ?? []) {
    if (!child.path.startsWith(`${page.path}/`)) {
      throw new Error(`Docs child path ${child.path} does not start with ${page.path}/`)
    }
  }
}

export function getDocsPage(path: string) {
  return docsPages.find((page) => page.path === path)
}

export function getPrevNext(path: string) {
  const index = docsPages.findIndex((page) => page.path === path)

  if (index === -1) {
    return { prev: null, next: null }
  }

  return {
    prev: index > 0 ? docsPages[index - 1] : null,
    next: index < docsPages.length - 1 ? docsPages[index + 1] : null
  }
}

export function getBreadcrumbs(path: string) {
  const segments = path.split("/")
  const crumbs: Array<{ path: string; title: string }> = []

  for (let index = 1; index < segments.length; index++) {
    const ancestorPath = segments.slice(0, index).join("/")
    const ancestor = getDocsPage(ancestorPath)
    if (ancestor !== undefined) crumbs.push({ path: ancestor.path, title: ancestor.title })
  }

  return crumbs
}

export function getSectionTitle(path: string) {
  const top = path.split("/")[0] ?? path
  return getDocsPage(top)?.title ?? ""
}
