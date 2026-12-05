import { BrowserCrypto, BrowserRuntime } from "@effect/platform-browser"
import { Crypto, Data, Effect, Layer } from "effect"

import type { CorePlatformServices, MiraPlatform } from "@/app/types.js"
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
      "or startRequestWorker() from @gettersethya/mira/browser instead of serve()."
  })

/**
 * Services the browser platform actually provides.
 *
 * `FileSystem` and `Path` are deliberately absent: the browser file backend is
 * its own OPFS `FileTree`, not an Effect `FileSystem`. The generic
 * `MiraPlatform<S>` / `MiraStorage<R>` pair lets the builder accept this
 * without a no-op filesystem.
 */
export type BrowserPlatformServices = CorePlatformServices

/**
 * `BrowserCrypto.layer` backs Mira's `CryptoService`.
 *
 * `effect/Crypto` fails with `PlatformError`; `CryptoService` is infallible, so
 * the adapter dies on an unavailable Web Crypto implementation. The sync path
 * reads the platform `WebCrypto` reference for callbacks that cannot yield.
 */
const CryptoServiceLive = Layer.effect(
  CryptoService,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const webCrypto = yield* BrowserCrypto.WebCrypto
    return CryptoService.of({
      randomBytesSync: (size) => webCrypto.getRandomValues(new Uint8Array(size)),
      randomBytes: (size) => crypto.randomBytes(size).pipe(Effect.orDie),
      randomUUID: () => crypto.randomUUIDv4.pipe(Effect.orDie)
    })
  })
).pipe(Layer.provide(BrowserCrypto.layer))

/**
 * Web platform layer for the in-tab browser backend.
 *
 * Provides `BrowserCrypto`-backed `CryptoService`, PBKDF2 `AuthService`, a
 * `MailTransport` that dies when used, and an `HttpServerFactory` that refuses
 * to build a listener. It does not provide `FileSystem` or `Path`.
 */
export const BrowserPlatformLayer: Layer.Layer<BrowserPlatformServices> = Layer.mergeAll(
  CryptoServiceLive,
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
  )
)

/**
 * Platform preset for the in-tab browser backend.
 *
 * `runMain` is `BrowserRuntime.runMain`; `serve()` still refuses because a tab
 * has no listener. The app handler is created through
 * `MiraApp.buildWebHandler()`. The thumbnail backend is the no-op layer: the
 * browser never loads Photon and `?thumb=` returns the original bytes.
 */
export const BrowserPlatform: MiraPlatform<BrowserPlatformServices> = {
  layer: BrowserPlatformLayer,
  runMain: BrowserRuntime.runMain,
  thumbnailLayer: ThumbnailServiceNoopLive
}
