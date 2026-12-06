import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import {
  decideOpfsBoot,
  decideVersion,
  decodeEvictionMarker,
  encodeEvictionMarker,
  markerMatchesDatabase,
  readEvictionMarker,
  shouldWriteMarker,
  writeEvictionMarker,
  type EvictionMarker,
  type OpfsBootDecision,
  type StorageLike
} from "@/storage/eviction-policy.js"
import {
  assertAppId,
  assertDatabaseName,
  evictionMarkerKey,
  fileNamespace,
  pgliteIdbName,
  pgliteResetPlan,
  resetPlan
} from "@/storage/paths.js"

interface StorageBehavior {
  readonly getThrows?: boolean
  readonly setThrows?: boolean
}

const marker = (
  databaseName: string,
  kind = "sqlite-wasm-opfs",
  serverVersion?: string
): EvictionMarker => ({
  version: 1,
  databaseName,
  kind,
  ...(serverVersion === undefined ? {} : { serverVersion })
})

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
  it("names the marker, file namespace, and PGlite store from the app id", () => {
    expect(evictionMarkerKey("example-browser")).toBe("mira:opfs-initialized:example-browser")
    expect(fileNamespace("example-browser")).toBe("files/example-browser")
    expect(pgliteIdbName("example-browser")).toBe("/pglite/example-browser")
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

  it("orders the OPFS reset plan as database, files, marker", () => {
    expect(resetPlan("example-browser")).toEqual([
      { kind: "database", path: "opfs" },
      { kind: "files", path: "files/example-browser" },
      { kind: "marker", key: "mira:opfs-initialized:example-browser" }
    ])
  })

  it("orders the PGlite reset plan as IndexedDB, files, marker", () => {
    expect(pgliteResetPlan("example-browser", "a.b")).toEqual([
      { kind: "indexeddb", name: "/pglite/a.b" },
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

  it("matches a marker only to the same database", () => {
    expect(markerMatchesDatabase(marker("a.b"), "a.b")).toBe(true)
    expect(markerMatchesDatabase(marker("other"), "a.b")).toBe(false)
    expect(markerMatchesDatabase(null, "a.b")).toBe(false)
  })

  it("writes the marker for first boot, adoption, and a marker upgrade", () => {
    expect(shouldWriteMarker("first-boot", null, "sqlite-wasm-opfs")).toBe(true)
    expect(shouldWriteMarker("adopt", null, "sqlite-wasm-opfs")).toBe(true)
    expect(shouldWriteMarker("existing", marker("a.b"), "sqlite-wasm-opfs")).toBe(false)
    expect(shouldWriteMarker("existing", marker("a.b", "unknown"), "sqlite-wasm-opfs")).toBe(true)
    expect(
      shouldWriteMarker("existing", marker("a.b", "pglite-idb"), "pglite-idb")
    ).toBe(true)
    expect(shouldWriteMarker("evicted", marker("a.b", "unknown"), "sqlite-wasm-opfs")).toBe(false)
  })
})

describe("version decision", () => {
  const pglite = (serverVersion?: string) => marker("a.b", "pglite-idb", serverVersion)

  it("adopts a marker without a stored version", () => {
    expect(decideVersion(null, "18.7", true)).toBe("adopt")
    expect(decideVersion(null, "18.7", false)).toBe("adopt")
    expect(decideVersion(pglite(), "18.7", true)).toBe("adopt")
  })

  it("compares the exact stored and runtime strings", () => {
    expect(decideVersion(pglite("18.7"), "18.7", true)).toBe("match")
    expect(decideVersion(pglite("18.7"), "18.8", true)).toBe("mismatch")
    expect(decideVersion(pglite("18.7"), "18.7.0", true)).toBe("mismatch")
  })

  it("fails closed when a required runtime version is missing", () => {
    expect(decideVersion(pglite("18.7"), undefined, true)).toBe("unknown")
    expect(decideVersion(pglite("18.7"), "", true)).toBe("unknown")
    expect(decideVersion(pglite("18.7"), undefined, false)).toBe("unknown")
  })
})

describe("marker codec", () => {
  it("round-trips a full marker", () => {
    const value = marker("a.b", "pglite-idb", "18.7")
    expect(decodeEvictionMarker(encodeEvictionMarker(value))).toEqual({ ok: true, value })
  })

  it("round-trips the filesWritten flag", () => {
    const value: EvictionMarker = {
      ...marker("a.b", "pglite-idb", "18.7"),
      filesWritten: true,
      filesChangedAt: 123
    }
    expect(decodeEvictionMarker(encodeEvictionMarker(value))).toEqual({ ok: true, value })
  })

  it("decodes an older marker without filesWritten", () => {
    const value = marker("a.b", "pglite-idb", "18.7")
    const decoded = decodeEvictionMarker(encodeEvictionMarker(value))
    expect(decoded.ok).toBe(true)
    if (decoded.ok) expect(decoded.value.filesWritten).toBeUndefined()
  })

  it("decodes a legacy plain database name", () => {
    expect(decodeEvictionMarker("a.b")).toEqual({
      ok: true,
      value: { version: 1, databaseName: "a.b", kind: "unknown" }
    })
    expect(decodeEvictionMarker("")).toEqual({
      ok: true,
      value: { version: 1, databaseName: "", kind: "unknown" }
    })
  })

  it("rejects a corrupt JSON marker", () => {
    expect(decodeEvictionMarker('{"databaseName":"a.b"}')).toMatchObject({
      ok: false,
      reason: "corrupt"
    })
  })

  it("rejects an unsupported marker version", () => {
    const encodeUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))
    const raw = encodeUnknown({ version: 2, databaseName: "a.b", kind: "pglite-idb" })
    expect(decodeEvictionMarker(raw)).toMatchObject({ ok: false, reason: "corrupt" })
  })
})

describe("marker storage", () => {
  const appId = "example-browser"
  const value = marker("example-browser.sqlite3")

  it("reads a missing marker as absent", () => {
    expect(readEvictionMarker([makeStorage()], appId)).toEqual({ ok: true, value: null })
  })

  it("reads a session marker when localStorage returns null", () => {
    const local = makeStorage()
    const session = makeStorage({ [evictionMarkerKey(appId)]: encodeEvictionMarker(value) })
    expect(readEvictionMarker([local, session], appId)).toEqual({ ok: true, value })
  })

  it("reads a session marker when localStorage throws", () => {
    const local = makeStorage({}, { getThrows: true })
    const session = makeStorage({ [evictionMarkerKey(appId)]: encodeEvictionMarker(value) })
    expect(readEvictionMarker([local, session], appId)).toEqual({ ok: true, value })
  })

  it("fails closed when a read throws and no storage has a marker", () => {
    const local = makeStorage({}, { getThrows: true })
    const session = makeStorage()
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: false,
      reason: "read",
      message: "get failed"
    })
  })

  it("fails closed when a null read is followed by a throwing read", () => {
    const local = makeStorage()
    const session = makeStorage({}, { getThrows: true })
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: false,
      reason: "read",
      message: "get failed"
    })
  })

  it("fails closed when the two storages disagree", () => {
    const local = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker(marker("local.sqlite3"))
    })
    const session = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker(marker("session.sqlite3"))
    })
    expect(readEvictionMarker([local, session], appId)).toMatchObject({
      ok: false,
      reason: "disagree"
    })
  })

  it("merges two markers that differ only in filesWritten", () => {
    const local = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker({
        ...marker("a.b"),
        filesWritten: false
      })
    })
    const session = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker({
        ...marker("a.b"),
        filesWritten: true
      })
    })
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: true,
      value: { ...marker("a.b"), filesWritten: true }
    })
  })

  it("lets the latest filesChangedAt win over a stale true", () => {
    const local = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker({
        ...marker("a.b"),
        filesWritten: true,
        filesChangedAt: 100
      })
    })
    const session = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker({
        ...marker("a.b"),
        filesWritten: false,
        filesChangedAt: 200
      })
    })
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: true,
      value: { ...marker("a.b"), filesWritten: false, filesChangedAt: 200 }
    })
  })

  it("still fails closed when the markers differ by instance id", () => {
    const local = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker({
        ...marker("a.b"),
        filesWritten: true,
        instanceId: "a"
      })
    })
    const session = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker({
        ...marker("a.b"),
        filesWritten: true,
        instanceId: "b"
      })
    })
    expect(readEvictionMarker([local, session], appId)).toMatchObject({
      ok: false,
      reason: "disagree"
    })
  })

  it("accepts two storages with the same marker", () => {
    const local = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker(marker("a.b"))
    })
    const session = makeStorage({
      [evictionMarkerKey(appId)]: encodeEvictionMarker(marker("a.b"))
    })
    expect(readEvictionMarker([local, session], appId)).toEqual({
      ok: true,
      value: marker("a.b")
    })
  })

  it("writes to both storages", () => {
    const localValues: Record<string, string> = {}
    const sessionValues: Record<string, string> = {}
    const result = writeEvictionMarker(
      [makeStorage(localValues), makeStorage(sessionValues)],
      appId,
      value
    )
    expect(result).toEqual({ wrote: true })
    expect(localValues[evictionMarkerKey(appId)]).toBe(encodeEvictionMarker(value))
    expect(sessionValues[evictionMarkerKey(appId)]).toBe(encodeEvictionMarker(value))
  })

  it("does not warn when one storage write succeeds", () => {
    const sessionValues: Record<string, string> = {}
    const result = writeEvictionMarker(
      [makeStorage({}, { setThrows: true }), makeStorage(sessionValues)],
      appId,
      value
    )
    expect(result).toEqual({ wrote: true })
    expect(sessionValues[evictionMarkerKey(appId)]).toBe(encodeEvictionMarker(value))
  })

  it("does not warn when the second storage write fails", () => {
    const localValues: Record<string, string> = {}
    const result = writeEvictionMarker(
      [makeStorage(localValues), makeStorage({}, { setThrows: true })],
      appId,
      value
    )
    expect(result).toEqual({ wrote: true })
    expect(localValues[evictionMarkerKey(appId)]).toBe(encodeEvictionMarker(value))
  })

  it("warns when every storage write fails", () => {
    const result = writeEvictionMarker(
      [makeStorage({}, { setThrows: true }), makeStorage({}, { setThrows: true })],
      appId,
      value
    )
    expect(result.wrote).toBe(false)
    expect(result.warning).toBe("set failed")
  })
})
