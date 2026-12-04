import type { AnyCollectionDef } from "@gettersethya/mira-client"
import type { RuleBinding } from "@gettersethya/mira/browser"
import type { WorkerScope } from "@gettersethya/mira/browser"
import { createBrowserApp, startRequestWorker } from "@gettersethya/mira/browser"
import { Data } from "effect"

import {
  ColumnProbe,
  columnProbeRules,
  IndexProbe,
  indexProbeRules,
  JournalProbe,
  journalProbeRules,
  postRules,
  Posts,
  PublishedItems,
  publishedItemsRules,
  RebuildItemsBroken,
  RebuildItemsV1,
  RebuildItemsV2,
  rebuildItemRules,
  ScratchProbe,
  scratchProbeRules,
  SequenceProbe,
  sequenceProbeRules,
  StoredSchemaProbe,
  storedSchemaProbeRules,
  userRules,
  Users
} from "@/collections.js"

interface ExampleWorkerScope extends WorkerScope {
  readonly location: { readonly search: string }
}

declare const self: ExampleWorkerScope

const params = new URLSearchParams(self.location.search)

// The page omits the SQLite worker in memory mode, so a missing port already
// means memory. The explicit marker also covers a page that starts the SQLite
// worker URL without a transferred port during local debugging.
const forcedMemory = params.get("mode") === "memory"
const verifyMode = params.get("verify") === "1"

interface VerificationSchema {
  readonly collections: ReadonlyArray<AnyCollectionDef>
  readonly rules: ReadonlyArray<RuleBinding>
  readonly allowDestructive: boolean
}

/**
 * The rebuild check swaps the collection set through the request worker URL.
 * The normal demo path is unchanged when `schema` is absent or unknown.
 */
const verificationSchema = (schema: string): VerificationSchema | undefined => {
  const item =
    schema === "v1" ? RebuildItemsV1 : schema === "v2" ? RebuildItemsV2 : schema === "broken" ? RebuildItemsBroken : undefined
  if (item === undefined) return undefined
  return {
    collections: [
      item,
      PublishedItems,
      JournalProbe,
      IndexProbe,
      ColumnProbe,
      SequenceProbe,
      ScratchProbe,
      StoredSchemaProbe
    ],
    rules: [
      rebuildItemRules,
      publishedItemsRules,
      journalProbeRules,
      indexProbeRules,
      columnProbeRules,
      sequenceProbeRules,
      scratchProbeRules,
      storedSchemaProbeRules
    ],
    allowDestructive: schema !== "v1"
  }
}

const selected = verifyMode ? verificationSchema(params.get("schema") ?? "") : undefined
const collections = selected?.collections ?? [Users, Posts]
const rules = selected?.rules ?? [userRules, postRules]

class TestBootError extends Data.TaggedError("TestBootError")<{
  readonly message: string
}> {}

startRequestWorker(self, {
  createApp: ({ appId, port, maxUploadBytes, maxStoreBytes }) => {
    if (params.get("failBoot") === "1") {
      throw new TestBootError({ message: "Forced boot failure for the eviction smoke." })
    }
    return createBrowserApp({
      appId,
      auth: selected === undefined ? "bearer" : "off",
      database:
        forcedMemory || port === undefined
          ? { mode: "memory" }
          : { mode: "opfs", worker: port },
      collections,
      rules,
      migrations: { allowDestructive: selected?.allowDestructive ?? false },
      telemetry: { mode: "shared" },
      ...(maxUploadBytes === undefined ? {} : { maxUploadBytes }),
      ...(maxStoreBytes === undefined ? {} : { maxStoreBytes })
    })
  }
})
