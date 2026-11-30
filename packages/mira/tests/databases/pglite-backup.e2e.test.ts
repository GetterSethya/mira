import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "@effect/vitest"
import { BaseCollection, Field } from "@gettersethya/mira-client"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { expect } from "vitest"

import { applyRulesToCollections, defineRule, Mira } from "@/app/index.js"
import { backupPglite, restorePglite, verifyPgliteDump } from "@/databases/pglite-backup.js"
import { PgliteDatabase } from "@/databases/pglite.js"
import { NodePlatform } from "@/platforms/node.js"
import { LocalFileStorage } from "@/storage/local-preset.js"

const root = mkdtempSync(join(tmpdir(), "mira-pglite-backup-"))
let sequence = 0
const nextDir = () => {
  sequence += 1
  return join(root, `case-${sequence}`)
}

const Item = BaseCollection.define("pglite_backup_items", {
  title: Field.text({ required: true })
})
const [Items] = applyRulesToCollections(
  [Item],
  [
    defineRule(Item, (R) => ({
      list: R.public(),
      view: R.public(),
      create: R.public(),
      update: R.public(),
      delete: R.public()
    }))
  ]
)

const app = (dataDir: string) =>
  Mira.builder()
    .platform(NodePlatform)
    .database(PgliteDatabase({ dataDir }))
    .storage(LocalFileStorage({ directory: join(root, "uploads") }))
    .collections([Items])
    .migrations({ schemaTable: "pglite_backup_collections", migrationsTable: "pglite_backup_migrations" })
    .build()

const insert = (dataDir: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const ctx = yield* Layer.build(app(dataDir).buildServiceLayer())
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO pglite_backup_items (id, title, created, updated) VALUES ('one', 'before-dump', '2026-11-30T00:00:00.000Z', '2026-11-30T00:00:00.000Z')`
      }).pipe(Effect.provide(ctx))
    })
  )

const read = (dataDir: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const ctx = yield* Layer.build(app(dataDir).buildServiceLayer())
      return yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const rows = yield* sql<{ title: string }>`SELECT title FROM pglite_backup_items`
        return rows[0]?.title
      }).pipe(Effect.provide(ctx))
    })
  )

const enabled = process.env["MIRA_PGLITE_E2E"] === "1"
const describeE2E = enabled ? describe : describe.skip

describeE2E("PGlite backup and restore", () => {
  it.live(
    "round trips rows, metadata, and marker",
    () =>
      Effect.gen(function* () {
        const source = nextDir()
        const target = nextDir()
        const dump = join(root, "dump.gz")
        yield* insert(source)
        const backup = yield* Effect.promise(() => backupPglite({ dataDir: source, outputFile: dump }))
        expect(backup._tag).toBe("ok")
        const verify = yield* Effect.promise(() => verifyPgliteDump(dump))
        expect(verify._tag).toBe("ok")
        const restore = yield* Effect.promise(() => restorePglite({ dumpFile: dump, dataDir: target }))
        if (restore._tag !== "ok") {
          throw new Error(`restore ${restore._tag}: ${restore.reason}: ${restore.message}`)
        }
        expect(yield* read(target)).toBe("before-dump")
      }).pipe(Effect.timeout("180 seconds")),
    240_000
  )
})

process.on("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 10 }))
