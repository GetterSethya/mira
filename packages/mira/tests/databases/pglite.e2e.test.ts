import { PgliteDatabase } from "@/databases/pglite.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"

import { runHttpBehaviorSuite } from "./_harness/http.js"

const enabled = process.env["MIRA_PGLITE_E2E"] === "1"
const makeDatabase = (options?: { readonly migrateAtStartup?: boolean }) =>
  PgliteDatabase({
    dataDir: "memory://",
    ...(options?.migrateAtStartup === undefined ? {} : { migrateAtStartup: options.migrateAtStartup })
  })

runHttpBehaviorSuite({
  name: "PGlite",
  enabled,
  database: makeDatabase(),
  makeDatabase,
  metadataOptions: {
    schemaTable: "e2e_http_collections",
    migrationsTable: "e2e_http_migrations"
  },
  dialect: postgresDialect,
  sessions: "single"
})
