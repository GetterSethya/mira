import {
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
  writeSync
} from "node:fs"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { hostname } from "node:os"
import { dirname, join, parse as parsePath, resolve, sep } from "node:path"

import { Effect, Option, Schema } from "effect"

export type PgliteLockReason =
  | "different-instance"
  | "data-dir-mismatch"
  | "boot-id-mismatch"
  | "pidns-mismatch"
  | "start-time-mismatch"
  | "live"
  | "in-process"
  | "liveness-unverified"

export type PgliteConfigErrorReason =
  | "option"
  | "path"
  | "filesystem"
  | "marker"
  | "lock"
  | "unclassified"

export type FilesystemKind = "local" | "network" | "unknown"

export type ParsePgliteDataDirResult =
  | { readonly kind: "memory" }
  | { readonly kind: "file"; readonly path: string }

export interface PgliteLockHolder {
  readonly pid: number
  readonly host: string
  readonly instanceId: string
  readonly acquiredAt: string
  readonly pidStartTime?: string
  readonly bootId?: string
  readonly pidns?: string
}

export interface PgliteLockPayload extends PgliteLockHolder {
  readonly v: 1
  readonly token: string
  readonly dataDir: string
}

export type PgliteLockRead =
  | { readonly status: "missing" }
  | { readonly status: "unparseable"; readonly ageMs: number }
  | { readonly status: "holder"; readonly holder: PgliteLockPayload; readonly ageMs: number }

export type PgliteLockAttempt =
  | { readonly _tag: "acquired"; readonly holder: PgliteLockPayload }
  | { readonly _tag: "retry"; readonly reason: "pending" | "claim-busy" }
  | { readonly _tag: "locked"; readonly reason: PgliteLockReason; readonly holder: PgliteLockPayload }
  | { readonly _tag: "unparseable"; readonly ageMs: number }

export type ReleasePgliteLockResult = "released" | "missing" | "mismatch" | "failed"

export interface PgliteLockAcquireOptions {
  readonly instanceId: string
  readonly filesystem: FilesystemKind
  readonly recoverStaleLock: "never" | "same-instance"
  readonly pendingGraceMs: number
  readonly claimStaleMs?: number
  readonly now?: () => number
}

export interface ForceUnlockResult {
  readonly lockPath: string
  readonly movedTo: string
  readonly holder: PgliteLockHolder | null
}

export interface PgliteLockIdentity {
  readonly instanceId: string
  readonly host: string
  readonly pidStartTime?: string
  readonly bootId?: string
  readonly pidns?: string
}

export interface ResolvedPgliteDataDir {
  readonly operationalPath: string
  readonly lockKey: string
  readonly lockPath: string
}

const PgliteLockReasonSchema = Schema.Literals([
  "different-instance",
  "data-dir-mismatch",
  "boot-id-mismatch",
  "pidns-mismatch",
  "start-time-mismatch",
  "live",
  "in-process",
  "liveness-unverified"
])

export const PgliteLockHolderSchema = Schema.Struct({
  pid: Schema.Finite,
  host: Schema.String,
  instanceId: Schema.String,
  acquiredAt: Schema.String,
  pidStartTime: Schema.optional(Schema.String),
  bootId: Schema.optional(Schema.String),
  pidns: Schema.optional(Schema.String)
})

export class PgliteConfigError extends Schema.TaggedError<
  PgliteConfigError,
  { readonly brand: unique symbol }
>()("PgliteConfigError", {
  message: Schema.String,
  reason: Schema.Literals(["option", "path", "filesystem", "marker", "lock", "unclassified"])
}) {
  static new(
    message: string,
    options?: { readonly reason?: PgliteConfigErrorReason; readonly cause?: unknown }
  ) {
    return new PgliteConfigError({
      message,
      reason: options?.reason ?? "unclassified"
    })
  }
}

export class PgliteDataDirLockedError extends Schema.TaggedError<
  PgliteDataDirLockedError,
  { readonly brand: unique symbol }
