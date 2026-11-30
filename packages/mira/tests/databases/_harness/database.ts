import type { MiraDatabase } from "@/app/types.js"
import type { Dialect, DialectType } from "@/dialect/dialect.js"

import type { Effect, Layer } from "effect"
import type { SqlClient } from "effect/sql"
import type { SqlError } from "effect/sql/SqlError"

export interface DatabaseHarness {
  readonly name: string
  readonly enabled: boolean
  readonly database: MiraDatabase
  readonly makeDatabase?: (options?: { readonly migrateAtStartup?: boolean }) => MiraDatabase
  readonly metadataOptions: {
    readonly schemaTable: string
    readonly migrationsTable: string
  }
  readonly sqlLayer?: Layer.Layer<SqlClient.SqlClient | Dialect, SqlError, never>
  readonly sqlClientLayer?: Layer.Layer<SqlClient.SqlClient, SqlError, never>
  readonly dialect: DialectType
  readonly cleanupLayer?: () => Layer.Layer<SqlClient.SqlClient, SqlError, never>
  readonly cleanup?: (sql: SqlClient.SqlClient) => Effect.Effect<void>
  readonly sessions: "single" | "pooled"
  readonly skips?: Readonly<Record<string, string>>
}

export function closeEffect<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, never> {
  // The app layer is closed at runtime; the test graph widens R through
  // plugin/cron config, so this helper restores the closed run type.
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion, typescript/consistent-type-assertions
  return effect as Effect.Effect<A, E, never>
}
