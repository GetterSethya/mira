import { readdirSync, realpathSync, renameSync } from "node:fs"
import { hostname } from "node:os"

import { PGlite } from "@electric-sql/pglite"
import { PgliteClient } from "@effect/sql-pglite"
import { Effect, Exit, Layer } from "effect"

import type { DatabaseServices, MiraDatabase } from "@/app/types.js"
import { Dialect } from "@/dialect/dialect.js"
import { postgresDialect } from "@/dialect/dialect-postgres.js"
import { applyStatementTimeout } from "./pragmas.js"
import { pgliteParsers } from "./pglite-int8.js"
import {
  pgliteMarkerPath,
  quarantinePgliteMarker,
  readPgliteMarker,
  readPglitePgVersion,
  resolveMiraVersion,
  resolvePgliteEngineVersion,
  writePgliteMarker,
  type PgliteMarker
} from "./pglite-version.js"
import {
  acquirePgliteLockEffect,
  filesystemKind,
  forceUnlockPglite,
  parsePgliteDataDir,
  PgliteConfigError,
  releasePgliteLock,
  resolvePgliteDataDir,
  type PgliteConfigErrorReason,
  type PgliteLockHolder,
  type PgliteLockPayload,
  type ForceUnlockResult
} from "./pglite-lock.js"

type PgliteClientService = PgliteClient.PgliteClient

export interface PgliteDatabaseConfig {
  readonly dataDir?: string | undefined
  readonly username?: string | undefined
  readonly database?: string | undefined
  readonly relaxedDurability?: boolean | undefined
  readonly migrateAtStartup?: boolean | undefined
  readonly lockTimeoutMs?: number | undefined
  readonly pendingGraceMs?: number | undefined
  readonly closeTimeoutMs?: number | undefined
  readonly instanceId?: string | undefined
  readonly recoverStaleLock?: "never" | "same-instance" | undefined
  readonly statementTimeoutMs?: number | undefined
  readonly allowUnsafeFilesystem?: boolean | undefined
  readonly allowVersionMismatch?: boolean | undefined
  readonly allowUnmarkedAdopt?: boolean | undefined
}

export interface PgliteDatabasePreset extends MiraDatabase {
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
  const fail = (message: string): never => {
    throw PgliteConfigError.new(message, { reason: "option" })
  }
  if (config.dataDir !== undefined && typeof config.dataDir !== "string") {
    fail("dataDir must be a string")
  }
  if (config.username !== undefined && typeof config.username !== "string") {
    fail("username must be a string")
  }
  if (config.database !== undefined && typeof config.database !== "string") {
    fail("database must be a string")
  }
  if (config.lockTimeoutMs !== undefined && !isPositiveSafeInteger(config.lockTimeoutMs)) {
    fail("lockTimeoutMs must be a positive integer")
  }
  if (config.pendingGraceMs !== undefined && !isPositiveSafeInteger(config.pendingGraceMs)) {
    fail("pendingGraceMs must be a positive integer")
  }
  if (config.closeTimeoutMs !== undefined && !isPositiveSafeInteger(config.closeTimeoutMs)) {
    fail("closeTimeoutMs must be a positive integer")
  }
  if (
    config.statementTimeoutMs !== undefined &&
    (!Number.isSafeInteger(config.statementTimeoutMs) || config.statementTimeoutMs < 0)
  ) {
    fail("statementTimeoutMs must be zero or a positive integer")
  }
  if (config.instanceId !== undefined) {
    if (typeof config.instanceId !== "string") {
      fail("instanceId must be a string")
    }
    const trimmed = config.instanceId.trim()
    if (trimmed.length === 0 || trimmed.length > 256) {
      fail("instanceId must be between 1 and 256 characters")
    }
  }
  if (
    config.recoverStaleLock !== undefined &&
    config.recoverStaleLock !== "never" &&
    config.recoverStaleLock !== "same-instance"
  ) {
    fail('recoverStaleLock must be "never" or "same-instance"')
  }
  if (config.allowVersionMismatch !== undefined && typeof config.allowVersionMismatch !== "boolean") {
    fail("allowVersionMismatch must be a boolean")
  }
  if (config.allowUnmarkedAdopt !== undefined && typeof config.allowUnmarkedAdopt !== "boolean") {
    fail("allowUnmarkedAdopt must be a boolean")
  }
}

