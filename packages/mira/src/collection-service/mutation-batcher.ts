import type { AnyCollectionDef } from "@gettersethya/mira-client"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Equal,
  Exit,
  Fiber,
  Layer,
  Match,
  Option,
  Queue,
  Ref,
  Result,
  Semaphore
} from "effect"
import { SqlClient } from "effect/sql"
import type { SqlError } from "effect/sql"
import { isSqlError } from "effect/sql/SqlError"

import { Dialect } from "@/dialect/dialect.js"
import type { TransactionProbeStrategy, TransactionProbeVerdict } from "@/dialect/dialect.js"
import type { StartupCheck } from "@/errors/startup.js"
import { BatchMutationConfigError, runStartupCheck } from "@/errors/startup.js"
import type { RepoRecord } from "@/repository/types.js"
import { annotateCurrentSpanWhenEnabled, withSpanWhenEnabled } from "@/telemetry/span.js"

import type { BatchOperation, CollectionError } from "./errors.js"
import {
  BatchMutationClosedError,
  BatchMutationConflictError,
  BatchMutationNestedTransactionError,
  BatchMutationQueueFullError,
  BatchMutationTimeoutError
} from "./errors.js"

/**
 * Opt-in configuration for transparent server-side create batching.
 *
 * The batcher merges concurrent `CollectionService.create` inserts into one
 * SQLite transaction: each request still validates, checks rules and hashes
 * passwords in its own fiber, only the insert is queued and committed together.
 *
 * Batching is **off by default**. It trades a small fixed latency
 * (`windowMs`, `0` by default) at low concurrency for fewer commits (and
 * therefore fewer fsyncs) under load. It also widens the "row committed,
 * response not delivered" window, so a client that blindly retries a timed-out
 * create can duplicate a row — there is no idempotency key.
 *
 * @example
 * Mira.builder()
 *   // ... required steps
 *   .batchMutation({ create: { windowMs: 2, maxBatchSize: 100 } })
 */
export interface MiraBatchOperationConfig {
  /** Master switch for this operation. Defaults to `true` when the operation is present. */
  readonly enabled?: boolean
  /** How long the flusher waits for more entries after the first one. Defaults to `0`. */
  readonly windowMs?: number
  /** Upper bound on records per flush (including the first entry). Defaults to `100`. */
  readonly maxBatchSize?: number
  /** Upper bound on queued entries. Defaults to `1_000`. */
  readonly maxQueueSize?: number
  /** Upper bound on queued payload bytes. Defaults to 32 MiB. */
  readonly maxQueueBytes?: number
  /** How long a request waits for its mutation before failing with a 503. Defaults to `10_000`. */
  readonly submitTimeoutMs?: number
}

export interface MiraBatchMutationConfig {
  /** Shared defaults applied to every operation, overridden per operation. */
  readonly windowMs?: number
  readonly maxBatchSize?: number
  readonly maxQueueSize?: number
  readonly maxQueueBytes?: number
  readonly submitTimeoutMs?: number
  /** Create batching. Present means enabled unless `enabled: false` is set. */
  readonly create?: MiraBatchOperationConfig
  /** Update batching. Present means enabled unless `enabled: false` is set. */
  readonly update?: MiraBatchOperationConfig
  /** Delete batching. Present means enabled unless `enabled: false` is set. */
  readonly delete?: MiraBatchOperationConfig
}

/** The only per-operation value retained after resolution. Shared bounds live on `queue`. */
export interface ResolvedBatchOperationConfig {
  readonly submitTimeoutMs: number
}

/** Effective bounds for the one shared FIFO queue. */
export interface ResolvedBatchQueueConfig {
  readonly windowMs: number
  readonly maxBatchSize: number
  readonly maxQueueSize: number
  readonly maxQueueBytes: number
  readonly submitTimeoutMs: number
}

export interface ResolvedBatchMutationConfig {
  readonly queue: ResolvedBatchQueueConfig | null
  readonly create: ResolvedBatchOperationConfig | null
  readonly update: ResolvedBatchOperationConfig | null
  readonly delete: ResolvedBatchOperationConfig | null
}

const DEFAULT_WINDOW_MS = 0
const DEFAULT_MAX_BATCH_SIZE = 100
const DEFAULT_MAX_QUEUE_SIZE = 1_000
const DEFAULT_MAX_QUEUE_BYTES = 32 * 1024 * 1024
const DEFAULT_SUBMIT_TIMEOUT_MS = 10_000

type BatchMutationOperationName = "create" | "update" | "delete"
type BatchMutationField =
  | "windowMs"
  | "maxBatchSize"
  | "maxQueueSize"
  | "maxQueueBytes"
  | "submitTimeoutMs"

interface BatchMutationErrorDetails {
  readonly message: string
  readonly field: BatchMutationField
  readonly reason: "integer-below-minimum" | "finite-below-zero" | "timeout-mismatch"
  readonly received: string
  readonly operation?: BatchMutationOperationName
}

const batchMutationError = (details: BatchMutationErrorDetails) =>
  new BatchMutationConfigError({
    message: details.message,
    field: details.field,
    reason: details.reason,
    received: details.received,
    ...(details.operation === undefined ? {} : { operation: details.operation })
  })

function resolveIntegerResult(
  field: "maxBatchSize" | "maxQueueSize" | "maxQueueBytes" | "submitTimeoutMs",
  value: number | undefined,
  fallback: number,
  min: number,
  operation?: BatchMutationOperationName
) {
  if (value === undefined) {
    const check: StartupCheck<number, BatchMutationConfigError> = { ok: true, value: fallback }
    return check
  }
  if (!Number.isInteger(value) || value < min) {
    const check: StartupCheck<number, BatchMutationConfigError> = {
      ok: false,
      error: batchMutationError({
        message: `MiraBatchOperationConfig.${field} must be an integer >= ${min} (received ${String(value)})`,
        field,
        reason: "integer-below-minimum",
        received: String(value),
        ...(operation === undefined ? {} : { operation })
      })
    }
    return check
  }
  const check: StartupCheck<number, BatchMutationConfigError> = { ok: true, value }
  return check
}

function resolveWindowMsResult(
  value: number | undefined,
  fallback: number,
  operation?: BatchMutationOperationName
) {
  if (value === undefined) {
    const check: StartupCheck<number, BatchMutationConfigError> = { ok: true, value: fallback }
    return check
  }
  if (!Number.isFinite(value) || value < 0) {
    const check: StartupCheck<number, BatchMutationConfigError> = {
      ok: false,
      error: batchMutationError({
        message: `MiraBatchOperationConfig.windowMs must be a finite number >= 0 (received ${String(value)})`,
        field: "windowMs",
        reason: "finite-below-zero",
        received: String(value),
        ...(operation === undefined ? {} : { operation })
      })
    }
    return check
  }
  const check: StartupCheck<number, BatchMutationConfigError> = { ok: true, value }
  return check
}

interface OperationSettings {
  readonly windowMs: number
  readonly maxBatchSize: number
  readonly maxQueueSize: number
  readonly maxQueueBytes: number
  readonly submitTimeoutMs: number
}

function operationDefaults(config: MiraBatchMutationConfig) {
  return {
    ...(config.windowMs !== undefined ? { windowMs: config.windowMs } : {}),
    ...(config.maxBatchSize !== undefined ? { maxBatchSize: config.maxBatchSize } : {}),
    ...(config.maxQueueSize !== undefined ? { maxQueueSize: config.maxQueueSize } : {}),
    ...(config.maxQueueBytes !== undefined ? { maxQueueBytes: config.maxQueueBytes } : {}),
    ...(config.submitTimeoutMs !== undefined ? { submitTimeoutMs: config.submitTimeoutMs } : {})
  }
}

