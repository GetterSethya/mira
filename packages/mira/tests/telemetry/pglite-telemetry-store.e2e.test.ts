import { PgliteClient } from "@effect/sql-pglite"

import { PgliteDatabase } from "@/databases/pglite.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"
import { runTelemetryStoreSuite } from "@tests/databases/_harness/telemetry-store.js"

runTelemetryStoreSuite({
  name: "PGlite",
  enabled: process.env["MIRA_PGLITE_E2E"] === "1",
  database: PgliteDatabase({ dataDir: "memory://" }),
  metadataOptions: {
    schemaTable: "_telemetry_collections",
    migrationsTable: "_telemetry_migrations"
  },
  sqlClientLayer: PgliteClient.layer({ dataDir: "memory://" }),
  dialect: postgresDialect,
  sessions: "single"
})
