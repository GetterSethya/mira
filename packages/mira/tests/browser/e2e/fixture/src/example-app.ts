import type { AnyCollectionDef } from "@gettersethya/mira-client"
import type { BrowserApp, BrowserMiraDatabase, BrowserWorkerInit, RuleBinding } from "@gettersethya/mira/browser"
import { BrowserPlatform, browserSharedTelemetry, browserStorage, makeBrowserApp, Mira } from "@gettersethya/mira/browser"
import { Data, Effect } from "effect"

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
} from "./collections.js"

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
  readonly workerInit: BrowserWorkerInit
  readonly database: BrowserMiraDatabase
  readonly params: URLSearchParams
}

const QUOTA_BODY =
  '{"error":"insufficient_storage","reason":"The database storage quota was exceeded.","quota":true}'

/**
 * Test-only wrapper for the eviction smoke. It answers a post create with the
 * same 507 `insufficient_storage` response that `catchCollectionErrors`
 * produces for a quota-shaped `SqlError`, so the page proves the real response
 * path and the typed client mapping.
 */
const withQuotaResponse = (app: BrowserApp): BrowserApp => ({
  appId: app.appId,
  databaseKind: app.databaseKind,
  ...(app.hasFiles === undefined ? {} : { hasFiles: app.hasFiles }),
  ...(app.filesPresent === undefined ? {} : { filesPresent: app.filesPresent }),
  ...(app.filesRevision === undefined ? {} : { filesRevision: app.filesRevision }),
  start: () => app.start(),
  get ready() {
    return app.ready
  },
  fetch: (request) =>
    request.method === "POST" &&
    new URL(request.url).pathname === "/api/collections/posts"
      ? Effect.succeed(
          new Response(QUOTA_BODY, {
            status: 507,
            headers: { "content-type": "application/json" }
          })
        )
      : app.fetch(request),
  dispose: () => app.dispose(),
  clearFiles: () => app.clearFiles(),
  telemetry: app.telemetry
})

/** The shared app wiring for the SQLite and PGlite request workers. */
export const createExampleApp = (init: ExampleAppInit) => {
  if (init.params.get("failBoot") === "1") {
    throw new TestBootError({ message: "Forced boot failure for the eviction smoke." })
  }

  const verifyMode = init.params.get("verify") === "1"
  const selected = verifyMode ? verificationSchema(init.params.get("schema") ?? "") : undefined
  const collections = selected?.collections ?? [Users, Posts, PresetProbe]
  const rules = selected?.rules ?? [userRules, postRules, presetProbeRules]

  const app = makeBrowserApp(
    Mira.builder()
      .platform(BrowserPlatform)
      .database(init.database)
      .storage(browserStorage.fromWorker(init.workerInit))
      .collections(collections)
      .rules(rules)
      .migrations({ allowDestructive: selected?.allowDestructive ?? false })
      .telemetry(browserSharedTelemetry())
      .build(),
    init.workerInit
  )
  return init.params.get("quotaFail") === "1" ? withQuotaResponse(app) : app
}