>()("PgliteDataDirLockedError", {
  message: Schema.String,
  lockPath: Schema.String,
  holder: PgliteLockHolderSchema,
  pid: Schema.Finite,
  host: Schema.String,
  instanceId: Schema.String,
  acquiredAt: Schema.String,
  reason: PgliteLockReasonSchema,
  unlockCommand: Schema.NullOr(Schema.String)
}) {
  static new(
    lockPath: string,
    holder: PgliteLockHolder,
    reason: PgliteLockReason,
    dataDir: string
  ) {
    const unlockCommand = reason === "in-process" ? null : `mira-pglite-unlock "${dataDir}" --force`
    return new PgliteDataDirLockedError({
      message: [
        `PGlite data directory is locked: ${lockPath}`,
        `holder: pid=${holder.pid} host=${holder.host} instance=${holder.instanceId} acquired=${holder.acquiredAt}`,
        `reason: ${reason}`,
        unlockCommand === null
          ? "This process already holds the directory. Build one PgliteDatabase layer per dataDir and share the context."
          : `Recover with: ${unlockCommand}`
      ].join("\n"),
      lockPath,
      holder: {
        pid: holder.pid,
        host: holder.host,
        instanceId: holder.instanceId,
        acquiredAt: holder.acquiredAt,
        ...(holder.pidStartTime === undefined ? {} : { pidStartTime: holder.pidStartTime }),
        ...(holder.bootId === undefined ? {} : { bootId: holder.bootId }),
        ...(holder.pidns === undefined ? {} : { pidns: holder.pidns })
      },
      pid: holder.pid,
      host: holder.host,
      instanceId: holder.instanceId,
      acquiredAt: holder.acquiredAt,
      reason,
      unlockCommand
    })
  }
}

const TOKEN_PATTERN = /^[0-9a-f]{32}$/
const LOCK_VERSION = 1
const DEFAULT_CLAIM_STALE_MS = 5_000
const QUARANTINE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000

const PayloadSchema = Schema.Struct({
  v: Schema.Finite,
  pid: Schema.Finite,
  pidStartTime: Schema.optional(Schema.String),
  bootId: Schema.optional(Schema.String),
  pidns: Schema.optional(Schema.String),
  instanceId: Schema.String,
  host: Schema.String,
  token: Schema.String,
  acquiredAt: Schema.String,
  dataDir: Schema.String
})

const PayloadJson = Schema.fromJsonString(PayloadSchema)
const decodePayloadJson = Schema.decodeUnknownOption(PayloadJson)

const randomHex = (bytes: number) => randomBytes(bytes).toString("hex")

const errorCode = (error: unknown) => {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined
  const code = error.code
  return typeof code === "string" ? code : undefined
}

const toHolder = (payload: PgliteLockPayload) => ({
  pid: payload.pid,
  host: payload.host,
  instanceId: payload.instanceId,
  acquiredAt: payload.acquiredAt,
  ...(payload.pidStartTime === undefined ? {} : { pidStartTime: payload.pidStartTime }),
  ...(payload.bootId === undefined ? {} : { bootId: payload.bootId }),
  ...(payload.pidns === undefined ? {} : { pidns: payload.pidns })
})

// @explicit-return -- keeps the literal lock version and optional identity fields
const decodePayload = (raw: string): PgliteLockPayload | undefined => {
  const decoded = decodePayloadJson(raw)
  if (Option.isNone(decoded)) return undefined
  const payload = decoded.value
  if (payload.v !== LOCK_VERSION) return undefined
  if (!Number.isSafeInteger(payload.pid) || payload.pid <= 0) return undefined
  if (!TOKEN_PATTERN.test(payload.token)) return undefined
  if (payload.instanceId.length === 0 || payload.host.length === 0 || payload.dataDir.length === 0) {
    return undefined
  }
  return {
    v: LOCK_VERSION,
    pid: payload.pid,
    instanceId: payload.instanceId,
    host: payload.host,
    token: payload.token,
    acquiredAt: payload.acquiredAt,
    dataDir: payload.dataDir,
    ...(payload.pidStartTime === undefined ? {} : { pidStartTime: payload.pidStartTime }),
    ...(payload.bootId === undefined ? {} : { bootId: payload.bootId }),
    ...(payload.pidns === undefined ? {} : { pidns: payload.pidns })
  }
}

const encodePayload = (payload: PgliteLockPayload) => Schema.encodeSync(PayloadJson)(payload)

/** Internal test seam: write a synthetic lock with the runtime verification. */
export const writePgliteLockPayload = (lockPath: string, payload: PgliteLockPayload) =>
  writeLock(lockPath, payload)

const readProc = (path: string) => {
  try {
    return readFileSync(path, "utf8").trim()
  } catch {
    return undefined
  }
}

