import { describe, expect, it } from "vitest"

import { Mira } from "@/app/index.js"
import { browserStorage } from "@/browser/storage.js"
import { BuilderOrderError } from "@/errors/startup.js"
import { BrowserPlatform } from "@/platforms/browser.js"
import { LocalFileStorage } from "@/storage/local-preset.js"

describe("browser platform storage types", () => {
  it("rejects a FileSystem storage requirement on the browser platform", () => {
    const builder = Mira.builder()
      .platform(BrowserPlatform)
      // @ts-expect-error - BrowserPlatform does not provide FileSystem/Path.
      .storage(LocalFileStorage({ directory: "./uploads" }))
    expect(builder).toBeDefined()
  })

  it("requires .platform() before .storage()", () => {
    expect(() =>
      Mira.builder()
        .storage(browserStorage({ appId: "app", durable: false }))
        .platform(BrowserPlatform)
    ).toThrow(BuilderOrderError)
    expect(() =>
      Mira.builder()
        .storage(browserStorage({ appId: "app", durable: false }))
        .platform(BrowserPlatform)
    ).toThrow("Call .platform() before .storage().")
  })
})
