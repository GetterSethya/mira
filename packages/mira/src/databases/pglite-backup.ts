import { createHash, randomBytes } from "node:crypto"
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeSync
} from "node:fs"
import { hostname } from "node:os"
import { basename, dirname, join, resolve } from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { Cause, Data, Effect, Option, Schema } from "effect"

import { isError } from "@/errors/cause.js"

import {
  filesystemKind,
  parsePgliteDataDir,
  PgliteConfigError,
  releasePgliteLock,
  resolveExistingPgliteDataDir,
  resolvePgliteLockKey,
  tryAcquirePgliteLock,
  type FilesystemKind,
  type PgliteLockPayload
} from "./pglite-lock.js"
import {
  checkPgliteMarker,
  pgliteMarkerPath,
  readPgliteMarker,
  readPglitePgVersion,
  resolveMiraVersion,
  resolvePgliteEngineVersion,
  writePgliteMarker,
  type PgliteMarker
} from "./pglite-version.js"

const PGLITE_INT8_OID = 20
const pgliteParsers: Record<number, (value: string) => bigint> = {
  [PGLITE_INT8_OID]: (value) => BigInt(value)
}
const DEFAULT_SCHEMA_TABLE = "_collections"
const DEFAULT_MIGRATIONS_TABLE = "_migrations"
const SIDECAR_SUFFIX = ".mira-version.json"
const JOURNAL_SUFFIX = ".restore-journal"
const RESTORE_TOKEN_FILE = ".mira-restore-token"
const META_PATTERN = /^[A-Za-z0-9_$]{1,63}$/

interface PgliteEngine {
  readonly dumpDataDir: (compression?: "none" | "gzip" | "auto") => Promise<Blob | File>
  readonly close: () => Promise<void>
  readonly query: <A>(sql: string) => Promise<{ readonly rows: ReadonlyArray<A> }>
  readonly syncToFs?: () => Promise<void>
}

/** An engine call failed; the outcome builders turn it into a refusal message. */
class PgliteEngineError extends Data.TaggedError("PgliteEngineError")<{
  readonly cause: unknown
}> {}

export interface MetadataPair {
  readonly schemaTable: string
  readonly migrationsTable: string
}

export interface BackupPgliteInput {
  readonly dataDir: string
  readonly outputFile: string
  readonly outputForce?: boolean
  readonly recoverStale?: boolean
  readonly allowVersionMismatch?: boolean
  readonly allowUnsafeFilesystem?: boolean
  readonly instanceId?: string
  readonly metadata?: MetadataPair
}

export interface BackupPgliteResult {
  readonly outputFile: string
  readonly sidecarFile: string
  readonly bytes: number
  readonly marker: PgliteMarker
}

export interface RestorePgliteInput {
  readonly dumpFile: string
  readonly dataDir: string
  readonly replace?: boolean
  readonly recoverStale?: boolean
  readonly allowVersionMismatch?: boolean
  readonly allowUnsafeFilesystem?: boolean
  readonly instanceId?: string
  readonly targetMetadata?: MetadataPair
  readonly cleanupStaleStaging?: boolean
}

export interface RestorePgliteResult {
  readonly dataDir: string
  readonly previousDir: string | undefined
  readonly marker: PgliteMarker
}

export type BackupRefusal =
  | "source-missing"
  | "source-not-pglite"
  | "reserved-path"
  | "output-exists"
  | "lock-live"
  | "lock-unparseable"
  | "unsafe-filesystem"
  | "version-mismatch"
  | "insufficient-space"

export type BackupFailure = "create-failed" | "dump-failed" | "close-failed" | "write-failed" | "marker-failed"

export type BackupOutcome =
  | { readonly _tag: "ok"; readonly result: BackupPgliteResult }
  | { readonly _tag: "refused"; readonly reason: BackupRefusal; readonly message: string }
  | { readonly _tag: "failed"; readonly reason: BackupFailure; readonly message: string }

export type RestoreRefusal =
  | "target-unrelated"
  | "target-non-empty"
  | "target-corrupt-marker"
  | "dump-missing"
  | "sidecar-missing"
  | "checksum-mismatch"
  | "size-mismatch"
  | "version-mismatch"
  | "lock-live"
  | "lock-unparseable"
  | "unsafe-filesystem"
  | "reserved-path"
  | "staging-exists"
  | "journal-invalid"
  | "journal-active"
  | "metadata-mismatch"

