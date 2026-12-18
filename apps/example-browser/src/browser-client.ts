import type { BrowserClient } from "@gettersethya/mira/browser/client"
import {
  browserPglite,
  browserSqliteWasm,
  createBrowserClient
} from "@gettersethya/mira/browser/client"
import { Effect } from "effect"

import { resolveDatabaseName } from "./database-name.js"

const workerUrls = import.meta.glob<string>("./*worker.ts", {
  eager: true,
  query: "?worker&url",
  import: "default"
})

const workerUrl = (name: string) => {
  const url = workerUrls[name]
  if (url === undefined) throw new Error(`the ${name} worker was not emitted`)
  return url
}

const APP_ID_PATTERN = /^[a-z0-9-]{1,32}$/

const positiveInteger = (raw: string | null) => {
  if (raw === null) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export interface DemoConfig {
  readonly preset: "sqlite-wasm" | "pglite"
  readonly memory: boolean
  readonly appId: string
  readonly databaseName: string
  readonly maxUploadBytes: number | undefined
  readonly maxStoreBytes: number | undefined
}

export const readDemoConfig = (search: URLSearchParams): DemoConfig => {
  const appId = search.get("appId")
  return {
    preset: search.get("preset") === "pglite" ? "pglite" : "sqlite-wasm",
    memory: search.get("mode") === "memory",
    appId: appId !== null && APP_ID_PATTERN.test(appId) ? appId : "example-browser",
    databaseName: resolveDatabaseName(search.get("db")),
    maxUploadBytes: positiveInteger(search.get("maxUpload")),
    maxStoreBytes: positiveInteger(search.get("maxStore"))
  }
}

export const createDemoClient = async (config: DemoConfig): Promise<BrowserClient> => {
  const requestWorkerUrl = new URL(
    config.preset === "pglite"
      ? workerUrl("./pglite-request-worker.ts")
      : workerUrl("./request-worker.ts"),
    document.baseURI
  )
  if (config.memory) requestWorkerUrl.searchParams.set("mode", "memory")

  const sqliteWorkerUrl = new URL(workerUrl("./sqlite-worker.ts"), document.baseURI)
  if (!config.memory) sqliteWorkerUrl.searchParams.set("db", config.databaseName)

  const database =
    config.preset === "pglite"
      ? browserPglite(config.memory ? { mode: "memory" } : {})
      : config.memory
        ? undefined
        : browserSqliteWasm({ workerUrl: sqliteWorkerUrl })

  const client = await Effect.runPromise(
    createBrowserClient({
      appId: config.appId,
      databaseName: config.databaseName,
      requestWorkerUrl,
      ...(database === undefined ? {} : { database }),
      ...(config.maxUploadBytes === undefined ? {} : { maxUploadBytes: config.maxUploadBytes }),
      ...(config.maxStoreBytes === undefined ? {} : { maxStoreBytes: config.maxStoreBytes })
    })
  )
  await Effect.runPromise(client.ready)
  return client
}
