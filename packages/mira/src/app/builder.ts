import type { AnyCollectionDef } from "@gettersethya/mira-client"
import type { Layer } from "effect"

import type { MiraCacheConfig } from "@/cache/types.js"
import type { MiraBatchMutationConfig } from "@/collection-service/mutation-batcher.js"
import type { CronDef } from "@/cron/types.js"
import type { EmailTemplatesConfig } from "@/email/templates.js"
import type { CorsConfig } from "@/http/cors.js"
import { assertValidCorsConfig, defaultCorsConfig } from "@/http/cors.js"
import { BuilderOrderError, IncompleteBuilderError, runStartupCheck } from "@/errors/startup.js"
import { NoopEmail } from "@/email/noop.js"
import type { MigrateOptions } from "@/migrator/types.js"
import type { MiraSchemaCompilerConfig } from "@/schema-compiler/index.js"
import { ConsoleTelemetryLayer } from "@/telemetry/index-core.js"

import { MiraApp } from "./app.js"
import type { RuleBinding } from "./define-rule.js"
import type { PluginCronServices } from "./plugin.js"
import { duplicateRuleBindingError } from "./startup.js"
import type {
  CorePlatformServices,
  DatabaseServices,
  MiraDatabase,
  MiraEmail,
  MiraPlatform,
  MiraRateLimits,
  MiraStorage,
  PlatformServices
} from "./types.js"

export const Mira = {
  builder: () => new MiraBuilder()
}

/**
 * Configuration object for `MiraApp`. Constructed by `MiraBuilder` after all
 * required steps are called. `telemetry`, `cors`, and `migrations` are defaulted
 * when unset — `telemetry` to `ConsoleTelemetryLayer`, `cors` to `defaultCorsConfig`
 * (permissive), `migrations` to `{}` (additive-only auto-migration).
 *
 * @see MiraBuilder — builds this config
 */
export interface MiraAppConfig<
  Telemetry = never,
  PlatformR = PlatformServices,
  StorageR extends PlatformR = never
> {
  platform: MiraPlatform<PlatformR>
  database: MiraDatabase
  storage: MiraStorage<StorageR>
  email: MiraEmail
  collections: ReadonlyArray<AnyCollectionDef>
  rules?: ReadonlyArray<RuleBinding>
  crons: ReadonlyArray<CronDef<PluginCronServices<Telemetry>>>
  telemetry: Layer.Layer<Telemetry, never, CorePlatformServices | DatabaseServices>
  cors: CorsConfig
  migrations?: MigrateOptions
  rateLimits?: MiraRateLimits
  cache?: MiraCacheConfig
  batchMutation?: MiraBatchMutationConfig
  emailTemplates?: EmailTemplatesConfig
  schemaCompiler?: MiraSchemaCompilerConfig
}

function isMiraAppConfig<Telemetry, PlatformR, StorageR extends PlatformR>(
  config: Partial<MiraAppConfig<Telemetry, PlatformR, StorageR>>
): config is MiraAppConfig<Telemetry, PlatformR, StorageR> {
  return (
    config.platform !== undefined &&
    config.database !== undefined &&
    config.storage !== undefined &&
    config.collections !== undefined
  )
}

/**
 * Phantom-type builder for constructing a `MiraApp`.
 *
 * Uses TypeScript's type system to enforce that all required steps are called
 * before `build()` is allowed. The type parameter `Has` tracks which steps have
 * been completed.
 *
 * Required steps (order does not matter):
 * 1. `.platform(p)` — choose Node, Bun, etc.
 * 2. `.database(d)` — choose a database preset.
 * 3. `.storage(s)` — choose LocalFileStorage, S3, etc.
 * 4. `.collections(c)` — provide collection definitions
 *
 * Optional step: `.telemetry(l)` — custom telemetry layer
 *
 * Optional step: `.cors(c)` — CORS configuration (defaults to permissive,
 * so a separately-hosted frontend works with zero config)
 *
 * Optional step: `.migrations(m)` — schema-migration options (e.g.
 * `allowDestructive: true` to permit drop-column/drop-table steps)
 *
 * Optional step: `.cache(c)` — in-memory collection cache tuning, or
 * `{ enabled: false }` to read straight from the database
 *
 * Optional step: `.schemaCompiler(c)` — enable Effect's JIT schema compiler
 * for Mira's request-path schemas (`{ mode: "jit" }`)
 *
 * Optional step: `.emailTemplates(t)` — per-collection and app-wide auth email
 * overrides
 *
 * @example
 * const app = Mira.builder()
 *   .platform(NodePlatform)
 *   .database(SqliteDatabase({ filename: "data.db" }))
 *   .storage(LocalFileStorage({ directory: "./uploads" }))
 *   .collections([Posts, Users])
 *   .build()
 *   .serve()
 *
 * @see MiraApp — the assembled application
 * @see Mira.builder — entry point
 */
