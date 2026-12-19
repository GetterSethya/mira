import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import {
  EmailTemplateCollectionError,
  isMiraBuilderError,
  isMiraStartupError,
  MiraStartupErrorSchema,
  PgliteCloseError,
  PgliteConfigError,
  PgliteDataDirLockedError,
  PgliteDatabase,
  TelemetryConfigError,
  forceUnlockPglite
} from "@/index.js"
import type {
  ForceUnlockResult,
  PgliteDatabaseConfig,
  PgliteDatabasePreset,
  PgliteLockHolder
} from "@/index.js"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { expect } from "vitest"

describe("PGlite public entry", () => {
  it("exports the PGlite surface from the root entry", () => {
    for (const value of [
      PgliteDatabase,
      PgliteConfigError,
      PgliteDataDirLockedError,
      PgliteCloseError,
      TelemetryConfigError,
      EmailTemplateCollectionError,
      isMiraStartupError,
      isMiraBuilderError,
      forceUnlockPglite
    ]) {
      expect(typeof value).toBe("function")
    }
    expect(MiraStartupErrorSchema).toBeDefined()

    const config: PgliteDatabaseConfig = { dataDir: "memory://" }
    const preset: PgliteDatabasePreset = PgliteDatabase(config)
    expect(preset.layer).toBeDefined()
    expect(preset.supportsDedicatedTelemetry).toBe(true)
    const holder: PgliteLockHolder = {
      pid: 1,
      host: "local",
      instanceId: "test",
      acquiredAt: "2026-11-30T00:00:00.000Z"
    }
    const unlocked: ForceUnlockResult = { lockPath: "/tmp/x.lock", movedTo: "/tmp/x.lock.old", holder }
    expect(unlocked.holder?.instanceId).toBe("test")
  })

  it("rejects invalid config synchronously", () => {
    expect(() => PgliteDatabase({ lockTimeoutMs: 0 })).toThrow(PgliteConfigError)
    expect(() => PgliteDatabase({ statementTimeoutMs: -1 })).toThrow(PgliteConfigError)
  })

  it("does not expose a ./pglite subpath", () => {
    const manifest = Schema.decodeSync(
      Schema.fromJsonString(
        Schema.Struct({
          exports: Schema.Record(Schema.String, Schema.Unknown)
        })
      )
    )(readFileSync(join(process.cwd(), "package.json"), "utf8"))
    expect("./pglite" in manifest.exports).toBe(false)
  })

  it.live("builds a memory layer and runs SELECT 1", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const rows = yield* sql<{ readonly n: number }>`SELECT 1 AS n`
      expect(rows[0]?.n).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(PgliteDatabase({}).layer)))
})
