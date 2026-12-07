import { BaseCollection, Field } from "@gettersethya/mira-client"
import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"

import { applyRulesToCollections, defineRule } from "@/app/index.js"
import { assertBrowserFileCollections } from "@/browser/guards.js"
import { BrowserStorage, makeBrowserStorage } from "@/browser/storage.js"
import { DEFAULT_BROWSER_MAX_UPLOAD_BYTES } from "@/browser/config.js"
import { makeMemoryFileTree } from "@/storage/memory-tree.js"
import { FileStorage } from "@/storage/storage.js"

const definePosts = (attachment = Field.file({ mimeTypes: ["image/png"] })) =>
  BaseCollection.define("posts", {
    title: Field.text(),
    attachment
  })

const viewRule = (collection: ReturnType<typeof definePosts>) =>
  applyRulesToCollections([collection], [
    defineRule(collection, (R) => ({ list: R.public(), view: R.public() }))
  ])

const featureOf = (error: unknown): string | undefined => {
  if (typeof error === "object" && error !== null) {
    const feature = Reflect.get(error, "feature")
    if (typeof feature === "string") return feature
  }
  return undefined
}

const expectFeature = (run: () => void, feature: string) => {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  assert.strictEqual(featureOf(caught), feature)
}

const guard = (
  collections: ReadonlyArray<AnyCollectionDef>,
  options: {
    auth?: "off" | "bearer"
    maxUploadBytes?: number
    storageAvailable?: boolean
  } = {}
) => {
  assertBrowserFileCollections({
    collections,
    auth: options.auth ?? "bearer",
    hasFileFields: true,
    maxUploadBytes: options.maxUploadBytes ?? DEFAULT_BROWSER_MAX_UPLOAD_BYTES,
    storageAvailable: options.storageAvailable ?? true
  })
}

describe("BrowserStorage factory", () => {
  it.effect("builds a storage layer and a store", () =>
    Effect.gen(function* () {
      const tree = makeMemoryFileTree()
      const result = makeBrowserStorage({ appId: "app-a", tree, durable: false })
      assert.strictEqual(result.store.url("a.png"), "a.png")
      const context = yield* Layer.build(result.storage.layer)
      const storage = Context.get(context, FileStorage)
      assert.strictEqual(storage.url("a.png"), "a.png")
      assert.strictEqual(yield* storage.exists("a.png"), false)
      const presetStorage = BrowserStorage({ appId: "app-a", tree, durable: false })
      const presetContext = yield* Layer.build(presetStorage.layer)
      assert.strictEqual(Context.get(presetContext, FileStorage).url("a.png"), "a.png")
    })
  )

  it("rejects an invalid app id", () => {
    assert.throws(() => BrowserStorage({ appId: "App A", tree: makeMemoryFileTree(), durable: false }))
    assert.throws(() => makeBrowserStorage({ appId: "", tree: makeMemoryFileTree(), durable: false }))
  })
})

describe("assertBrowserFileCollections", () => {
  it("accepts a safe protected file field with bearer auth and a view rule", () => {
    const collection = definePosts(
      Field.file({ mimeTypes: ["image/png", "text/plain"], protected: true })
    )
    const [withRules] = viewRule(collection)
    guard([withRules], { auth: "bearer" })
  })

  it("does nothing when no collection has a file field", () => {
    assertBrowserFileCollections({
      collections: [],
      auth: "off",
      hasFileFields: false,
      maxUploadBytes: DEFAULT_BROWSER_MAX_UPLOAD_BYTES,
      storageAvailable: false
    })
  })

  it("rejects a protected field without bearer auth", () => {
    const [collection] = viewRule(
      definePosts(Field.file({ mimeTypes: ["image/png"], protected: true }))
    )
    expectFeature(() => guard([collection], { auth: "off" }), "protected-file-auth")
  })

  it("rejects a protected field without a view rule", () => {
    const collection = definePosts(
      Field.file({ mimeTypes: ["image/png"], protected: true })
    )
    expectFeature(() => guard([collection], { auth: "bearer" }), "protected-file-view-rule")
  })

  it("rejects a missing mimeTypes allowlist", () => {
    expectFeature(() => guard([definePosts(Field.file())]), "file-mime-allowlist")
  })

  it("rejects an empty mimeTypes allowlist", () => {
    expectFeature(() => guard([definePosts(Field.file({ mimeTypes: [] }))]), "file-mime-allowlist")
  })

  it("rejects an active MIME type", () => {
    expectFeature(
      () => guard([definePosts(Field.file({ mimeTypes: ["text/html"] }))]),
      "active-file-mime"
    )
  })

  it("rejects a schema over the upload ceiling", () => {
    const collection = BaseCollection.define("posts", {
      title: Field.text(),
      first: Field.file({ mimeTypes: ["image/png"] }),
      second: Field.file({ mimeTypes: ["image/png"] })
    })
    expectFeature(() => guard([collection]), "upload-budget")
  })

  it("rejects file fields when the host has no file tree", () => {
    expectFeature(
      () => guard([definePosts(Field.file({ mimeTypes: ["image/png"] }))], { storageAvailable: false }),
      "opfs-storage"
    )
  })
})
