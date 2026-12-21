import type { Redacted } from "effect"
import { Effect, Layer } from "effect"

import type { MiraEmail } from "@/app/types.js"
import { AppConfig } from "@/config/index.js"
import { resolveConfigValue, unwrapSecret } from "@/config/config-value.js"
import type { ConfigValue } from "@/config/config-value.js"
import type { StartupCheck } from "@/errors/startup.js"
import { runStartupCheck, SmtpTemplateConfigError } from "@/errors/startup.js"

import type { EmailDescription, EmailMessage, EmailSendOptions, MailTransportConfig } from "./types.js"
import { EmailService, MailTransport } from "./types.js"

export type SmtpConfigValue<T> = ConfigValue<T>

export interface SmtpEmailConfig {
  readonly host: SmtpConfigValue<string>
  readonly port: SmtpConfigValue<number>
  readonly secure?: SmtpConfigValue<boolean>
  readonly requireTLS?: SmtpConfigValue<boolean>
  readonly auth?: {
    readonly user: SmtpConfigValue<string>
    readonly pass: SmtpConfigValue<string | Redacted.Redacted<string>>
  }
  readonly from: SmtpConfigValue<string>
  readonly replyTo?: SmtpConfigValue<string>
  readonly appUrl?: SmtpConfigValue<string>
  readonly passwordResetUrl?: SmtpConfigValue<string>
  readonly emailChangeUrl?: SmtpConfigValue<string>
  readonly connectionTimeoutMs?: SmtpConfigValue<number>
  readonly greetingTimeoutMs?: SmtpConfigValue<number>
  readonly socketTimeoutMs?: SmtpConfigValue<number>
  readonly tls?: {
    readonly rejectUnauthorized?: SmtpConfigValue<boolean>
    readonly servername?: SmtpConfigValue<string>
  }
}

const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000
const DEFAULT_GREETING_TIMEOUT_MS = 10_000
const DEFAULT_SOCKET_TIMEOUT_MS = 30_000

const resolve = <A>(value: ConfigValue<A> | undefined, fallback: A) =>
  value === undefined ? Effect.succeed(fallback) : resolveConfigValue(value)

export function smtpTemplateConfigError(
  template: string,
  name: "passwordResetUrl" | "emailChangeUrl"
): StartupCheck<undefined, SmtpTemplateConfigError> {
  const missing: Array<"{{token}}" | "{{collection}}"> = []
  if (!template.includes("{{token}}")) missing.push("{{token}}")
  if (!template.includes("{{collection}}")) missing.push("{{collection}}")
  if (missing.length === 0) return { ok: true, value: undefined }
  return {
    ok: false,
    error: new SmtpTemplateConfigError({
      message: `SmtpEmail.${name} must contain both {{token}} and {{collection}} placeholders`,
      template: name,
      missing
    })
  }
}

const requirePlaceholders = (template: string, name: "passwordResetUrl" | "emailChangeUrl") => {
  runStartupCheck(smtpTemplateConfigError(template, name))
  return template
}

/**
 * SMTP-backed email preset.
 *
 * Settings are resolved once when the layer is built, like
 * `S3CompatibleStorage`. The actual socket work is delegated to the platform
 * `MailTransport`, so this file does not import nodemailer.
 */
export const SmtpEmail = (config: SmtpEmailConfig): MiraEmail => ({
  layer: Layer.effect(
    EmailService,
    Effect.gen(function* () {
      const appConfig = yield* AppConfig
      const transport = yield* MailTransport

      const host = yield* resolveConfigValue(config.host)
      const port = yield* resolveConfigValue(config.port)
      const secure = yield* resolve(config.secure, false)
      const requireTLS = yield* resolve(config.requireTLS, false)
      const from = yield* resolveConfigValue(config.from)
      const replyTo = config.replyTo === undefined ? undefined : yield* resolveConfigValue(config.replyTo)
      const configuredAppUrl =
        config.appUrl === undefined ? undefined : yield* resolveConfigValue(config.appUrl)
      const configuredResetUrl =
        config.passwordResetUrl === undefined
          ? undefined
          : yield* resolveConfigValue(config.passwordResetUrl)
      const configuredChangeUrl =
        config.emailChangeUrl === undefined
          ? undefined
          : yield* resolveConfigValue(config.emailChangeUrl)
      const connectionTimeoutMs = yield* resolve(
        config.connectionTimeoutMs,
        DEFAULT_CONNECTION_TIMEOUT_MS
      )
      const greetingTimeoutMs = yield* resolve(
        config.greetingTimeoutMs,
        DEFAULT_GREETING_TIMEOUT_MS
      )
      const socketTimeoutMs = yield* resolve(config.socketTimeoutMs, DEFAULT_SOCKET_TIMEOUT_MS)
      const rejectUnauthorized = yield* resolve(config.tls?.rejectUnauthorized, true)
      const servername =
        config.tls?.servername === undefined
          ? null
          : yield* resolveConfigValue(config.tls.servername)

      const user =
        config.auth === undefined
          ? null
          : yield* resolveConfigValue(config.auth.user)
      const pass =
        config.auth === undefined
          ? null
          : unwrapSecret(yield* resolveConfigValue(config.auth.pass))

      const transportConfig: MailTransportConfig = {
        host,
        port,
        secure,
        requireTLS,
        from,
        replyTo: replyTo ?? null,
        auth: user === null || pass === null ? null : { user, pass },
        connectionTimeoutMs,
        greetingTimeoutMs,
        socketTimeoutMs,
        tls: { rejectUnauthorized, servername }
      }

      const resetUrl = () => {
        if (configuredResetUrl !== undefined) {
          return requirePlaceholders(configuredResetUrl, "passwordResetUrl")
        }
        const appUrl = configuredAppUrl ?? appConfig.applicationUrl
        return requirePlaceholders(
          `${appUrl}/reset-password?token={{token}}&collection={{collection}}`,
          "passwordResetUrl"
        )
      }

      const changeUrl = () => {
        if (configuredChangeUrl !== undefined) {
          return requirePlaceholders(configuredChangeUrl, "emailChangeUrl")
        }
        const appUrl = configuredAppUrl ?? appConfig.applicationUrl
        return requirePlaceholders(
          `${appUrl}/email-change?token={{token}}&collection={{collection}}`,
          "emailChangeUrl"
        )
      }

      // @explicit-return -- preserves the literal transport and enabled field types
      const describe = (): EmailDescription => ({
        enabled: true,
        transport: "smtp",
        host,
        port,
        secure,
        requireTLS,
        from,
        replyTo: replyTo ?? null,
        hasAuth: transportConfig.auth !== null,
        passwordResetUrl: resetUrl(),
        emailChangeUrl: changeUrl()
      })

      return {
        enabled: true,
        send: (message: EmailMessage, options: EmailSendOptions) =>
          transport
            .send(transportConfig, message)
            .pipe(
              Effect.withSpan("email.send", {
                kind: "client",
                attributes: { "email.purpose": options.purpose, "email.enabled": true }
              })
            ),
        verify: () => transport.verify(transportConfig).pipe(Effect.withSpan("email.verify", { kind: "client" })),
        describe
      }
    }).pipe(Effect.orDie)
  )
})
