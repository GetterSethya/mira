import type { FileSystem, Path } from "effect"
import type { Effect, Layer } from "effect"
import type { SqlClient } from "effect/sql"

import type { AppConfig } from "@/config/index.js"
import type { CryptoService } from "@/crypto/crypto.js"
import type { Dialect } from "@/dialect/dialect.js"
import type { MailTransport } from "@/email/types.js"
import type { AuthService } from "@/http/auth.js"
import type { HttpServerFactory } from "@/http/server-factory.js"
import type { AuthRateLimitPolicies, EmailRateLimitPolicies } from "@/rate-limit/policies.js"
import type { RateLimitStore } from "@/rate-limit/types.js"
import type { FileStorage, FileStorageError } from "@/storage/storage.js"
import type { ThumbnailService } from "@/thumbnail/types.js"

/**
 * Services that a platform preset must provide.
 * Union type including CryptoService, FileSystem, Path, HttpServerFactory, and AuthService.
 *
 * @see MiraPlatform — requires a Layer providing these services
 */
/** Browser-only view of a built app, consumed by the worker adapter. */
export interface BrowserAppDescriptor {
  readonly appId: string
  readonly databaseKind: string
  readonly durable: boolean
  readonly hasAuth: boolean
  readonly hasFiles: boolean
  readonly clearFiles?: () => Effect.Effect<{ readonly deleted: number }, FileStorageError>
  /** True when `files/<appId>/` has at least one entry. */
  readonly filesPresent?: () => Effect.Effect<boolean, FileStorageError>
  /** Monotonic counter incremented by a file change. */
  readonly filesRevision?: () => number
}

/**
 * The platform services Mira itself requires. `FileSystem` and `Path` are not
 * here: a storage preset declares them only when it needs them.
 */
export type CorePlatformServices =
  | CryptoService
  | HttpServerFactory
  | AuthService
  | MailTransport

export type PlatformServices = CorePlatformServices | FileSystem.FileSystem | Path.Path

/**
 * Services that a database preset must provide.
 * Union type including SqlClient and Dialect.
 *
 * @see MiraDatabase — requires a Layer providing these services
 */
export type DatabaseServices = SqlClient.SqlClient | Dialect

/**
 * Interface for a platform preset (e.g., Node, Bun).
 * Must provide a Layer with all PlatformServices and a `runMain` function
 * that runs an Effect to completion.
 *
 * @see NodePlatform — Node.js implementation
 * @see MiraBuilder.platform — where MiraPlatform is used
 */
export interface MiraPlatform<S = PlatformServices> {
  layer: Layer.Layer<S | CorePlatformServices>
  runMain: (effect: Effect.Effect<never, never, never>) => void
  /**
   * Optional platform image backend. When a collection declares a file field the
   * app builder uses this layer, or the no-op layer when it is omitted. With no
   * file field it always uses the no-op layer. Node supplies the Photon layer,
   * whose `@cf-wasm/photon/node` import initializes at module load, so the Node
   * entry pays the WASM init even without a file field. Bun supplies a native
   * `Bun.Image` layer for contain/fill specs, and the browser platform supplies
   * the no-op layer.
   */
  readonly thumbnailLayer?: Layer.Layer<ThumbnailService>
}

/**
 * Interface for a database preset (e.g., SQLite).
 * Must provide a Layer with all DatabaseServices.
 *
 * @see SqliteDatabase — SQLite implementation
 * @see MiraBuilder.database — where MiraDatabase is used
 */
export interface MiraDatabase {
  layer: Layer.Layer<DatabaseServices>
  /** Browser-only metadata: database kind and durability. */
  readonly browser?: {
    readonly kind: string
    readonly durable: boolean
  }
  /**
   * Whether the app should run auto-migration during layer construction.
   * Defaults to true. Database presets that point at an embedded replica set
   * this to false so DDL is never sent to a replica; the operator migrates the
   * primary and syncs before starting the app.
   */
  readonly migrateAtStartup?: boolean
}

/**
 * Interface for a storage preset (e.g., local disk, S3).
 * Must provide a Layer with FileStorage, requiring FileSystem and Path.
 *
 * @see LocalFileStorage — local disk implementation
 * @see S3CompatibleStorage — S3-compatible implementation
 * @see MiraBuilder.storage — where MiraStorage is used
 */
export interface MiraStorage<R = FileSystem.FileSystem | Path.Path> {
  layer: Layer.Layer<FileStorage, never, R>
  /** Browser-only metadata used by the worker adapter and `MiraApp.browser`. */
  readonly browser?: {
    readonly appId: string
    readonly durable: boolean
    readonly filesPresent?: () => Effect.Effect<boolean, FileStorageError>
    readonly filesRevision?: () => number
  }
  /** Optional whole-store clear; the browser bridge exposes it as `clearFiles`. */
  readonly clearFiles?: () => Effect.Effect<{ readonly deleted: number }, FileStorageError>
}

/**
 * Optional email preset. Mirrors {@link MiraStorage}: the builder selects the
 * transport, and the layer resolves settings once at build time.
 */
export interface MiraEmail {
  /** `EmailService` is a referenced service; the layer output type is never. */
  readonly layer: Layer.Layer<never, never, CorePlatformServices | AppConfig>
}

/**
 * Optional rate-limit configuration. The default store is the SQL-backed store; a custom
 * store layer must be self-contained so the app does not need to know its
 * backend. `emailPolicies` overrides the default limits for the email flows.
 */
export interface MiraRateLimits {
  readonly store?: Layer.Layer<RateLimitStore, never, never>
  readonly emailPolicies?: Partial<EmailRateLimitPolicies>
  /** Password-login limits. These fail closed on store errors. */
  readonly authPolicies?: Partial<AuthRateLimitPolicies>
}