export class MiraBuilder<
  Has extends string = never,
  R = never,
  Telemetry = never,
  PlatformR = PlatformServices,
  StorageR extends PlatformR = never
> {
  readonly #config: Partial<MiraAppConfig<Telemetry, PlatformR, StorageR>>

  constructor(config: Partial<MiraAppConfig<Telemetry, PlatformR, StorageR>> = {}) {
    this.#config = config
  }

  /** @internal for tests only */
  _getPartialConfig(): Partial<MiraAppConfig<Telemetry, PlatformR, StorageR>> {
    return this.#config
  }


  /**
   * Set the platform (runtime environment).
   * Required step. The platform provides CryptoService, FileSystem, Path,
   * HttpServerFactory, and AuthService implementations.
   *
   * @param p - A MiraPlatform preset (e.g., NodePlatform)
   * @returns A new builder with "platform" added to the phantom type
   */
  platform<P>(p: MiraPlatform<P>): MiraBuilder<Has | "platform", R, Telemetry, P, never> {
    const { storage: storageBeforePlatform, ...rest } = this.#config
    if (storageBeforePlatform !== undefined) {
      throw new BuilderOrderError({
        message: "Call .platform() before .storage().",
        method: "platform",
        blockedBy: "storage"
      })
    }
    return new MiraBuilder<Has | "platform", R, Telemetry, P, never>({ ...rest, platform: p })
  }

  /**
   * Set the database backend.
   * Required step. The database provides SqlClient and Dialect implementations.
   *
   * @param d - A MiraDatabase preset (e.g., SqliteDatabase({ filename: "data.db" }))
   * @returns A new builder with "database" added to the phantom type
   */
  database(d: MiraDatabase): MiraBuilder<Has | "database", R, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, database: d })
  }

  /**
   * Set the file storage backend.
   * Required step. Storage provides FileStorage for file upload/download operations.
   *
   * @param s - A MiraStorage preset (e.g., LocalFileStorage({ directory: "./uploads" }))
   * @returns A new builder with "storage" added to the phantom type
   */
  storage<S extends PlatformR>(s: MiraStorage<S>): MiraBuilder<Has | "storage", R, Telemetry, PlatformR, S> {
    return new MiraBuilder<Has | "storage", R, Telemetry, PlatformR, S>({ ...this.#config, storage: s })
  }

  /**
   * Set the optional email backend. When omitted, a no-op `EmailService` is used.
   *
   * @param e - A MiraEmail preset (e.g., SmtpEmail({ ... }))
   * @returns A new builder with "email" added to the phantom type
   */
  email(e: MiraEmail): MiraBuilder<Has | "email", R, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, email: e })
  }

  /**
   * Override auth email templates (optional).
   *
   * Resolution order is per-collection override → app-wide default → built-in
   * message. Overrides are render functions, not mustache strings:
   *
   * ```ts
   * .emailTemplates({
   *   defaults: {
   *     loginOtp: ({ appName, code }) => ({
   *       subject: `Your ${appName} login code`,
   *       text: `Your code is ${code}.`
   *     })
   *   },
   *   collections: {
   *     users: { verification: ({ code }) => ({ ... }) }
   *   }
   * })
   * ```
   *
   * Every `collections` key must name a registered auth collection; an unknown
   * or non-auth key fails at build time. The recipient (`to`) stays owned by the
   * auth flow. Custom HTML is trusted application code — see `escapeHtml` for
   * interpolating user data.
   *
   * @param t - An `EmailTemplatesConfig`
   * @returns A new builder (same phantom type — templates are optional)
   */
  emailTemplates(t: EmailTemplatesConfig): MiraBuilder<Has, R, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, emailTemplates: t })
  }

  /**
   * Set an optional rate-limit store plus email and password-login policy
   * overrides.
   *
   * The default store is the SQL-backed store. A custom store layer must be self-contained
   * (`Layer<RateLimitStore, never, never>`). `emailPolicies` overrides
   * `defaultEmailRateLimitPolicies`; `authPolicies` overrides the fail-closed
   * password-login limits.
   *
   * @param r - A `MiraRateLimits` object
   * @returns A new builder (same phantom type — rate limits are optional)
   */
  rateLimits(r: MiraRateLimits): MiraBuilder<Has, R, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, rateLimits: r })
  }

  /**
   * Set in-memory collection cache options (optional).
   *
   * The cache trades process memory for repeated-read speed: list pages and
   * single records are kept until their TTL expires or a write invalidates
   * them. It is **not** a substitute for fixing a slow read path — add the
   * missing index or rewrite the expensive query first.
   *
   * Pass `{ enabled: false }` to bypass the cache entirely and read straight
   * from the database. Unset tuning values fall back to
   * `defaultCollectionCacheConfig` (30 s record TTL, 10 s list TTL, 50 000
   * records / 5 000 lists).
   *
   * @param c - A `MiraCacheConfig` (`enabled`, `recordTtlMs`, `listTtlMs`,
   *   `maxRecords`, `maxLists`)
   * @returns A new builder (same phantom type — cache is optional)
   *
   * @example
   * Mira.builder()
   *   // ... required steps
   *   .cache({ recordTtlMs: 60_000 })
   *
   * @example
   * // Measure raw query cost — no cache layer at all
   * Mira.builder()
   *   // ... required steps
   *   .cache({ enabled: false })
   */
  cache(c: MiraCacheConfig): MiraBuilder<Has, R, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, cache: c })
  }

  /**
   * Configure the Effect schema compiler (optional, **off by default**).
   *
   * `{ mode: "jit" }` enables Effect's just-in-time schema compiler for the
   * schemas Mira uses on the request path: collection create/update input
   * schemas, request-body and filter schemas, and span attributes. Mira
   * registers those roots and enables them at build time, before the first
   * parser is created, so request decoding can use a generated fast path
   * instead of interpreting the AST.
   *
   * The compiler is experimental and process-wide: unsupported nodes stay
   * interpreted, a runtime that blocks `new Function` (CSP) falls back to the
   * interpreter, and enabling it cannot be undone for the life of the process.
   * Decoded values and validation issues are unchanged.
   *
   * @param c - A `MiraSchemaCompilerConfig` (`{ mode: "off" | "jit" }`)
   * @returns A new builder (same phantom type — the compiler is optional)
   *
   * @example
   * Mira.builder()
   *   // ... required steps
   *   .schemaCompiler({ mode: "jit" })
   */
  schemaCompiler(c: MiraSchemaCompilerConfig): MiraBuilder<Has, R, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, schemaCompiler: c })
  }

  /**
   * Configure transparent mutation batching (optional, **off by default**).
   *
   * The shape is operation-keyed. All three operations are implemented:
   *
   * ```ts
   * .batchMutation({ create: {}, update: {}, delete: {} })
   * .batchMutation({ create: { enabled: false } }) // explicitly off
   * .batchMutation({ windowMs: 2, create: {}, update: {} })
   * ```
   *
   * Concurrent single mutations are merged into one transaction: create
   * prepares validation/rules/hashing in the request fiber; update/delete read
   * the stored row, check rules and credentials inside the batch transaction.
   * This reduces commit/fsync count under `synchronous=FULL`, with no reliable
   * win under `NORMAL` and a low-concurrency regression. Enable it for FULL
   * write bursts, not for NORMAL or latency-sensitive single-request traffic.
   *
   * @param c - A `MiraBatchMutationConfig`
   * @returns A new builder (same phantom type — batching is optional)
   *
   * @example
   * Mira.builder()
   *   // ... required steps
   *   .batchMutation({ windowMs: 2, maxBatchSize: 100, create: {}, update: {}, delete: {} })
   */
  batchMutation(c: MiraBatchMutationConfig): MiraBuilder<Has, R, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, batchMutation: c })
  }

  /**
   * Set the collection definitions.
   * Required step. The collections define the schema for all entities.
   *
   * @param c - Array of collection definitions from BaseCollection.define(), AuthCollection.define(),
   *            or ViewCollection.define()
   * @returns A new builder with "collections" added to the phantom type
   */
  collections(c: ReadonlyArray<AnyCollectionDef>): MiraBuilder<Has | "collections", R, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, collections: c })
  }

  /**
   * Set rule bindings for collections (optional).
   * Rules are defined server-only via `Mira.defineRule()` and are merged onto
   * collection schemas at build time. Collections without rules deny all actions.
   *
   * @param r - Array of RuleBinding from Mira.defineRule(collection, cb)
   * @returns A new builder (same phantom type — rules is optional)
   */
  rules(r: ReadonlyArray<RuleBinding>): MiraBuilder<Has, R, Telemetry, PlatformR, StorageR> {
    runStartupCheck(duplicateRuleBindingError(r))
    return new MiraBuilder({ ...this.#config, rules: r })
  }

  /**
   * Set cron job definitions (optional).
   * Crons are started as scoped fibers on boot and run on their schedule until the server stops.
   *
   * @param c - Array of CronDef objects with name, schedule, and handler
   * @returns A new builder (same phantom type — crons is optional)
   */
  crons<R2 extends PluginCronServices<Telemetry>>(
    c: ReadonlyArray<CronDef<R2>>
  ): MiraBuilder<Has | "crons", R | R2, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, crons: c })
  }

  /**
   * Set a custom telemetry layer (optional).
   * Defaults to `ConsoleTelemetryLayer` (prints JSON trace lines to stdout),
   * or `makeConsoleTelemetryLayer({ pretty: true })` for Chalk-colored output.
   *
   * @param l - A Layer providing telemetry services (may require platform or
   *            application database services)
   * @returns A new builder with "telemetry" added to the phantom type
   */
  telemetry<T2>(
    this: "crons" extends Has ? never : MiraBuilder<Has, R, Telemetry, PlatformR, StorageR>,
    l: Layer.Layer<T2, never, CorePlatformServices | DatabaseServices>
  ): MiraBuilder<Has | "telemetry", R, T2, PlatformR, StorageR> {
    const { crons: _omitted, ...rest } = this.#config
    return new MiraBuilder({ ...rest, telemetry: l })
  }

  /**
   * Set the CORS configuration (optional).
   * Defaults to `defaultCorsConfig` — every requesting origin is reflected and
   * credentials are allowed, so a frontend hosted on another origin works
   * (including cookie sessions) without any configuration. This default is
   * development-first; pass explicit `allowedOrigins` to lock the API down.
   *
   * @param c - A CorsConfig (see `@/http/cors.js`)
   * @returns A new builder (same phantom type — cors is optional)
   *
   * @throws If `credentials: true` is combined with a wildcard origin
   */
  cors(c: CorsConfig): MiraBuilder<Has, R, Telemetry, PlatformR, StorageR> {
    assertValidCorsConfig(c)
    return new MiraBuilder({ ...this.#config, cors: c })
  }

  /**
   * Set schema-migration options (optional).
   *
   * Auto-migration runs on boot and only applies additive changes by default.
   * Destructive steps (`dropTable`, `dropColumn`, `alterColumn`) are skipped
   * with a warning unless `allowDestructive: true` is set here.
   *
   * @param m - A `MigrateOptions` object (`allowDestructive`, `logLevel`,
   * `migrationLockTimeoutSeconds`). `migrationLockTimeoutSeconds` applies only to
   * statement engines that declare a migration lock, and only to `migrate`.
   * @returns A new builder (same phantom type — migrations is optional)
   *
   * @example
   * Mira.builder()
   *   // ... required steps
   *   .migrations({ allowDestructive: true, logLevel: 3 })
   *   .build()
   */
  migrations(m: MigrateOptions): MiraBuilder<Has, R, Telemetry, PlatformR, StorageR> {
    return new MiraBuilder({ ...this.#config, migrations: m })
  }

  /**
   * Build the MiraApp from the accumulated configuration.
   * Only compiles when all required steps (platform, database, storage, collections)
   * have been called. If telemetry was not set, defaults to ConsoleTelemetryLayer.
   *
   * @param this - Constrained to MiraBuilder with all four required tags
   * @returns A fully configured MiraApp ready to serve()
   *
   * @throws If build() is called before all required steps are completed
   *         (caught at compile time by the phantom type)
   */
  build(
    this: MiraBuilder<"platform" | "database" | "storage" | "collections", R, Telemetry, PlatformR, StorageR>
  ): MiraApp<R, Telemetry, PlatformR, StorageR> {
    const config = this._getPartialConfig()
    if (!isMiraAppConfig<Telemetry, PlatformR, StorageR>(config)) {
      const missing: Array<string> = []
      if (config.platform === undefined) missing.push("platform")
      if (config.database === undefined) missing.push("database")
      if (config.storage === undefined) missing.push("storage")
      if (config.collections === undefined) missing.push("collections")
      throw new IncompleteBuilderError({
        message: "build() called on incomplete builder",
        missing
      })
    }
    return new MiraApp<R, Telemetry, PlatformR, StorageR>({
      platform: config.platform,
      database: config.database,
      storage: config.storage,
      email: config.email ?? NoopEmail,
      collections: config.collections,
      rules: config.rules ?? [],
      crons: config.crons ?? [],
      telemetry: config.telemetry ?? ConsoleTelemetryLayer,
      cors: config.cors ?? defaultCorsConfig,
      migrations: config.migrations ?? {},
      rateLimits: config.rateLimits ?? {},
      cache: config.cache ?? { enabled: true },
      batchMutation: config.batchMutation ?? {},
      emailTemplates: config.emailTemplates ?? {},
      schemaCompiler: config.schemaCompiler ?? { mode: "off" }
    })
  }
}
