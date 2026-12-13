Browser auth is bearer-only, uses PBKDF2-SHA256 through Web Crypto, and mounts no email flows. Start browser auth collections with their own users.

## Routes and token

Auth is bearer-only. An auth collection in the builder mounts its routes through `app.browser.hasAuth`: password login, `/api/auth/me`, logout, and logout-all. No separate `auth` flag is needed.

Log in through the bridge and keep the returned token in memory. The login response is a normal JSON body with `token` and `record`; send the token as `Authorization: Bearer <token>` on later requests.

## Password storage

Browser passwords use PBKDF2-SHA256 with Web Crypto, not scrypt or Argon2id. The stored format is `pbkdf2-sha256$v=1$<iterations>$<salt>$<hash>`, with a fixed floor of 600,000 iterations and a cap of 2,000,000.

Salt is 16 bytes and the derived key is 32 bytes, both unpadded base64url. Passwords are capped at 1,024 bytes. Verification is constant time and rehashes on a successful login when the floor has moved.

## Session limits

There is no `HttpOnly` cookie. The token is stored in page memory, so a reload loses the session unless the app logs in again, and XSS can read it. Do not put the token in a cookie to imitate the server-mode client: a synthetic `Response` cannot set `HttpOnly`, so the flag would be a lie.

## Missing email flows

Email-driven auth is not mounted: no verification, login alerts, OTP, passwordless login, password reset, or email change. A Node or Bun database with scrypt or Argon2id rows cannot be verified here, so start browser auth collections with their own users.

The browser client SDK default cookie mode does not work against the in-tab backend. Use the bridge directly, or a server-mode client with an explicit bearer token.