/**
 * Resolves `true` when the close promise settles before the timeout, `false`
 * when it rejects or the timeout wins first. The timeout is an Effect sleep, so
 * a test clock can drive it.
 */
export const settlePgliteClose = (
  close: () => Promise<void>,
  timeoutMs: number
): Effect.Effect<boolean> =>
  Effect.race(
    Effect.tryPromise({ try: close, catch: () => false }).pipe(
      Effect.exit,
      Effect.map(Exit.isSuccess)
    ),
    Effect.sleep(timeoutMs).pipe(Effect.as(false))
  )

const closePglite = (
  pg: PGlite,
  timeoutMs: number,
  tracker: PgliteCloseTracker,
  lockPath: string,
  dataDir: string
) =>
  Effect.gen(function* () {
    if (tracker.current !== "none") return
    const closed = yield* settlePgliteClose(() => pg.close(), timeoutMs)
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

const failConfig = (message: string, cause?: unknown, reason?: PgliteConfigErrorReason) =>
  Effect.die(
    PgliteConfigError.new(message, {
      ...(cause === undefined ? {} : { cause }),
      ...(reason === undefined ? {} : { reason })
    })
  )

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
    const version = rows[0]?.version
    if (version === undefined || version.length === 0) {
      return yield* failConfig("PGlite did not report a PostgreSQL version")
    }
    yield* Effect.logInfo(`[mira:pglite] PostgreSQL ${version} ready`)
    return version
  })

interface MarkerPlan {
  readonly shouldWrite: boolean
  readonly createdAt: string
  readonly unmarked: boolean
  readonly previous: PgliteMarker | undefined
}

const markerMajor = (value: string) => Number.parseInt(value.split(".")[0] ?? "", 10)

const preflightMarker = (dataDir: string, config: PgliteDatabaseConfig) =>
  Effect.gen(function* () {
    const engineVersion = resolvePgliteEngineVersion()
    const existing = readPgliteMarker(dataDir)
    const pgVersion = readPglitePgVersion(dataDir)

    if (existing.ok) {
      const marker = existing.marker
      if (marker.pending === true) {
        return yield* failConfig(
          `PGlite version marker at ${pgliteMarkerPath(dataDir)} is pending. Start the app once to finalize it, or remove the marker after confirming the directory.`,
          undefined,
          "marker"
        )
      }
      const installedEngine = engineVersion ?? "unknown"
      const sameEngineFamily =
        marker.engineVersion !== "unknown" &&
        installedEngine !== "unknown" &&
        marker.engineVersion.split(".").slice(0, 2).join(".") ===
          installedEngine.split(".").slice(0, 2).join(".")
      const pgMajor = markerMajor(marker.pgVersion)
      const postgresMajor = markerMajor(marker.postgresVersion)
      const compatible =
        sameEngineFamily &&
        pgVersion !== undefined &&
        markerMajor(pgVersion) === pgMajor &&
        pgMajor === postgresMajor
      const patchDrift = compatible && installedEngine !== marker.engineVersion
      if (!compatible && config.allowVersionMismatch !== true) {
        return yield* failConfig(
          `PGlite data directory ${dataDir} was written by ${marker.engineVersion} / PostgreSQL ${marker.postgresVersion} (PG_VERSION ${marker.pgVersion}); installed engine is ${installedEngine} / PG_VERSION ${pgVersion ?? "missing"}. Set allowVersionMismatch only for a same-major recovery.`,
          undefined,
          "marker"
        )
      }
      if (!compatible || patchDrift) {
        const preserved = `${pgliteMarkerPath(dataDir)}.pre-${marker.engineVersion}-${Date.now()}`
        yield* Effect.try({
          try: () => renameSync(pgliteMarkerPath(dataDir), preserved),
          catch: (error) =>
            PgliteConfigError.new(`cannot preserve the previous PGlite marker at ${preserved}`, {
              reason: "marker",
              cause: error
            })
        }).pipe(Effect.orDie)
      }
      return {
        shouldWrite: !compatible || patchDrift,
        createdAt: compatible && !patchDrift ? marker.createdAt : new Date().toISOString(),
        unmarked: false,
        previous: compatible && !patchDrift ? undefined : marker
      }
    }

    if (existing.issue === "unparseable" || existing.issue === "unsupported-version" || existing.issue === "engine-mismatch") {
      quarantinePgliteMarker(dataDir)
      return yield* failConfig(
        `PGlite version marker at ${pgliteMarkerPath(dataDir)} is not readable. It was moved aside; restore it or remove the directory only after confirming the data.`,
        undefined,
        "marker"
      )
    }

    if (pgVersion !== undefined) {
      if (config.allowUnmarkedAdopt !== true) {
        return yield* failConfig(
          `PGlite data directory ${dataDir} has PG_VERSION but no Mira marker. Set allowUnmarkedAdopt: true once to adopt an existing directory.`,
          undefined,
          "marker"
        )
      }
      return {
        shouldWrite: true,
        createdAt: new Date().toISOString(),
        unmarked: true,
        previous: undefined
      }
    }

    const entries = yield* Effect.try({
      try: () => readdirSync(dataDir),
      catch: (error) =>
        PgliteConfigError.new(`cannot inspect PGlite data directory ${dataDir}`, {
          reason: "marker",
          cause: error
        })
    }).pipe(Effect.orDie)
    if (entries.length > 0) {
      return yield* failConfig(
        `PGlite data directory ${dataDir} is not empty but has no PG_VERSION or Mira marker; refusing to initialize over unrelated files`,
        undefined,
        "marker"
      )
    }
    return {
      shouldWrite: true,
      createdAt: new Date().toISOString(),
      unmarked: false,
      previous: undefined
    }
  })

