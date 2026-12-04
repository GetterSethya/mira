import { Data, Effect, Layer } from "effect"
import { FileSystem, Path } from "effect"

import type { MiraPlatform } from "@/app/types.js"
import { CryptoService } from "@/crypto/crypto.js"
import { MailTransport } from "@/email/types.js"
import { AuthService } from "@/http/auth.js"
import { HttpServerFactory } from "@/http/server-factory.js"
import { ThumbnailServiceNoopLive } from "@/thumbnail/types.js"

import { browserPasswordLayer } from "@/browser/password-pbkdf2.js"

/** Raised when `serve()` is attempted without a network listener. */
export class BrowserServeUnsupportedError extends Data.TaggedError("BrowserServeUnsupportedError")<{
  readonly message: string
}> {}

/** Raised when the mail transport is used in an in-tab backend. */
export class BrowserMailUnsupportedError extends Data.TaggedError("BrowserMailUnsupportedError")<{
  readonly message: string
}> {}

const unsupportedServe = () =>
  new BrowserServeUnsupportedError({
    message:
      "Mira cannot bind a network listener in a browser. Use MiraApp.buildWebHandler() " +
      "or createBrowserApp() from @gettersethya/mira/browser instead of serve()."
  })

/**
 * Web Crypto-backed platform layer for the in-tab browser backend.
 *
 * Provides `CryptoService` (Web Crypto), PBKDF2 `AuthService`, a no-op
 * `FileSystem`/`Path`, a `MailTransport` that dies when used, and an
 * `HttpServerFactory` that refuses to build a listener.
 */
export const BrowserPlatformLayer = Layer.mergeAll(
  Layer.succeed(
    CryptoService,
    CryptoService.of({
      randomBytesSync: (size) => crypto.getRandomValues(new Uint8Array(size)),
      randomBytes: (size) => Effect.sync(() => crypto.getRandomValues(new Uint8Array(size))),
      randomUUID: () => Effect.sync(() => crypto.randomUUID())
    })
  ),
  Layer.succeed(AuthService, AuthService.of(browserPasswordLayer)),
  Layer.succeed(
    MailTransport,
    MailTransport.of({
      send: () =>
        Effect.die(
          new BrowserMailUnsupportedError({
            message: "Email is not supported by the in-tab browser backend."
          })
        ),
      verify: () =>
        Effect.die(
          new BrowserMailUnsupportedError({
            message: "Email is not supported by the in-tab browser backend."
          })
        ),
      describe: () => ({
        enabled: false,
        transport: "none" as const,
        host: null,
        port: null,
        secure: false,
        requireTLS: false,
        from: null,
        replyTo: null,
        hasAuth: false,
        passwordResetUrl: null,
        emailChangeUrl: null
      })
    })
  ),
  Layer.succeed(
    HttpServerFactory,
    HttpServerFactory.of({
      makeLayer: () => {
        throw unsupportedServe()
      }
    })
  ),
  FileSystem.layerNoop({}),
  Path.layer
)

/**
 * Platform preset for the in-tab browser backend.
 *
 * `runMain` exists only to satisfy the platform contract; the browser API never
 * calls it. The app handler is created through `MiraApp.buildWebHandler()`.
 * The thumbnail backend is the no-op layer: the browser never loads Photon and
 * `?thumb=` returns the original bytes.
 */
export const BrowserPlatform: MiraPlatform = {
  layer: BrowserPlatformLayer,
  runMain: () => {
    throw unsupportedServe()
  },
  thumbnailLayer: ThumbnailServiceNoopLive
}
