import { describe, it } from "@effect/vitest"
import { ValidationError, ViewCollectionConfigError } from "@gettersethya/mira-client"
import { Effect, Schema } from "effect"
import { ServeError } from "effect/http/HttpServerError"
import { SqlError } from "effect/sql"
import { expect } from "vitest"

import { NotFoundError } from "@/collection-service/errors.js"
import { LibsqlConfigError } from "@/databases/libsql.js"
import { MysqlConfigError } from "@/databases/mysql.js"
import { PgliteCloseError } from "@/databases/pglite.js"
import { PgliteConfigError, PgliteDataDirLockedError } from "@/databases/pglite-lock.js"
import { PostgresConfigError } from "@/databases/postgres.js"
import {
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
import { isMiraStartupError, MiraStartupErrorSchema } from "@/errors/startup-union.js"
import { TelemetryConfigError } from "@/telemetry/layer.js"
import { TelemetryCapsError } from "@/telemetry/store.js"

const holder = {
  pid: 4242,
  host: "host-a",
  instanceId: "instance-a",
  acquiredAt: "2026-12-18T00:00:00.000Z"
}

const lockedMessage = [
  "PGlite data directory is locked: /tmp/mira/data.lock",
  "holder: pid=4242 host=host-a instance=instance-a acquired=2026-12-18T00:00:00.000Z",
  "reason: live",
  `Recover with: mira-pglite-unlock "/tmp/mira/data" --force`
].join("\n")

const startupErrors = [
  {
    instance: new EmailTemplateCollectionError({
      message:
        'emailTemplates.collections references unknown collection "missing". Available collections: users.',
      collection: "missing",
      reason: "unknown",
      available: ["users"]
    }),
    expected: {
      _tag: "EmailTemplateCollectionError",
      message:
        'emailTemplates.collections references unknown collection "missing". Available collections: users.',
      collection: "missing",
      reason: "unknown",
      available: ["users"]
    }
  },
  {
    instance: new EmailTemplateCollectionError({
      message: 'emailTemplates.collections key "posts" is not an auth collection.',
      collection: "posts",
      reason: "not-auth"
    }),
    expected: {
      _tag: "EmailTemplateCollectionError",
      message: 'emailTemplates.collections key "posts" is not an auth collection.',
      collection: "posts",
      reason: "not-auth"
    }
  },
  {
    instance: new DuplicateCronNameError({
      message: 'Duplicate cron name: "nightly". Cron names must be globally unique.',
      cronName: "nightly"
    }),
    expected: {
      _tag: "DuplicateCronNameError",
      message: 'Duplicate cron name: "nightly". Cron names must be globally unique.',
      cronName: "nightly"
    }
  },
  {
    instance: new DuplicateRuleBindingError({
      message: 'Duplicate rule binding for collection "posts". Each collection may have at most one RuleBinding.',
      collection: "posts"
    }),
    expected: {
      _tag: "DuplicateRuleBindingError",
      message: 'Duplicate rule binding for collection "posts". Each collection may have at most one RuleBinding.',
      collection: "posts"
    }
  },
  {
    instance: new UnknownRuleCollectionError({
      message: 'RuleBinding references unknown collection "ghost".',
      collection: "ghost",
      available: ["posts", "users"]
    }),
    expected: {
      _tag: "UnknownRuleCollectionError",
      message: 'RuleBinding references unknown collection "ghost".',
      collection: "ghost",
      available: ["posts", "users"]
    }
  },
  {
    instance: new CorsConfigError({
      message: "Invalid CORS config.",
      origin: "wildcard"
    }),
    expected: {
      _tag: "CorsConfigError",
      message: "Invalid CORS config.",
      origin: "wildcard"
    }
  },
  {
    instance: new RateLimitPolicyConfigError({
      message: "Invalid rate-limit policy.",
      policy: "auth:login:ip",
      kind: "auth",
      expected: "deny",
      actual: "allow"
    }),
    expected: {
      _tag: "RateLimitPolicyConfigError",
      message: "Invalid rate-limit policy.",
      policy: "auth:login:ip",
      kind: "auth",
      expected: "deny",
      actual: "allow"
    }
  },
  {
    instance: new BatchMutationConfigError({
      message: "Invalid batch mutation config.",
      field: "maxBatchSize",
      operation: "create",
      reason: "integer-below-minimum",
      received: "0"
    }),
    expected: {
      _tag: "BatchMutationConfigError",
      message: "Invalid batch mutation config.",
      field: "maxBatchSize",
      operation: "create",
      reason: "integer-below-minimum",
      received: "0"
    }
  },
  {
    instance: new BatchMutationConfigError({
      message: "Mismatched submit timeouts.",
      field: "submitTimeoutMs",
      reason: "timeout-mismatch",
      received: "create=1000, update=2000"
    }),
    expected: {
      _tag: "BatchMutationConfigError",
      message: "Mismatched submit timeouts.",
      field: "submitTimeoutMs",
      reason: "timeout-mismatch",
      received: "create=1000, update=2000"
    }
  },
  {
    instance: new SmtpTemplateConfigError({
      message: "SmtpEmail.passwordResetUrl must contain both placeholders",
      template: "passwordResetUrl",
      missing: ["{{token}}", "{{collection}}"]
    }),
    expected: {
      _tag: "SmtpTemplateConfigError",
      message: "SmtpEmail.passwordResetUrl must contain both placeholders",
      template: "passwordResetUrl",
      missing: ["{{token}}", "{{collection}}"]
    }
  },
  {
    instance: new BunRuntimeConfigError({
      message: "Mira's Bun platform requires Bun >= 1.3.14; found 1.3.0",
      required: "1.3.14",
      actual: "1.3.0"
    }),
    expected: {
      _tag: "BunRuntimeConfigError",
      message: "Mira's Bun platform requires Bun >= 1.3.14; found 1.3.0",
      required: "1.3.14",
      actual: "1.3.0"
    }
  },
  {
    instance: new ViewCollectionConfigError({
      message: 'ViewCollection "v": "id" must be declared with .view()',
      collection: "v",
      field: "id"
    }),
    expected: {
      _tag: "ViewCollectionConfigError",
      message: 'ViewCollection "v": "id" must be declared with .view()',
      collection: "v",
      field: "id"
    }
  },
  {
    instance: PostgresConfigError.new("maxConnections must be a positive integer"),
    expected: {
      _tag: "PostgresConfigError",
      message: "maxConnections must be a positive integer",
      setting: "maxConnections"
    }
  },
  {
    instance: MysqlConfigError.new("invalid MySQL url", { setting: "url" }),
    expected: {
      _tag: "MysqlConfigError",
      message: "invalid MySQL url",
      setting: "url"
    }
  },
  {
    instance: MysqlConfigError.new("invalid MySQL option"),
    expected: {
      _tag: "MysqlConfigError",
      message: "invalid MySQL option"
    }
  },
  {
    instance: LibsqlConfigError.new("syncInterval requires syncUrl.", {
      setting: "syncInterval"
    }),
    expected: {
      _tag: "LibsqlConfigError",
      message: "syncInterval requires syncUrl.",
      setting: "syncInterval"
    }
  },
  {
    instance: PgliteConfigError.new("lockTimeoutMs must be a positive integer", {
      reason: "option"
    }),
    expected: {
      _tag: "PgliteConfigError",
      message: "lockTimeoutMs must be a positive integer",
      reason: "option"
    }
  },
  {
    instance: PgliteDataDirLockedError.new(
      "/tmp/mira/data.lock",
      holder,
      "live",
      "/tmp/mira/data"
    ),
    expected: {
      _tag: "PgliteDataDirLockedError",
      message: lockedMessage,
      lockPath: "/tmp/mira/data.lock",
      holder,
      pid: 4242,
      host: "host-a",
      instanceId: "instance-a",
      acquiredAt: "2026-12-18T00:00:00.000Z",
      reason: "live",
      unlockCommand: 'mira-pglite-unlock "/tmp/mira/data" --force'
    }
  },
  {
    instance: TelemetryConfigError.new("Dedicated telemetry is not supported."),
    expected: {
      _tag: "TelemetryConfigError",
      message: "Dedicated telemetry is not supported.",
      mode: "dedicated"
    }
  },
  {
    instance: TelemetryCapsError.new("telemetry caps.logs must be a positive safe integer.", {
      cap: "logs",
      received: "0"
    }),
    expected: {
      _tag: "TelemetryCapsError",
      message: "telemetry caps.logs must be a positive safe integer.",
      cap: "logs",
      received: "0"
    }
  },
  {
    instance: TelemetryCapsError.new("telemetry caps must be positive."),
    expected: {
      _tag: "TelemetryCapsError",
      message: "telemetry caps must be positive."
    }
  }
]

describe("startup error vocabulary", () => {
  it.effect("round-trips every MiraStartupError class through the schema union", () =>
    Effect.gen(function* () {
      for (const entry of startupErrors) {
        expect(entry.instance).toBeInstanceOf(Error)
        expect(isMiraStartupError(entry.instance)).toBe(true)
        expect(entry.instance._tag).toBe(entry.expected._tag)
        const encoded = yield* Schema.encodeUnknownEffect(MiraStartupErrorSchema)(
          entry.instance
        )
        expect(encoded).toEqual(entry.expected)
      }
    })
  )

  it("derives PgliteDataDirLockedError null unlock command for an in-process lock", () => {
    const error = PgliteDataDirLockedError.new(
      "/tmp/mira/data.lock",
      holder,
      "in-process",
      "/tmp/mira/data"
    )
    expect(error.unlockCommand).toBeNull()
    expect(error.reason).toBe("in-process")
    expect(error.message).toContain("This process already holds the directory.")
  })

  it("discards legacy cause options on converted startup errors", () => {
    const cause = new Error("secret cause")
    const errors = [
      MysqlConfigError.new("invalid MySQL url", { setting: "url", cause }),
      LibsqlConfigError.new("Unsupported libSQL URL.", { setting: "url", cause }),
      PgliteConfigError.new("dataDir must be a string", { reason: "path", cause })
    ]
    for (const error of errors) {
      expect(Reflect.has(error, "cause")).toBe(false)
    }
  })

  it("classifies builder errors separately from startup errors", () => {
    const order = new BuilderOrderError({
      message: "Call .platform() before .storage().",
      method: "platform",
      blockedBy: "storage"
    })
    const incomplete = new IncompleteBuilderError({
      message: "build() called on incomplete builder",
      missing: ["storage", "collections"]
    })
    expect(isMiraBuilderError(order)).toBe(true)
    expect(isMiraBuilderError(incomplete)).toBe(true)
    expect(isMiraStartupError(order)).toBe(false)
    expect(isMiraStartupError(incomplete)).toBe(false)
    expect(order).toBeInstanceOf(Error)
    expect(incomplete).toBeInstanceOf(Error)
  })

  it("returns false for runtime, operational, and pre-app errors", () => {
    const schemaError = (() => {
      try {
        Schema.decodeUnknownSync(Schema.Finite)("not a number")
        return undefined
      } catch (error) {
        return error
      }
    })()
    expect(schemaError).toBeInstanceOf(Schema.SchemaError)

    const sqlError = new SqlError.SqlError({
      reason: new SqlError.UnknownError({ cause: new Error("driver") })
    })
    const errors = [
      new ValidationError({ collection: "posts", issues: ["bad"] }),
      new NotFoundError({ collection: "posts", id: "1" }),
      new PgliteCloseError("/tmp/data.lock", "/tmp/data"),
      new ServeError({ cause: new Error("bind failed") }),
      sqlError,
      schemaError,
      new BuilderOrderError({
        message: "Call .platform() before .storage().",
        method: "platform",
        blockedBy: "storage"
      }),
      new IncompleteBuilderError({
        message: "build() called on incomplete builder",
        missing: ["platform"]
      })
    ]
    for (const error of errors) {
      expect(isMiraStartupError(error)).toBe(false)
    }
  })
})
