import type { BrowserClient } from "@gettersethya/mira/browser/client"
import {
  isBrowserDatabaseVersionMismatchError,
  isBrowserEvictionCheckError,
  isBrowserEvictionDetectedError
} from "@gettersethya/mira/browser/client"
import { createMiraClient } from "@gettersethya/mira-client"
import { collectionAdapter } from "@gettersethya/mira-tanstack-adapter"
import { Effect } from "effect"
import { useEffect, useRef, useState } from "react"

import { createDemoClient, type DemoConfig } from "./browser-client.js"
import { Posts, Users } from "./collections.js"

const makeMira = (client: BrowserClient) =>
  createMiraClient(location.origin, { type: "server", transport: client.httpClient }).withCollections(
    { posts: Posts, users: Users },
    { adapter: collectionAdapter }
  )

export type DemoMira = ReturnType<typeof makeMira>

export type BootState =
  | { readonly status: "booting" }
  | {
      readonly status: "ready"
      readonly client: BrowserClient
      readonly mira: DemoMira
      readonly warning: string | undefined
    }
  | {
      readonly status: "evicted" | "version-mismatch" | "check-failed"
      readonly message: string
      readonly reset?: () => Promise<void>
    }
  | { readonly status: "failed"; readonly message: string }

const messageOf = (error: unknown) => {
  if (error instanceof Error) return error.message
  return "Request failed"
}

export const useBoot = (config: DemoConfig) => {
  const [state, setState] = useState<BootState>({ status: "booting" })
  const clientRef = useRef<BrowserClient | undefined>(undefined)

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const client = await createDemoClient(config)
        if (!active) {
          await Effect.runPromise(client.dispose())
          return
        }
        clientRef.current = client
        setState({
          status: "ready",
          client,
          mira: makeMira(client),
          warning: client.storageWarning
        })
      } catch (error) {
        if (!active) return
        if (isBrowserEvictionDetectedError(error)) {
          setState({
            status: "evicted",
            message: error.message,
            reset: () => Effect.runPromise(error.reset())
          })
          return
        }
        if (isBrowserDatabaseVersionMismatchError(error)) {
          setState({
            status: "version-mismatch",
            message: error.message,
            reset: () => Effect.runPromise(error.reset())
          })
          return
        }
        if (isBrowserEvictionCheckError(error)) {
          setState({ status: "check-failed", message: error.message })
          return
        }
        setState({ status: "failed", message: messageOf(error) })
      }
    })()

    return () => {
      active = false
      const current = clientRef.current
      if (current !== undefined) void Effect.runPromise(current.dispose())
    }
  }, [config])

  return state
}
