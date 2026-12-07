import { describe, expect, it } from "vitest"

import {
  assertAppId,
  assertDatabaseName,
  evictionMarkerKey,
  fileNamespace,
  pgliteIdbName,
  pgliteResetPlan,
  resetPlan
} from "@/storage/paths.js"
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