function resolveOperationSettingsResult(
  operation: BatchMutationOperationName,
  config: MiraBatchMutationConfig
) {
  const operationConfig = config[operation]
  if (operationConfig === undefined || operationConfig.enabled === false) {
    const check: StartupCheck<OperationSettings | null, BatchMutationConfigError> = { ok: true, value: null }
    return check
  }
  const merged = { ...operationDefaults(config), ...operationConfig }
  const window = resolveWindowMsResult(merged.windowMs, DEFAULT_WINDOW_MS, operation)
  if (!window.ok) return window
  const maxBatchSize = resolveIntegerResult(
    "maxBatchSize",
    merged.maxBatchSize,
    DEFAULT_MAX_BATCH_SIZE,
    1,
    operation
  )
  if (!maxBatchSize.ok) return maxBatchSize
  const maxQueueSize = resolveIntegerResult(
    "maxQueueSize",
    merged.maxQueueSize,
    DEFAULT_MAX_QUEUE_SIZE,
    1,
    operation
  )
  if (!maxQueueSize.ok) return maxQueueSize
  const maxQueueBytes = resolveIntegerResult(
    "maxQueueBytes",
    merged.maxQueueBytes,
    DEFAULT_MAX_QUEUE_BYTES,
    1,
    operation
  )
  if (!maxQueueBytes.ok) return maxQueueBytes
  const submitTimeoutMs = resolveIntegerResult(
    "submitTimeoutMs",
    merged.submitTimeoutMs,
    DEFAULT_SUBMIT_TIMEOUT_MS,
    1,
    operation
  )
  if (!submitTimeoutMs.ok) return submitTimeoutMs
  const check: StartupCheck<OperationSettings | null, BatchMutationConfigError> = {
    ok: true,
    value: {
      windowMs: window.value,
      maxBatchSize: maxBatchSize.value,
      maxQueueSize: maxQueueSize.value,
      maxQueueBytes: maxQueueBytes.value,
      submitTimeoutMs: submitTimeoutMs.value
    }
  }
  return check
}

export function resolveBatchOperationConfigResult(
  config?: MiraBatchOperationConfig
): StartupCheck<ResolvedBatchOperationConfig | null, BatchMutationConfigError> {
  if (config === undefined || config.enabled !== true) return { ok: true, value: null }
  const window = resolveWindowMsResult(config.windowMs, DEFAULT_WINDOW_MS)
  if (!window.ok) return window
  const maxBatchSize = resolveIntegerResult(
    "maxBatchSize",
    config.maxBatchSize,
    DEFAULT_MAX_BATCH_SIZE,
    1
  )
  if (!maxBatchSize.ok) return maxBatchSize
  const maxQueueSize = resolveIntegerResult(
    "maxQueueSize",
    config.maxQueueSize,
    DEFAULT_MAX_QUEUE_SIZE,
    1
  )
  if (!maxQueueSize.ok) return maxQueueSize
  const maxQueueBytes = resolveIntegerResult(
    "maxQueueBytes",
    config.maxQueueBytes,
    DEFAULT_MAX_QUEUE_BYTES,
    1
  )
  if (!maxQueueBytes.ok) return maxQueueBytes
  const submitTimeoutMs = resolveIntegerResult(
    "submitTimeoutMs",
    config.submitTimeoutMs,
    DEFAULT_SUBMIT_TIMEOUT_MS,
    1
  )
  if (!submitTimeoutMs.ok) return submitTimeoutMs
  return { ok: true, value: { submitTimeoutMs: submitTimeoutMs.value } }
}

/**
 * Validate a single operation config and fill in defaults.
 *
 * Kept as a public helper for tests; the application resolver is
 * {@link resolveBatchMutationConfig}.
 */
export function resolveBatchOperationConfig(
  config?: MiraBatchOperationConfig
): ResolvedBatchOperationConfig | null {
  return runStartupCheck(resolveBatchOperationConfigResult(config))
}

export function resolveBatchMutationConfigResult(
  config?: MiraBatchMutationConfig
): StartupCheck<ResolvedBatchMutationConfig, BatchMutationConfigError> {
  if (config === undefined) return { ok: true, value: { queue: null, create: null, update: null, delete: null } }
  const globalWindow = resolveWindowMsResult(config.windowMs, DEFAULT_WINDOW_MS)
  if (!globalWindow.ok) return globalWindow
  const createSettings = resolveOperationSettingsResult("create", config)
  if (!createSettings.ok) return createSettings
  const updateSettings = resolveOperationSettingsResult("update", config)
  if (!updateSettings.ok) return updateSettings
  const deleteSettings = resolveOperationSettingsResult("delete", config)
  if (!deleteSettings.ok) return deleteSettings
  const enabled: Array<{ operation: BatchMutationOperationName; settings: OperationSettings }> = []
  if (createSettings.value !== null) {
    enabled.push({ operation: "create", settings: createSettings.value })
  }
  if (updateSettings.value !== null) {
    enabled.push({ operation: "update", settings: updateSettings.value })
  }
  if (deleteSettings.value !== null) {
    enabled.push({ operation: "delete", settings: deleteSettings.value })
  }
  if (enabled.length === 0) {
    return { ok: true, value: { queue: null, create: null, update: null, delete: null } }
  }

  const first = enabled[0]
  if (first === undefined) {
    return { ok: true, value: { queue: null, create: null, update: null, delete: null } }
  }
  for (const entry of enabled) {
    if (entry.settings.submitTimeoutMs !== first.settings.submitTimeoutMs) {
      const detail = enabled
        .map((item) => `${item.operation}=${item.settings.submitTimeoutMs}`)
        .join(", ")
      return {
        ok: false,
        error: batchMutationError({
          message: `MiraBatchMutationConfig.submitTimeoutMs must match across enabled operations (received ${detail})`,
          field: "submitTimeoutMs",
          reason: "timeout-mismatch",
          received: detail
        })
      }
    }
  }

  const queue: ResolvedBatchQueueConfig = {
    windowMs: Math.min(...enabled.map((entry) => entry.settings.windowMs)),
    maxBatchSize: Math.min(...enabled.map((entry) => entry.settings.maxBatchSize)),
    maxQueueSize: Math.min(...enabled.map((entry) => entry.settings.maxQueueSize)),
    maxQueueBytes: Math.min(...enabled.map((entry) => entry.settings.maxQueueBytes)),
    submitTimeoutMs: first.settings.submitTimeoutMs
  }

  const publicConfig = (settings: OperationSettings | null) =>
    settings === null ? null : { submitTimeoutMs: settings.submitTimeoutMs }

  return {
    ok: true,
    value: {
      queue,
      create: publicConfig(createSettings.value),
      update: publicConfig(updateSettings.value),
      delete: publicConfig(deleteSettings.value)
    }
  }
}

export function resolveBatchMutationConfig(config?: MiraBatchMutationConfig): ResolvedBatchMutationConfig {
  return runStartupCheck(resolveBatchMutationConfigResult(config))
}

const ESTIMATE_DEPTH_LIMIT = 32
const ESTIMATE_CEILING = 1 << 30

/**
 * Budget estimate for a prepared row, in bytes. Not an exact allocation size:
 * strings count UTF-16 length × 2, numbers 8, booleans 1, `null`/`undefined` 0,
 * `Uint8Array` its byte length, arrays the sum of their items plus 8 bytes, and
 * plain objects their key lengths plus values plus 16 bytes.
 *
 * The estimator short-circuits at 1 GiB and stops descending past 32 levels so
 * a hostile payload cannot blow the stack; it is a queue budget, not a
 * serializer.
 */
export function estimateRowBytes(value: unknown) {
  return estimateBytes(value, 0)
}