export type RestoreFailure =
  | "create-failed"
  | "load-failed"
  | "verify-failed"
  | "close-failed"
  | "first-rename-failed"
  | "second-rename-failed"
  | "rollback-failed"
  | "journal-write-failed"
  | "marker-write-failed"

export type RestoreOutcome =
  | { readonly _tag: "ok"; readonly result: RestorePgliteResult }
  | { readonly _tag: "refused"; readonly reason: RestoreRefusal; readonly message: string }
  | { readonly _tag: "failed"; readonly reason: RestoreFailure; readonly message: string }

// @explicit-return -- preserves the tagged RestoreOutcome union
const refusedRestore = (reason: RestoreRefusal, message: string): RestoreOutcome => ({
  _tag: "refused",
  reason,
  message
})

// @explicit-return -- preserves the tagged RestoreOutcome union
const failedRestore = (reason: RestoreFailure, message: string): RestoreOutcome => ({
  _tag: "failed",
  reason,
  message
})

// @explicit-return -- preserves the tagged RestoreOutcome union
const okRestore = (result: RestorePgliteResult): RestoreOutcome => ({ _tag: "ok", result })

// @explicit-return -- preserves the tagged BackupOutcome union
const refusedBackup = (reason: BackupRefusal, message: string): BackupOutcome => ({
  _tag: "refused",
  reason,
  message
})

// @explicit-return -- preserves the tagged BackupOutcome union
const failedBackup = (reason: BackupFailure, message: string): BackupOutcome => ({
  _tag: "failed",
  reason,
  message
})

// @explicit-return -- preserves the tagged BackupOutcome union
const okBackup = (result: BackupPgliteResult): BackupOutcome => ({ _tag: "ok", result })

const SidecarSchema = Schema.Struct({
  v: Schema.Finite,
  format: Schema.Literal("pglite-datadir-gzip"),
  dumpBytes: Schema.Finite,
  expandedBytes: Schema.Finite,
  sha256: Schema.String,
  metadata: Schema.Struct({
    schemaTable: Schema.String,
    migrationsTable: Schema.String
  }),
  marker: Schema.Struct({
    v: Schema.Literal(1),
    engine: Schema.Literal("@electric-sql/pglite"),
    engineVersion: Schema.String,
    postgresVersion: Schema.String,
    pgVersion: Schema.String,
    miraVersion: Schema.String,
    createdAt: Schema.String,
    pending: Schema.optional(Schema.Boolean),
    adoptedAt: Schema.optional(Schema.String)
  })
})
const SidecarJson = Schema.fromJsonString(SidecarSchema)
const encodeSidecar = Schema.encodeSync(SidecarJson)
const decodeSidecar = Schema.decodeOption(SidecarJson)

interface Sidecar {
  readonly v: number
  readonly format: "pglite-datadir-gzip"
  readonly dumpBytes: number
  readonly expandedBytes: number
  readonly sha256: string
  readonly metadata: MetadataPair
  readonly marker: PgliteMarker
}

const JournalSchema = Schema.Struct({
  v: Schema.Literal(1),
  token: Schema.String,
  target: Schema.String,
  staging: Schema.String,
  previous: Schema.String,
  phase: Schema.Literals(["prepared", "staged", "target-moved", "swapping", "swapped", "verified", "complete", "rolling-back", "failed"]),
  dumpFile: Schema.String,
  sidecarFile: Schema.String,
  metadata: Schema.Struct({ schemaTable: Schema.String, migrationsTable: Schema.String })
})
const JournalJson = Schema.fromJsonString(JournalSchema)
const encodeJournal = Schema.encodeSync(JournalJson)
const decodeJournal = Schema.decodeOption(JournalJson)
type Journal = typeof JournalSchema.Type

const now = () => new Date().toISOString()
const token = () => randomBytes(8).toString("hex")
const sidecarPath = (dump: string) => `${dump}${SIDECAR_SUFFIX}`
const journalPath = (target: string) => `${target}${JOURNAL_SUFFIX}`