export const readPidStartTime = (pid: number): string | undefined => {
  const raw = readProc(`/proc/${pid}/stat`)
  if (raw === undefined) return undefined
  const close = raw.lastIndexOf(")")
  if (close < 0) return undefined
  const fields = raw.slice(close + 2).split(" ")
  return fields[19]
}

const readBootId = () => readProc("/proc/sys/kernel/random/boot_id")
const readPidns = () => {
  try {
    return readlinkSync("/proc/self/ns/pid")
  } catch {
    return undefined
  }
}

export const identitySnapshot = (instanceId: string = hostname()): PgliteLockIdentity => {
  const bootId = readBootId()
  const pidns = readPidns()
  const pidStartTime = readPidStartTime(process.pid)
  return {
    instanceId,
    host: hostname(),
    ...(bootId === undefined ? {} : { bootId }),
    ...(pidns === undefined ? {} : { pidns }),
    ...(pidStartTime === undefined ? {} : { pidStartTime })
  }
}

export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = errorCode(error)
    if (code === "ESRCH") return false
    if (code === "EPERM") return true
    throw PgliteConfigError.new(`cannot probe pid ${pid}: ${code ?? "unknown error"}`, {
      reason: "lock"
    })
  }
}

const NETWORK_MAGIC = new Set([
  0x6969, 0xff534d42, 0xfe534d42, 0x01021997, 0x65735546, 0x5346414f, 0x00c36400, 0x7461636f
])

const LOCAL_MAGIC = new Set([
  0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630, 0x2fc12fc1, 0xf2f52010, 0xca451a4e, 0x1a,
  0x4244, 0x4d44, 0x2011bab0, 0x5346544e
])

export const classifyFilesystemMagic = (
  type: number,
  platform: NodeJS.Platform
): FilesystemKind => {
  if (platform === "win32") return "unknown"
  const normalized = type >>> 0
  if (NETWORK_MAGIC.has(normalized)) return "network"
  if (LOCAL_MAGIC.has(normalized)) return "local"
  return "unknown"
}

export const parseWindowsDriveType = (output: string): FilesystemKind => {
  const value = output.trim()
  if (value === "4") return "network"
  if (value === "2" || value === "3") return "local"
  return "unknown"
}

const windowsDrive = (path: string) => {
  const match = /^([A-Za-z]:)[\\/]/.exec(path)
  return match?.[1]
}

const windowsDriveKind = (path: string) => {
  const drive = windowsDrive(path)
  if (drive === undefined) return "unknown"
  const command = `(Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}'").DriveType`
  try {
    const output = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { encoding: "utf8", timeout: 5_000 }
    )
    return parseWindowsDriveType(output)
  } catch {
    return "unknown"
  }
}

export const filesystemKind = (path: string): FilesystemKind => {
  if (process.platform === "win32") return windowsDriveKind(path)
  try {
    return classifyFilesystemMagic(statfsSync(path).type, process.platform)
  } catch {
    return "unknown"
  }
}

export const isSameFilesystem = (dataDev: number, parentDev: number) => dataDev === parentDev

export const parsePgliteDataDir = (input: unknown): ParsePgliteDataDirResult => {
  if (input === undefined) return { kind: "memory" }
  if (typeof input !== "string") {
    throw PgliteConfigError.new("dataDir must be a string", { reason: "path" })
  }
  if (input === "" || input === "memory://") return { kind: "memory" }
  if (input.trim().length === 0) {
    throw PgliteConfigError.new("dataDir must not be whitespace-only", { reason: "path" })
  }
  if (input.includes("\0")) {
    throw PgliteConfigError.new("dataDir must not contain a NUL byte", { reason: "path" })
  }
  if (input.startsWith("\\\\?\\")) {
    throw PgliteConfigError.new("dataDir must not use the \\\\?\\ prefix; use a bare path", {
      reason: "path"
    })
  }
  if (input.startsWith("\\\\")) {
    throw PgliteConfigError.new("dataDir must not be a UNC path; use a local bare path", {
      reason: "path"
    })
  }
  if (/^[A-Za-z]:[\\/]/.test(input)) {
    return { kind: "file", path: input }
  }
  if (/^[A-Za-z]:(?![\\/])/.test(input)) {
    throw PgliteConfigError.new("dataDir must use an absolute drive path such as C:\\mira", {
      reason: "path"
    })
  }
  if (input.startsWith("file://")) {
    if (process.platform === "win32") {
      throw PgliteConfigError.new("file:// is not supported on Windows; use a bare path", {
        reason: "path"
      })
    }
    if (/^file:\/\/localhost(?:[:/]|$)/i.test(input)) {
      throw PgliteConfigError.new("file:// URLs with a host are not supported", {
        reason: "path"
      })
    }
    let url: URL
    try {
      url = new URL(input)
    } catch (error) {
      throw PgliteConfigError.new("dataDir is not a valid file URL", {
        reason: "path",
        cause: error
      })
    }
    if (url.hostname !== "") {
      throw PgliteConfigError.new("file:// URLs with a host are not supported", {
        reason: "path"
      })
    }
    try {
      return { kind: "file", path: decodeURIComponent(url.pathname) }
    } catch (error) {
      throw PgliteConfigError.new("dataDir has malformed percent encoding", {
        reason: "path",
        cause: error
      })
    }
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(input)) {
    throw PgliteConfigError.new(
      `unsupported dataDir scheme in ${input}; browser storage is deferred to #32`,
      { reason: "path" }
    )
  }
  return { kind: "file", path: input }
}

