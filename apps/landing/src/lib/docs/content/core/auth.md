An auth collection adds credentials and sessions to a normal collection. It adds `email`, a hidden write-only `password`, and `emailVerified` to the schema, and the credential checks run at the collection service write path.

## Define an auth collection

```ts
import { AuthCollection, Field } from "@gettersethya/mira"

export const Users = AuthCollection.define("users", {
  displayName: Field.text({ required: true, minLength: 1 }),
  role: Field.literalText({ literal: ["member", "admin"], default: "member" })
})
```

Pass extra fields only. `email`, `password`, and `emailVerified` are system fields, so you cannot redeclare them.

The builder injects `email` (unique index), `password` (hidden, write-only, `x-kind: "password"`), and `emailVerified` (boolean, default `false`), on top of `id`, `seqId`, `created`, and `updated`. `email` and `password` are required on create. Field semantics are on [Fields](/docs/core/fields/).

## Passwords and credentials

Mira hashes a non-empty password server-side on create and update, at the collection service write path, and stores only the hash. Write-time credential failures come back as `422` validation errors with an `issues` array.

On create, `email` and `password` are required, and the password must not be zero-length. A create with `password: ""` returns `422` with `{"error":"validation_failed","issues":["password: must not be empty"]}`. A whitespace-only password is not empty, because Mira does not trim it.

Create with a non-empty password requires `passwordConfirm`, and it must equal `password`. Admin callers and internal `auth-flow` callers bypass the confirm check. `emailVerified` is [manager-only](/docs/core/sessions/#manager-access), so a non-manager cannot set it to `true` on create.

Update that changes the password requires `passwordConfirm`. A caller without [manager access](/docs/core/sessions/#manager-access) who changes the password or the email must also supply `oldPassword`. An empty `password` on update is dropped before hashing, so a blank edit form keeps the existing hash.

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

Login is at `POST /api/collections/:name/auth-with-password` and expects a JSON body with `email` and `password`.

- A non-auth collection returns `405`.
- A malformed body returns `422`.
- Bad credentials return `403` without saying which part failed.
- Success returns `{ token, record }` and sets the session cookie. With `loginOtp: "required"`, it returns `{ otpRequired: true, challengeId, expiresAt }` instead.

```bash
curl -X POST http://localhost:8080/api/collections/users/auth-with-password \
  -H "content-type: application/json" \
  -d '{"email":"ada@example.com","password":"correct-horse"}'
```

`GET /api/auth/me` returns the authenticated user as `{ collection, record }`, with hidden fields stripped and boolean columns decoded to real booleans. The client's `me()` unwraps that envelope and rejects with a `401` `MiraError` when the session belongs to a different collection.

Session validation, logout, and manager access are on [Sessions and manager access](/docs/core/sessions/).

## Email flows

An auth collection opts into verification, login alerts, login OTP, passwordless login, and email changes with the third `AuthCollection.define()` argument.

Without a transport, these flows are disabled and their request endpoints return `503 email_not_configured`; login OTP returns it after a correct password. [Email](/docs/email/) owns the flags, defaults, transport, routes, budgets, and local testing.

Passwordless login is an alternate login for an existing user, not an alternate create path. Creating an OTP-only user still requires an application-generated unique per-account random password with at least 128 bits of CSPRNG entropy, plus a matching `passwordConfirm` for non-admin, non-internal callers. Generate it in trusted application code (server or worker), never log, return, or display it, and discard the plaintext after create. Never use a fixed or shared placeholder, because any non-empty stored password also works with `auth-with-password`.

## Common mistakes

- A registration request returns `403`: no `create` rule is attached, and a detached `defineRule` result does nothing until it is passed to `.rules([...])`.
- A create that sends an empty `password` returns `422` with `password: must not be empty`. Send a non-empty `password` and a matching `passwordConfirm`; admin and internal `auth-flow` callers skip the confirm check. An empty `password` on update is dropped instead, so a blank edit form keeps the existing hash.
- A signup that sends `role: "admin"` succeeds: public signup plus a client-writable role field grants the role. Make the field server-managed, or set it in a plugin hook.

## Continue

- [Sessions and manager access](/docs/core/sessions/): token validation, logout, and the `manage` rule.
- [Client SDK auth](/docs/client-sdk/auth/): register, login, me, and browser and server sessions.
- [Access rules](/docs/core/rules/): decide which rows those sessions may read or write.
