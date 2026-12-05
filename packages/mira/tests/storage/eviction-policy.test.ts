import { describe, expect, it } from "vitest"

import {
  decideOpfsBoot,
  markerMatchesDatabase,
  readEvictionMarker,
  shouldWriteMarker,
  writeEvictionMarker,
  type OpfsBootDecision,
  type StorageLike
} from "@/storage/eviction-policy.js"
import {
  assertAppId,
  assertDatabaseName,
  evictionMarkerKey,
  fileNamespace,
  resetPlan
} from "@/storage/paths.js"

interface StorageBehavior {
  readonly getThrows?: boolean
  readonly setThrows?: boolean
}

const makeStorage = (
  values: Record<string, string> = {},
  behavior: StorageBehavior = {}
): StorageLike => ({
  getItem: (key) => {
    if (behavior.getThrows === true) throw new Error("get failed")
    return values[key] ?? null
  },
  setItem: (key, value) => {
    if (behavior.setThrows === true) throw new Error("set failed")
    values[key] = value
  },
  removeItem: (key) => {
    delete values[key]
  }
})

describe("paths", () => {
  it("names the marker and file namespace from the app id", () => {
    expect(evictionMarkerKey("example-browser")).toBe("mira:opfs-initialized:example-browser")
    expect(fileNamespace("example-browser")).toBe("files/example-browser")
  })

  it("rejects an app id outside the pattern", () => {
    expect(() => assertAppId("Example Browser")).toThrow("[a-z0-9-]{1,32}")
    expect(() => assertAppId("")).toThrow("[a-z0-9-]{1,32}")
    expect(() => assertAppId("a".repeat(33))).toThrow("[a-z0-9-]{1,32}")
  })

  it("rejects a database name outside the pattern", () => {
    expect(() => assertDatabaseName("example-browser.sqlite3")).not.toThrow()
    expect(() => assertDatabaseName("bad/name")).toThrow("[a-z0-9._-]{1,64}")
    expect(() => assertDatabaseName("")).toThrow("[a-z0-9._-]{1,64}")
  })

  it("orders the reset plan as database, files, marker", () => {
    expect(resetPlan("example-browser")).toEqual([
      { kind: "database", path: "opfs" },
      { kind: "files", path: "files/example-browser" },
      { kind: "marker", key: "mira:opfs-initialized:example-browser" }
    ])
  })
})

describe("decision table", () => {
  const cases: ReadonlyArray<
    readonly [boolean, boolean, boolean, OpfsBootDecision]
  > = [
    [true, true, true, "existing"],
    [true, true, false, "existing"],
    [true, false, true, "evicted"],
    [true, false, false, "evicted"],
    [false, true, true, "adopt"],
    [false, true, false, "adopt"],
    [false, false, true, "evicted"],
    [false, false, false, "first-boot"]
  ]

  for (const [markerPresent, databasePresent, filesPresent, expected] of cases) {
    it(`maps marker=${markerPresent} database=${databasePresent} files=${filesPresent} to ${expected}`, () => {
      expect(decideOpfsBoot({ markerPresent, databasePresent, filesPresent })).toBe(expected)
    })
  }

  it("matches a marker value only to the same database", () => {
    expect(markerMatchesDatabase("example-browser.sqlite3", "example-browser.sqlite3")).toBe(true)
    expect(markerMatchesDatabase("other.sqlite3", "example-browser.sqlite3")).toBe(false)
    expect(markerMatchesDatabase(null, "example-browser.sqlite3")).toBe(false)
  })

  it("writes the marker only for first boot and adoption", () => {
    expect(shouldWriteMarker("first-boot")).toBe(true)
    expect(shouldWriteMarker("adopt")).toBe(true)
    expect(shouldWriteMarker("existing")).toBe(false)
    expect(shouldWriteMarker("evicted")).toBe(false)
  })
})

describe("marker storage", () => {
  const appId = "example-browser"

  it("reads a missing marker as absent", () => {
    expect(readEvictionMarker([makeStorage()], appId)).toEqual({ ok: true, value: null })
  })

  it("reads a session marker when localStorage returns null", () => {
    const local = makeStorage()
    const session = makeStorage({ [evictionMarkerKey(appId)]: "example-browser.sqlite3" })
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: true,
      value: "example-browser.sqlite3"
    })
  })

  it("reads a session marker when localStorage throws", () => {
    const local = makeStorage({}, { getThrows: true })
    const session = makeStorage({ [evictionMarkerKey(appId)]: "example-browser.sqlite3" })
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: true,
      value: "example-browser.sqlite3"
    })
  })

  it("fails closed when a read throws and no storage has a marker", () => {
    const local = makeStorage({}, { getThrows: true })
    const session = makeStorage()
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: false,
      message: "get failed"
    })
  })

  it("fails closed when a null read is followed by a throwing read", () => {
    const local = makeStorage()
    const session = makeStorage({}, { getThrows: true })
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: false,
      message: "get failed"
    })
  })

  it("prefers localStorage when both storages have a marker", () => {
    const local = makeStorage({ [evictionMarkerKey(appId)]: "local.sqlite3" })
    const session = makeStorage({ [evictionMarkerKey(appId)]: "session.sqlite3" })
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: true,
      value: "local.sqlite3"
    })
  })

  it("writes to both storages", () => {
    const localValues: Record<string, string> = {}
    const sessionValues: Record<string, string> = {}
    const result = writeEvictionMarker(
      [makeStorage(localValues), makeStorage(sessionValues)],
      appId,
      "example-browser.sqlite3"
    )
    expect(result).toEqual({ wrote: true })
    expect(localValues[evictionMarkerKey(appId)]).toBe("example-browser.sqlite3")
    expect(sessionValues[evictionMarkerKey(appId)]).toBe("example-browser.sqlite3")
  })

  it("does not warn when one storage write succeeds", () => {
    const sessionValues: Record<string, string> = {}
    const result = writeEvictionMarker(
      [makeStorage({}, { setThrows: true }), makeStorage(sessionValues)],
      appId,
      "example-browser.sqlite3"
    )
    expect(result).toEqual({ wrote: true })
    expect(sessionValues[evictionMarkerKey(appId)]).toBe("example-browser.sqlite3")
  })

  it("does not warn when the second storage write fails", () => {
    const localValues: Record<string, string> = {}
    const result = writeEvictionMarker(
      [makeStorage(localValues), makeStorage({}, { setThrows: true })],
      appId,
      "example-browser.sqlite3"
    )
    expect(result).toEqual({ wrote: true })
    expect(localValues[evictionMarkerKey(appId)]).toBe("example-browser.sqlite3")
  })

  it("warns when every storage write fails", () => {
    const result = writeEvictionMarker(
      [makeStorage({}, { setThrows: true }), makeStorage({}, { setThrows: true })],
      appId,
      "example-browser.sqlite3"
    )
    expect(result.wrote).toBe(false)
    expect(result.warning).toBe("set failed")
  })
})
