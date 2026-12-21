import type { AnyCollectionDef } from "@gettersethya/mira-client"
import type { RuleMap } from "@gettersethya/mira-client"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"

import { AuthChallengeStoreLive } from "@/auth/index.js"
import { makeCachedCollectionServiceLayer } from "@/cache/index.js"
import { makeCollectionServiceLayer } from "@/collection-service/collection-service.js"
import type { CollectionService } from "@/collection-service/collection-service.js"
import {
  makeBatchedCollectionServiceLayer,
  makeBatchMutationStatsLayer,
  resolveBatchMutationConfig
} from "@/collection-service/index.js"
import type { BatchMutationStats } from "@/collection-service/index.js"
import { AppConfig, AppConfigLive } from "@/config/index.js"
import { makeHookedEmailServiceLayer } from "@/email/index.js"
import { EmailTemplates, makeEmailTemplates } from "@/email/index.js"
import type { EmailTemplatesConfig } from "@/email/index.js"
import { makeCronServiceLayer } from "@/cron/cron-service.js"
import type { CronService } from "@/cron/cron-service.js"
import type { CronDef } from "@/cron/types.js"
import { makeHookCollectionServiceLayer } from "@/hooks/hook-collection.js"
import { makeHookServiceLayer } from "@/hooks/hook-service.js"
import { HookService } from "@/hooks/hook-service.js"
import { defaultCorsConfig, makeCorsMiddleware } from "@/http/cors.js"
import { ipAnnotationMiddleware } from "@/http/ip-middleware.js"
import { makePortRetryServerLayer } from "@/http/port-retry.js"
import { makeCollectionRouter } from "@/http/router.js"
import type { RouterFeatures, RouterLimits } from "@/http/router.js"
import { databaseVersionRoute } from "@/http/database-version-route.js"
import { telemetryLogsRoute, telemetryMaintainRoute, telemetrySpansRoute } from "@/http/telemetry-routes.js"
import { HttpServerFactory } from "@/http/server-factory.js"
import { TokenStoreLive } from "@/http/token-store.js"
import { Migrator, MigratorLive } from "@/migrator/migrator.js"
import type { NamedSchema } from "@/migrator/types.js"
import {
  assertValidAuthRateLimitPolicies,
  assertValidEmailRateLimitPolicies,
  AuthRateLimitConfig,
  defaultAuthRateLimitPolicies,
  defaultEmailRateLimitPolicies,
  EmailRateLimitConfig
} from "@/rate-limit/index.js"
import { runStartupCheck } from "@/errors/startup.js"
import { RateLimiterLive, RateLimitKeySecretLive, SqlRateLimitStoreLive } from "@/rate-limit/sql.js"
import { RepositoryLive } from "@/repository/repository.js"
import { enableSchemaJit } from "@/schema-compiler/index.js"
import { ThumbnailServiceNoopLive } from "@/thumbnail/types.js"

import type { MiraAppConfig } from "./builder.js"
import {
  adminCollectionCreateWarnings,
  cronNameError,
  emailTemplateCollectionError,
  unknownRuleCollectionError
} from "./startup.js"
import type { BrowserAppDescriptor, CorePlatformServices, PlatformServices } from "./types.js"
import type { RuleBinding } from "./define-rule.js"
import type {
  MiraPlugin,
  PluginCronServices,
  PluginRuntimeServices
} from "./plugin.js"

type PluginLayerServices<PlatformR, StorageR, Telemetry> = Exclude<
  PluginRuntimeServices<PlatformR, StorageR, Telemetry>,
  CollectionService | BatchMutationStats | CronService
>

type AnyCronDef<Telemetry> = CronDef<PluginCronServices<Telemetry>>
type AnyRoute<PlatformR, StorageR, Telemetry> = HttpRouter.Route<
  never,
  PluginRuntimeServices<PlatformR, StorageR, Telemetry>
