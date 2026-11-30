import { realpathSync } from "node:fs"
import { hostname } from "node:os"

import type { PgliteClient as PgliteClientModule } from "@effect/sql-pglite"
import type { PGlite } from "@electric-sql/pglite"
import { Effect, Layer } from "effect"

import type { DatabaseServices, MiraDatabase } from "@/app/types.js"
import { Dialect } from "@/dialect/dialect.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"
import { applyStatementTimeout } from "./pragmas.js"
import {
  acquirePgliteLockEffect,
  filesystemKind,
  forceUnlockPglite,
  parsePgliteDataDir,
  PgliteConfigError,
  releasePgliteLock,
  resolvePgliteDataDir,
  type PgliteLockHolder,
  type PgliteLockPayload,
  type ForceUnlockResult
} from "./pglite-lock.js"

type PgliteClientService = PgliteClientModule.PgliteClient

export interface PgliteDatabaseConfig {
  readonly dataDir?: string | undefined
  readonly relaxedDurability?: boolean | undefined
  readonly migrateAtStartup?: boolean | undefined
  readonly lockTimeoutMs?: number | undefined
  readonly pendingGraceMs?: number | undefined
  readonly closeTimeoutMs?: number | undefined
  readonly instanceId?: string | undefined
  readonly recoverStaleLock?: "never" | "same-instance" | undefined
  readonly statementTimeoutMs?: number | undefined
  readonly allowUnsafeFilesystem?: boolean | undefined
}

export interface PgliteDatabasePreset extends MiraDatabase {
  readonly layer: Layer.Layer<DatabaseServices | PgliteClientService, never, never>
  readonly supportsDedicatedTelemetry: boolean
}

export class PgliteCloseError extends Error {
  readonly _tag = "PgliteCloseError"
  readonly lockPath: string
  readonly unlockCommand: string

  constructor(lockPath: string, dataDir: string, options?: { readonly cause?: unknown }) {
    const unlockCommand = `mira-pglite-unlock "${dataDir}" --force`
    super(
      `PGlite did not close within the configured timeout. The lock at ${lockPath} is kept. Confirm the process is gone, then run: ${unlockCommand}`,
      options
    )
    this.name = "PgliteCloseError"
    this.lockPath = lockPath
    this.unlockCommand = unlockCommand
  }
}

type PgliteCloseState = "none" | "closed" | "failed"

interface PgliteCloseTracker {
  current: PgliteCloseState
}

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0

const validate = (config: PgliteDatabaseConfig) => {
  if (config.dataDir !== undefined && typeof config.dataDir !== "string") {
    throw new PgliteConfigError("dataDir must be a string")
  }
  if (config.lockTimeoutMs !== undefined && !isPositiveSafeInteger(config.lockTimeoutMs)) {
    throw new PgliteConfigError("lockTimeoutMs must be a positive integer")
  }
  if (config.pendingGraceMs !== undefined && !isPositiveSafeInteger(config.pendingGraceMs)) {
    throw new PgliteConfigError("pendingGraceMs must be a positive integer")
  }
  if (config.closeTimeoutMs !== undefined && !isPositiveSafeInteger(config.closeTimeoutMs)) {
    throw new PgliteConfigError("closeTimeoutMs must be a positive integer")
  }
  if (
    config.statementTimeoutMs !== undefined &&
    (!Number.isSafeInteger(config.statementTimeoutMs) || config.statementTimeoutMs < 0)
  ) {
    throw new PgliteConfigError("statementTimeoutMs must be zero or a positive integer")
  }
  if (config.instanceId !== undefined) {
    if (typeof config.instanceId !== "string") {
      throw new PgliteConfigError("instanceId must be a string")
    }
    const trimmed = config.instanceId.trim()
    if (trimmed.length === 0 || trimmed.length > 256) {
      throw new PgliteConfigError("instanceId must be between 1 and 256 characters")
    }
  }
  if (
    config.recoverStaleLock !== undefined &&
    config.recoverStaleLock !== "never" &&
    config.recoverStaleLock !== "same-instance"
  ) {
    throw new PgliteConfigError('recoverStaleLock must be "never" or "same-instance"')
  }
}

const loadDrivers = () =>
  Promise.all([import("@electric-sql/pglite"), import("@effect/sql-pglite")])

export const settlePgliteClose = (close: () => Promise<void>, timeoutMs: number) =>
  new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (closed: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(closed)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    try {
      close().then(
        () => finish(true),
        () => finish(false)
      )
    } catch {
      finish(false)
    }
  })

const closePglite = (
  pg: PGlite,
  timeoutMs: number,
  tracker: PgliteCloseTracker,
  lockPath: string,
  dataDir: string
) =>
  Effect.gen(function* () {
    if (tracker.current !== "none") return
    const closed = yield* Effect.promise(() => settlePgliteClose(() => pg.close(), timeoutMs))
    if (closed) {
      tracker.current = "closed"
      return
    }
    yield* Effect.sleep(50)
    if (pg.closed) {
      tracker.current = "closed"
      return
    }
    tracker.current = "failed"
    const error = new PgliteCloseError(lockPath, dataDir)
    yield* Effect.logError(error.message)
  })

const releaseAfterClose = (
  lockPath: string,
  holder: PgliteLockPayload,
  tracker: PgliteCloseTracker
) =>
  Effect.gen(function* () {
    if (tracker.current === "failed") {
      yield* Effect.logError(
        `[mira:pglite] keeping the lock at ${lockPath} because PGlite did not close`
      )
      return
    }
    const result = releasePgliteLock(lockPath, holder)
    if (result === "mismatch" || result === "failed") {
      yield* Effect.logWarning(
        `[mira:pglite] lock release at ${lockPath} returned ${result}; another process may own it`
      )
    }
  })

