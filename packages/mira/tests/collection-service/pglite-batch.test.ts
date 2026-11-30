import { PgliteClient } from "@effect/sql-pglite"

import { PgliteDatabase } from "@/databases/pglite.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"
import { runBatchSuite } from "@tests/databases/_harness/batch.js"

runBatchSuite({
  name: "PGlite",
  enabled: process.env["MIRA_PGLITE_E2E"] === "1",
  database: PgliteDatabase({ dataDir: "memory://" }),
  metadataOptions: {
    schemaTable: "e2e_batch_collections",
    migrationsTable: "e2e_batch_migrations"
  },
  sqlClientLayer: PgliteClient.layer({ dataDir: "memory://" }),
  dialect: postgresDialect,
  sessions: "single"
})