>
type AnyMiraPlugin<PlatformR, StorageR, Telemetry> = MiraPlugin<
  PluginRuntimeServices<PlatformR, StorageR, Telemetry>,
  PluginCronServices<Telemetry>,
  PluginLayerServices<PlatformR, StorageR, Telemetry>
>

function assertUniqueCronNames<R>(defs: ReadonlyArray<CronDef<R>>) {
  runStartupCheck(cronNameError(defs))
}

/**
 * Validates `.emailTemplates({ collections })` keys at build time. Every key
 * must name a registered auth collection; unknown or non-auth keys throw so a
 * typo cannot silently fall back to built-in mail.
 */
export function assertValidEmailTemplateCollections(
  collections: ReadonlyArray<AnyCollectionDef>,
  config: EmailTemplatesConfig
) {
  runStartupCheck(emailTemplateCollectionError(collections, config))
}

export function applyRulesToCollections<C extends AnyCollectionDef>(
  collections: ReadonlyArray<C>,
  rules: ReadonlyArray<RuleBinding>
): Array<C> {
  runStartupCheck(unknownRuleCollectionError(collections, rules))
  const ruleMap = new Map<string, RuleMap>(rules.map((r) => [r.collectionName, r.ruleMap]))
  return collections.map((c) => {
    const rm = ruleMap.get(c.name)
    if (rm) {
      return { ...c, schema: { ...c.schema, "x-rules": rm } }
    }
    return c
  })
}

/**
 * Options for `MiraApp.serve()` and `MiraApp.buildLayer()`.
 */
export interface ServeOptions {
  /** Port to listen on. Defaults to the port from `AppConfig`. */
  port?: number
  /**
   * Total number of ports to try when the requested port is already in use.
   * The server increments the port and retries until a free one is found.
   * Defaults to 10. Pass `1` to disable retrying.
   */
  maxPortAttempts?: number
  /**
   * Disable the HTTP router's per-request access log. Defaults to `false`.
   *
   * The access log is useful in development but costs a log record, formatting
   * and a write to the configured logger on every request. Disable it for
   * throughput-sensitive deployments and benchmarks.
   */
  disableLogger?: boolean
  /**
   * Disable span registration globally. Defaults to `false`.
   *
   * When telemetry is not exported, the Effect runtime still creates native
   * spans and captures a short stack trace for each `withSpan`. Disabling
   * tracing removes that overhead, at the cost of losing all spans and
   * trace propagation for the process.
   */
  disableTracing?: boolean
  /**
   * Optional route-group overrides. The server mounts every group by default;
   * the in-tab browser backend turns off groups it cannot serve.
   */
  routerFeatures?: Partial<RouterFeatures>
}

/**
 * Options for `MiraApp.buildWebHandler()`.
 */
export interface WebHandlerOptions {
  /**
   * Disable the HTTP router's per-request access log. Defaults to `false`.
   */
  disableLogger?: boolean
  /** Optional route-group overrides, used by the in-tab browser backend. */
  routerFeatures?: Partial<RouterFeatures>
  /**
   * Optional per-route limits, used by the in-tab browser backend for the
   * multipart upload budget and the strict file-key/MIME rules. Omitted by the
   * network server, which keeps the server defaults.
   */
  routerLimits?: RouterLimits
  /**
   * Mount private `__mira/telemetry/*` routes on the returned Fetch handler.
   * The token is checked from the `x-mira-telemetry-token` header. `serve()`
   * never mounts them. Only the browser worker sets this.
   */
  internalTelemetryToken?: string
  /**
   * Mount the private `GET /__mira/database-version` route. It reads the
   * runtime PostgreSQL `server_version` through the app's existing `SqlClient`.
   * Only the browser PGlite worker sets this.
   */
  databaseVersion?: boolean
}