const trimTrailingSeparators = (value: string) => {
  let current = resolve(value)
  while (current.length > 1 && current.endsWith(sep)) {
    current = current.slice(0, -1)
  }
  return current
}

const resolveFileDataDir = (input: string, create: boolean) => {
  const candidate = trimTrailingSeparators(input)
  if (candidate === parsePath(candidate).root) {
    throw PgliteConfigError.new(
      `dataDir must not be a filesystem root: ${candidate}. A lock at the volume root would block unrelated work.`,
      { reason: "path" }
    )
  }
  if (create) {
    try {
      mkdirSync(candidate, { recursive: true, mode: 0o700 })
    } catch (error) {
      throw PgliteConfigError.new(`cannot create PGlite data directory at ${candidate}`, {
        reason: "path",
        cause: error
      })
    }
  } else {
    try {
      if (!statSync(candidate).isDirectory()) {
        throw PgliteConfigError.new(`${candidate} is not a directory`, { reason: "path" })
      }
    } catch (error) {
      if (error instanceof PgliteConfigError) throw error
      throw PgliteConfigError.new(`no PGlite data directory at ${candidate}`, {
        reason: "path",
        cause: error
      })
    }
  }

  let real: string
  try {
    real = realpathSync.native(candidate)
  } catch (error) {
    throw PgliteConfigError.new(`cannot resolve PGlite data directory at ${candidate}`, {
      reason: "path",
      cause: error
    })
  }

  const parent = dirname(real)
  try {
    const dataDev = statSync(real).dev
    const parentDev = statSync(parent).dev
    if (!isSameFilesystem(dataDev, parentDev)) {
      throw PgliteConfigError.new(
        `PGlite data directory ${real} is on a different filesystem from its parent ${parent}; the sibling lock would be outside the mounted volume. Mount the volume at a parent and use a subdirectory.`,
        { reason: "path" }
      )
    }
  } catch (error) {
    if (error instanceof PgliteConfigError) throw error
    throw PgliteConfigError.new(`cannot inspect PGlite data directory at ${real}`, {
      reason: "path",
      cause: error
    })
  }

  const lockKey = process.platform === "win32" ? real.toLowerCase() : real
  return { operationalPath: real, lockKey, lockPath: `${lockKey}.lock` }
}

export const resolvePgliteDataDir = (input: string): ResolvedPgliteDataDir =>
  resolveFileDataDir(input, true)

export const resolveExistingPgliteDataDir = (input: string): ResolvedPgliteDataDir =>
  resolveFileDataDir(input, false)

/**
 * Resolve a canonical data directory and its sibling lock path without creating
 * the directory. Used by restore, which must acquire the lock before it creates
 * a missing target.
 */
