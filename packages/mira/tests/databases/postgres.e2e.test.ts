import { PgClient } from "@effect/sql-pg"
import { Redacted } from "effect"

import { PostgresDatabase } from "@/databases/postgres.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"

import { runHttpBehaviorSuite } from "./_harness/http.js"

const url = process.env["MIRA_TEST_POSTGRES_URL"] ?? "postgres://postgres:mira@127.0.0.1:55432/mira_test"
const enabled = process.env["MIRA_TEST_POSTGRES_URL"] !== undefined
const makeDatabase = (options?: { readonly migrateAtStartup?: boolean }) =>
  PostgresDatabase({
    url: Redacted.make(url),
    ...(options?.migrateAtStartup === undefined ? {} : { migrateAtStartup: options.migrateAtStartup })
  })

runHttpBehaviorSuite({
  name: "PostgreSQL",
  enabled,
  database: makeDatabase(),
  makeDatabase,
  metadataOptions: {
    schemaTable: "e2e_http_collections",
    migrationsTable: "e2e_http_migrations"
  },
  cleanupLayer: () => PgClient.layer({ url: Redacted.make(url), maxConnections: 1 }),
  dialect: postgresDialect,
  sessions: "pooled"
})
