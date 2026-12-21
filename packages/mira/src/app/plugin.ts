import type { AnyCollectionDef } from "@gettersethya/mira-client"
import type { Effect, Layer } from "effect"
import type { HttpRouter } from "effect/http"
import type { SqlClient } from "effect/sql"

import type { CollectionService } from "@/collection-service/collection-service.js"
import type { BatchMutationStats } from "@/collection-service/mutation-batcher.js"
import type { AppConfig } from "@/config/index.js"
import type { CronService } from "@/cron/cron-service.js"
import type { Dialect } from "@/dialect/dialect.js"
import type { RateLimitKeySecret, RateLimiter } from "@/rate-limit/types.js"
import type { FileStorage } from "@/storage/storage.js"
import type { CronDef } from "@/cron/types.js"
import type {
  CronContext,
  CronErrorContext,
  CronFinishedContext,
  CronResultContext,
  EmailErrorHookContext,
  EmailSendHookContext,
  EmailSentHookContext,
  HookErrorContext,
  ListHookContext,
  ListResultContext,
  RecordHookContext,
  RecordResultContext,
  ViewHookContext,
  ViewResultContext} from "@/hooks/types.js"
import type { Repository } from "@/repository/index.js"

import type { CorePlatformServices } from "./types.js"

export interface RecordHook<T> {
  readonly collections?: ReadonlyArray<string>
  readonly handler: (ctx: T) => Effect.Effect<T, never, never>
}

export interface RecordSuccessHook<T> {
  readonly collections?: ReadonlyArray<string>
  readonly handler: (ctx: T) => Effect.Effect<void, never, never>
}

export interface ListHook<T> {
  readonly collections?: ReadonlyArray<string>
  readonly handler: (ctx: T) => Effect.Effect<T, never, never>
}

export interface ListSuccessHook<T> {
  readonly collections?: ReadonlyArray<string>
  readonly handler: (ctx: T) => Effect.Effect<void, never, never>
}

export interface EmailHook<T> {
  readonly collections?: ReadonlyArray<string>
  readonly handler: (ctx: T) => Effect.Effect<T, never, never>
}

export interface EmailObserverHook<T> {
  readonly collections?: ReadonlyArray<string>
  readonly handler: (ctx: T) => Effect.Effect<void, never, never>
}

export interface CronHook<T> {
  readonly crons?: ReadonlyArray<string>
  readonly handler: (ctx: T) => Effect.Effect<T, never, never>
}

export interface CronObserverHook<T> {
  readonly crons?: ReadonlyArray<string>
  readonly handler: (ctx: T) => Effect.Effect<void, never, never>
}

export const onCollection = <T>(
  collections: ReadonlyArray<string>,
  handler: (ctx: T) => Effect.Effect<T, never, never>
): RecordHook<T> => ({ collections, handler })

export const onCollectionSuccess = <T>(
  collections: ReadonlyArray<string>,
  handler: (ctx: T) => Effect.Effect<void, never, never>
): RecordSuccessHook<T> => ({ collections, handler })

/**
 * Services a plugin route may require.
 *
 * `MiraApp.buildLayer()` provides this whole set to plugin routes. A plugin
 * that needs something outside it (its own layer, for example) must supply it
 * through the plugin's `layer`.
 *
 * `BatchMutationStats` and `SqlClient` are included for benchmark and
 * introspection routes; they are available because the service layer is
 * merged into the router's context, not because a plugin should write to the
 * database directly.
 */
export type PluginRouteServices =
  | CorePlatformServices
  | AppConfig
  | Dialect
  | Repository
  | CollectionService
  | BatchMutationStats
  | SqlClient.SqlClient

/**
 * Cron handler services available to plugins: the stable plugin route base,
 * the app's configured telemetry services, and fixed app services.
 */
export type PluginCronServices<Telemetry> =
  | PluginRouteServices
  | Telemetry
  | FileStorage
  | RateLimiter
  | RateLimitKeySecret

/** Services available to plugin routes, including the app's platform and cron services. */
export type PluginRuntimeServices<PlatformR, StorageR, Telemetry> =
  | PluginCronServices<Telemetry>
  | PlatformR
  | StorageR
  | CronService

export interface MiraPlugin<
  RouteR = never,
  CronR = never,
  LayerR = never
