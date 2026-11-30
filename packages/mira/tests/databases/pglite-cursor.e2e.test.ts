import { PgliteDatabase } from "@/databases/pglite.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"

import { runCursorSuite } from "./_harness/cursor.js"

runCursorSuite({
  name: "PGlite",
  enabled: process.env["MIRA_PGLITE_E2E"] === "1",
  database: PgliteDatabase({ dataDir: "memory://" }),
  metadataOptions: {
    schemaTable: "e2e_cursor_collections",
    migrationsTable: "e2e_cursor_migrations"
  },
  dialect: postgresDialect,
  sessions: "single"
})
