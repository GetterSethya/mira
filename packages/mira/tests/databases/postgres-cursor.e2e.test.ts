import { PgClient } from "@effect/sql-pg"
import { Redacted } from "effect"

import { PostgresDatabase } from "@/databases/postgres.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"

import { runCursorSuite } from "./_harness/cursor.js"

const url = process.env["MIRA_TEST_POSTGRES_URL"] ?? "postgres://postgres:mira@127.0.0.1:55432/mira_test"
const enabled = process.env["MIRA_TEST_POSTGRES_URL"] !== undefined

runCursorSuite({
  name: "PostgreSQL",
  enabled,
  database: PostgresDatabase({ url: Redacted.make(url) }),
  metadataOptions: {
    schemaTable: "e2e_cursor_collections",
    migrationsTable: "e2e_cursor_migrations"
  },
  cleanupLayer: () => PgClient.layer({ url: Redacted.make(url), maxConnections: 1 }),
  dialect: postgresDialect,
  sessions: "pooled"
})
