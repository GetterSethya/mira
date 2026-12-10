Send auth email through one optional SMTP transport selected in the builder. The same `EmailService` backs verification, password reset, login OTP, passwordless login, email change, and login alerts.

## At a glance

- SMTP is selected in code with `.email(SmtpEmail(...))`, and without a transport the email endpoints return `503 email_not_configured`. [Select the transport](#select-the-transport)
- Every per-collection email option defaults to off. Turn on only the flows your auth collection needs.
- If a send fails, request endpoints still return their generic `202` shape. A `202` means the request was accepted, not that mail was delivered.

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

Add `.email(SmtpEmail(...))` to the builder. Email is selected in code, the same way file storage is selected. Every field accepts a plain value or an Effect `Config` value, resolved once when the layer is built, so a missing variable fails at startup.

`secure` means implicit TLS, usually port 465. Use `requireTLS: true` for STARTTLS.

`passwordResetUrl` defaults to `${applicationUrl}/reset-password?token={{token}}&collection={{collection}}`. `emailChangeUrl` defaults to `${applicationUrl}/email-change?token={{token}}&collection={{collection}}`. Both placeholders are required in either override.

Without `.email(...)`, Mira uses a no-op `EmailService`: `enabled` is `false`, `send` fails with `EmailNotConfiguredError`, and email-dependent request endpoints return `503 email_not_configured`. A collection that requires login OTP fails at boot instead of silently downgrading to password-only.

Every send passes through the rate-limit engine. The default store is the SQL-backed store. To use another backend, pass a self-contained `RateLimitStore` layer with `.rateLimits({ store: MyRedisRateLimitStoreLayer, emailPolicies: {...} })`. The SQL store is single-node on SQLite, libSQL, and PGlite, and row-locked on PostgreSQL, MySQL, and MariaDB. Production should use the SQL-backed default or a shared store.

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

The flags are serialized as `x-auth.email`. They are available from the public `GET /api/collections/:name/auth-config` projection with defaults applied. The admin `GET /api/_schema` also carries them for the dashboard and codegen.

## Customize templates

`.emailTemplates()` replaces any of the six built-in messages. Overrides are render functions, not mustache strings, so each template keeps its typed input:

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

A renderer returns `{ subject, text, html?, replyTo?, headers? }`. The recipient (`to`) belongs to the auth flow, so an override cannot silently send mail somewhere else. Resolution order is per-collection override, then app-wide default, then built-in renderer:

1. `collections[<name>][<id>]`: one auth collection
2. `defaults[<id>]`: every collection
3. The built-in renderer

With no `.emailTemplates()` at all, every message is byte-for-byte the default. `collections` keys are validated at build time. An unknown name or a non-auth collection throws instead of silently falling back.

Custom HTML is trusted application code. Escape interpolated user data with the exported `escapeHtml(value)` helper, and do not pass untrusted input into `subject`. Mira strips CR/LF from rendered subjects, so a custom subject cannot inject mail headers. `sanitizeEmailSubject` is exported for the same check in your own tooling.

## Preview and local testing

The dashboard collection schema dialog includes an email tab for auth collections. It reads `GET /_dashboard/api/email/templates?collection=<name>` with superadmin session auth and shows all six effective templates with a `source` badge (`builtin`, `global`, or `collection`), the subject, the plain text, and the HTML source.

The preview uses fixed sentinel inputs (`user@example.invalid`, `203.0.113.10`, sample tokens, and a fixed timestamp), never live challenge data. It returns no recipient, no live reset link, and no SMTP configuration, and it works while the transport is disabled. The response `transportEnabled` flag tells the UI whether mail can actually be sent. HTML is displayed as escaped source text, never rendered.

Settings, then App, shows the live storage and email descriptions read-only. There are no editable SMTP fields in the dashboard. Change the builder and restart.

The Email diagnostics card sends a test message only to the authenticated superadmin's own address. It is limited to five per hour per superadmin and returns `429` with `retryAfterSeconds` when blocked. `POST /_dashboard/api/email/test` returns `503 email_not_configured` with no transport and `502 email_unavailable` when delivery fails.

For local testing, no paid provider is needed:

```bash
docker run -d --name mira-mailpit -p 1025:1025 -p 8025:8025 axllent/mailpit
```

Mailpit listens on `localhost:1025` for SMTP and serves the inbox on `localhost:8025`. Point `SmtpEmail` at that host and port.

Automated tests use an in-process `smtp-server`, so CI needs no Docker or account. The same `SmtpEmail` transport works on Bun. Use `BunPlatform` and `BunSqliteDatabase` from `@gettersethya/mira/bun` and keep the email config unchanged.

## Security and limits

Verification, login OTP, and passwordless codes are six digits, HMAC-hashed at rest, single-use, and expiring. Password reset and email change use 256-bit tokens whose SHA-256 hashes are stored. One live challenge exists per `(collection, user, purpose)`, and issuing a new code supersedes the old one.

Request endpoints return the same `202` plus `challengeId` shape for known and unknown emails and detach the send. Pre-lookup rate checks and cooldown are account-agnostic, so timing does not reveal whether the address exists. A live challenge attempt limit can still distinguish a real challenge from a dummy one. That is a pre-existing OTP property.

Login OTP awaits delivery. A failed send returns `503 email_unavailable` and does not leave a challenge. Password reset consumes the token, updates the password through the collection service, bumps the token generation, and consumes all outstanding challenges for that user.

Email change requires an authenticated session and the current password. Confirmation is sent only to the new address. Success sets `emailVerified`, bumps the token generation so every existing session is invalidated, and consumes the user's other outstanding challenges.

The internal auth-flow write context may set only `password` or `emailVerified` for the challenge's own user. The separate email-change context may set only `email` and `emailVerified`. Neither is `admin: true`.

Login alerts are detached and skipped when email is disabled. Failures are logged, never surfaced to the login response. Request policies fail open if the limiter store is down and log a warning. Send policies fail closed with `503 rate_limit_unavailable`, so a broken limiter does not become an open relay. Password reset, verification, email change, and passwordless request sends are detached: a send-budget block is logged (`email.rate_limited`) and the request still returns its generic `202`.

| Policy | Key | Limit | Window |
|---|---|---:|---|
| `email:request:recovery-ip` | Peer IP | 60 | 15 min |
| `email:request:login-ip` | Peer IP | 30 | 15 min |
| `email:request:recipient` | Address plus purpose | 5 | 15 min |
| `email:request:cooldown` | Address plus purpose | 1 | 60 s |
| `email:request:login-cooldown` | Address plus purpose | 1 | 30 s |
| `email:send:recovery-hourly` | Global | 300 | 1 hour |
| `email:send:recovery-daily` | Global | 3,000 | 24 hours |
| `email:send:login-hourly` | Global | 200 | 1 hour |
| `email:send:login-daily` | Global | 2,000 | 24 hours |
| `email:send:notification-hourly` | Global | 200 | 1 hour |
| `email:send:notification-daily` | Global | 2,000 | 24 hours |
| `email:send:collection` | Collection plus class | 300 | 1 hour |
| `email:send:recipient` | Address plus purpose | 10 | 1 hour |
| `email:dashboard:test` | Superadmin | 5 | 1 hour |

Recovery mail is password reset, email verification, and email change. Login mail is login OTP and passwordless codes. Notification mail is login alerts, dashboard test mail, and plugin `custom` sends. The three budgets are separate, so reset spam cannot exhaust the login OTP budget and a notification flood cannot starve either security flow.

Send budgets are all-or-nothing: if one recipient is over budget, the global and collection counters are not charged. Daily budgets are the hard cost ceiling, and hourly budgets bound the rate. A transport failure still consumes the attempted budget.

All policies use fixed windows. A cooldown can therefore allow two requests around a window boundary, while recipient and send limits still bound the burst. `429` responses carry `retryAfterSeconds`, `scope` (`request`, `cooldown`, or `send`), and a `Retry-After` header. The default CORS config exposes `Retry-After`.

Plugins can observe and rewrite sends through `onEmailSend`, `onEmailSent`, and `onEmailError`. `onEmailSend` runs serially, may rewrite the message, and may set `skip: true` to cancel the send, with a 2-second fail-open timeout. A skipped message consumes no budget. A rewritten recipient is charged on the rewritten address. `onEmailSent` and `onEmailError` are detached observers. `onEmailError` never fires for `EmailNotConfiguredError` or a rate limit. Plugin sends consume the notification budget and cannot bypass send limits.

`clientIp` uses `HttpServerRequest.remoteAddress`. It does not trust `X-Forwarded-For` or `X-Real-IP`, which are spoofable without a trusted-proxy configuration. Behind a plain L7 proxy every user shares the proxy bucket. Preserve the peer address at the socket level. A missing peer address skips the IP policy and logs `rate_limit.ip_unavailable`. It never collapses all callers into one `"unknown"` bucket. IPv4-mapped IPv6 collapses to IPv4, and IPv6 buckets by `/64`.

## Continue

- [Auth collections](/docs/core/auth/): sessions, credential checks, and email-change rules.
- [Configuration](/docs/operations/configuration/): `_config` keys, rate-limit stores, and boot order.
- [Security](/docs/operations/security/): JWT claims, proxy IP handling, and production lockdown.
- [Dashboard](/docs/plugins/dashboard/): template preview, email diagnostics, and live transport cards.
- [HTTP API](/docs/reference/http-api/): exact auth email routes and status codes.