export const resolvePgliteLockKey = (input: string): ResolvedPgliteDataDir => {
  const parsed = parsePgliteDataDir(input)
  if (parsed.kind !== "file") {
    throw PgliteConfigError.new("cannot lock an in-memory PGlite data directory", {
      reason: "path"
    })
  }
  const candidate = trimTrailingSeparators(parsed.path)
  if (candidate === parsePath(candidate).root) {
    throw PgliteConfigError.new(
      `dataDir must not be a filesystem root: ${candidate}. A lock at the volume root would block unrelated work.`,
      { reason: "path" }
    )
  }
  const parent = dirname(candidate)
  let realParent: string
  try {
    realParent = realpathSync.native(parent)
  } catch (error) {
    throw PgliteConfigError.new(`cannot resolve the parent of PGlite data directory ${candidate}`, {
      reason: "path",
      cause: error
    })
  }
  const real = join(realParent, parsePath(candidate).base)
  const lockKey = process.platform === "win32" ? real.toLowerCase() : real
  return { operationalPath: real, lockKey, lockPath: `${lockKey}.lock` }
}

export const pgliteLockPath = (lockKey: string) => `${lockKey}.lock`

const lockAge = (lockPath: string) => {
  try {
    return Math.max(0, Date.now() - statSync(lockPath).mtimeMs)
  } catch {
    return 0
  }
}

export const readPgliteLock = (lockPath: string): PgliteLockRead => {
  let raw: string
  try {
    raw = readFileSync(lockPath, "utf8")
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { status: "missing" }
    return { status: "unparseable", ageMs: lockAge(lockPath) }
  }
  const holder = decodePayload(raw)
  if (holder === undefined) return { status: "unparseable", ageMs: lockAge(lockPath) }
  return { status: "holder", holder, ageMs: lockAge(lockPath) }
}

const fsyncParent = (lockPath: string) => {
  if (process.platform === "win32") return
  let fd: number | undefined
  try {
    fd = openSync(dirname(lockPath), "r")
    fsyncSync(fd)
  } catch (error) {
    const code = errorCode(error)
    if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EBADF" && code !== "EISDIR" && code !== "EPERM") {
      console.warn(`[pglite-lock] directory fsync failed for ${lockPath}: ${String(error)}`)
    }
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch (closeError) {
        if (errorCode(closeError) !== "EBADF") {
          console.warn(`[pglite-lock] failed to close directory fd: ${String(closeError)}`)
        }
      }
    }
  }
}

const writeLock = (lockPath: string, holder: PgliteLockPayload) => {
  const fd = openSync(lockPath, "wx", 0o600)
  try {
    writeSync(fd, encodePayload(holder))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  fsyncParent(lockPath)
  const read = readPgliteLock(lockPath)
  if (read.status !== "holder" || read.holder.token !== holder.token) {
    throw PgliteConfigError.new(
      `PGlite lock at ${lockPath} changed after creation; leaving the file in place`,
      { reason: "lock" }
    )
  }
}

// @explicit-return -- keeps the literal lock version
const holderFor = (instanceId: string, lockKey: string): PgliteLockPayload => {
  const identity = identitySnapshot(instanceId)
  return {
    v: LOCK_VERSION,
    pid: process.pid,
    instanceId: identity.instanceId,
    host: identity.host,
    token: randomHex(16),
    acquiredAt: new Date().toISOString(),
    dataDir: lockKey,
    ...(identity.pidStartTime === undefined ? {} : { pidStartTime: identity.pidStartTime }),
    ...(identity.bootId === undefined ? {} : { bootId: identity.bootId }),
    ...(identity.pidns === undefined ? {} : { pidns: identity.pidns })
  }
}

const staleVerdict = (
  observed: PgliteLockPayload,
  self: PgliteLockIdentity,
  recoverStaleLock: "never" | "same-instance",
  filesystem: FilesystemKind
) => {
  const optIn = recoverStaleLock === "same-instance" && filesystem === "local"
  if (
    observed.pid === process.pid &&
    observed.host === self.host &&
    (observed.pidStartTime === undefined ||
      observed.pidStartTime === readPidStartTime(process.pid))
  ) {
    return "in-process"
  }
  if (isProcessAlive(observed.pid)) {
    const liveStartTime = readPidStartTime(observed.pid)
    if (
      observed.pidStartTime !== undefined &&
      liveStartTime !== undefined &&
      observed.pidStartTime !== liveStartTime
    ) {
      return "start-time-mismatch"
    }
    return "live"
  }
  if (observed.instanceId !== self.instanceId) return "different-instance"
  if (observed.bootId !== undefined && self.bootId !== undefined && observed.bootId !== self.bootId) {
    return optIn ? "stale" : "boot-id-mismatch"
  }
  if (observed.pidns !== undefined && self.pidns !== undefined && observed.pidns !== self.pidns) {
    return optIn ? "stale" : "pidns-mismatch"
  }
  if (filesystem === "local") return "stale"
  if (
    observed.bootId !== undefined &&
    self.bootId !== undefined &&
    observed.bootId === self.bootId &&
    observed.pidns !== undefined &&
    self.pidns !== undefined &&
    observed.pidns === self.pidns
  ) {
    return "stale"
  }
  return "liveness-unverified"
}

const classify = (
  observed: PgliteLockPayload,
  self: PgliteLockIdentity,
  recoverStaleLock: "never" | "same-instance",
  filesystem: FilesystemKind,
  lockKey: string
) => {
  if (observed.dataDir !== lockKey) return "data-dir-mismatch"
  return staleVerdict(observed, self, recoverStaleLock, filesystem)
}

const quarantinePath = (lockPath: string, token: string) =>
  `${lockPath}.stale.${token}.${Date.now()}.${randomHex(16)}`

const restoreQuarantine = (quarantine: string, lockPath: string) => {
  try {
    copyFileSync(quarantine, lockPath, constants.COPYFILE_EXCL)
    unlinkSync(quarantine)
    return true
  } catch {
    return false
  }
}

const readQuarantine = (quarantine: string) => {
  try {
    return decodePayload(readFileSync(quarantine, "utf8"))
  } catch {
    return undefined
  }
}

type ClaimOutcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly reason: "claim-busy" }