const finalizeMarker = (
  dataDir: string,
  plan: MarkerPlan,
  postgresVersion: string,
  config: PgliteDatabaseConfig
) =>
  Effect.gen(function* () {
    if (!plan.shouldWrite) return
    const pgVersion = readPglitePgVersion(dataDir) ?? postgresVersion
    if (markerMajor(pgVersion) !== markerMajor(postgresVersion) && config.allowVersionMismatch !== true) {
      return yield* failConfig(
        `PGlite PG_VERSION ${pgVersion} does not match the running PostgreSQL ${postgresVersion}`,
        undefined,
        "marker"
      )
    }
    yield* Effect.sync(() =>
      writePgliteMarker(dataDir, {
        engineVersion: resolvePgliteEngineVersion() ?? "unknown",
        postgresVersion,
        pgVersion,
        miraVersion: resolveMiraVersion(),
        createdAt: plan.createdAt,
        ...(plan.unmarked ? { unmarked: true, adoptedAt: new Date().toISOString() } : {})
      })
    )
  })

const makeLayer = (
  config: PgliteDatabaseConfig,
  memory: boolean
): Layer.Layer<DatabaseServices | PgliteClientService, never, never> => {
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
          PGlite.create({
            dataDir: "memory://",
            parsers: pgliteParsers,
            ...(config.username === undefined ? {} : { username: config.username }),
            ...(config.database === undefined ? {} : { database: config.database }),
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
      const client = yield* PgliteClient.fromClient({ liveClient: pg })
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
        `PGlite dataDir ${resolved.operationalPath} is on a ${kind} filesystem. Use allowUnsafeFilesystem only for development, or move the directory to a local filesystem.`,
        undefined,
        "filesystem"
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

    const markerPlan = yield* preflightMarker(resolved.operationalPath, config)

    const pg = yield* Effect.acquireRelease(
      Effect.promise(() =>
        PGlite.create({
          dataDir: resolved.operationalPath,
          parsers: pgliteParsers,
          ...(config.username === undefined ? {} : { username: config.username }),
          ...(config.database === undefined ? {} : { database: config.database }),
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

    const client = yield* PgliteClient.fromClient({ liveClient: pg })
    const postgresVersion = yield* prepare(client, config, resolved.lockKey)
    yield* finalizeMarker(resolved.operationalPath, markerPlan, postgresVersion, config)
    return client
  })

  return PgliteClient.layerFrom(acquire).pipe(
    Layer.merge(Layer.succeed(Dialect, postgresDialect)),
    Layer.orDie
  )
}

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