function estimateBytes(value: unknown, depth: number) {
  if (value === null || value === undefined) return 0
  if (typeof value === "string") return value.length * 2
  if (typeof value === "number") return 8
  if (typeof value === "boolean") return 1
  if (typeof value === "bigint") return 8
  if (depth >= ESTIMATE_DEPTH_LIMIT) return 0
  if (value instanceof Uint8Array) return value.byteLength
  if (Array.isArray(value)) {
    let total = 8
    for (const item of value) {
      total += estimateBytes(item, depth + 1)
      if (total >= ESTIMATE_CEILING) return ESTIMATE_CEILING
    }
    return total
  }
  if (typeof value === "object") {
    let total = 16
    for (const [key, item] of Object.entries(value)) {
      total += key.length * 2 + estimateBytes(item, depth + 1)
      if (total >= ESTIMATE_CEILING) return ESTIMATE_CEILING
    }
    return total
  }
  return 0
}

/**
 * A create whose request-specific work (validation, rules, credentials,
 * password hashing, boolean encoding) is already done. `row` must not be
 * mutated after preparation: it is shared with the flusher fiber.
 *
 * `admin` is captured per entry so hidden-field stripping never becomes a
 * batch-wide decision.
 */
export interface PreparedCreate {
  readonly collection: AnyCollectionDef
  /** Already password-hashed and dialect-encoded. */
  readonly row: RepoRecord
  readonly admin: boolean
}

/**
 * One unit of batched work. `execute` closes over the collection-service
 * layer's repository/decoder/strip/rule helpers, so it requires no services and
 * can never re-resolve a different `SqlClient`.
 */
export interface MutationBatchResult {
  readonly value: RepoRecord
  readonly afterCommit: Effect.Effect<void>
}

export interface MutationBatchEntry {
  readonly operation: BatchOperation
  readonly collection: AnyCollectionDef
  readonly execute: Effect.Effect<MutationBatchResult, CollectionError>
  readonly estimatedBytes: number
}

interface QueuedEntry {
  readonly operation: BatchOperation
  readonly collection: AnyCollectionDef
  readonly execute: Effect.Effect<MutationBatchResult, CollectionError>
  readonly deferred: Deferred.Deferred<RepoRecord, CollectionError>
  /** One-way flag: only the owning request fiber writes; the flusher reads once. */
  readonly cancelled: { cancelled: boolean }
  readonly bytes: number
}

interface CleanupJob {
  readonly operation: BatchOperation
  readonly collection: string
  readonly effect: Effect.Effect<void>
}

type EntryOutcome =
  | { readonly _tag: "success"; readonly entry: QueuedEntry; readonly result: MutationBatchResult }
  | { readonly _tag: "failure"; readonly entry: QueuedEntry; readonly error: CollectionError }
  | { readonly _tag: "skipped"; readonly entry: QueuedEntry }

/**
 * The service that runs an already-prepared mutation. Always present:
 * `MutationBatcherDisabledLive` runs the execute effect inline, the real layer
 * queues it for the shared flusher. `submitInline` is the queue-bypassing path
 * used by a non-enabled operation and by internal auth flows.
 */
export class MutationBatcher extends Context.Service<
  MutationBatcher,
  {
    submit(entry: MutationBatchEntry): Effect.Effect<RepoRecord, CollectionError>
    submitInline(entry: MutationBatchEntry): Effect.Effect<RepoRecord, CollectionError>
  }
>()("mira/MutationBatcher") {}

export interface BatchOperationStatsSnapshot {
  readonly batches: number
  readonly applied: number
  readonly maxBatchSize: number
  readonly lastBatchSizes: ReadonlyArray<number>
  readonly rejected: number
  readonly timedOut: number
  readonly admitted: number
  readonly cleanupAbandoned: number
}

export interface BatchMutationStatsSnapshot {
  readonly commits: number
  readonly inlineCommits: number
  readonly batches: number
  readonly applied: number
  readonly maxBatchSize: number
  readonly lastBatchSizes: ReadonlyArray<number>
  readonly lastFlushDurationsMs: ReadonlyArray<number>
  readonly rejected: number
  readonly timedOut: number
  readonly admitted: number
  readonly consecutiveDefects: number
  readonly cleanupAbandoned: number
  readonly operations: {
    readonly create: BatchOperationStatsSnapshot
    readonly update: BatchOperationStatsSnapshot
    readonly delete: BatchOperationStatsSnapshot
  }
}

export interface BatchMutationFlush {
  readonly size: number
  readonly applied: number
  readonly durationMs: number
  readonly operations: ReadonlyArray<{
    readonly operation: BatchOperation
    readonly size: number
    readonly applied: number
  }>
}

/**
 * Observable counters plus the explicit flush trigger used by tests and the
 * benchmark. One instance per app build (layer memoization): the app provides
 * it to the batcher and exposes it to plugin routes.
 */
export class BatchMutationStats extends Context.Service<
  BatchMutationStats,
  {
    readonly flushSignal: Queue.Dequeue<void>
    readonly snapshot: Effect.Effect<BatchMutationStatsSnapshot>
    readonly reset: Effect.Effect<void>
    /** Called at the transaction chokepoint, after `COMMIT` returns. */
    readonly recordCommit: Effect.Effect<void>
    /** Called by the inline path; does not count as a flush commit. */
    readonly recordInlineCommit: (operation: BatchOperation) => Effect.Effect<void>
    readonly recordFlush: (flush: BatchMutationFlush) => Effect.Effect<void>
    readonly recordRejected: (operation: BatchOperation) => Effect.Effect<void>
    readonly recordDefect: Effect.Effect<void>
    readonly recordTimeout: (operation: BatchOperation) => Effect.Effect<void>
    readonly recordAdmitted: (operation: BatchOperation) => Effect.Effect<void>
    readonly recordCleanupAbandoned: (operation: BatchOperation) => Effect.Effect<void>
    /** Release a waiting flush immediately instead of waiting out `windowMs`. */
    readonly flushNow: Effect.Effect<void>
  }
>()("mira/BatchMutationStats") {}

interface OperationStatsState {
  readonly batches: number
  readonly applied: number
  readonly maxBatchSize: number
  readonly lastBatchSizes: ReadonlyArray<number>
  readonly rejected: number
  readonly timedOut: number
  readonly admitted: number
  readonly cleanupAbandoned: number
}

interface StatsState {
  readonly commits: number
  readonly inlineCommits: number
  readonly batches: number
  readonly applied: number
  readonly maxBatchSize: number
  readonly lastBatchSizes: ReadonlyArray<number>
  readonly lastFlushDurationsMs: ReadonlyArray<number>
  readonly rejected: number
  readonly timedOut: number
  readonly admitted: number
  readonly consecutiveDefects: number
  readonly cleanupAbandoned: number
  readonly create: OperationStatsState
  readonly update: OperationStatsState
  readonly delete: OperationStatsState
}

const initialOperationStats: OperationStatsState = {
  batches: 0,
  applied: 0,
  maxBatchSize: 0,
  lastBatchSizes: [],
  rejected: 0,
  timedOut: 0,
  admitted: 0,
  cleanupAbandoned: 0
}

const initialStatsState: StatsState = {
  commits: 0,
  inlineCommits: 0,
  batches: 0,
  applied: 0,
  maxBatchSize: 0,
  lastBatchSizes: [],
  lastFlushDurationsMs: [],
  rejected: 0,
  timedOut: 0,
  admitted: 0,
  consecutiveDefects: 0,
  cleanupAbandoned: 0,
  create: initialOperationStats,
  update: initialOperationStats,
  delete: initialOperationStats
}

const LAST_BATCH_SIZES = 50