const claimOwner = (claimPath: string) => {
  try {
    return readFileSync(join(claimPath, "owner"), "utf8")
  } catch {
    return undefined
  }
}

// @explicit-return -- preserves the discriminated ClaimOutcome union for callers
const withClaim = <A>(
  lockPath: string,
  now: () => number,
  claimStaleMs: number,
  body: () => A
): ClaimOutcome<A> => {
  const claimPath = `${lockPath}.claim`
  try {
    mkdirSync(claimPath, { mode: 0o700 })
  } catch (error) {
    if (errorCode(error) !== "EEXIST") {
      throw PgliteConfigError.new(`cannot create PGlite lock claim at ${claimPath}`, {
        reason: "lock",
        cause: error
      })
    }
    const owner = claimOwner(claimPath)
    if (owner === undefined) {
      try {
        const age = now() - statSync(claimPath).mtimeMs
        if (age > claimStaleMs) {
          rmSync(claimPath, { recursive: true, force: true })
        }
      } catch (error) {
        if (errorCode(error) !== "ENOENT") {
          console.warn(`[pglite-lock] failed to inspect stale claim ${claimPath}: ${String(error)}`)
        }
      }
    }
    return { ok: false, reason: "claim-busy" }
  }

  const token = randomHex(16)
  try {
    writeFileSync(join(claimPath, "owner"), token, { flag: "wx", mode: 0o600 })
  } catch {
    rmSync(claimPath, { recursive: true, force: true })
    return { ok: false, reason: "claim-busy" }
  }

  try {
    return { ok: true, value: body() }
  } finally {
    try {
      if (claimOwner(claimPath) === token) {
        rmSync(claimPath, { recursive: true, force: true })
      }
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        console.warn(`[pglite-lock] failed to remove claim ${claimPath}: ${String(error)}`)
      }
    }
  }
}

// @explicit-return -- return branches must narrow to the PgliteLockAttempt union
const takeOwnership = (
  lockPath: string,
  newHolder: PgliteLockPayload,
  observedToken: string,
  options: PgliteLockAcquireOptions,
  self: PgliteLockIdentity
): PgliteLockAttempt => {
  const now = options.now ?? Date.now
  const claimStaleMs = options.claimStaleMs ?? DEFAULT_CLAIM_STALE_MS
  const outcome = withClaim<PgliteLockAttempt>(lockPath, now, claimStaleMs, () => {
    const current = readPgliteLock(lockPath)
    if (current.status !== "holder") return { _tag: "retry", reason: "pending" }
    if (current.holder.token !== observedToken) {
      return { _tag: "locked", reason: "live", holder: current.holder }
    }
    const verdict = classify(
      current.holder,
      self,
      options.recoverStaleLock,
      options.filesystem,
      newHolder.dataDir
    )
    if (verdict !== "stale") {
      return { _tag: "locked", reason: verdict, holder: current.holder }
    }
    const quarantine = quarantinePath(lockPath, current.holder.token)
    try {
      renameSync(lockPath, quarantine)
    } catch {
      return { _tag: "retry", reason: "pending" }
    }
    const moved = readQuarantine(quarantine)
    if (moved === undefined || moved.token !== current.holder.token) {
      restoreQuarantine(quarantine, lockPath)
      return { _tag: "locked", reason: "live", holder: current.holder }
    }
    try {
      unlinkSync(quarantine)
    } catch {
      return { _tag: "retry", reason: "pending" }
    }
    try {
      writeLock(lockPath, newHolder)
      return { _tag: "acquired", holder: newHolder }
    } catch {
      return { _tag: "retry", reason: "pending" }
    }
  })
  if (!outcome.ok) return { _tag: "retry", reason: "claim-busy" }
  return outcome.value
}

