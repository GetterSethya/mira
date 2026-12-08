import type { BrowserMiraDatabase, BrowserWorkerInit } from "@gettersethya/mira/browser"
import {
  BrowserPlatform,
  browserSharedTelemetry,
  browserStorage,
  makeBrowserApp,
  Mira
} from "@gettersethya/mira/browser"

import { postRules, Posts, userRules, Users } from "@/collections.js"

export interface ExampleAppInit {
  readonly workerInit: BrowserWorkerInit
  readonly database: BrowserMiraDatabase
}

/** The shared app wiring for the SQLite and PGlite request workers. */
export const createExampleApp = (init: ExampleAppInit) =>
  makeBrowserApp(
    Mira.builder()
      .platform(BrowserPlatform)
      .database(init.database)
      .storage(browserStorage.fromWorker(init.workerInit))
      .collections([Users, Posts])
      .rules([userRules, postRules])
      .telemetry(browserSharedTelemetry())
      .build(),
    init.workerInit
  )