function withOperationStats(
  state: StatsState,
  operation: BatchOperation,
  update: (current: OperationStatsState) => OperationStatsState
) {
  switch (operation) {
    case "create":
      return { ...state, create: update(state.create) }
    case "update":
      return { ...state, update: update(state.update) }
    case "delete":
      return { ...state, delete: update(state.delete) }
  }
}

/**
 * Create the single stats service value for an app build.
 *
 * The caller must merge this exact layer value into the service layer and pass
 * it to `makeMutationBatcherLayer`/`makeCachedCollectionServiceLayer` so layer
 * memoization yields one instance.
 */
export function makeBatchMutationStatsLayer(): Layer.Layer<BatchMutationStats> {
  return Layer.effect(
    BatchMutationStats,
    Effect.gen(function* () {
      const state = yield* Ref.make(initialStatsState)
      const flushSignal = yield* Queue.sliding<void>(1)

      const snapshotOf = (current: StatsState) => ({
        commits: current.commits,
        inlineCommits: current.inlineCommits,
        batches: current.batches,
        applied: current.applied,
        maxBatchSize: current.maxBatchSize,
        lastBatchSizes: current.lastBatchSizes,
        lastFlushDurationsMs: current.lastFlushDurationsMs,
        rejected: current.rejected,
        timedOut: current.timedOut,
        admitted: current.admitted,
        consecutiveDefects: current.consecutiveDefects,
        cleanupAbandoned: current.cleanupAbandoned,
        operations: {
          create: current.create,
          update: current.update,
          delete: current.delete
        }
      })

      return BatchMutationStats.of({
        flushSignal,
        snapshot: Effect.map(Ref.get(state), snapshotOf),
        reset: Ref.set(state, initialStatsState),
        recordCommit: Ref.update(state, (current) => ({ ...current, commits: current.commits + 1 })),
        recordInlineCommit: (operation) =>
          Ref.update(state, (current) => ({
            ...withOperationStats(current, operation, (op) => op),
            inlineCommits: current.inlineCommits + 1
          })),
        recordFlush: (flush) =>
          Ref.update(state, (current) => {
            let next: StatsState = {
              ...current,
              batches: current.batches + 1,
              applied: current.applied + flush.applied,
              maxBatchSize: Math.max(current.maxBatchSize, flush.size),
              lastBatchSizes: [...current.lastBatchSizes, flush.size].slice(-LAST_BATCH_SIZES),
              lastFlushDurationsMs: [...current.lastFlushDurationsMs, flush.durationMs].slice(-LAST_BATCH_SIZES),
              consecutiveDefects: 0
            }
            for (const entry of flush.operations) {
              next = withOperationStats(next, entry.operation, (op) => ({
                ...op,
                batches: op.batches + 1,
                applied: op.applied + entry.applied,
                maxBatchSize: Math.max(op.maxBatchSize, entry.size),
                lastBatchSizes: [...op.lastBatchSizes, entry.size].slice(-LAST_BATCH_SIZES)
              }))
            }
            return next
          }),
        recordRejected: (operation) =>
          Ref.update(state, (current) => ({
            ...withOperationStats(current, operation, (op) => ({ ...op, rejected: op.rejected + 1 })),
            rejected: current.rejected + 1
          })),
        recordDefect: Ref.update(state, (current) => ({
          ...current,
          consecutiveDefects: current.consecutiveDefects + 1
        })),
        recordTimeout: (operation) =>
          Ref.update(state, (current) => ({
            ...withOperationStats(current, operation, (op) => ({ ...op, timedOut: op.timedOut + 1 })),
            timedOut: current.timedOut + 1
          })),
        recordAdmitted: (operation) =>
          Ref.update(state, (current) => ({
            ...withOperationStats(current, operation, (op) => ({ ...op, admitted: op.admitted + 1 })),
            admitted: current.admitted + 1
          })),
        recordCleanupAbandoned: (operation) =>
          Ref.update(state, (current) => ({
            ...withOperationStats(current, operation, (op) => ({
              ...op,
              cleanupAbandoned: op.cleanupAbandoned + 1
            })),
            cleanupAbandoned: current.cleanupAbandoned + 1
          })),
        flushNow: Queue.offer(flushSignal, undefined).pipe(Effect.asVoid)
      })
    })
  )
}

/**
 * Batcher used when mutation batching is disabled: run the execute effect
 * inline, run its post-commit cleanup, record one inline commit, create no
 * queue and fork no fiber. This is the pre-batching behaviour.
 */
export const MutationBatcherDisabledLive: Layer.Layer<MutationBatcher> = Layer.effect(
  MutationBatcher,
  Effect.succeed(
    MutationBatcher.of({
      submit: (entry) => runInline(entry),
      submitInline: (entry) => runInline(entry)
    })
  )
)

const runInline = (entry: MutationBatchEntry) =>
  Effect.gen(function* () {
    const result = yield* entry.execute
    yield* result.afterCommit.pipe(Effect.ignoreCause)
    yield* Effect.serviceOption(BatchMutationStats).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (stats) => stats.recordInlineCommit(entry.operation)
        })
      )
    )
    return result.value
  })

const MAX_COLLECTIONS_ATTRIBUTE = 256

function isConstraintCause(cause: Cause.Cause<unknown>) {
  const defect = Cause.findDefect(cause)
  if (Result.isFailure(defect) || !isSqlError(defect.success)) return false
  const tag = defect.success.reason._tag
  return tag === "ConstraintError" || tag === "UniqueViolation"
}

function collectionErrorOf(
  cause: Cause.Cause<CollectionError | SqlError.SqlError>,
  pending: number,
  operation: BatchOperation
) {
  const typed = Cause.findFail(cause)
  if (Result.isSuccess(typed)) return typed.success.error
  // A failed COMMIT arrives as a defect (`Effect.orDie`). A constraint defect
  // is a client-data conflict, not a batcher defect; it must map to 409 and
  // must not count toward the three-strike close.
  if (isConstraintCause(cause)) {
    return new BatchMutationConflictError({ operation })
  }
  return new BatchMutationClosedError({ pending, operation })
}

/**
 * The verdict of a transaction-probe decision, plus the `SqlError` reason tag
 * of the probe statement that failed when `SELECT 1` reported not-usable.
 */
export type TransactionProbeResult =
  | { readonly alive: true; readonly verdict: "alive" }
  | {
      readonly alive: false
      readonly verdict: Exclude<TransactionProbeVerdict, "alive">
      readonly probeFailureTag?: string
    }

/** Extracts the `SqlError` reason tag from a probe statement's failure cause. */
const probeFailureTagOf = (cause: Cause.Cause<SqlError.SqlError>) => {
  const fail = Cause.findFail(cause)
  if (Result.isFailure(fail)) return undefined
  if (!isSqlError(fail.success.error)) return undefined
  return fail.success.error.reason._tag
}

/**
 * The stable string label for a probe strategy.
 *
 * Span attributes must not receive an object with a function. The object
 * strategy contributes its `_tag`; the string strategies contribute themselves.
 *
 * @internal
 */
export const probeStrategyName = (strategy: TransactionProbeStrategy) =>
  typeof strategy === "string" ? strategy : strategy._tag

/**
 * Extract the representative error from a failed entry's cause.
 *
 * Fail-first is deliberate. A guarded deadlock cause contains the original
 * `1213` as a typed failure and the savepoint `1305` as a defect. Handing the
 * defect to the classifier would miss the deadlock and reopen the fail-open
 * hole this contract closes.
 *
 * @internal
 */
export const probeFailureOf = <E>(cause: Cause.Cause<E>) => {
  const fail = Cause.findFail(cause)
  if (Result.isSuccess(fail)) return fail.success.error
  const defect = Cause.findDefect(cause)
  if (Result.isSuccess(defect)) return defect.success
  return cause
}