export const tryAcquirePgliteLock = (
  lockPath: string,
  lockKey: string,
  options: PgliteLockAcquireOptions
): PgliteLockAttempt => {
  const self = identitySnapshot(options.instanceId)
  const holder = holderFor(options.instanceId, lockKey)
  try {
    writeLock(lockPath, holder)
    return { _tag: "acquired", holder }
  } catch (error) {
    if (errorCode(error) !== "EEXIST") {
      if (error instanceof PgliteConfigError) throw error
      throw PgliteConfigError.new(`cannot create PGlite lock at ${lockPath}`, {
        reason: "lock",
        cause: error
      })
    }
  }

  const read = readPgliteLock(lockPath)
  if (read.status === "missing") return { _tag: "retry", reason: "pending" }
  if (read.status === "unparseable") {
    return read.ageMs < options.pendingGraceMs
      ? { _tag: "retry", reason: "pending" }
      : { _tag: "unparseable", ageMs: read.ageMs }
  }

  const verdict = classify(read.holder, self, options.recoverStaleLock, options.filesystem, lockKey)
  if (verdict !== "stale") {
    return { _tag: "locked", reason: verdict, holder: read.holder }
  }
  return takeOwnership(lockPath, holder, read.holder.token, options, self)
}

export const acquirePgliteLockEffect = (
  lockPath: string,
  lockKey: string,
  options: PgliteLockAcquireOptions & { readonly lockTimeoutMs: number }
): Effect.Effect<PgliteLockPayload, never> =>
  Effect.gen(function* () {
    const deadline = Date.now() + options.lockTimeoutMs
    let delay = 25
    for (;;) {
      const attempt = yield* Effect.sync(() => tryAcquirePgliteLock(lockPath, lockKey, options))
      if (attempt._tag === "acquired") return attempt.holder
      if (attempt._tag === "locked") {
        return yield* Effect.die(
          PgliteDataDirLockedError.new(lockPath, toHolder(attempt.holder), attempt.reason, lockKey)
        )
      }
      if (attempt._tag === "unparseable") {
        return yield* Effect.die(
          PgliteConfigError.new(
            `PGlite lock at ${lockPath} is unreadable after ${attempt.ageMs}ms; run "mira-pglite-unlock "${lockKey}" --force" only after confirming no writer is active`,
            { reason: "lock" }
          )
        )
      }
      if (Date.now() >= deadline) {
        return yield* Effect.die(
          PgliteConfigError.new(
            `timed out after ${options.lockTimeoutMs}ms waiting for PGlite lock at ${lockPath}; run "mira-pglite-unlock "${lockKey}" --force" only after confirming no writer is active`,
            { reason: "lock" }
          )
        )
      }
      yield* Effect.sleep(delay + Math.floor(Math.random() * 25))
      delay = Math.min(delay * 2, 250)
    }
  })

export const releasePgliteLock = (
  lockPath: string,
  holder: PgliteLockPayload,
  options?: { readonly claimStaleMs?: number }
): ReleasePgliteLockResult => {
  const outcome = withClaim<ReleasePgliteLockResult>(
    lockPath,
    Date.now,
    options?.claimStaleMs ?? DEFAULT_CLAIM_STALE_MS,
    () => {
      const current = readPgliteLock(lockPath)
      if (current.status === "missing") return "missing"
      if (current.status !== "holder" || current.holder.token !== holder.token) {
        return "mismatch"
      }
      const quarantine = quarantinePath(lockPath, holder.token)
      try {
        renameSync(lockPath, quarantine)
      } catch {
        return "failed"
      }
      const moved = readQuarantine(quarantine)
      if (moved === undefined || moved.token !== holder.token) {
        restoreQuarantine(quarantine, lockPath)
        return "mismatch"
      }
      try {
        unlinkSync(quarantine)
        fsyncParent(lockPath)
        return "released"
      } catch {
        return "failed"
      }
    }
  )
  return outcome.ok ? outcome.value : "failed"
}