const failConfig = (message: string, cause?: unknown) =>
  Effect.die(new PgliteConfigError(message, cause === undefined ? undefined : { cause }))

const prepare = (
  client: PgliteClientService,
  config: PgliteDatabaseConfig,
  expectedLockKey: string | undefined
) =>
  Effect.gen(function* () {
    if (expectedLockKey !== undefined) {
      const accessor: unknown = client.pglite
      if (typeof accessor !== "object" || accessor === null || !("dataDir" in accessor)) {
        return yield* failConfig("PGlite did not expose a dataDir accessor")
      }
      const dataDir = accessor.dataDir
      if (typeof dataDir !== "string") {
        return yield* failConfig("PGlite dataDir accessor is not a string")
      }
      const actual = realpathSync.native(dataDir)
      const folded = process.platform === "win32" ? actual.toLowerCase() : actual
      if (folded !== expectedLockKey) {
        return yield* failConfig(
          `PGlite opened ${folded} but the locked directory is ${expectedLockKey}`
        )
      }
    }

    yield* client`SELECT 1`

    if (config.statementTimeoutMs !== undefined && config.statementTimeoutMs !== 0) {
      yield* applyStatementTimeout(client, config.statementTimeoutMs)
    }

    const rows = yield* client<{ readonly version: string }>`
      SELECT current_setting('server_version') AS version
    `
    yield* Effect.logInfo(
      `[mira:pglite] PostgreSQL ${rows[0]?.version ?? "unknown"} ready`
    )
  })

const makeLayer = (
  config: PgliteDatabaseConfig,
  memory: boolean
): Layer.Layer<DatabaseServices | PgliteClientService, never, never> =>
  Layer.unwrap(
    Effect.promise(loadDrivers).pipe(
      Effect.catchCause((cause) =>
        failConfig(
          "Install @electric-sql/pglite and @effect/sql-pglite: pnpm add @electric-sql/pglite @effect/sql-pglite, or bun add @electric-sql/pglite @effect/sql-pglite",
          cause
        )
      ),
      Effect.map(([pglite, sql]) => {
        const acquire = Effect.gen(function* () {
          const closeTimeoutMs = config.closeTimeoutMs ?? 10_000
          const tracker: PgliteCloseTracker = { current: "none" }

          if (memory) {
            if (config.dataDir === undefined || config.dataDir === "") {
              yield* Effect.logWarning(
                "[mira:pglite] no dataDir configured; using an in-memory database that will not survive the process"
              )
            }
            const pg = yield* Effect.acquireRelease(
              Effect.promise(() =>
                pglite.PGlite.create({
                  dataDir: "memory://",
                  ...(config.relaxedDurability === undefined
                    ? {}
                    : { relaxedDurability: config.relaxedDurability })
                })
              ).pipe(
                Effect.catchCause((cause) =>
                  failConfig("PGlite failed to start in memory", cause)
                )
              ),
              (instance) => closePglite(instance, closeTimeoutMs, tracker, "memory://", "memory://")
            )
            const client = yield* sql.PgliteClient.fromClient({ liveClient: pg })
            yield* prepare(client, config, undefined)
            return client
          }

          const parsed = parsePgliteDataDir(config.dataDir)
          if (parsed.kind !== "file") {
            return yield* failConfig("internal error: file-backed layer received a memory dataDir")
          }
          const resolved = resolvePgliteDataDir(parsed.path)
          const kind = filesystemKind(resolved.operationalPath)
          if (kind !== "local" && config.allowUnsafeFilesystem !== true) {
            return yield* failConfig(
              `PGlite dataDir ${resolved.operationalPath} is on a ${kind} filesystem. Use allowUnsafeFilesystem only for development, or move the directory to a local filesystem.`
            )
          }

          yield* Effect.acquireRelease(
            acquirePgliteLockEffect(resolved.lockPath, resolved.lockKey, {
              instanceId: config.instanceId ?? hostname(),
              filesystem: kind,
              recoverStaleLock: config.recoverStaleLock ?? "never",
              pendingGraceMs: config.pendingGraceMs ?? 10_000,
              lockTimeoutMs: config.lockTimeoutMs ?? 30_000
            }),
            (holder) => releaseAfterClose(resolved.lockPath, holder, tracker)
          )

          const pg = yield* Effect.acquireRelease(
            Effect.promise(() =>
              pglite.PGlite.create({
                dataDir: resolved.operationalPath,
                ...(config.relaxedDurability === undefined
                  ? {}
                  : { relaxedDurability: config.relaxedDurability })
              })
            ).pipe(
              Effect.catchCause((cause) =>
                failConfig(`PGlite failed to start at ${resolved.operationalPath}`, cause)
              )
            ),
            (instance) =>
              closePglite(
                instance,
                closeTimeoutMs,
                tracker,
                resolved.lockPath,
                resolved.operationalPath
              )
          )

          const client = yield* sql.PgliteClient.fromClient({ liveClient: pg })
          yield* prepare(client, config, resolved.lockKey)
          return client
        })

        return sql.PgliteClient.layerFrom(acquire).pipe(
          Layer.merge(Layer.succeed(Dialect, postgresDialect)),
          Layer.orDie
        )
      })
    )
  )

export const PgliteDatabase = (config: PgliteDatabaseConfig = {}): PgliteDatabasePreset => {
  validate(config)
  const parsed = parsePgliteDataDir(config.dataDir)
  const memory = parsed.kind === "memory"

  return {
    layer: makeLayer(config, memory),
    supportsDedicatedTelemetry: memory,
    ...(config.migrateAtStartup === false ? { migrateAtStartup: false } : {})
  }
}

export { forceUnlockPglite }
export type { ForceUnlockResult, PgliteLockHolder }
