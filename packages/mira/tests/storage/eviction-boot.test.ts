import { describe, expect, it } from "vitest"

import {
  decideBrowserBoot,
  type BrowserBootPresence,
  type MarkerRead
} from "@/storage/eviction-policy.js"

const presence = (
  databasePresent: boolean,
  filesPresent: boolean,
  foreignDatabasePresent = false
): BrowserBootPresence => ({ databasePresent, filesPresent, foreignDatabasePresent })

const marker = (
  databaseName: string,
  kind: string,
  serverVersion?: string,
  instanceId?: string
): MarkerRead => ({
  ok: true,
  value: {
    version: 1,
    databaseName,
    kind,
    ...(serverVersion === undefined ? {} : { serverVersion }),
    ...(instanceId === undefined ? {} : { instanceId })
  }
})

const boot = (marker: MarkerRead, presence: BrowserBootPresence, versionRequired = false) =>
  decideBrowserBoot({
    marker,
    presence,
    databaseName: "a.b",
    adapterKind: versionRequired ? "pglite-idb" : "sqlite-wasm-opfs",
    versionRequired
  })

describe("decideBrowserBoot", () => {
  it("proceeds on a first boot", () => {
    expect(boot({ ok: true, value: null }, presence(false, false))).toEqual({
      kind: "proceed",
      decision: "first-boot",
      marker: null
    })
  })

  it("adopts a present SQLite store without a warning", () => {
    expect(boot({ ok: true, value: null }, presence(true, false))).toEqual({
      kind: "proceed",
      decision: "adopt",
      marker: null
    })
  })

  it("adopts a present PGlite store with a version warning", () => {
    const result = boot({ ok: true, value: null }, presence(true, false), true)
    expect(result).toMatchObject({
      kind: "proceed",
      decision: "adopt",
      marker: null,
      warning: expect.stringContaining("no version marker")
    })
  })

  it("reports an evicted marker", () => {
    const value = marker("a.b", "pglite-idb", "18.7")
    expect(boot(value, presence(false, false), true)).toEqual({
      kind: "evicted",
      marker: value.ok ? value.value : null
    })
  })

  it("reports an eviction from surviving files", () => {
    expect(boot({ ok: true, value: null }, presence(false, true))).toEqual({
      kind: "evicted",
      marker: null
    })
  })

  it("refuses a foreign store family", () => {
    expect(boot({ ok: true, value: null }, presence(false, true, true))).toEqual({
      kind: "check-error",
      reason: "foreign-store"
    })
  })

  it("refuses a foreign marker kind", () => {
    expect(boot(marker("a.b", "sqlite-wasm-opfs"), presence(true, false), true)).toEqual({
      kind: "check-error",
      reason: "kind"
    })
  })

  it("accepts a legacy marker kind", () => {
    expect(boot(marker("a.b", "unknown"), presence(true, false), true)).toMatchObject({
      kind: "proceed",
      decision: "existing"
    })
  })

  it("refuses a marker for another database", () => {
    expect(boot(marker("other", "pglite-idb", "18.7"), presence(true, false), true)).toEqual({
      kind: "check-error",
      reason: "database"
    })
  })

  it("refuses an unreadable marker over a present PGlite store", () => {
    expect(
      boot({ ok: false, reason: "read", message: "read failed" }, presence(true, false), true)
    ).toEqual({ kind: "check-error", reason: "marker" })
  })

  it("adopts an unreadable marker over a present SQLite store", () => {
    expect(boot({ ok: false, reason: "read", message: "read failed" }, presence(true, false))).toEqual({
      kind: "proceed",
      decision: "adopt",
      marker: null,
      warning: "read failed"
    })
  })

  it("refuses disagreeing markers over a present SQLite store", () => {
    expect(
      boot({ ok: false, reason: "disagree", message: "disagree" }, presence(true, false))
    ).toEqual({ kind: "check-error", reason: "marker" })
  })

  it("refuses an unreadable marker with no database", () => {
    expect(boot({ ok: false, reason: "read", message: "read failed" }, presence(false, false))).toEqual({
      kind: "check-error",
      reason: "marker"
    })
  })
})
