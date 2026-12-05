import type { AnyCollectionDef } from "@gettersethya/mira-client"
import type { BrowserMiraDatabase, RuleBinding } from "@gettersethya/mira/browser"
import { BrowserPlatform, browserSharedTelemetry, browserStorage, makeBrowserApp, Mira } from "@gettersethya/mira/browser"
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
  PresetProbe,
  presetProbeRules,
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

class TestBootError extends Data.TaggedError("TestBootError")<{
  readonly message: string
}> {}

export interface ExampleAppInit {
  readonly appId: string
  readonly database: BrowserMiraDatabase
  readonly params: URLSearchParams
  readonly maxStoreBytes: number | undefined
}

/** The shared app wiring for the SQLite and PGlite request workers. */
export const createExampleApp = (init: ExampleAppInit) => {
  if (init.params.get("failBoot") === "1") {
    throw new TestBootError({ message: "Forced boot failure for the eviction smoke." })
  }

  const verifyMode = init.params.get("verify") === "1"
  const selected = verifyMode ? verificationSchema(init.params.get("schema") ?? "") : undefined
  const collections = selected?.collections ?? [Users, Posts, PresetProbe]
  const rules = selected?.rules ?? [userRules, postRules, presetProbeRules]

  return makeBrowserApp(
    Mira.builder()
      .platform(BrowserPlatform)
      .database(init.database)
      .storage(
        browserStorage({
          appId: init.appId,
          durable: init.database.browser.durable,
          ...(init.maxStoreBytes === undefined ? {} : { maxStoreBytes: init.maxStoreBytes })
        })
      )
      .collections(collections)
      .rules(rules)
      .migrations({ allowDestructive: selected?.allowDestructive ?? false })
      .telemetry(browserSharedTelemetry())
      .build(),
    { appId: init.appId }
  )
}