const errorMessage = (error: unknown) => {
  if (isError(error)) return error.message
  return String(error)
}

const validateMetadata = (pair: MetadataPair) =>
  META_PATTERN.test(pair.schemaTable) && META_PATTERN.test(pair.migrationsTable)

const canonical = (path: string) => {
  const parent = realpathParent(path)
  return join(parent, basename(path))
}

const realpathParent = (path: string) => {
  const absolute = resolve(path)
  const existing = existsSync(absolute) ? absolute : dirname(absolute)
  try {
    const stat = statSync(existing)
    return resolve(stat.isDirectory() ? existing : dirname(existing))
  } catch (error) {
    throw PgliteConfigError.new(`cannot resolve ${existing}`, { reason: "path", cause: error })
  }
}

const samePath = (left: string, right: string) => {
  const a = canonical(left)
  const b = canonical(right)
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b
}

const isInside = (child: string, parent: string) => {
  const c = canonical(child)
  const p = canonical(parent)
  const foldedC = process.platform === "win32" ? c.toLowerCase() : c
  const foldedP = process.platform === "win32" ? p.toLowerCase() : p
  return foldedC === foldedP || foldedC.startsWith(`${foldedP}\\`) || foldedC.startsWith(`${foldedP}/`)
}

const hasLiveClusterMarker = (dir: string) =>
  existsSync(join(dir, "postmaster.pid")) || existsSync(join(dir, "standby.signal"))

const checkFilesystem = (dir: string, allowUnsafe: boolean | undefined) => {
  const probe = existsSync(dir) ? dir : dirname(dir)
  const kind = filesystemKind(probe)
  if (kind !== "local" && allowUnsafe !== true) return undefined
  return kind
}

// @explicit-return -- discriminants narrow the lock acquisition union
const acquireLock = (
  resolved: { readonly lockPath: string; readonly lockKey: string },
  options: { readonly recoverStale: boolean; readonly instanceId: string | undefined; readonly filesystem: FilesystemKind },
  timeoutMs = 5_000
): { readonly ok: true; readonly holder: PgliteLockPayload } | { readonly ok: false; readonly reason: "lock-live" | "lock-unparseable" } => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const attempt = tryAcquirePgliteLock(resolved.lockPath, resolved.lockKey, {
      instanceId: options.instanceId ?? hostname(),
      filesystem: options.filesystem,
      recoverStaleLock: options.recoverStale ? "same-instance" : "never",
      pendingGraceMs: 1_000
    })
    if (attempt._tag === "acquired") return { ok: true, holder: attempt.holder }
    if (attempt._tag === "unparseable") return { ok: false, reason: "lock-unparseable" }
    if (attempt._tag === "locked" && !options.recoverStale) return { ok: false, reason: "lock-live" }
    if (Date.now() >= deadline) return { ok: false, reason: "lock-live" }
  }
}

const engineCall = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new PgliteEngineError({ cause })
  })

const loadEngine = (dataDir: string, loadDataDir?: Uint8Array) =>
  engineCall(() =>
    PGlite.create({
      dataDir,
      parsers: pgliteParsers,
      ...(loadDataDir === undefined ? {} : { loadDataDir: new File([loadDataDir], "dump.gz") })
    })
  )

const closeEngine = (engine: PgliteEngine) => Effect.isSuccess(engineCall(() => engine.close()))