/**
 * The probe observation for a classified transaction-fatal verdict.
 *
 * The classification runs before any probe SQL, so the result is constructed
 * rather than produced by `probeTransactionAlive`.
 *
 * @internal
 */
export const classifiedFatalProbeResult = (classification: "fatal" | "classifier-failed") => {
  const result: TransactionProbeResult = {
    alive: false,
    verdict: classification === "fatal" ? "classified-fatal" : "classifier-failed"
  }
  return result
}

/**
 * The outcome of classifying a failed entry's error.
 *
 * - `statement`: the transaction is still usable.
 * - `fatal`: the engine already rolled the whole transaction back.
 * - `classifier-failed`: the predicate threw. The batch still aborts (fail
 *   closed), but the failure is a batcher defect and must count toward the
 *   three-strike close rather than being exempted like a real deadlock.
 */
export type TransactionFailureClassification =
  | { readonly _tag: "statement" }
  | { readonly _tag: "fatal" }
  | { readonly _tag: "classifier-failed" }

/**
 * Classify a failed entry's error before the savepoint guard and before any
 * probe SQL.
 *
 * A string strategy has no classifier, so it is never transaction-fatal here.
 * A throwing classifier fails closed with `classifier-failed`; it does not
 * escape as a defect.
 *
 * @internal
 */
export const classifyTransactionFailure = (
  strategy: TransactionProbeStrategy,
  failure: unknown
) => {
  if (typeof strategy === "string") {
    const statement: TransactionFailureClassification = { _tag: "statement" }
    return Effect.succeed(statement)
  }
  return Effect.try({
    try: () => strategy.isTransactionFatal(failure),
    catch: () => "classifier-failed"
  }).pipe(
    Effect.map((fatal) =>
      Match.value(fatal).pipe(
        Match.when(true, () => {
          const classification: TransactionFailureClassification = { _tag: "fatal" }
          return classification
        }),
        Match.when(false, () => {
          const classification: TransactionFailureClassification = { _tag: "statement" }
          return classification
        }),
        Match.exhaustive
      )
    ),
    Effect.orElseSucceed(() => {
      const classification: TransactionFailureClassification = { _tag: "classifier-failed" }
      return classification
    })
  )
}

/**
 * Probe whether the current SQL transaction is still usable after a
 * non-fatal entry failure.
 *
 * The caller must already be inside a transaction: the batch body runs inside
 * the flusher's outer `sql.withTransaction`, and the probe executes on that
 * same transaction connection. The caller must also have classified the
 * entry's error first; a transaction-fatal verdict aborts before this function
 * runs.
 *
 * `SELECT 1` runs first. On a dead connection, or inside an aborted
 * transaction, every statement fails, so the probe reports `"probe-failed"`
 * and carries the `SqlError` reason tag of the failed `SELECT 1` as
 * `probeFailureTag`. The strategy then decides the remaining states:
 *
 * - `select-only`: `SELECT 1` is the whole probe. A successful `SELECT 1`
 *   means the transaction is usable; a failed one means it is not. The
 *   strategy fails closed: any `SELECT 1` failure, not only connection
 *   death, reports not-usable. No transaction control statement is issued,
 *   so the probe cannot damage the outer transaction.
 * - `nested-begin`: `BEGIN` is the second probe. `BEGIN` fails while the
 *   outer transaction is alive (the alive signal, not a death), and succeeds
 *   (starting a throwaway transaction) once the engine has implicitly rolled
 *   the outer transaction back. A successful `BEGIN` is undone with a
 *   throwaway `ROLLBACK`, and the probe then reports
 *   `"nested-begin-committed"`.
 * - `error-classified`: the classifier already ran and returned non-fatal.
 *   `SELECT 1` is the whole probe, exactly like `select-only`. The object
 *   branch is checked before the string comparisons so it can never fall
 *   through to `BEGIN`.
 *
 * Exported for the focused probe tests.
 *
 * @internal
 */
export const probeTransactionAlive = (
  sql: SqlClient.SqlClient,
  strategy: TransactionProbeStrategy
) =>
  Effect.gen(function* () {
    const aliveResult: TransactionProbeResult = { alive: true, verdict: "alive" }
    const select = yield* Effect.exit(sql`SELECT 1 AS ok`)
    return yield* Match.value(select).pipe(
      Match.when(Exit.isFailure, (failure) => {
        const probeFailureTag = probeFailureTagOf(failure.cause)
        const result: TransactionProbeResult = {
          alive: false,
          verdict: "probe-failed",
          ...(probeFailureTag !== undefined ? { probeFailureTag } : {})
        }
        return Effect.succeed(result)
      }),
      Match.orElse(() =>
        Match.value(strategy).pipe(
          Match.when("select-only", () => Effect.succeed(aliveResult)),
          Match.when("nested-begin", () =>
            Effect.gen(function* () {
              const begin = yield* Effect.exit(sql`${sql.literal("BEGIN")}`)
              return yield* Match.value(begin).pipe(
                Match.when(Exit.isFailure, () => Effect.succeed(aliveResult)),
                Match.orElse(() =>
                  Effect.gen(function* () {
                    yield* Effect.exit(sql`${sql.literal("ROLLBACK")}`)
                    const result: TransactionProbeResult = { alive: false, verdict: "nested-begin-committed" }
                    return result
                  })
                )
              )
            })
          ),
          // The object strategy stops at SELECT 1 and never falls through to BEGIN.
          Match.orElse(() => Effect.succeed(aliveResult))
        )
      )
    )
  })

/** The probe outcome for one flush, recorded for the batch span annotation. */
interface ProbeObservation {
  readonly strategy: TransactionProbeStrategy
  readonly result: TransactionProbeResult
}

/**
 * Wait for more entries before draining a partially filled batch.
 *
 * `windowMs === 0` is the default and is a deliberate special case: it yields
 * once so concurrently queued inserts can join, and never calls `Effect.sleep`.
 * A positive sleep is a real timer; on Windows the timer granularity rounds a
 * 2 ms window up to ~15.6 ms, which made every sequential (c1) create 7× slower
 * than the inline path. Positive windows still sleep for callers that want to
 * trade latency for larger batches.
 */
const waitForWindow = (windowMs: number, flushSignal: Queue.Dequeue<void>) =>
  windowMs === 0 ? Effect.yieldNow : Effect.race(Effect.sleep(windowMs), Queue.take(flushSignal)).pipe(Effect.asVoid)

/**
 * Create the real batching layer.
 *
 * One queue and one flusher fiber per layer instance (and therefore per app
 * build). The returned layer is scoped: closing its scope performs the ordered
 * shutdown (mark closed → interrupt flusher → fail queued/in-flight entries →
 * shut the queue) before the SQL client is released.
 *
 * @param config - A resolved (validated) configuration
 * @param statsLayer - The app's single `BatchMutationStats` layer value
 */
