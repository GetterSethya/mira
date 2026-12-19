import { LibsqlClient } from "@effect/sql-libsql"
import type { Redacted } from "effect"
import { Layer, Schema } from "effect"

import type { DatabaseServices, MiraDatabase } from "@/app/types.js"
import { withSqlitePragmas } from "@/databases/pragmas.js"
import type { SqliteSynchronousMode } from "@/databases/pragmas.js"
import { Dialect } from "@/dialect/dialect.js"
import { libsqlConnectionMode, libsqlDialect } from "@/dialect/dialect-libsql.js"

export type LibsqlConfigSetting =
  | "url"
  | "authToken"
  | "syncUrl"
  | "syncInterval"
  | "synchronous"

/** An invalid libSQL preset configuration. Thrown before a layer is built. */
export class LibsqlConfigError extends Schema.TaggedError<
  LibsqlConfigError,
  { readonly brand: unique symbol }
>()("LibsqlConfigError", {
  message: Schema.String,
  setting: Schema.optional(
    Schema.Literals(["url", "authToken", "syncUrl", "syncInterval", "synchronous"])
  )
}) {
  static new(
    message: string,
    options?: { readonly setting?: LibsqlConfigSetting; readonly cause?: unknown }
  ) {
    const setting = options?.setting
    return new LibsqlConfigError({
      message,
      ...(setting === undefined ? {} : { setting })
    })
  }
}

export interface LibsqlDatabaseConfig {
  /**
   * A local `file:` or `:memory:` URL, or a remote `libsql:`, `http:`,
   * `https:`, `ws:`, or `wss:` URL.
   */
  readonly url: string
  /**
   * Auth token for a remote endpoint or the primary behind an embedded replica.
   * Wrap the token in `Redacted.make`.
   */
  readonly authToken?: Redacted.Redacted<string> | undefined
  /**
   * Remote primary to sync with. Only valid on a local `file:` URL. A replica
   * preset sets `migrateAtStartup: false`; migrate the primary and sync before
   * starting the app.
   */
  readonly syncUrl?: string | undefined
  /** Sync interval in seconds. Requires `syncUrl`. */
  readonly syncInterval?: number | undefined
  /**
   * Durability mode for a local file. Remote connections cannot set SQLite
   * pragmas, so this is rejected rather than silently ignored.
   */
  readonly synchronous?: SqliteSynchronousMode | undefined
}

const requireRemoteSyncUrl = (syncUrl: string) => {
  let mode: ReturnType<typeof libsqlConnectionMode>
  try {
    mode = libsqlConnectionMode(syncUrl)
  } catch {
    throw LibsqlConfigError.new("syncUrl must use libsql:, http:, https:, ws:, or wss:.", {
      setting: "syncUrl"
    })
  }
  if (mode !== "remote") {
    throw LibsqlConfigError.new("syncUrl must be a remote libSQL URL, not a local file.", {
      setting: "syncUrl"
    })
  }
}

const validate = (config: LibsqlDatabaseConfig, mode: ReturnType<typeof libsqlConnectionMode>) => {
  if (mode === "remote" && config.synchronous !== undefined) {
    throw LibsqlConfigError.new(
      "synchronous is a local SQLite pragma and cannot be applied to a remote libSQL URL.",
      { setting: "synchronous" }
    )
  }
  if (mode === "remote" && config.syncUrl !== undefined) {
    throw LibsqlConfigError.new(
      "syncUrl creates an embedded replica and requires a local file: URL.",
      { setting: "syncUrl" }
    )
  }
  if (mode === "local" && config.authToken !== undefined && config.syncUrl === undefined) {
    throw LibsqlConfigError.new(
      "authToken is only valid for a remote URL or a local file: URL with syncUrl.",
      { setting: "authToken" }
    )
  }
  if (config.url === ":memory:" && config.syncUrl !== undefined) {
    throw LibsqlConfigError.new("An in-memory libSQL database cannot be an embedded replica.", {
      setting: "syncUrl"
    })
  }
  if (config.syncInterval !== undefined && config.syncUrl === undefined) {
    throw LibsqlConfigError.new("syncInterval requires syncUrl.", { setting: "syncInterval" })
  }
  if (config.syncUrl !== undefined) requireRemoteSyncUrl(config.syncUrl)
}

/**
 * libSQL database preset backed by `@effect/sql-libsql`.
 *
 * Local `file:` and `:memory:` URLs use the SQLite dialect, WAL, an explicit
 * busy timeout, disabled SQL foreign-key enforcement, and an optional
 * synchronous mode. Remote URLs skip all writable pragmas and keep only the
 * dialect's telemetry retry and duplicate classification.
 *
 * `@effect/sql-libsql` is a static import, so the native libSQL addon loads
 * whenever the main entry loads this module. Keeping the preset exported from
 * the main entry costs that module init even for apps on another backend.
 *
 * @example
 * Mira.builder()
 *   .database(LibsqlDatabase({ url: "file:./data.db" }))
 *
 * @example
 * Mira.builder()
 *   .database(LibsqlDatabase({
 *     url: "libsql://your-db.turso.io",
 *     authToken: Redacted.make(process.env.TURSO_AUTH_TOKEN!)
 *   }))
 */
export const LibsqlDatabase = (config: LibsqlDatabaseConfig): MiraDatabase => {
  let mode: ReturnType<typeof libsqlConnectionMode>
  try {
    mode = libsqlConnectionMode(config.url)
  } catch {
    throw LibsqlConfigError.new(
      "Unsupported libSQL URL. Use file:, :memory:, libsql:, http:, https:, ws:, or wss:.",
      { setting: "url" }
    )
  }
  validate(config, mode)

  const databaseLayer: Layer.Layer<DatabaseServices> = Layer.mergeAll(
    LibsqlClient.layer({
      url: config.url,
      authToken: config.authToken,
      syncUrl: config.syncUrl,
      syncInterval: config.syncInterval,
      // The local client pools connections. One connection is required so
      // the per-connection pragmas apply to every later statement. The
      // Effect adapter already serializes statements, so no throughput is
      // lost. Embedded replicas and :memory: are single-connection anyway.
      concurrency: 1
    }).pipe(Layer.orDie),
    Layer.succeed(Dialect, libsqlDialect(mode))
  )

  const layer =
    mode === "local"
      ? withSqlitePragmas(databaseLayer, {
          synchronous: config.synchronous,
          busyTimeout: 5000,
          // libSQL defaults foreign_keys to ON while Mira's other SQLite
          // presets leave it off. The drop/create rebuild must not cascade
          // into user-defined child tables.
          foreignKeys: false
        })
      : databaseLayer

  return {
    layer,
    migrateAtStartup: config.syncUrl === undefined
  }
}

/** Alias for teams that call the database by its hosted name. */
export const TursoDatabase = LibsqlDatabase
