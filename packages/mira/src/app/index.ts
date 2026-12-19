/**
 * Entry point for the Mira server library.
 *
 * Usage:
 * ```ts
 * import { Mira, NodePlatform, SqliteDatabase, LocalFileStorage } from "@gettersethya/mira"
 *
 * const app = Mira.builder()
 *   .platform(NodePlatform)
 *   .database(SqliteDatabase({ filename: "data.db" }))
 *   .storage(LocalFileStorage({ directory: "./uploads" }))
 *   .collections([Posts, Users])
 *   .build()
 *   .serve()
 * ```
 *
 * @example
 * // Server-only: all client exports are re-exported from @gettersethya/mira too
 * import { BaseCollection, Field } from "@gettersethya/mira"
 *
 * @see MiraBuilder — the phantom-type fluent builder
 * @see MiraApp — the assembled server
 */
export {
  BatchMutationConfigError,
  BuilderOrderError,
  BunRuntimeConfigError,
  CorsConfigError,
  DuplicateCronNameError,
  DuplicateRuleBindingError,
  EmailTemplateCollectionError,
  IncompleteBuilderError,
  isMiraBuilderError,
  RateLimitPolicyConfigError,
  SmtpTemplateConfigError,
  UnknownRuleCollectionError
} from "@/errors/startup.js"
export type { MiraBuilderError } from "@/errors/startup.js"
export type { MiraStartupError } from "@/errors/startup-union.js"

export type { MigrateOptions } from "@/migrator/types.js"
export type { MiraCacheConfig } from "@/cache/types.js"
export type {
  MiraBatchMutationConfig,
  MiraBatchOperationConfig
} from "@/collection-service/mutation-batcher.js"
export type { MiraApp, ServeOptions, WebHandlerOptions } from "./app.js"
export type { RouterFeatures } from "@/http/router.js"
export { applyRulesToCollections, assertValidEmailTemplateCollections } from "./app.js"
export {
  cronNameError,
  duplicateRuleBindingError,
  emailTemplateCollectionError,
  unknownRuleCollectionError
} from "./startup.js"
export { Mira, MiraBuilder } from "./builder.js"
export type { MiraAppConfig } from "./builder.js"
export type { RuleBinding } from "./define-rule.js"
export { defineRule } from "./define-rule.js"
export type {
  EmailHook,
  EmailObserverHook,
  ListHook,
  ListSuccessHook,
  PluginRouteServices,
  RecordHook,
  RecordSuccessHook
} from "./plugin.js"
export { MiraPlugin, onCollection, onCollectionSuccess } from "./plugin.js"
export type {
  MiraDatabase,
  MiraEmail,
  MiraPlatform,
  MiraRateLimits,
  MiraStorage,
  PlatformServices
} from "./types.js"
