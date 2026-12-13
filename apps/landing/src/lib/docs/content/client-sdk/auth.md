Move a user through sign-up, credential login, and a session that survives a reload. The auth collection exposes the credential methods, and `mira.auth` carries the browser or server session.

## Register and log in

```ts
const user = await mira.users.register().raw({
  email: "user@example.com",
  password: "secret123",
  passwordConfirm: "secret123"
})

const result = await mira.users.authWithPassword().raw({
  email: "user@example.com",
  password: "secret123"
})

if ("otpRequired" in result) {
  await mira.users.verifyLoginOtp().raw({ challengeId: result.challengeId, code: "123456" })
} else {
  const { token, record } = result
}
```

Only an auth collection has `authWithPassword`, `register`, and `me` at runtime, plus the email flow calls below. The typed client requires those methods for `K = "auth"` and omits them for base and view collections.

`register()` wraps the collection's create endpoint, so open signup requires the collection's `create` rule to allow it. It does not log the user in; call `authWithPassword()` afterwards. `authWithPassword()` returns `{ token, record }` or `{ otpRequired: true, challengeId, expiresAt }` when email login OTP is enabled.

If the verification mail is blocked, `register()` returns the record with `verificationDeferred: true` and, for a rate limit, `verificationRetryAfterSeconds` instead of `emailVerification`.

## Read the current user

```ts
const me = await mira.users.me().raw()
```

`me()` calls `GET /api/auth/me`, unwraps the `{ collection, record }` envelope, and strips hidden fields. It rejects with a `401` `MiraError` when the token belongs to another collection. See [Auth and sessions](/docs/core/auth/) for the credential and session model.

## Browser and server sessions

In browser mode the server sets an HttpOnly cookie, and the client never reads it. `createMiraClient` sends `credentials: "include"`. Restore state after a reload with the auth helper:

```ts
await mira.auth.ensureSession() // memoized GET /api/auth/me
mira.auth.isLoggedIn()         // in-memory flag
mira.auth.refresh()            // always issues a fresh check
mira.auth.clear()              // logs out and flips the flag
```

`ensureSession()` shares one request across route guards on a page load. `clear()` flips the local flag immediately and sends a fire-and-forget logout request.

In server mode there is no cookie. Set the token from your SSR context and check its expiry locally:

```ts
const server = createMiraClient("http://localhost:8080", { type: "server" })

server.auth.setToken(tokenFromRequest)
server.auth.isValid() // checks the JWT exp claim, not the signature
server.auth.clear()   // drops the local token only
```

`server.auth.clear()` does not call the logout route. Call it yourself when you need to revoke the token.

## Email flow calls

Auth collections add `authConfig()`, `requestPasswordReset()`, `resetPassword()`, `requestEmailVerification()`, `verifyEmail()`, `requestEmailChange()`, `confirmEmailChange()`, `requestPasswordlessLogin()`, `loginWithPasswordlessOtp()`, `verifyLoginOtp()`, and `resendLoginOtp()`.

```ts
await mira.users.requestPasswordReset().raw({ email: "user@example.com" })

await mira.users.resetPassword().raw({
  token,
  password: "secret123",
  passwordConfirm: "secret123"
})

await mira.users.requestEmailChange().raw({
  newEmail: "new@example.com",
  oldPassword: "secret123"
})

await mira.users.confirmEmailChange().raw({ token })
```

`requestEmailChange()` takes `{ newEmail, oldPassword }`. `confirmEmailChange()` takes `{ token }` and clears the local session after the server invalidates every token for that user. Request methods can reject with a `429` `MiraError`, so read `retryAfterSeconds` before retrying. Do not retry a reset or OTP request without user intent.

The [email page](/docs/email/) lists the routes, payloads, and limits.

## Continue

- [Core auth and sessions](/docs/core/auth/): credential checks, token revocation, and manager access.
- [Writes and files](/docs/client-sdk/writes/): the write path that `register()` wraps, plus error handling.
- [TanStack Query](/docs/client-sdk/tanstack/): adapter mutation options for login and register.
