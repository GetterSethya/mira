import { PgClient } from "@effect/sql-pg"
import { Redacted } from "effect"

import { PostgresDatabase } from "@/databases/postgres.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"

import { runBatchSuite } from "@tests/databases/_harness/batch.js"

const url = process.env["MIRA_TEST_POSTGRES_URL"] ?? "postgres://postgres:mira@127.0.0.1:55432/mira_test"
const enabled = process.env["MIRA_TEST_POSTGRES_URL"] !== undefined

runBatchSuite({
  name: "PostgreSQL",
  enabled,
  database: PostgresDatabase({ url: Redacted.make(url) }),
  metadataOptions: {
    schemaTable: "e2e_batch_collections",
    migrationsTable: "e2e_batch_migrations"
  },
  sqlClientLayer: PgClient.layer({ url: Redacted.make(url) }),
  dialect: postgresDialect,
  sessions: "pooled"
})
