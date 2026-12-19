import { Schema } from "effect"

export type { StartupCheck } from "@gettersethya/mira-client"
export { failStartupCheck, runStartupCheck } from "@gettersethya/mira-client"

/** `.emailTemplates({ collections })` names an unknown or non-auth collection. */
export class EmailTemplateCollectionError extends Schema.TaggedError<EmailTemplateCollectionError, { readonly brand: unique symbol }>()(
  "EmailTemplateCollectionError",
  {
    message: Schema.String,
    collection: Schema.String,
    reason: Schema.Literals(["unknown", "not-auth"]),
    available: Schema.optional(Schema.Array(Schema.String))
  }
) {}

/** Two cron definitions share one name across app and plugins. */
export class DuplicateCronNameError extends Schema.TaggedError<
  DuplicateCronNameError,
  { readonly brand: unique symbol }
>()("DuplicateCronNameError", {
  message: Schema.String,
  cronName: Schema.String
}) {}

/** Two rule bindings target the same collection. */
export class DuplicateRuleBindingError extends Schema.TaggedError<DuplicateRuleBindingError, { readonly brand: unique symbol }>()(
  "DuplicateRuleBindingError",
  {
    message: Schema.String,
    collection: Schema.String
  }
) {}

/** A rule binding targets a collection that is not registered on the app. */
export class UnknownRuleCollectionError extends Schema.TaggedError<UnknownRuleCollectionError, { readonly brand: unique symbol }>()(
  "UnknownRuleCollectionError",
  {
    message: Schema.String,
    collection: Schema.String,
    available: Schema.Array(Schema.String)
  }
) {}

/** CORS configuration combines `credentials: true` with a wildcard origin. */
export class CorsConfigError extends Schema.TaggedError<CorsConfigError, { readonly brand: unique symbol }>()("CorsConfigError", {
  message: Schema.String,
  origin: Schema.Literals(["omitted", "empty", "wildcard"])
}) {}

/** A rate-limit policy uses the wrong store-error mode for its kind. */
export class RateLimitPolicyConfigError extends Schema.TaggedError<RateLimitPolicyConfigError, { readonly brand: unique symbol }>()(
  "RateLimitPolicyConfigError",
  {
    message: Schema.String,
    policy: Schema.String,
    kind: Schema.Literals(["auth", "email-request", "email-send"]),
    expected: Schema.Literals(["allow", "deny"]),
    actual: Schema.Literals(["allow", "deny"])
  }
) {}

/** A batch mutation option is invalid or operation timeouts disagree. */
export class BatchMutationConfigError extends Schema.TaggedError<BatchMutationConfigError, { readonly brand: unique symbol }>()(
  "BatchMutationConfigError",
  {
    message: Schema.String,
    field: Schema.Literals([
      "windowMs",
      "maxBatchSize",
      "maxQueueSize",
      "maxQueueBytes",
      "submitTimeoutMs"
    ]),
    operation: Schema.optional(Schema.Literals(["create", "update", "delete"])),
    reason: Schema.Literals([
      "integer-below-minimum",
      "finite-below-zero",
      "timeout-mismatch"
    ]),
    received: Schema.String
  }
) {}

/** An SMTP URL template lacks one or both required placeholders. */
export class SmtpTemplateConfigError extends Schema.TaggedError<SmtpTemplateConfigError, { readonly brand: unique symbol }>()(
  "SmtpTemplateConfigError",
  {
    message: Schema.String,
    template: Schema.Literals(["passwordResetUrl", "emailChangeUrl"]),
    missing: Schema.Array(Schema.Literals(["{{token}}", "{{collection}}"]))
  }
) {}

/** The detected Bun runtime is older than the supported platform floor. */
export class BunRuntimeConfigError extends Schema.TaggedError<BunRuntimeConfigError, { readonly brand: unique symbol }>()(
  "BunRuntimeConfigError",
  {
    message: Schema.String,
    required: Schema.String,
    actual: Schema.String
  }
) {}

/** `.platform()` was called after `.storage()`. */
export class BuilderOrderError extends Schema.TaggedError<BuilderOrderError, { readonly brand: unique symbol }>()(
  "BuilderOrderError",
  {
    message: Schema.String,
    method: Schema.Literals(["platform"]),
    blockedBy: Schema.Literals(["storage"])
  }
) {}

/** `.build()` was called before all required builder steps. */
export class IncompleteBuilderError extends Schema.TaggedError<IncompleteBuilderError, { readonly brand: unique symbol }>()(
  "IncompleteBuilderError",
  {
    message: Schema.String,
    missing: Schema.Array(Schema.String)
  }
) {}

export type MiraBuilderError = BuilderOrderError | IncompleteBuilderError

export const isMiraBuilderError = Schema.is(
  Schema.Union([BuilderOrderError, IncompleteBuilderError])
)