const pruneQuarantines = (lockPath: string) => {
  const prefix = `${lockPath}.stale.`
  try {
    for (const entry of readdirSync(dirname(lockPath))) {
      if (!entry.startsWith(prefix.slice(dirname(lockPath).length + 1))) continue
      const path = join(dirname(lockPath), entry)
      try {
        if (Date.now() - statSync(path).mtimeMs > QUARANTINE_MAX_AGE_MS) unlinkSync(path)
      } catch (error) {
        if (errorCode(error) !== "ENOENT") {
          console.warn(`[pglite-lock] failed to prune quarantine ${path}: ${String(error)}`)
        }
      }
    }
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      console.warn(`[pglite-lock] failed to scan quarantine directory: ${String(error)}`)
    }
  }
}

const moveAside = (lockPath: string, token: string) => {
  const movedTo = quarantinePath(lockPath, token)
  renameSync(lockPath, movedTo)
  return movedTo
}

const liveHolderError = (
  lockPath: string,
  holder: PgliteLockHolder,
  reason: PgliteLockReason,
  dataDir: string
) => PgliteDataDirLockedError.new(lockPath, holder, reason, dataDir)

export const forceUnlockPglite = (
  dataDir: string,
  options?: { readonly force?: boolean }
): ForceUnlockResult => {
  const resolved = resolveExistingPgliteDataDir(dataDir)
  const read = readPgliteLock(resolved.lockPath)
  if (read.status === "missing") {
    throw PgliteConfigError.new(`no PGlite lock at ${resolved.lockPath}`, { reason: "lock" })
  }

  if (read.status === "unparseable") {
    if (options?.force !== true) {
      throw PgliteConfigError.new(
        `PGlite lock at ${resolved.lockPath} is unreadable; pass --force only after confirming no writer is active`,
        { reason: "lock" }
      )
    }
    const outcome = withClaim(resolved.lockPath, Date.now, DEFAULT_CLAIM_STALE_MS, () => {
      const quarantine = moveAside(resolved.lockPath, randomHex(16))
      pruneQuarantines(resolved.lockPath)
      return quarantine
    })
    if (!outcome.ok) {
      throw PgliteConfigError.new(
        `another PGlite lock operation is in progress at ${resolved.lockPath}`,
        { reason: "lock" }
      )
    }
    return { lockPath: resolved.lockPath, movedTo: outcome.value, holder: null }
  }

  const holder = toHolder(read.holder)
  const self = identitySnapshot()
  const inProcess =
    holder.pid === process.pid &&
    holder.host === self.host &&
    (holder.pidStartTime === undefined || holder.pidStartTime === self.pidStartTime)
  if (inProcess) {
    throw liveHolderError(resolved.lockPath, holder, "in-process", resolved.operationalPath)
  }

  const sameIdentity = holder.instanceId === self.instanceId && holder.host === self.host
  const local = filesystemKind(resolved.operationalPath) === "local"
  const alive = isProcessAlive(holder.pid)
  if ((!sameIdentity || !local || alive) && options?.force !== true) {
    throw liveHolderError(resolved.lockPath, holder, alive ? "live" : "liveness-unverified", resolved.operationalPath)
  }

  const token = read.holder.token
  const outcome = withClaim(resolved.lockPath, Date.now, DEFAULT_CLAIM_STALE_MS, () => {
    const current = readPgliteLock(resolved.lockPath)
    if (current.status !== "holder" || current.holder.token !== token) return undefined
    const quarantine = moveAside(resolved.lockPath, token)
    const moved = readQuarantine(quarantine)
    if (moved === undefined || moved.token !== token) {
      restoreQuarantine(quarantine, resolved.lockPath)
      return undefined
    }
    pruneQuarantines(resolved.lockPath)
    return quarantine
  })
  if (!outcome.ok || outcome.value === undefined) {
    throw PgliteConfigError.new(
      `could not move the PGlite lock at ${resolved.lockPath}; another operation changed it`,
      { reason: "lock" }
    )
  }
  return { lockPath: resolved.lockPath, movedTo: outcome.value, holder }
}

