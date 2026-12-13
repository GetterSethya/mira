Auth email challenges and sends are short-lived and rate-limited. A `202` means the request was accepted, not that mail was delivered.

## Codes and tokens

Verification, login OTP, and passwordless codes are six digits, HMAC-hashed at rest, single-use, and expiring. Password reset and email change use 256-bit tokens whose SHA-256 hashes are stored. One live challenge exists per `(collection, user, purpose)`, and issuing a new code supersedes the old one.

Login OTP awaits delivery. A failed send returns `503 email_unavailable` and does not leave a challenge. Password reset consumes the token, updates the password through the collection service, bumps the token generation, and consumes all outstanding challenges for that user.

Email change requires an authenticated session and the current password. An authenticated user posts `{ newEmail, oldPassword }` to `POST /api/collections/:name/request-email-change` and confirms the mailed token at `POST /api/collections/:name/confirm-email-change`. Confirmation is sent only to the new address. Success sets `emailVerified`, bumps the token generation so every existing session is invalidated, and consumes the user's other outstanding challenges.

The internal auth-flow write context may set only `password` or `emailVerified` for the challenge's own user. The separate email-change context may set only `email` and `emailVerified`. Neither is `admin: true`.

## Request and send policies

Request endpoints return the same `202` plus `challengeId` shape for known and unknown emails and detach the send. Pre-lookup rate checks and cooldown are account-agnostic, so timing does not reveal whether the address exists. A live challenge attempt limit can still distinguish a real challenge from a dummy one. That is a pre-existing OTP property.

Login alerts are detached and skipped when email is disabled. Failures are logged, never surfaced to the login response.

Request policies fail open if the limiter store is down and log a warning. Send policies fail closed with `503 rate_limit_unavailable`, so a broken limiter does not become an open relay. Password reset, verification, email change, and passwordless request sends are detached: a send-budget block is logged (`email.rate_limited`) and the request still returns its generic `202`.

The default store is the SQL-backed store. To use another backend, pass a self-contained `RateLimitStore` layer with `.rateLimits({ store: MyRedisRateLimitStoreLayer, emailPolicies: {...} })`. The SQL store is single-node on SQLite, libSQL, and PGlite, and row-locked on PostgreSQL, MySQL, and MariaDB. Production should use the SQL-backed default or a shared store.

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

Mail classes:

- Recovery: password reset, email verification, and email change.
- Login: login OTP and passwordless codes.
- Notification: login alerts, dashboard test mail, and plugin `custom` sends.

The three budgets are separate, so one class cannot consume another's capacity.

Send budgets are all-or-nothing: if one recipient is over budget, the global and collection counters are not charged. Daily budgets are the hard cost limit, and hourly budgets bound the rate. A transport failure still consumes the attempted budget.

All policies use fixed windows. A cooldown can therefore allow two requests around a window boundary, while recipient and send limits still bound the burst. `429` responses carry `retryAfterSeconds`, `scope` (`request`, `cooldown`, or `send`), and a `Retry-After` header. The default CORS config exposes `Retry-After`.

## Plugin sends

Plugins can observe and rewrite sends through `onEmailSend`, `onEmailSent`, and `onEmailError`. `onEmailSend` runs serially, may rewrite the message, and may set `skip: true` to cancel the send, with a 2-second fail-open timeout. A skipped message consumes no budget, and a rewritten recipient is charged on the rewritten address.

`onEmailSent` and `onEmailError` are detached observers. `onEmailError` never fires for `EmailNotConfiguredError` or a rate limit. Plugin sends consume the notification budget and cannot bypass send limits.

IP policies use the peer address from `clientIp`; [Security and deployment](/docs/operations/security/) owns the address derivation and proxy trust.
