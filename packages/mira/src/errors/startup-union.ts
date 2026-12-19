import { Schema } from "effect"
import type { SqlError } from "effect/sql"

import { ViewCollectionConfigError } from "@gettersethya/mira-client"

import { LibsqlConfigError } from "@/databases/libsql.js"
import { MysqlConfigError } from "@/databases/mysql.js"
import { PgliteConfigError, PgliteDataDirLockedError } from "@/databases/pglite-lock.js"
import { PostgresConfigError } from "@/databases/postgres.js"
import { TelemetryConfigError } from "@/telemetry/layer.js"
import { TelemetryCapsError } from "@/telemetry/store.js"

import {
  BatchMutationConfigError,
  BunRuntimeConfigError,
  CorsConfigError,
  DuplicateCronNameError,
  DuplicateRuleBindingError,
  EmailTemplateCollectionError,
  RateLimitPolicyConfigError,
  SmtpTemplateConfigError,
  UnknownRuleCollectionError
} from "./startup.js"

export const MiraStartupErrorSchema = Schema.Union([
  EmailTemplateCollectionError,
  DuplicateCronNameError,
  DuplicateRuleBindingError,
  UnknownRuleCollectionError,
  CorsConfigError,
  RateLimitPolicyConfigError,
  BatchMutationConfigError,
  SmtpTemplateConfigError,
  BunRuntimeConfigError,
  ViewCollectionConfigError,
  PostgresConfigError,
  MysqlConfigError,
  LibsqlConfigError,
  PgliteConfigError,
  PgliteDataDirLockedError,
  TelemetryConfigError,
  TelemetryCapsError
])

export type MiraStartupError = Schema.Schema.Type<typeof MiraStartupErrorSchema>

export const isMiraStartupError = Schema.is(MiraStartupErrorSchema)

export type MiraBootError = MiraStartupError | SqlError.SqlError | Schema.SchemaError
