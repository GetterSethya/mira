import { PgClient } from "@effect/sql-pg"
import { Layer, Redacted } from "effect"

import { PostgresDatabase } from "@/databases/postgres.js"
import { Dialect } from "@/dialect/dialect.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"

import { runMigratorSuite } from "./_harness/migrator.js"

const url = process.env["MIRA_TEST_POSTGRES_URL"] ?? "postgres://postgres:mira@127.0.0.1:55432/mira_test"
const enabled = process.env["MIRA_TEST_POSTGRES_URL"] !== undefined

runMigratorSuite({
  name: "PostgreSQL",
  enabled,
  database: PostgresDatabase({ url: Redacted.make(url) }),
  metadataOptions: {
    schemaTable: "e2e_migrator_collections",
    migrationsTable: "e2e_migrator_migrations"
  },
  sqlLayer: Layer.merge(
    PgClient.layer({ url: Redacted.make(url) }),
    Layer.succeed(Dialect, postgresDialect)
  ),
  cleanupLayer: () => PgClient.layer({ url: Redacted.make(url), maxConnections: 1 }),
  dialect: postgresDialect,
  sessions: "pooled"
})
