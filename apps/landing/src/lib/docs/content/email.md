Send auth email through one optional SMTP transport selected in the builder. The same `EmailService` backs verification, password reset, login OTP, passwordless login, email change, and login alerts.

## At a glance

- Email request endpoints return `503` until you select SMTP. [Select the transport](#select-the-transport)
- A collection that requires emailed login codes returns `503` after a correct password without SMTP.
- A `202` means the request was accepted, not that mail was delivered.

## Select the transport

```ts
import { Config } from "effect"

// Add to the builder after the required steps.
.email(SmtpEmail({
  host: Config.String("SMTP_HOST"),
  port: Config.Number("SMTP_PORT"),
  secure: false,
  auth: {
    user: Config.String("SMTP_USER"),
    pass: Config.Redacted("SMTP_PASS")
  },
  from: "Mira <no-reply@example.com>"
}))
```

Add `.email(SmtpEmail(...))` to the builder. Email and file storage are both selected in code. Every field accepts a plain value or an Effect `Config` value, resolved once when the layer is built, so a missing variable fails at startup.

`secure` means implicit TLS, usually port 465. Use `requireTLS: true` for STARTTLS.

`passwordResetUrl` defaults to `${applicationUrl}/reset-password?token={{token}}&collection={{collection}}`. `emailChangeUrl` defaults to `${applicationUrl}/email-change?token={{token}}&collection={{collection}}`. Both placeholders are required in either override.

Without `.email(...)`, Mira uses a no-op `EmailService`: `enabled` is `false`, `send` fails with `EmailNotConfiguredError`, and email-dependent request endpoints return `503 email_not_configured`. A collection that requires login OTP returns `503 email_not_configured` after a correct password.

The same `SmtpEmail` transport works on Bun. Use `BunPlatform` and `BunSqliteDatabase` from `@gettersethya/mira/bun` and keep the email config unchanged.

Every send passes through the rate-limit engine. [Email limits](/docs/email/limits/) owns the store choice and the budgets.

## Opt in per auth collection

Pass the third `AuthCollection.define()` argument:

```ts
const Users = AuthCollection.define("users", {
  name: Field.text()
}, {
  email: {
    verification: true,
    loginAlerts: true,
    loginOtp: "required",
    passwordless: true,
    emailChange: true
  }
})
```

All options default to off:

| Option | Default | Meaning |
|---|---|---|
| `verification` | `false` | Send a verification OTP after registration |
| `loginAlerts` | `false` | Send an alert after a successful password or OTP login |
| `loginOtp` | `"off"` | Require an OTP after a correct password |
| `passwordless` | `false` | Allow email-OTP login |
| `emailChange` | `false` | Allow self-service email changes through a confirmation link |

The flags are serialized as `x-auth.email`. They are available from the public `GET /api/collections/:name/auth-config` projection with defaults applied. The admin `GET /api/_schema` also includes them for the dashboard and codegen.

## Customize templates

`.emailTemplates()` replaces any of the six built-in messages. Overrides are render functions that keep each template's typed input:

```ts
.emailTemplates({
  defaults: {
    loginOtp: ({ appName, code, expiresMinutes }) => ({
      subject: `Your ${appName} login code`,
      text: `Your code is ${code}. It expires in ${expiresMinutes} minutes.`
    })
  },
  collections: {
    users: {
      verification: ({ appName, code }) => ({
        subject: `Confirm your ${appName} address`,
        text: `Your code is ${code}.`,
        html: `<p>Your code is <strong>${escapeHtml(code)}</strong>.</p>`
      })
    }
  }
})
```

| Template id | Input | Default subject |
|---|---|---|
| `verification` | `appName`, `email`, `code`, `expiresMinutes` | Verify your app email |
| `loginOtp` | `appName`, `email`, `code`, `expiresMinutes` | Your app login code |
| `passwordless` | `appName`, `email`, `code`, `expiresMinutes` | Your app sign-in code |
| `passwordReset` | `appName`, `email`, `resetUrl`, `expiresMinutes` | Reset your app password |
| `emailChange` | `appName`, `currentEmail`, `newEmail`, `confirmUrl`, `expiresMinutes` | Confirm your new app email |
| `loginAlert` | `appName`, `collection`, `email`, `ip`, `userAgent`, `time` | New sign-in to app |

A renderer returns `{ subject, text, html?, replyTo?, headers? }`. The auth flow chooses the recipient, so an override cannot change it. Resolution order is per-collection override, then app-wide default, then built-in renderer:

1. `collections[<name>][<id>]`: one auth collection
2. `defaults[<id>]`: every collection
3. The built-in renderer

Without `.emailTemplates()`, every message is byte-for-byte the default. `collections` keys are validated at build time. An unknown name or a non-auth collection throws at build time.

Custom HTML is trusted application code. Escape interpolated user data with the exported `escapeHtml(value)` helper, and do not pass untrusted input into `subject`. Mira strips CR/LF from rendered subjects, so a custom subject cannot inject mail headers. `sanitizeEmailSubject` is exported for the same check in your own tooling.

## Preview and local testing

### Dashboard preview

The dashboard previews all six templates and sends a diagnostics email. [Dashboard API](/docs/plugins/dashboard-api/) owns the preview fields, the `transportEnabled` flag, and the test endpoint codes.

### Local testing

For local testing, no paid provider is needed:

```bash
docker run -d --name mira-mailpit -p 1025:1025 -p 8025:8025 axllent/mailpit
```

Mailpit listens on `localhost:1025` for SMTP and serves the inbox on `localhost:8025`. Point `SmtpEmail` at that host and port.

Automated tests use an in-process `smtp-server`, so CI needs no Docker or account.

## Continue

- [Limits and security](/docs/email/limits/): challenge formats, policy budgets, plugin hooks, and client IP.
- [Auth collections](/docs/core/auth/): sessions, credential checks, and email-change rules.
- [Configuration](/docs/operations/configuration/): `_config` keys, rate-limit stores, and boot order.
- [Security](/docs/operations/security/): CORS, proxy handling, and production settings.
- [Dashboard](/docs/plugins/dashboard/): template preview, email diagnostics, and live transport cards.
- [HTTP API](/docs/reference/http-api/): exact auth email routes and status codes.