export function makeMutationBatcherLayer(
  config: ResolvedBatchMutationConfig,
  statsLayer: Layer.Layer<BatchMutationStats>
): Layer.Layer<MutationBatcher, never, SqlClient.SqlClient | Dialect> {
  // The disabled-batch early return technically claims the `Dialect` requirement it does not use.
  if (config.queue === null) return MutationBatcherDisabledLive
  const queueConfig = config.queue
  return Layer.effect(
    MutationBatcher,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const dialect = yield* Dialect
      const transactionProbe = dialect.transactionProbe
      const stats = yield* BatchMutationStats

      const queue = yield* Queue.unbounded<QueuedEntry>()
      const cleanupQueue = yield* Queue.bounded<CleanupJob>(1_024)
      const cleanupWorker = Effect.forever(
        Effect.gen(function* () {
          const job = yield* Queue.take(cleanupQueue)
          yield* job.effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("mutation-batch.cleanup_failed", {
                collection: job.collection,
                operation: job.operation,
                cause: Cause.pretty(cause)
              })
            )
          )
        }).pipe(Effect.ignoreCause)
      )
      yield* Effect.forEach([0, 1, 2, 3], () => Effect.forkScoped(cleanupWorker), { concurrency: 4 })
      const closed = yield* Ref.make(false)
      const capacity = yield* Ref.make<{ readonly count: number; readonly bytes: number }>({
        count: 0,
        bytes: 0
      })
      const inFlight = yield* Ref.make<ReadonlyArray<QueuedEntry>>([])
      // The flusher is single-threaded, so one slot is enough to carry the
      // classification from `runBatchBody` to the loop's degradation decision.
      // The loop must not re-run the predicate: a throwing predicate would
      // otherwise be swallowed as an exemption.
      const lastClassification = yield* Ref.make<Option.Option<TransactionFailureClassification>>(Option.none())

      // Serializes admission against shutdown/degradation: an entry can never
      // be admitted while the finalizer is draining, so every admitted entry
      // has an owner. Both critical sections are short and synchronous.
      const lifecycle = yield* Semaphore.make(1)

      const pendingCount = Ref.get(capacity).pipe(Effect.map((current) => current.count))

      const release = (entries: ReadonlyArray<QueuedEntry>) =>
        Ref.update(capacity, (current) => ({
          count: Math.max(0, current.count - entries.length),
          bytes: Math.max(0, current.bytes - entries.reduce((total, entry) => total + entry.bytes, 0))
        }))

      const close = Ref.set(closed, true)

      /**
       * Stats are observability, never part of the HTTP contract: a counter
       * failure is logged and swallowed.
       */
      const ignoreStats = (stage: string) => (cause: Cause.Cause<unknown>) =>
        Effect.logWarning("mutation-batch.stats_failed", { stage, cause: Cause.pretty(cause) })

      const failEntries = (entries: ReadonlyArray<QueuedEntry>, makeError: (entry: QueuedEntry) => CollectionError) =>
        Effect.forEach(entries, (entry) => Deferred.fail(entry.deferred, makeError(entry)), { concurrency: 1 })

      const drainQueue: Effect.Effect<ReadonlyArray<QueuedEntry>> = Effect.gen(function* () {
        const size = yield* Queue.size(queue)
        if (size === 0) return []
        const drained = yield* Queue.takeN(queue, size)
        yield* release(drained)
        return drained
      })

      /** Fail everything still queued, releasing its budget. */
      const failQueue = (makeError: (pending: number, entry: QueuedEntry) => CollectionError) =>
        Effect.gen(function* () {
          const drained = yield* drainQueue
          yield* failEntries(drained, (entry) => makeError(drained.length, entry))
          return drained.length
        })

      /**
       * Fail every not-yet-settled deferred of a batch. `Deferred.fail` is a
       * no-op for entries already completed, so this is safe to run after the
       * per-entry settlement and on interruption.
       */
      const failRemaining = (entries: ReadonlyArray<QueuedEntry>, makeError: (entry: QueuedEntry) => CollectionError) =>
        Effect.forEach(entries, (entry) => Deferred.fail(entry.deferred, makeError(entry)), { concurrency: 1 })

      const settle = (
        entries: ReadonlyArray<QueuedEntry>,
        outcomes: Ref.Ref<ReadonlyArray<EntryOutcome>>,
        exit: Exit.Exit<void, CollectionError | SqlError.SqlError>,
        aborted: Ref.Ref<Option.Option<Cause.Cause<CollectionError>>>,
        startedAt: number
      ) =>
        Effect.gen(function* () {
          const durationMs = (yield* Clock.currentTimeMillis) - startedAt
          if (Exit.isSuccess(exit)) {
            const settled = yield* Ref.get(outcomes)
            // Deferreds FIRST: the rows are committed, so each request's HTTP
            // outcome must not depend on a counter or on cleanup. Stats and
            // post-commit cleanup run afterwards.
            for (const outcome of settled) {
              if (outcome._tag === "success") {
                yield* Deferred.succeed(outcome.entry.deferred, outcome.result.value)
              } else if (outcome._tag === "failure") {
                yield* Deferred.fail(outcome.entry.deferred, outcome.error)
              } else {
                yield* Deferred.interrupt(outcome.entry.deferred)
              }
            }

            for (const outcome of settled) {
              if (outcome._tag !== "success") continue
              const offered = yield* Effect.sync(() =>
                Queue.offerUnsafe(cleanupQueue, {
                  operation: outcome.entry.operation,
                  collection: outcome.entry.collection.name,
                  effect: outcome.result.afterCommit
                })
              )
              if (!offered) {
                yield* stats
                  .recordCleanupAbandoned(outcome.entry.operation)
                  .pipe(Effect.catchCause(ignoreStats("cleanup_abandoned")))
                yield* Effect.logWarning("mutation-batch.cleanup_abandoned", {
                  operation: outcome.entry.operation,
                  collection: outcome.entry.collection.name
                })
              }
            }

            const written = settled.filter((outcome) => outcome._tag === "success").length
            const counts = new Map<BatchOperation, { size: number; applied: number }>()
            for (const entry of entries) {
              const current = counts.get(entry.operation) ?? { size: 0, applied: 0 }
              counts.set(entry.operation, { ...current, size: current.size + 1 })
            }
            for (const outcome of settled) {
              if (outcome._tag !== "success") continue
              const current = counts.get(outcome.entry.operation) ?? { size: 0, applied: 0 }
              counts.set(outcome.entry.operation, { ...current, applied: current.applied + 1 })
            }
            yield* stats.recordCommit.pipe(Effect.catchCause(ignoreStats("commit")))
            yield* stats
              .recordFlush({
                size: entries.length,
                applied: written,
                durationMs,
                operations: [...counts.entries()].map(([operation, value]) => ({
                  operation,
                  ...value
                }))
              })
              .pipe(Effect.catchCause(ignoreStats("flush")))
            return
          }

          const pending = entries.length
          const isClosed = yield* Ref.get(closed)
          const abortCause = yield* Ref.get(aborted)
          const makeError = (entry: QueuedEntry) => {
            if (Option.isSome(abortCause)) {
              return collectionErrorOf(abortCause.value, pending, entry.operation)
            }
            if (Cause.hasInterruptsOnly(exit.cause) || isClosed) {
              return new BatchMutationClosedError({ pending, operation: entry.operation })
            }
            return collectionErrorOf(exit.cause, pending, entry.operation)
          }
          yield* failRemaining(entries, makeError)
        }).pipe(Effect.uninterruptible)

      const runBatchBody = (
        taken: ReadonlyArray<QueuedEntry>,
        outcomes: Ref.Ref<ReadonlyArray<EntryOutcome>>,
        aborted: Ref.Ref<Option.Option<Cause.Cause<CollectionError>>>,
        probeRecord: Ref.Ref<Option.Option<ProbeObservation>>,
        classificationRecord: Ref.Ref<Option.Option<TransactionFailureClassification>>
      ) =>
        Effect.gen(function* () {
          const settled: Array<EntryOutcome> = []
          for (const [index, entry] of taken.entries()) {
            if (entry.cancelled.cancelled) {
              settled.push({ _tag: "skipped", entry })
              continue
            }

            // Capture this entry's own failure cause *before* the driver's
            // savepoint finalizer runs: when a transaction-fatal error has
            // already rolled the savepoint back, `ROLLBACK TO SAVEPOINT` dies
            // and would otherwise replace the real error with a defect.
            const observed: { cause: Option.Option<Cause.Cause<CollectionError>> } = {
              cause: Option.none()
            }
            const execute = entry.execute.pipe(
              Effect.onError((cause) =>
                Effect.sync(() => {
                  observed.cause = Option.some(cause)
                })
              ),
              withSpanWhenEnabled(
                "collection.mutateInBatch",
                {
                  kind: "internal",
                  attributes: {
                    "batch.index": index,
                    collection: entry.collection.name,
                    operation: entry.operation
                  }
                },
                { captureStackTrace: false }
              )
            )

            // One entry never needs a savepoint: the outer transaction rolls
            // it back anyway, and this is the low-concurrency path.
            const guarded = taken.length === 1 ? execute : sql.withTransaction(execute)
            const result = yield* Effect.exit(guarded)

            if (Exit.isSuccess(result)) {
              settled.push({ _tag: "success", entry, result: result.value })
              continue
            }

            if (Cause.hasInterruptsOnly(result.cause)) {
              yield* Ref.set(outcomes, settled)
              return yield* Effect.failCause(result.cause)
            }

            const originalCause = Option.getOrElse(observed.cause, () => result.cause)

            // Classify before the savepoint guard and before any probe SQL. A
            // deadlock destroys the savepoint, so the guarded exit carries the
            // original 1213 as a failure and a 1305 rollback defect. The guard
            // would abort either way, but the classifier makes the probe
            // contract itself sound and keeps the real 1213 as the abort cause
            // on the single-entry path where no savepoint exists.
            const classification = yield* classifyTransactionFailure(transactionProbe, probeFailureOf(originalCause))
            if (classification._tag !== "statement") {
              yield* Ref.set(classificationRecord, Option.some(classification))
              yield* Ref.set(
                probeRecord,
                Option.some({
                  strategy: transactionProbe,
                  result: classifiedFatalProbeResult(classification._tag)
                })
              )
              yield* Ref.set(aborted, Option.some(originalCause))
              yield* Ref.set(outcomes, settled)
              return yield* Effect.failCause(result.cause)
            }

            // The savepoint wrapper (`@effect/sql` renders the driver's nested
            // transaction as savepoint statements wrapped in `Effect.orDie`)
            // replaces a failed rollback or release with a defect. If the
            // guarded exit does not carry the entry's own cause, the wrapper
            // injected a failure: abort the batch as transaction-fatal with
            // the captured cause without probing, so a failed entry can never
            // commit its partial writes. This is the backstop for wrapper
            // failures the classifier did not name.
            if (Option.isNone(observed.cause) || !Equal.equals(result.cause, observed.cause.value)) {
              yield* Ref.set(aborted, Option.some(originalCause))
              yield* Ref.set(outcomes, settled)
              return yield* Effect.failCause(result.cause)
            }

            const probe = yield* probeTransactionAlive(sql, transactionProbe)
            yield* Ref.set(probeRecord, Option.some({ strategy: transactionProbe, result: probe }))
            if (!probe.alive) {
              // Transaction-fatal: every entry in the batch fails with the
              // entry's own cause, and the commit is skipped.
              yield* Ref.set(aborted, Option.some(originalCause))
              yield* Ref.set(outcomes, settled)
              return yield* Effect.failCause(result.cause)
            }

            // Statement-level: only this savepoint rolled back; the rest of the
            // batch still commits.
            settled.push({
              _tag: "failure",
              entry,
              error: collectionErrorOf(originalCause, taken.length, entry.operation)
            })
          }
          yield* Ref.set(outcomes, settled)
        })

      const flushOnce = Effect.gen(function* () {
        // Clear the previous flush's classification before any failure-prone
        // phase. A defect during the take/drain phase must not inherit a stale
        // fatal verdict from the flush before it.
        yield* Ref.set(lastClassification, Option.none())

        // Atomic take + publish: an interrupt must not land after the queue
        // hands over the entry but before `inFlight` owns it, or shutdown
        // cannot fail it.
        const first = yield* Effect.uninterruptibleMask((restore) =>
          restore(Queue.take(queue)).pipe(Effect.tap((entry) => Ref.set(inFlight, [entry])))
        )
        const taken: Array<QueuedEntry> = [first]

        const remaining = queueConfig.maxBatchSize - 1
        // Drain what is already queued; only wait when the batch is still
        // below the cap.
        if ((yield* Queue.size(queue)) < remaining) {
          yield* waitForWindow(queueConfig.windowMs, stats.flushSignal)
        }

        const size = yield* Queue.size(queue)
        if (size > 0) {
          const more = yield* Queue.takeN(queue, Math.min(size, queueConfig.maxBatchSize - taken.length))
          taken.push(...more)
        }
        yield* Ref.set(inFlight, taken)
        yield* release(taken)

        const outcomes = yield* Ref.make<ReadonlyArray<EntryOutcome>>([])
        const aborted = yield* Ref.make<Option.Option<Cause.Cause<CollectionError>>>(Option.none())
        const probeRecord = yield* Ref.make<Option.Option<ProbeObservation>>(Option.none())
        const collections = [...new Set(taken.map((entry) => entry.collection.name))]
        const operationCounts = new Map<BatchOperation, number>()
        for (const entry of taken) {
          operationCounts.set(entry.operation, (operationCounts.get(entry.operation) ?? 0) + 1)
        }
        const startedAt = yield* Clock.currentTimeMillis

        yield* sql.withTransaction(runBatchBody(taken, outcomes, aborted, probeRecord, lastClassification)).pipe(
          // Annotated here, between the driver's transaction and the batch
          // span wrapper, so the probe outcome lands on the current
          // `collection.mutationBatch` span: inside the body the current span
          // would be the driver's nested `sql.transaction` span, which closes
          // first. Runs on success and failure; a batch that failed before
          // probing records nothing.
          Effect.onExit(() =>
            Effect.gen(function* () {
              const probe = yield* Ref.get(probeRecord)
              if (Option.isNone(probe)) return
              yield* annotateCurrentSpanWhenEnabled((span) => {
                const result = probe.value.result
                span.attribute("batch.probeStrategy", probeStrategyName(probe.value.strategy))
                span.attribute("batch.probeVerdict", result.verdict)
                if (!result.alive && result.probeFailureTag !== undefined) {
                  span.attribute("batch.probeFailureTag", result.probeFailureTag)
                }
              })
            })
          ),
          withSpanWhenEnabled(
            "collection.mutationBatch",
            {
              kind: "internal",
              attributes: {
                "batch.size": taken.length,
                "batch.operationCount": operationCounts.size,
                "batch.operations": [...operationCounts.keys()].join(","),
                "batch.collectionCount": collections.length,
                "batch.collections": collections.join(",").slice(0, MAX_COLLECTIONS_ATTRIBUTE)
              }
            },
            { captureStackTrace: false }
          ),
          // `onExit` sits outside `sql.withTransaction`, so a failed COMMIT is
          // observed as a failure and every entry is settled exactly once.
          // Settlement — including the post-commit success path — is
          // uninterruptible: once COMMIT returned the row exists.
          Effect.onExit((exit) => settle(taken, outcomes, exit, aborted, startedAt))
        )

        yield* Ref.set(inFlight, [])
      }).pipe(
        // Safety net for the window/drain phase: interruption before the
        // transaction opens (or a defect before settlement) must not leave a
        // deferred unresolved.
        Effect.onError((cause) =>
          Effect.uninterruptible(
            Effect.gen(function* () {
              const entries = yield* Ref.get(inFlight)
              const isClosed = yield* Ref.get(closed)
              yield* failRemaining(entries, (entry) =>
                isClosed
                  ? new BatchMutationClosedError({
                      pending: entries.length,
                      operation: entry.operation
                    })
                  : collectionErrorOf(cause, entries.length, entry.operation)
              )
              yield* Ref.set(inFlight, [])
            })
          )
        )
      )

      /** Close, fail everything queued, and stop accepting work. */
      const closeAndFailQueue = (defects: number) =>
        Effect.gen(function* () {
          yield* close
          const pending = yield* failQueue(
            (count, entry) => new BatchMutationClosedError({ pending: count, operation: entry.operation })
          )
          yield* Effect.logError("mutation-batch.degraded", {
            consecutiveDefects: defects,
            pending
          })
        }).pipe(Effect.ensuring(Queue.shutdown(queue).pipe(Effect.catchCause(() => Effect.void))))

      const degraded = (cause: Cause.Cause<unknown>) =>
        Effect.gen(function* () {
          yield* Effect.logError("mutation-batch.flush_defect", { cause: Cause.pretty(cause) })
          yield* stats.recordDefect.pipe(Effect.ignoreCause)
          const snapshot = yield* stats.snapshot
          if (snapshot.consecutiveDefects < 3) return
          yield* lifecycle.withPermit(closeAndFailQueue(snapshot.consecutiveDefects))
          // End the flusher instead of hot-looping for the life of the
          // process. New submissions already fail fast with Closed.
          return yield* Effect.interrupt
        }).pipe(
          // A failure while degrading must still close the batcher and end the
          // loop; otherwise every later create waits for `submitTimeoutMs`.
          Effect.catchCause((failure) =>
            Effect.gen(function* () {
              yield* Effect.logError("mutation-batch.degraded_failed", {
                cause: Cause.pretty(failure)
              }).pipe(Effect.ignoreCause)
              yield* lifecycle
                .withPermit(
                  close.pipe(Effect.andThen(Queue.shutdown(queue).pipe(Effect.catchCause(() => Effect.void))))
                )
                .pipe(Effect.catchCause(() => Effect.void))
              return yield* Effect.interrupt
            })
          )
        )

      const loop = Effect.forever(
        flushOnce.pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              if (Cause.hasInterruptsOnly(cause)) return yield* Effect.failCause(cause)
              // Read the recorded classification before the constraint
              // exemption. A broken predicate on a constraint error must still
              // count as a defect, not be swallowed as a client conflict.
              const classification = yield* Ref.get(lastClassification)
              if (Option.isSome(classification) && classification.value._tag === "classifier-failed") {
                return yield* degraded(cause)
              }
              // A constraint abort at COMMIT was already settled as a 409 by
              // `settle`; it is not a batcher defect and must not count toward
              // the three-strike close.
              if (isConstraintCause(cause)) return
              // A classified transaction-fatal abort is an engine conflict,
              // not a batcher defect. Three deadlocks in a row must not close
              // the batcher for the life of the process.
              if (Option.isSome(classification) && classification.value._tag === "fatal") {
                yield* Effect.logWarning("mutation-batch.transaction_fatal", {
                  cause: Cause.pretty(cause)
                })
                return
              }
              return yield* degraded(cause)
            })
          )
        )
      )

      const flusher = yield* Effect.forkScoped(loop)

      yield* Effect.addFinalizer(() =>
        Effect.uninterruptible(
          lifecycle.withPermit(
            Effect.gen(function* () {
              // 1. New submissions fail fast, and the flusher's exit handler
              //    knows to report `BatchMutationClosedError`.
              yield* close
              // 2. Interrupt the flusher and wait for it. Its transaction body
              //    is interruptible, so an in-flight transaction rolls back;
              //    the post-commit segment is uninterruptible and still
              //    succeeds.
              yield* Fiber.interrupt(flusher)
              // 3. Fail whatever is still waiting (queue + in-flight).
              const pending = yield* failQueue(
                (count, entry) => new BatchMutationClosedError({ pending: count, operation: entry.operation })
              )
              const remaining = yield* Ref.get(inFlight)
              yield* failRemaining(
                remaining,
                (entry) =>
                  new BatchMutationClosedError({
                    pending: pending + remaining.length,
                    operation: entry.operation
                  })
              )
              yield* Ref.set(inFlight, [])
              // 4. Stop blocked internal operations, then let the scope release
              //    downstream services.
              yield* Queue.shutdown(queue)
              yield* Queue.shutdown(cleanupQueue)
            })
          )
        )
      )

      const submitQueued = (entry: MutationBatchEntry) =>
        Effect.gen(function* () {
          // Calling contract: an enabled operation must not run in a fiber that
          // already holds the SQL transaction connection. The flusher could
          // never acquire it, so fail fast instead of deadlocking.
          const context = yield* Effect.context()
          if (Option.isSome(Context.getOption(context, sql.transactionService))) {
            return yield* new BatchMutationNestedTransactionError({ operation: entry.operation })
          }

          // A single entry larger than the whole byte budget can never be
          // admitted: fail fast instead of clamping it into the queue.
          if (entry.estimatedBytes > queueConfig.maxQueueBytes) {
            yield* stats.recordRejected(entry.operation).pipe(Effect.catchCause(ignoreStats("rejected")))
            return yield* new BatchMutationQueueFullError({
              limit: queueConfig.maxQueueBytes,
              operation: entry.operation
            })
          }

          const bytes = Math.max(0, entry.estimatedBytes)
          const deferred = yield* Deferred.make<RepoRecord, CollectionError>()
          const cancelled = { cancelled: false }
          const queued: QueuedEntry = {
            operation: entry.operation,
            collection: entry.collection,
            execute: entry.execute,
            deferred,
            cancelled,
            bytes
          }

          // Admission and the offer happen under the lifecycle lock so the
          // shutdown finalizer cannot drain between them.
          const admission = yield* lifecycle.withPermit(
            Effect.gen(function* () {
              if (yield* Ref.get(closed)) return "closed" as const
              const decision = yield* Ref.modify(capacity, (current) => {
                if (current.count >= queueConfig.maxQueueSize) {
                  return ["count" as const, current] as const
                }
                if (current.bytes + bytes > queueConfig.maxQueueBytes) {
                  return ["bytes" as const, current] as const
                }
                return ["ok" as const, { count: current.count + 1, bytes: current.bytes + bytes }] as const
              })
              if (decision !== "ok") return decision
              const offered = yield* Queue.offer(queue, queued)
              if (!offered) {
                yield* release([queued])
                return "closed" as const
              }
              yield* stats.recordAdmitted(entry.operation).pipe(Effect.catchCause(ignoreStats("admitted")))
              return "admitted" as const
            })
          )

          if (admission === "closed") {
            return yield* new BatchMutationClosedError({
              pending: yield* pendingCount,
              operation: entry.operation
            })
          }
          if (admission !== "admitted") {
            yield* stats.recordRejected(entry.operation).pipe(Effect.catchCause(ignoreStats("rejected")))
            return yield* new BatchMutationQueueFullError({
              limit: admission === "bytes" ? queueConfig.maxQueueBytes : queueConfig.maxQueueSize,
              operation: entry.operation
            })
          }

          return yield* Deferred.await(queued.deferred).pipe(
            Effect.timeoutOption(queueConfig.submitTimeoutMs),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.sync(() => {
                    queued.cancelled.cancelled = true
                  }).pipe(
                    Effect.andThen(
                      stats.recordTimeout(entry.operation).pipe(Effect.catchCause(ignoreStats("timeout")))
                    ),
                    Effect.andThen(
                      Effect.fail(
                        new BatchMutationTimeoutError({
                          timeoutMs: queueConfig.submitTimeoutMs,
                          operation: entry.operation
                        })
                      )
                    )
                  ),
                onSome: (row) => Effect.succeed(row)
              })
            ),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                queued.cancelled.cancelled = true
              })
            )
          )
        })

      return MutationBatcher.of({
        submit: (entry) => (config[entry.operation] === null ? runInline(entry) : submitQueued(entry)),
        submitInline: (entry) => runInline(entry)
      })
    })
  ).pipe(Layer.provide(statsLayer))
}
