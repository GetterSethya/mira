import { describe, expect, it } from "vitest"

import {
  BrowserDatabaseKindMismatchError,
  BrowserDatabaseLockRequiredError
} from "@/browser/host.js"
import { browserStorage } from "@/browser/storage.js"
import { PgliteBrowserDatabase } from "@/databases/pglite-browser.js"
import { SqliteWasmDatabase } from "@/databases/sqlite-wasm.js"

describe("browserStorage.fromWorker", () => {
  it("derives durability from the page kind", () => {
    expect(
      browserStorage.fromWorker({ appId: "app", databaseKind: "sqlite-wasm-opfs" }).browser
        ?.durable
    ).toBe(true)
    expect(
      browserStorage.fromWorker({ appId: "app", databaseKind: "pglite-idb" }).browser
        ?.durable
    ).toBe(true)
    expect(browserStorage.fromWorker({ appId: "app" }).browser?.durable).toBe(false)
  })
})

describe("SqliteWasmDatabase.fromWorker", () => {
  it("uses memory when the page declared no database", () => {
    expect(SqliteWasmDatabase.fromWorker({ appId: "app" }).browser.kind).toBe(
      "sqlite-wasm-memory"
    )
  })

  it("throws when a durable page sends no port", () => {
    expect(() =>
      SqliteWasmDatabase.fromWorker({
        appId: "app",
        databaseKind: "sqlite-wasm-opfs",
        locked: true
      })
    ).toThrow(BrowserDatabaseLockRequiredError)
  })

  it("rejects a PGlite kind", () => {
    expect(() =>
      SqliteWasmDatabase.fromWorker({ appId: "app", databaseKind: "pglite-idb" })
    ).toThrow(BrowserDatabaseKindMismatchError)
  })

  it("rejects a port without a page descriptor", () => {
    expect(() =>
      SqliteWasmDatabase.fromWorker({
        appId: "app",
        port: new MessageChannel().port1
      })
    ).toThrow(BrowserDatabaseKindMismatchError)
  })
})

describe("PgliteBrowserDatabase.fromWorker", () => {
  it("uses memory when databaseKind is omitted and the page is unlocked", () => {
    expect(PgliteBrowserDatabase.fromWorker({ appId: "app" }).browser.kind).toBe(
      "pglite-memory"
    )
  })

  it("throws when a locked page omits the kind", () => {
    expect(() => PgliteBrowserDatabase.fromWorker({ appId: "app", locked: true })).toThrow(
      BrowserDatabaseLockRequiredError
    )
  })

  it("selects idb from the kind", () => {
    const database = PgliteBrowserDatabase.fromWorker({
      appId: "app",
      databaseKind: "pglite-idb",
      databaseName: "app"
    })
    expect(database.browser.kind).toBe("pglite-idb")
    expect(database.browser.name).toBe("app")
  })
})