> {
  readonly onBootstrap?: () => Effect.Effect<void, never, AppConfig | CollectionService>
  readonly onServe?: () => Effect.Effect<void, never, never>
  readonly onTerminate?: () => Effect.Effect<void, never, never>

  readonly onRecordCreate?: RecordHook<RecordHookContext>
  readonly onRecordCreateExecute?: RecordHook<RecordHookContext>
  readonly onRecordCreateSuccess?: RecordSuccessHook<RecordResultContext>
  readonly onRecordCreateError?: RecordSuccessHook<HookErrorContext>

  readonly onRecordUpdate?: RecordHook<RecordHookContext>
  readonly onRecordUpdateExecute?: RecordHook<RecordHookContext>
  readonly onRecordUpdateSuccess?: RecordSuccessHook<RecordResultContext>
  readonly onRecordUpdateError?: RecordSuccessHook<HookErrorContext>

  readonly onRecordDelete?: RecordHook<RecordHookContext>
  readonly onRecordDeleteExecute?: RecordHook<RecordHookContext>
  readonly onRecordDeleteSuccess?: RecordSuccessHook<RecordResultContext>
  readonly onRecordDeleteError?: RecordSuccessHook<HookErrorContext>

  readonly onRecordList?: ListHook<ListHookContext>
  readonly onRecordListSuccess?: ListSuccessHook<ListResultContext>
  readonly onRecordListError?: ListSuccessHook<HookErrorContext>

  readonly onRecordView?: ListHook<ViewHookContext>
  readonly onRecordViewSuccess?: ListSuccessHook<ViewResultContext>
  readonly onRecordViewError?: ListSuccessHook<HookErrorContext>

  readonly onEmailSend?: EmailHook<EmailSendHookContext>
  readonly onEmailSent?: EmailObserverHook<EmailSentHookContext>
  readonly onEmailError?: EmailObserverHook<EmailErrorHookContext>

  readonly crons?: ReadonlyArray<CronDef<CronR>>
  readonly onCronStart?: CronHook<CronContext>
  readonly onCronExecute?: CronHook<CronContext>
  readonly onCronFinished?: CronObserverHook<CronFinishedContext>
  readonly onCronSuccess?: CronObserverHook<CronResultContext>
  readonly onCronError?: CronObserverHook<CronErrorContext>

  readonly layer?: Layer.Layer<never, never, LayerR>
  /**
   * Plugin routes, either a static array or a function of the final collection
   * list (app config + plugin collections + admin collections, rules applied).
   * Use the function form when a route must validate names against the served
   * collection set at build time.
   */
  readonly routes?:
    | ReadonlyArray<HttpRouter.Route<never, RouteR>>
    | ((collections: ReadonlyArray<AnyCollectionDef>) => ReadonlyArray<HttpRouter.Route<never, RouteR>>)
  readonly collections?: ReadonlyArray<AnyCollectionDef>
  /**
   * Auth collections whose authenticated tokens are granted `admin: true` on the
   * request context, bypassing all rule enforcement on the generic
   * `/api/collections/*` and file routes. Declared by admin plugins (e.g. the
   * dashboard declares its superadmin collection here). These definitions are
   * also automatically added to the app's collection set, so a plugin only needs
   * to list its admin collection once. An app with no such plugin has no admin
   * bypass and enforces rules for everyone.
   *
   * Admin tokens bypass all rules, so an auth admin collection should not grant
   * `create: R.public()` (or other public write rules). Mira core still allows an
   * explicit public create rule for compatibility, but logs one startup warning
   * for each effective auth admin collection that has one. Plugin authors should
   * remove the public rule and create records through a plugin route that calls
   * `CollectionService` with an explicit admin context. Operators can shadow the
   * collection through app config collections with a safe definition or disable
   * the plugin. Non-auth definitions in this list do not receive this warning.
   */
  readonly adminCollections?: ReadonlyArray<AnyCollectionDef>
}

interface MiraPluginInstance<RouteR, CronR, LayerR> extends MiraPlugin<RouteR, CronR, LayerR> {
  readonly _tag: "MiraPlugin"
}

export const MiraPlugin = {
  define: <RouteR = never, CronR = never, LayerR = never>(
    opts: MiraPlugin<RouteR, CronR, LayerR>
  ): MiraPlugin<RouteR, CronR, LayerR> => {
    const instance: MiraPluginInstance<RouteR, CronR, LayerR> = { _tag: "MiraPlugin", ...opts }
    return instance
  },

  fromLayer: <LayerR = never>(
    layer: Layer.Layer<never, never, LayerR>
  ): MiraPlugin<never, never, LayerR> => {
    const instance: MiraPluginInstance<never, never, LayerR> = { _tag: "MiraPlugin", layer }
    return instance
  },

  isMiraPlugin: (ext: unknown): ext is MiraPlugin<PluginRouteServices, never> => {
    if (typeof ext !== "object" || ext === null) return false
    if (!("_tag" in ext)) return false
    return ext._tag === "MiraPlugin"
  }
}