/**
 * The assembled Mira application, ready to serve.
 *
 * Created by `MiraBuilder.build()`. Do not construct directly — use the
 * `Mira.builder()` fluent API.
 *
 * `MiraApp` wires all layers (database, storage, collection service, HTTP server,
 * telemetry, auto-migration) and provides `serve()` to start the server.
 * Use `extend()` to add plugins before serving.
 *
 * @example
 * const app = Mira.builder()
 *   .platform(NodePlatform)
 *   .database(SqliteDatabase({ filename: "data.db" }))
 *   .storage(LocalFileStorage({ directory: "./uploads" }))
 *   .collections([Posts, Users])
 *   .build()
 *
 * app.serve()
 *
 * @example
 * // With plugin
 * app.extend(MiraDashboard).serve({ port: 8080 })
 *
 * @see MiraBuilder — builds MiraApp
 * @see Mira — entry point: Mira.builder()
 */
export class MiraApp<
  R = never,
  Telemetry = never,
  PlatformR = PlatformServices,
  StorageR extends PlatformR = never
> {
  readonly #config: MiraAppConfig<Telemetry, PlatformR, StorageR>
  readonly #extras: Array<AnyMiraPlugin<PlatformR, StorageR, Telemetry>>
  constructor(config: MiraAppConfig<Telemetry, PlatformR, StorageR>) {
    this.#config = config
    this.#extras = []
    if (config.schemaCompiler?.mode === "jit") enableSchemaJit()
  }

  /** @internal for tests only */
  _getConfig(): MiraAppConfig<Telemetry, PlatformR, StorageR> {
    return this.#config
  }

  /** @internal for tests only */
  _getExtras(): ReadonlyArray<AnyMiraPlugin<PlatformR, StorageR, Telemetry>> {
    return this.#extras
  }

  /** @internal for tests only */
  _resolveAdminCollections(): ReadonlyArray<AnyCollectionDef> {
    return this.#getAdminCollections()
  }

  /**
   * Add a plugin to the application. Plugins can register lifecycle hooks,
   * record-lifecycle hooks, custom routes, service layers, and additional
   * collection definitions.
   *
   * @param plugin - A MiraPlugin (use `fromLayer()` to wrap a plain Layer)
   * @returns this (for chaining)
   *
   * @example
   * app.extend(MiraDashboard).serve()
   */
  extend(plugin: AnyMiraPlugin<PlatformR, StorageR, Telemetry>): MiraApp<R, Telemetry, PlatformR, StorageR> {
    this.#extras.push(plugin)
    return this
  }

  /**
   * The final served collection set: app collections with rules applied, then
   * plugin collections, then plugin admin collections, deduplicated by name.
   *
   * A `migrateAtStartup: false` migration job reads this to migrate exactly what
   * the app serves without re-applying rules or reaching into a private list.
   */
  get collections(): ReadonlyArray<AnyCollectionDef> {
    return this.#getAllCollections()
  }

  /**
   * Browser-only descriptor. `undefined` for a Node/Bun app.
   *
   * The request-worker adapter reads this instead of reaching into the private
   * config: the database kind for the page handshake, the durability for the
   * storage match, the router feature flags, and the whole-store clear.
   */
  get browser(): BrowserAppDescriptor | undefined {
    const database = this.#config.database.browser
    const storage = this.#config.storage.browser
    if (database === undefined || storage === undefined) return undefined
    const collections = this.#getAllCollections()
    const hasAuth = collections.some((c) => c.schema["x-collection-kind"] === "auth")
    const hasFiles = collections.some((c) =>
      Object.values(c.schema.properties).some((prop) => prop["x-kind"] === "file")
    )
    const clearFiles = this.#config.storage.clearFiles
    const filesPresent = storage.filesPresent
    const filesRevision = storage.filesRevision
    return {
      appId: storage.appId,
      databaseKind: database.kind,
      durable: database.durable,
      hasAuth,
      hasFiles,
      ...(clearFiles === undefined ? {} : { clearFiles }),
      ...(filesPresent === undefined ? {} : { filesPresent }),
      ...(filesRevision === undefined ? {} : { filesRevision })
    }
  }

  #getAllCollections(): ReadonlyArray<AnyCollectionDef> {
    const configCollections = applyRulesToCollections(this.#config.collections, this.#config.rules ?? [])
    const all = [
      ...configCollections,
      ...this.#extras.flatMap((p) => p.collections ?? []),
      ...this.#getAdminCollections()
    ]
    const byName = new Map<string, AnyCollectionDef>()
    for (const c of all) {
      if (!byName.has(c.name)) {
        byName.set(c.name, c)
      }
    }
    return [...byName.values()]
  }

  #getAllPlugins(): ReadonlyArray<AnyMiraPlugin<PlatformR, StorageR, Telemetry>> {
    return this.#extras
  }

  #getAllCrons(): ReadonlyArray<AnyCronDef<Telemetry>> {
    return [...this.#config.crons, ...this.#extras.flatMap((p) => p.crons ?? [])]
  }

  #getAdminCollections(): ReadonlyArray<AnyCollectionDef> {
    return this.#extras.flatMap((p) => p.adminCollections ?? [])
  }

  /**
   * Build the full service layer without the HTTP server.
   * Useful for testing — you can run Effects against the service layer without
   * starting a network server.
   *
   * Includes: database, storage, telemetry, repository, migrator, app config,
   * collection service (with cache + hooks), and auto-migration.
   *
   * @returns A Layer providing all services
   *
   * @example
   * const serviceLayer = app.buildServiceLayer()
   * const result = await Effect.runPromise(
   *   Effect.gen(function* () { ... }).pipe(Effect.provide(serviceLayer))
   * )
   */
  buildServiceLayer() {
    const { database, email, migrations: migrateOptions, platform, storage, telemetry } = this.#config
    const allCollections = this.#getAllCollections()
    const allPlugins = this.#getAllPlugins()
    const allCronDefs = this.#getAllCrons()
    assertUniqueCronNames(allCronDefs)
    assertValidEmailTemplateCollections(allCollections, this.#config.emailTemplates ?? {})

    const pluginLayers = allPlugins.flatMap((p) => (p.layer === undefined ? [] : [p.layer]))

    const extrasLayer = pluginLayers.length > 0 ? pluginLayers.reduce((acc, l) => Layer.merge(acc, l)) : Layer.empty

    // Foundation: database + storage + thumbnails + telemetry, wired on platform.
    // A platform supplies a native thumbnail backend; when a collection can
    // store a file the app uses it, otherwise (or when the platform omitted it)
    // the no-op layer is used. `app.ts` imports only the no-op, so the browser
    // source graph never reaches Photon. `NodePlatform` supplies the Photon
    // layer, and `thumbnail/lazy.ts` imports `@cf-wasm/photon/node` statically,
    // so the WASM init is paid when the Node entry loads even for an app with
    // no file fields.
    const hasFileFields = allCollections.some((collection) =>
      Object.values(collection.schema.properties).some((prop) => prop["x-kind"] === "file")
    )
    const thumbnailLayer = hasFileFields
      ? (platform.thumbnailLayer ?? ThumbnailServiceNoopLive)
      : ThumbnailServiceNoopLive
    // Shared-mode telemetry reuses the application `SqlClient` and `Dialect`.
    // Providing the database layer here only satisfies that requirement; it does
    // not hide `TelemetryStore`, because the telemetry layer uses
    // `Layer.provideMerge` internally.
    const telemetryLayer = telemetry.pipe(Layer.provide(database.layer))
    // `StorageR extends PlatformR`, so advertising the storage requirement here
    // is the same set as the platform's own output. This lets the generic
    // builder discharge both without a no-op filesystem.
    const platformLayer: Layer.Layer<PlatformR | StorageR | CorePlatformServices> = platform.layer
    const foundation = Layer.mergeAll(database.layer, storage.layer, thumbnailLayer, telemetryLayer).pipe(
      Layer.provideMerge(platformLayer)
    )

    // Rate limiting: the store is the swap point. The default is SQL-backed.
    const appConfigLayer = AppConfigLive
    const rateLimitStoreLayer = this.#config.rateLimits?.store ?? SqlRateLimitStoreLive
    const rateLimiterLayer = RateLimiterLive.pipe(Layer.provide(rateLimitStoreLayer))
    const rateLimitKeySecretLayer = RateLimitKeySecretLive.pipe(Layer.provide(appConfigLayer))
    const emailRateLimitPolicies = {
      ...defaultEmailRateLimitPolicies,
      ...this.#config.rateLimits?.emailPolicies
    }
    assertValidEmailRateLimitPolicies(emailRateLimitPolicies)
    const emailRateLimitConfigLayer = Layer.succeed(EmailRateLimitConfig, emailRateLimitPolicies)
    const authRateLimitPolicies = {
      ...defaultAuthRateLimitPolicies,
      ...this.#config.rateLimits?.authPolicies
    }
    assertValidAuthRateLimitPolicies(authRateLimitPolicies)
    const authRateLimitConfigLayer = Layer.succeed(AuthRateLimitConfig, authRateLimitPolicies)

    // Mid: Repository + Migrator + AppConfig + durable TokenStore + challenge and rate stores
    const mid = Layer.mergeAll(
      RepositoryLive,
      MigratorLive,
      appConfigLayer,
      TokenStoreLive,
      AuthChallengeStoreLive,
      rateLimitStoreLayer,
      rateLimiterLayer,
      rateLimitKeySecretLayer,
      emailRateLimitConfigLayer,
      authRateLimitConfigLayer,
      Layer.succeed(EmailTemplates, makeEmailTemplates(this.#config.emailTemplates ?? {}))
    ).pipe(Layer.provideMerge(foundation))

    // Hook service is independent of the collection service; email hooks need it early.
    const hookServiceLayer = makeHookServiceLayer(allPlugins)

    // Email: base transport after AppConfig, then the hook decorator.
    const baseEmail = email.layer.pipe(Layer.provide(mid), Layer.orDie)
    const hookedEmail = makeHookedEmailServiceLayer().pipe(
      Layer.provide(Layer.mergeAll(baseEmail, hookServiceLayer, mid))
    )

    // Extras: plugin layers run after mid + email so they can depend on both
    const extrasProvided = extrasLayer.pipe(Layer.provide(Layer.merge(mid, hookedEmail)))
    const fullMid = Layer.mergeAll(mid, hookedEmail, extrasProvided)

    // Auto-migrate on boot: runs during layer initialization before requests are served
    const schemas: Array<NamedSchema> = allCollections.map((c) => ({ name: c.name, schema: c.schema }))
    const autoMigrateLayer =
      database.migrateAtStartup === false
        ? Layer.empty
        : Layer.effectDiscard(
            Effect.gen(function* () {
              const migrator = yield* Migrator
              yield* migrator.migrate(schemas, migrateOptions)
            }).pipe(Effect.orDie)
          ).pipe(Layer.provide(fullMid))

    // Mutation batching. One stats value per app build: it is merged below (so
    // plugin routes can read it) and passed to the batched base service.
    // `queue === null` means the feature is off — the disabled batcher runs
    // mutations inline and no queue/fiber is created.
    const batchMutation = resolveBatchMutationConfig(this.#config.batchMutation)
    const batchingEnabled = batchMutation.queue !== null
    const batchMutationStatsLayer = makeBatchMutationStatsLayer()

    // Core collection service: cached by default, or uncached when the app
    // explicitly disables the cache. The hook decorator wraps either one.
    const cacheConfig = this.#config.cache ?? {}
    const collectionServiceLayer =
      cacheConfig.enabled === false
        ? batchingEnabled
          ? makeBatchedCollectionServiceLayer(allCollections, batchMutation, batchMutationStatsLayer)
          : makeCollectionServiceLayer(allCollections)
        : makeCachedCollectionServiceLayer(
            allCollections,
            cacheConfig,
            batchingEnabled
              ? {
                  batchMutation,
                  statsLayer: batchMutationStatsLayer
                }
              : {}
          )

    // Hook collection service decorator: wraps the selected collection service with hooks
    const hookCollectionLayer = makeHookCollectionServiceLayer().pipe(
      Layer.provide(Layer.mergeAll(collectionServiceLayer, hookServiceLayer))
    )

    // Full top layer: hook-wrapped collection service + all mid services +
    // auto-migration side effect + the app-wide create-batch stats value (so
    // plugin routes can resolve `BatchMutationStats`).
    const topLayer = hookCollectionLayer.pipe(
      Layer.provideMerge(Layer.mergeAll(fullMid, autoMigrateLayer, batchMutationStatsLayer))
    )

    // Cron service: scoped fibers die when server stops; provided with full service stack + hook service
    const cronServiceLayer = makeCronServiceLayer(allCronDefs).pipe(
      Layer.provide(Layer.mergeAll(topLayer, hookServiceLayer))
    )

    const adminCollectionWarnings = adminCollectionCreateWarnings(
      allCollections,
      this.#getAdminCollections().map((collection) => collection.name)
    )
    const adminCollectionWarningLayer = Layer.effectDiscard(
      Effect.forEach(adminCollectionWarnings, (warning) =>
        Effect.logWarning(warning.message).pipe(Effect.asVoid)
      ).pipe(Effect.asVoid)
    )

    return Layer.mergeAll(topLayer, cronServiceLayer, adminCollectionWarningLayer)
  }

  /**
   * Assemble every HTTP route the app serves. Shared by `buildLayer` (network
   * server) and `buildWebHandler` (browser Fetch handler).
   */
  #buildRoutes(routerFeatures?: Partial<RouterFeatures>, limits?: RouterLimits) {
    const allCollections = this.#getAllCollections()
    const adminCollections = this.#getAdminCollections().map((c) => c.name)
    const collectionRoutes = makeCollectionRouter(allCollections, adminCollections, routerFeatures, limits)
    const pluginRoutes: ReadonlyArray<AnyRoute<PlatformR, StorageR, Telemetry>> = this.#extras.flatMap((p) =>
      typeof p.routes === "function" ? p.routes(allCollections) : (p.routes ?? [])
    )
    return [...collectionRoutes, ...pluginRoutes]
  }

  /**
   * Build the complete server layer including the HTTP router and server.
   * Accepts an optional port override (otherwise uses the port from AppConfig).
   *
   * @param options - Optional serve options (`port`, `maxPortAttempts`, `disableLogger`, `disableTracing`)
   * @returns A Layer ready to be launched
   *
   * @internal Called by serve() — most users should use serve() directly.
   */
  buildLayer(options?: ServeOptions) {
    const routes = this.#buildRoutes(options?.routerFeatures)

    const serviceLayer = this.buildServiceLayer()

    const serverLayer = Layer.unwrap(
      Effect.gen(function* () {
        const cfg = yield* AppConfig
        const factory = yield* HttpServerFactory
        const effectivePort = options?.port ?? cfg.port
        return makePortRetryServerLayer(factory, effectivePort, options?.maxPortAttempts, (boundPort) =>
          cfg.updateBoundPort?.(boundPort)
        )
      })
    ).pipe(Layer.provide(serviceLayer))

    return HttpRouter.serve(HttpRouter.addAll(routes), {
      middleware: (effect) => ipAnnotationMiddleware(makeCorsMiddleware(this.#config.cors)(effect)),
      disableLogger: options?.disableLogger === true
    }).pipe(Layer.provide(serverLayer), Layer.provideMerge(serviceLayer))
  }

  /**
   * Build a portable Fetch handler for the same routes `serve()` exposes.
   *
   * Returns the handler plus a `dispose()` that closes the service layer. This
   * is the entry point for hosts without a network listener, such as a browser
   * worker. It does not install CORS or the IP-annotation middleware; those are
   * server concerns. `serve()` keeps its existing middleware.
   *
   * @param options - Optional access-log, route-group, and router-limit overrides
   * @returns `{ handler, dispose }` where `handler` maps a `Request` to a `Response`
   *
   * @example
   * const { handler, dispose } = app.buildWebHandler()
   * const response = await handler(new Request("https://app.local/api/collections/posts"))
   * await dispose()
   */
  buildWebHandler(options?: WebHandlerOptions) {
    const collectionRoutes =
      options?.routerLimits === undefined
        ? this.#buildRoutes(options?.routerFeatures)
        : this.#buildRoutes(options?.routerFeatures, options.routerLimits)
    const token = options?.internalTelemetryToken
    const readyRoute = HttpRouter.route("GET", "/__mira/ready", HttpServerResponse.text("ok"))
    const withToken = <E, R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
      Effect.gen(function* () {
        const req = yield* HttpServerRequest.HttpServerRequest
        if (req.headers["x-mira-telemetry-token"] !== token) {
          return HttpServerResponse.empty({ status: 404 })
        }
        return yield* effect
      })
    const internalRoutes =
      token === undefined || token.length === 0
        ? [readyRoute]
        : [
            readyRoute,
            HttpRouter.route("GET", "/__mira/telemetry/logs", withToken(telemetryLogsRoute)),
            HttpRouter.route("GET", "/__mira/telemetry/spans", withToken(telemetrySpansRoute)),
            HttpRouter.route("POST", "/__mira/telemetry/maintain", withToken(telemetryMaintainRoute))
          ]
    const versionRoutes =
      options?.databaseVersion === true
        ? [HttpRouter.route("GET", "/__mira/database-version", databaseVersionRoute)]
        : []
    const routes = [...collectionRoutes, ...internalRoutes, ...versionRoutes]
    const handlerLayer = HttpRouter.addAll(routes).pipe(Layer.provideMerge(this.buildServiceLayer()))
    return HttpRouter.toWebHandler(handlerLayer, {
      disableLogger: options?.disableLogger === true
    })
  }

  /**
   * Start the Mira HTTP server.
   * Sets up all services, runs auto-migration, runs plugin lifecycle hooks,
   * and listens for incoming requests.
   * Blocks the main thread until the server is shut down.
   *
   * If the requested port is already in use, the server automatically retries
   * on the next available port (up to `maxPortAttempts`, default 10).
   *
   * @param options - Optional serve options (`port`, `maxPortAttempts`, `disableLogger`, `disableTracing`)
   *
   * @example
   * app.serve()                       // default port, auto-increment if busy
   * app.serve({ port: 8080 })         // explicit port, auto-increment if busy
   * app.serve({ port: 8080, maxPortAttempts: 1 }) // fail instead of incrementing
   */
  serve(options?: ServeOptions) {
    const allPlugins = this.#getAllPlugins()
    const hookServiceLayer = makeHookServiceLayer(allPlugins)
    const fullLayer = this.buildLayer(options)
    const usingDefaultCors = this.#config.cors === defaultCorsConfig

    const appEffect = Effect.gen(function* () {
      if (usingDefaultCors) {
        yield* Effect.logWarning(
          "CORS: using the permissive default — every Origin is reflected and credentials are allowed. " +
            "Configure Mira.builder().cors({ allowedOrigins, credentials }) for production."
        )
      }
      const hookService = yield* HookService.pipe(Effect.provide(hookServiceLayer))
      const bootstrapLayer = Layer.effectDiscard(hookService.runBootstrap())
      return yield* Layer.launch(bootstrapLayer.pipe(Layer.provideMerge(fullLayer)))
    })

    // The app graph is closed at runtime. `Layer.launch` reports its remaining
    // construction errors and requirements only in the type system, so narrow
    // the effect at the `runMain` boundary.
    // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion, typescript/consistent-type-assertions -- runtime-closed app graph
    const closedEffect = appEffect as Effect.Effect<never, never, never>

    this.#config.platform.runMain(
      options?.disableTracing === true ? Effect.withTracerEnabled(false)(closedEffect) : closedEffect
    )
  }
}
