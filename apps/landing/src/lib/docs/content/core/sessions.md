A session is a signed JWT that the auth collection issues at login and validates on every request. This page covers token claims, validation, logout, and the `manage` rule.

## Session tokens

A session is a signed JWT with `typ: "session"`, HS256, and a 72-hour expiry. It stores the user id (`sub`), the collection (`col`), a token id (`jti`), a password fingerprint (`pwf`), and a per-user generation (`gen`).

Every request resolves the token against the `TokenStore`:

- The `jti` must not be revoked.
- The auth record must still exist.
- `pwf` must match the current stored hash.
- `gen` must match the current generation.

Any store error denies the request. Changing a password invalidates every token issued before the change because `pwf` is derived from the hash.

The token is read from the `Authorization: Bearer` header first, then from the `mira_token` cookie. Login sets that cookie as `httpOnly`, `sameSite: "strict"`, `path: "/"`, for 72 hours.

That is the browser path. [Client SDK auth](/docs/client-sdk/auth/) owns `credentials: "include"`, `ensureSession()`, and the server-mode bearer client.

## Logout

Logout revokes the presented token id and clears the cookie:

```bash
curl -X POST http://localhost:8080/api/auth/logout -H "authorization: Bearer $TOKEN"
```

In browser mode, `mira.auth.clear()` calls that route and resets the local login flag. In server mode, `auth.clear()` only drops the local token, so call the route yourself to revoke it. [Client SDK auth](/docs/client-sdk/auth/) owns the client helpers.

To end every session for the user on all devices, call `logout-all`, which requires a valid session and increments the generation:

```bash
curl -X POST http://localhost:8080/api/auth/logout-all -H "authorization: Bearer $TOKEN"
```

Both routes return `204` on success, and tokens issued before a `logout-all` are rejected afterwards.

## Manager access

A manager is either an admin request context, as the dashboard plugin uses, or an authenticated actor matching the collection's `manage` rule. Admins bypass the credential checks entirely.

`manage` is an additive auth-only rule. It never bypasses the base create or update rule and only escalates what a caller is already allowed to do. A `manage` key on a base or view collection is a compile error.

```ts
manage: R.and(
  R.authCollection().eq(R.literal("users")),
  R.auth(Users, "role").eq(R.literal("admin"))
)
```

On create, `manage` is evaluated against the payload with `emailVerified` forced to `false`, so the field it guards cannot satisfy the rule. On update, it is evaluated against the stored record by id.

A matching manager may set `email` and `emailVerified` and change a password without `oldPassword`, while `passwordConfirm` is still required. `manage` has no effect on `list`, `view`, or `delete`.

The `authCollection` check matters when an app has more than one auth collection, because the rule engine does not use the collection argument to verify which collection issued the token.