const writeFileAtomic = (path: string, bytes: Uint8Array) => {
  const temp = `${path}.${token()}.tmp`
  const fd = openSync(temp, "wx", 0o600)
  try {
    writeSync(fd, bytes)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(temp, path)
}

const planBackupPaths = (source: string, output: string, sidecar: string) => {
  const lock = `${source}.lock`
  if (samePath(output, source) || isInside(output, source)) return "backup output must be outside the data directory"
  if (samePath(sidecar, source) || isInside(sidecar, source)) return "backup sidecar must be outside the data directory"
  for (const reserved of [lock, `${lock}.claim`, pgliteMarkerPath(source)]) {
    if (samePath(output, reserved) || samePath(sidecar, reserved)) return `backup path collides with ${reserved}`
  }
  if (existsSync(output) && !existsSync(`${output}.previous`)) return undefined
  return undefined
}

const preservePreviousPair = (output: string) => {
  if (!existsSync(output)) return
  const stamp = `${now().replaceAll(/[:.]/g, "-")}-${token()}`
  const next = `${output}.previous-${stamp}`
  renameSync(output, next)
  const sidecar = sidecarPath(output)
  if (existsSync(sidecar)) renameSync(sidecar, `${next}${SIDECAR_SUFFIX}`)
}

const readSidecar = (dump: string) => {
  try {
    const decoded = decodeSidecar(readFileSync(sidecarPath(dump), "utf8"))
    return Option.isSome(decoded) ? decoded.value : undefined
  } catch {
    return undefined
  }
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

const readJournal = (target: string) => {
  try {
    const decoded = decodeJournal(readFileSync(journalPath(target), "utf8"))
    return Option.isSome(decoded) ? decoded.value : undefined
  } catch {
    return undefined
  }
}

const writeJournal = (target: string, journal: Journal, phase: Journal["phase"]) => {
  writeFileAtomic(journalPath(target), new TextEncoder().encode(encodeJournal({ ...journal, phase })))
}

const writeRestoreToken = (staging: string, value: string) => {
  writeFileAtomic(join(staging, RESTORE_TOKEN_FILE), new TextEncoder().encode(value))
}

const hasRestoreToken = (target: string, value: string) => {
  try {
    return readFileSync(join(target, RESTORE_TOKEN_FILE), "utf8").trim() === value
  } catch {
    return false
  }
}

const verifyRestoredTarget = (target: string, tokenValue: string) => {
  if (!hasRestoreToken(target, tokenValue)) return false
  if (readPglitePgVersion(target) === undefined) return false
  return readPgliteMarker(target).ok
}

export const verifyPgliteDump = (dumpFile: string): Effect.Effect<RestoreOutcome> =>
  Effect.gen(function* () {
    if (!existsSync(dumpFile)) return refusedRestore("dump-missing", `no dump at ${dumpFile}`)
    const sidecar = readSidecar(dumpFile)
    if (sidecar === undefined) {
      return refusedRestore("sidecar-missing", `no sidecar at ${sidecarPath(dumpFile)}`)
    }
    if (sidecar.v !== 1) return refusedRestore("version-mismatch", "unsupported sidecar version")
    const bytes = new Uint8Array(readFileSync(dumpFile))
    if (bytes.byteLength !== sidecar.dumpBytes) {
      return refusedRestore("size-mismatch", "dump size does not match the sidecar")
    }
    if (sha256(bytes) !== sidecar.sha256) {
      return refusedRestore("checksum-mismatch", "dump checksum does not match the sidecar")
    }
    const staging = `${dumpFile}.verify-${token()}`
    return yield* Effect.gen(function* () {
      mkdirSync(staging, { recursive: true, mode: 0o700 })
      const engine = yield* loadEngine(staging, bytes)
      yield* engineCall(() => engine.query("SELECT 1"))
      if (engine.syncToFs !== undefined) yield* engineCall(() => engine.syncToFs())
      const closed = yield* closeEngine(engine)
      if (!closed) return failedRestore("close-failed", "verify staging close failed")
      return okRestore({ dataDir: staging, previousDir: undefined, marker: sidecar.marker })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(failedRestore("load-failed", errorMessage(Cause.squash(cause))))
      ),
      Effect.ensuring(
        Effect.sync(() => {
          rmSync(staging, { recursive: true, force: true, maxRetries: 5 })
        })
      )
    )
  })

export const backupPglite = (input: BackupPgliteInput): Effect.Effect<BackupOutcome> =>
  Effect.gen(function* () {
    const parsed = parsePgliteDataDir(input.dataDir)
    if (parsed.kind !== "file") {
      return refusedBackup("source-missing", "backup requires a file-backed data directory")
    }
    const resolvedSource = yield* Effect.sync(() => {
      try {
        return { ok: true as const, source: resolveExistingPgliteDataDir(input.dataDir) }
      } catch {
        return { ok: false as const }
      }
    })
    if (!resolvedSource.ok) {
      return refusedBackup("source-missing", `no PGlite data directory at ${input.dataDir}`)
    }
    const source = resolvedSource.source
    if (!existsSync(join(source.operationalPath, "PG_VERSION"))) {
      return refusedBackup("source-not-pglite", "source has no PG_VERSION")
    }
    if (hasLiveClusterMarker(source.operationalPath)) {
      return refusedBackup(
        "lock-live",
        "stop the app; do not use --force while a writer is live"
      )
    }
    const kind = checkFilesystem(source.operationalPath, input.allowUnsafeFilesystem)
    if (kind === undefined) {
      return refusedBackup("unsafe-filesystem", "source filesystem is not local")
    }
    const output = resolve(input.outputFile)
    const sidecar = sidecarPath(output)
    const pathProblem = planBackupPaths(source.operationalPath, output, sidecar)
    if (pathProblem !== undefined) return refusedBackup("reserved-path", pathProblem)
    if (existsSync(output) && input.outputForce !== true) {
      return refusedBackup(
        "output-exists",
        "output exists; use --output-force to preserve the previous pair"
      )
    }
    const markerCheck = readPgliteMarker(source.operationalPath)
    if (!markerCheck.ok) {
      return refusedBackup(
        "source-not-pglite",
        `source marker is ${markerCheck.issue}; start the app once to adopt the directory before backing it up`
      )
    }
    const installed = {
      engineVersion: resolvePgliteEngineVersion(),
      postgresVersion: readPglitePgVersion(source.operationalPath),
      miraVersion: resolveMiraVersion()
    }
    const compatible = checkPgliteMarker(markerCheck.marker, installed)
    if (!compatible.ok) {
      return refusedBackup("version-mismatch", `source marker is incompatible: ${compatible.issue}`)
    }
    const lock = acquireLock(source, {
      recoverStale: input.recoverStale === true,
      instanceId: input.instanceId,
      filesystem: kind
    })
    if (!lock.ok) return refusedBackup(lock.reason, "the data directory is locked")
    const metadata = input.metadata ?? {
      schemaTable: DEFAULT_SCHEMA_TABLE,
      migrationsTable: DEFAULT_MIGRATIONS_TABLE
    }
    if (!validateMetadata(metadata)) {
      return refusedBackup("reserved-path", "metadata names must be 1-63 identifier characters")
    }

    return yield* Effect.gen(function* () {
      const engine = yield* loadEngine(source.operationalPath)
      const dumped = yield* Effect.gen(function* () {
        if (engine.syncToFs !== undefined) yield* engineCall(() => engine.syncToFs())
        return yield* engineCall(() => engine.dumpDataDir("gzip"))
      }).pipe(
        Effect.match({
          onFailure: (error: PgliteEngineError) => ({ ok: false as const, message: errorMessage(error.cause) }),
          onSuccess: (dump: Blob | File) => ({ ok: true as const, dump })
        })
      )
      if (!dumped.ok) {
        yield* closeEngine(engine)
        return failedBackup("dump-failed", dumped.message)
      }
      if (!(yield* closeEngine(engine))) {
        return failedBackup("close-failed", "PGlite did not close; the lock is kept")
      }
      const bytes = new Uint8Array(yield* Effect.promise(() => dumped.dump.arrayBuffer()))
      if (existsSync(output) && input.outputForce === true) preservePreviousPair(output)
      writeFileAtomic(output, bytes)
      const sidecarValue: Sidecar = {
        v: 1,
        format: "pglite-datadir-gzip",
        dumpBytes: bytes.byteLength,
        expandedBytes: bytes.byteLength * 4,
        sha256: sha256(bytes),
        metadata,
        marker: markerCheck.marker
      }
      writeFileAtomic(sidecar, new TextEncoder().encode(encodeSidecar(sidecarValue)))
      const verified = yield* verifyPgliteDump(output)
      if (verified._tag !== "ok") {
        rmSync(output, { force: true })
        rmSync(sidecar, { force: true })
        return failedBackup(
          "write-failed",
          "the dump did not pass verify; the previous pair was kept"
        )
      }
      return okBackup({
        outputFile: output,
        sidecarFile: sidecar,
        bytes: bytes.byteLength,
        marker: markerCheck.marker
      })
    }).pipe(
      Effect.catch((error: PgliteEngineError) =>
        Effect.succeed(failedBackup("create-failed", errorMessage(error.cause)))
      ),
      Effect.ensuring(Effect.sync(() => releasePgliteLock(source.lockPath, lock.holder)))
    )
  })

const classifyTarget = (target: string) => {
  if (!existsSync(target)) return undefined
  if (hasLiveClusterMarker(target)) return "target-unrelated"
  const entries = readdirSync(target)
  if (entries.length === 0) return undefined
  const marker = readPgliteMarker(target)
  if (marker.ok) return undefined
  if (marker.issue === "missing") return "target-unrelated"
  return "target-corrupt-marker"
}

export const restorePglite = (input: RestorePgliteInput): Effect.Effect<RestoreOutcome> =>
  Effect.gen(function* () {
    if (!existsSync(input.dumpFile)) {
      return refusedRestore("dump-missing", `no dump at ${input.dumpFile}`)
    }
    const sidecar = readSidecar(input.dumpFile)
    if (sidecar === undefined) return refusedRestore("sidecar-missing", "restore requires a sidecar")
    const verified = yield* verifyPgliteDump(input.dumpFile)
    if (verified._tag === "refused" || verified._tag === "failed") return verified
    const target = resolve(input.dataDir)
    if (existsSync(journalPath(target))) {
      return refusedRestore("journal-active", "a restore journal exists; run restore --resume first")
    }
    const bad = classifyTarget(target)
    if (bad !== undefined) {
      return refusedRestore(bad, `target ${target} is not a Mira PGlite directory`)
    }
    if (existsSync(target) && !input.replace) {
      return refusedRestore("target-non-empty", "target exists; use --replace")
    }
    if (input.targetMetadata !== undefined && !validateMetadata(input.targetMetadata)) {
      return refusedRestore("metadata-mismatch", "target metadata names are invalid")
    }
    const metadata = input.targetMetadata ?? sidecar.metadata
    if (
      metadata.schemaTable !== sidecar.metadata.schemaTable ||
      metadata.migrationsTable !== sidecar.metadata.migrationsTable
    ) {
      return refusedRestore("metadata-mismatch", "target metadata does not match the sidecar")
    }
    const resolved = resolvePgliteLockKey(target)
    const kind = checkFilesystem(resolved.operationalPath, input.allowUnsafeFilesystem)
    if (kind === undefined) {
      return refusedRestore("unsafe-filesystem", "target filesystem is not local")
    }
    const lock = acquireLock(resolved, {
      recoverStale: input.recoverStale === true,
      instanceId: input.instanceId,
      filesystem: kind
    })
    if (!lock.ok) return refusedRestore(lock.reason, "the target is locked")

    return yield* Effect.gen(function* () {
      if (!existsSync(target)) mkdirSync(target, { recursive: true, mode: 0o700 })
      const staging = `${target}.restore-${token()}`
      const previous = `${target}.previous-${token()}`
      if (existsSync(staging)) {
        return refusedRestore("staging-exists", "staging directory already exists")
      }
      mkdirSync(staging, { recursive: true, mode: 0o700 })
      const journal = {
        v: 1 as const,
        token: token(),
        target: canonical(target),
        staging: canonical(staging),
        previous: canonical(previous),
        phase: "prepared" as const,
        dumpFile: resolve(input.dumpFile),
        sidecarFile: sidecarPath(resolve(input.dumpFile)),
        metadata
      }
      writeFileAtomic(journalPath(target), new TextEncoder().encode(encodeJournal(journal)))

      const loaded = yield* loadEngine(staging, new Uint8Array(readFileSync(input.dumpFile))).pipe(
        Effect.match({
          onFailure: (error: PgliteEngineError) => ({ ok: false as const, message: errorMessage(error.cause) }),
          onSuccess: (engine: PgliteEngine) => ({ ok: true as const, engine })
        })
      )
      if (!loaded.ok) {
        rmSync(staging, { recursive: true, force: true })
        rmSync(journalPath(target), { force: true })
        return failedRestore("load-failed", loaded.message)
      }
      const engine = loaded.engine
      const checked = yield* Effect.gen(function* () {
        yield* engineCall(() => engine.query("SELECT 1"))
        const syncToFs = engine.syncToFs
        if (syncToFs !== undefined) yield* engineCall(() => syncToFs.call(engine))
      }).pipe(
        Effect.match({
          onFailure: (error: PgliteEngineError) => errorMessage(error.cause),
          onSuccess: () => undefined
        })
      )
      if (checked !== undefined) {
        yield* closeEngine(engine)
        rmSync(staging, { recursive: true, force: true })
        rmSync(journalPath(target), { force: true })
        return failedRestore("load-failed", checked)
      }
      if (!(yield* closeEngine(engine))) {
        rmSync(staging, { recursive: true, force: true })
        rmSync(journalPath(target), { force: true })
        return failedRestore("close-failed", "staging did not close")
      }
      writeRestoreToken(staging, journal.token)
      writeJournal(target, journal, "staged")
      if (existsSync(target)) renameSync(target, previous)
      writeJournal(target, journal, "target-moved")
      writeJournal(target, journal, "swapping")
      renameSync(staging, target)
      writeJournal(target, journal, "swapped")
      writePgliteMarker(target, {
        engineVersion: resolvePgliteEngineVersion() ?? "unknown",
        postgresVersion: sidecar.marker.postgresVersion,
        pgVersion: readPglitePgVersion(target) ?? sidecar.marker.pgVersion,
        miraVersion: resolveMiraVersion(),
        createdAt: sidecar.marker.createdAt
      })
      writeJournal(target, journal, "complete")
      if (!verifyRestoredTarget(target, journal.token)) {
        return failedRestore("verify-failed", "restored target did not verify")
      }
      return okRestore({
        dataDir: target,
        previousDir: existsSync(previous) ? previous : undefined,
        marker: sidecar.marker
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(failedRestore("verify-failed", errorMessage(Cause.squash(cause))))
      ),
      Effect.ensuring(Effect.sync(() => releasePgliteLock(resolved.lockPath, lock.holder)))
    )
  })

export interface ResumePgliteOptions {
  readonly cleanupPrevious?: boolean
  readonly continueSwap?: boolean
  readonly instanceId?: string
}

interface ResumeLockedInput {
  readonly target: string
  readonly journal: Journal
  readonly options: ResumePgliteOptions | undefined
}

const resumeLocked = (input: ResumeLockedInput) => {
  const target = input.target
  const journal = input.journal
  const options = input.options
  const staging = journal.staging
  const previous = journal.previous
  const finish = (marker: PgliteMarker) =>
    okRestore({
      dataDir: target,
      previousDir: existsSync(previous) ? previous : undefined,
      marker
    })

  switch (journal.phase) {
    case "prepared": {
      rmSync(staging, { recursive: true, force: true })
      rmSync(journalPath(target), { force: true })
      const marker = readPgliteMarker(target)
      if (!marker.ok) return failedRestore("verify-failed", "target has no marker after resume")
      return finish(marker.marker)
    }
    case "staged": {
      if (existsSync(target)) {
        rmSync(staging, { recursive: true, force: true })
        rmSync(journalPath(target), { force: true })
        const marker = readPgliteMarker(target)
        if (!marker.ok) return failedRestore("verify-failed", "target has no marker after resume")
        return finish(marker.marker)
      }
      if (existsSync(previous) && options?.continueSwap !== true) {
        writeJournal(target, journal, "rolling-back")
        renameSync(previous, target)
        writeJournal(target, journal, "failed")
        const marker = readPgliteMarker(target)
        if (!marker.ok) {
          return failedRestore("rollback-failed", "previous directory has no marker")
        }
        return finish(marker.marker)
      }
      if (!existsSync(staging)) {
        writeJournal(target, journal, "failed")
        return failedRestore("rollback-failed", "target, staging, and previous are missing")
      }
      writeJournal(target, journal, "target-moved")
      writeJournal(target, journal, "swapping")
      renameSync(staging, target)
      writeJournal(target, journal, "swapped")
      if (!verifyRestoredTarget(target, journal.token)) {
        writeJournal(target, journal, "failed")
        return failedRestore("verify-failed", "swapped target did not verify")
      }
      writeJournal(target, journal, "complete")
      const marker = readPgliteMarker(target)
      if (!marker.ok) return failedRestore("verify-failed", "target has no marker after swap")
      return finish(marker.marker)
    }
    case "target-moved":
    case "swapping": {
      if (existsSync(target) && !verifyRestoredTarget(target, journal.token)) {
        writeJournal(target, journal, "failed")
        return failedRestore("verify-failed", "target exists but does not carry the restore token")
      }
      if (!existsSync(target) && existsSync(staging)) {
        writeJournal(target, journal, "swapping")
        renameSync(staging, target)
        writeJournal(target, journal, "swapped")
        if (!verifyRestoredTarget(target, journal.token)) {
          writeJournal(target, journal, "failed")
          return failedRestore("verify-failed", "swapped target did not verify")
        }
      }
      if (!existsSync(target) && existsSync(previous)) {
        writeJournal(target, journal, "rolling-back")
        renameSync(previous, target)
        writeJournal(target, journal, "failed")
        const marker = readPgliteMarker(target)
        if (!marker.ok) {
          return failedRestore("rollback-failed", "previous directory has no marker")
        }
        return finish(marker.marker)
      }
      if (!existsSync(target)) {
        writeJournal(target, journal, "failed")
        return failedRestore("rollback-failed", "target and previous are both missing")
      }
      writeJournal(target, journal, "complete")
      const marker = readPgliteMarker(target)
      if (!marker.ok) return failedRestore("verify-failed", "target has no marker after swap")
      return finish(marker.marker)
    }
    case "swapped":
    case "verified":
    case "complete": {
      if (!verifyRestoredTarget(target, journal.token)) {
        writeJournal(target, journal, "failed")
        return failedRestore("verify-failed", "target token or marker is missing")
      }
      writeJournal(target, journal, "complete")
      if (options?.cleanupPrevious === true && existsSync(previous)) {
        rmSync(previous, { recursive: true, force: true })
      }
      if (!existsSync(previous)) rmSync(journalPath(target), { force: true })
      const marker = readPgliteMarker(target)
      if (!marker.ok) return failedRestore("verify-failed", "target has no marker")
      return finish(marker.marker)
    }
    case "rolling-back": {
      if (existsSync(target) && !existsSync(previous)) {
        writeJournal(target, journal, "failed")
        const marker = readPgliteMarker(target)
        if (!marker.ok) return failedRestore("rollback-failed", "target has no marker")
        return finish(marker.marker)
      }
      if (!existsSync(target) && existsSync(previous)) {
        renameSync(previous, target)
        writeJournal(target, journal, "failed")
        const marker = readPgliteMarker(target)
        if (!marker.ok) return failedRestore("rollback-failed", "previous has no marker")
        return finish(marker.marker)
      }
      writeJournal(target, journal, "failed")
      return failedRestore(
        "rollback-failed",
        "rolling-back state has both or neither copy"
      )
    }
    default: {
      writeJournal(target, journal, "failed")
      return failedRestore("rollback-failed", "unknown journal phase")
    }
  }
}

export const resumePgliteRestore = (
  dataDir: string,
  options?: ResumePgliteOptions
): Effect.Effect<RestoreOutcome> =>
  Effect.gen(function* () {
    const target = resolve(dataDir)
    const journal = readJournal(target)
    if (journal === undefined) {
      return refusedRestore(
        "journal-invalid",
        `no readable restore journal at ${journalPath(target)}`
      )
    }
    if (journal.phase === "failed") {
      return failedRestore(
        "rollback-failed",
        `restore is failed; target ${journal.target}, staging ${journal.staging}, previous ${journal.previous}. Inspect both directories before removing the journal.`
      )
    }
    const resolved = resolvePgliteLockKey(target)
    const kind = checkFilesystem(resolved.operationalPath, true)
    if (kind === undefined) {
      return refusedRestore("unsafe-filesystem", "target filesystem is not local")
    }
    const lock = acquireLock(resolved, {
      recoverStale: true,
      instanceId: options?.instanceId,
      filesystem: kind
    })
    if (!lock.ok) return refusedRestore(lock.reason, "the target is locked")

    return yield* Effect.sync(() => resumeLocked({ target, journal, options })).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(failedRestore("rollback-failed", errorMessage(Cause.squash(cause))))
      ),
      Effect.ensuring(Effect.sync(() => releasePgliteLock(resolved.lockPath, lock.holder)))
    )
  })
