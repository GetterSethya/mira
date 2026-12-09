Sign-up, login, and a session a client can carry between requests all come from one auth collection. An auth collection is a normal collection with `email`, a hidden write-only `password`, and `emailVerified` added to its schema, and the credential checks run at the collection service write path.

## Define an auth collection

```ts
import { AuthCollection, Field } from "@gettersethya/mira"

export const Users = AuthCollection.define("users", {
  displayName: Field.text({ required: true, minLength: 1 }),
  role: Field.literalText({ literal: ["member", "admin"], default: "member" })
})
```

Pass extra fields only. `email`, `password`, and `emailVerified` are system fields, so you cannot redeclare them.

The builder injects `email` (unique index), `password` (hidden, write-only, `x-kind: "password"`), and `emailVerified` (boolean, default `false`), on top of `id`, `seqId`, `created`, and `updated`. `email` and `password` are required on create, and `emailVerified` defaults to `false`. Field semantics are on [Collections and fields](/docs/core/collections/).

## Passwords and credentials

A non-empty password is hashed server-side on create and update, at the collection service write path, and the plaintext is never stored. Write-time credential failures come back as `422` validation errors with an `issues` array.

Create with a non-empty password requires `passwordConfirm`, and it must equal `password`. `emailVerified` is manager-only, so a non-manager cannot set it to `true` on create.

Update that changes the password requires `passwordConfirm`. A caller without manager access who changes the password or the email must also supply `oldPassword`. An empty `password` on update is dropped before hashing, so a blank edit form keeps the existing hash. Do not create an account with an empty password.

A manager is either an admin request context, as the dashboard plugin uses, or an authenticated actor matching the collection's `manage` rule. Admins bypass the credential checks entirely.

## Register, log in, and read the current user

Registration is an ordinary create against the collection's route, so open signup needs the create rule to allow it.

```ts
import { defineRule } from "@gettersethya/mira"

export const usersRules = defineRule(Users, (R) => ({ create: R.public() }))
```

Attach the binding with `.rules([usersRules])` on `Mira.builder()`. A detached `defineRule` result does nothing by itself. Then register over HTTP or through the client:

```bash
curl -X POST http://localhost:8080/api/collections/users \
  -H "content-type: application/json" \
  -d '{"displayName":"Ada","email":"ada@example.com","password":"correct-horse","passwordConfirm":"correct-horse"}'
```

The response is the stored record with hidden fields stripped. The client's `register()` wraps the create endpoint and does not log the user in; call `authWithPassword()` afterwards for a session.

Login lives at `POST /api/collections/:name/auth-with-password` and expects a JSON body with `email` and `password`. A non-auth collection answers `405`, a malformed body answers `422`, and bad credentials answer `403` without saying which part failed. A successful login returns `{ token, record }` and sets the session cookie.

```bash
curl -X POST http://localhost:8080/api/collections/users/auth-with-password \
  -H "content-type: application/json" \
  -d '{"email":"ada@example.com","password":"correct-horse"}'
```

`GET /api/auth/me` returns the authenticated user as `{ collection, record }`, with hidden fields stripped and boolean columns decoded to real booleans. The client's `me()` unwraps that envelope and rejects with a `401` `MiraError` when the session belongs to a different collection.

## Sessions and manager access

A session is a signed JWT with `typ: "session"`, HS256, and a 72-hour expiry. It carries the user id (`sub`), the collection (`col`), a token id (`jti`), a password fingerprint (`pwf`), and a per-user generation (`gen`).

Every request resolves the token against the `TokenStore`: the `jti` must not be revoked, the auth record must still exist, `pwf` must match the current stored hash, and `gen` must match the current generation. Any store error denies the request, so authentication fails closed. Because `pwf` is derived from the password hash, changing a password invalidates every token minted before the change.

The token is read from the `Authorization: Bearer` header first, then from the `mira_token` cookie. Login sets that cookie as `httpOnly`, `sameSite: "strict"`, `path: "/"`, for 72 hours.

That is the browser path: the client never reads the cookie, `createMiraClient(url)` sends `credentials: "include"`, and `auth.ensureSession()` revalidates it against `/api/auth/me` on page load. For server-side rendering use `createMiraClient(url, { type: "server" })`, which authenticates with a bearer token you supply through `auth.setToken(token)`. `auth.isValid()` checks only the JWT expiry, not the signature. The client calls are on [Client SDK auth](/docs/client-sdk/auth/).

Logout revokes the presented token id and clears the cookie:

```bash
curl -X POST http://localhost:8080/api/auth/logout -H "authorization: Bearer $TOKEN"
```

In browser mode, `mira.auth.clear()` calls that route and resets the local login flag. In server mode, `auth.clear()` only drops the local token, so call the route yourself to revoke it. To end every session for the user on all devices, call `logout-all`, which requires a valid session and bumps the generation:

```bash
curl -X POST http://localhost:8080/api/auth/logout-all -H "authorization: Bearer $TOKEN"
```

Both routes answer `204` on success, and tokens minted before a `logout-all` are rejected afterwards.

`manage` is an additive auth-only rule. It never bypasses the base create or update rule and only escalates what a caller is already allowed to do. A `manage` key on a base or view collection is a compile error.

```ts
manage: R.and(
  R.authCollection().eq(R.literal("users")),
  R.auth(Users, "role").eq(R.literal("admin"))
)
```

On create, `manage` is evaluated against the payload with `emailVerified` forced to `false`, so the field it guards cannot satisfy the rule. On update, it is evaluated against the stored record by id. A matching manager may set `email` and `emailVerified` and change a password without `oldPassword`, while `passwordConfirm` is still required. `manage` has no effect on `list`, `view`, or `delete`. The `authCollection` check matters when an app has more than one auth collection, because the rule engine does not use the collection argument to verify which collection issued the token.

## Email flows

An auth collection opts into verification, login alerts, login OTP, passwordless login, and email changes with the third `AuthCollection.define()` argument. Every option defaults to off: `verification`, `loginAlerts`, `loginOtp`, `passwordless`, and `emailChange`. Without a transport, these flows are disabled and their request endpoints return `503 email_not_configured`.

For a self-service address change, an authenticated user posts `{ newEmail, oldPassword }` to `POST /api/collections/:name/request-email-change` and confirms the mailed token at `POST /api/collections/:name/confirm-email-change`.

The flags, the transport config, the route table, the rate-limit budgets, and local testing are all on [Email](/docs/operations/email/).

## Common mistakes

- A registration request returns `403`: no `create` rule is attached, and a detached `defineRule` result does nothing until it is passed to `.rules([...])`.
- A create with an empty `password` fails validation, because `password` is required on create. An empty `password` on update is dropped instead, so a blank edit form keeps the existing hash.
- A signup that sends `role: "admin"` succeeds: public signup plus a client-writable role field hands out the role. Make the field server-managed, or set it in a plugin hook.

## Continue

- [Client SDK auth](/docs/client-sdk/auth/): register, login, me, and browser and server sessions.
- [Access rules](/docs/core/rules/): decide which rows those sessions may read or write.
