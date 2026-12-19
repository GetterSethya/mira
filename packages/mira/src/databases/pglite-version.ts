import { randomBytes } from "node:crypto"
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import { Option, Schema } from "effect"

import { PgliteConfigError } from "./pglite-lock.js"

export const PGLITE_MARKER_FILE = ".mira-pglite-version"
export const PGLITE_MARKER_VERSION = 1
const MARKER_MAX_BYTES = 64 * 1024
const PG_VERSION_FILE = "PG_VERSION"

const MarkerSchema = Schema.Struct({
  v: Schema.Finite,
  engine: Schema.String,
  engineVersion: Schema.String,
  postgresVersion: Schema.String,
  pgVersion: Schema.String,
  miraVersion: Schema.String,
  createdAt: Schema.String,
  pending: Schema.optional(Schema.Boolean),
  unmarked: Schema.optional(Schema.Boolean),
  adoptedAt: Schema.optional(Schema.String)
})

const MarkerJson = Schema.fromJsonString(MarkerSchema)
const decodeMarker = Schema.decodeOption(MarkerJson)
const encodeMarker = Schema.encodeSync(MarkerJson)

const PackageSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String
})
const PackageJson = Schema.fromJsonString(PackageSchema)

export interface PgliteMarker {
  readonly v: 1
  readonly engine: "@electric-sql/pglite"
  readonly engineVersion: string
  readonly postgresVersion: string
  readonly pgVersion: string
  readonly miraVersion: string
  readonly createdAt: string
  readonly pending?: boolean | undefined
  readonly unmarked?: boolean | undefined
  readonly adoptedAt?: string | undefined
}

export type PgliteMarkerIssue =
  | "missing"
  | "unparseable"
  | "unsupported-version"
  | "engine-mismatch"
  | "pg-version-mismatch"
  | "engine-version-mismatch"
  | "pending"
  | "mira-version-newer"

export type PgliteMarkerCheck =
  | { readonly ok: true; readonly marker: PgliteMarker }
  | { readonly ok: false; readonly issue: PgliteMarkerIssue; readonly marker?: PgliteMarker }

export const pgliteMarkerPath = (dataDir: string) => join(dataDir, PGLITE_MARKER_FILE)

const versionParts = (value: string): ReadonlyArray<number> | undefined => {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(value.trim())
  if (match === null) return undefined
  return [Number(match[1]), Number(match[2] ?? "0"), Number(match[3] ?? "0")]
}

const minorFamily = (value: string) => {
  const parts = versionParts(value)
  return parts === undefined ? undefined : `${parts[0]}.${parts[1]}`
}

const major = (value: string) => versionParts(value)?.[0]

const compareVersions = (left: string, right: string): number | undefined => {
  const a = versionParts(left)
  const b = versionParts(right)
  if (a === undefined || b === undefined) return undefined
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

export const readPgliteMarker = (dataDir: string): PgliteMarkerCheck => {
  const path = pgliteMarkerPath(dataDir)
  let stats
  try {
    stats = lstatSync(path)
  } catch {
    return { ok: false, issue: "missing" }
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    return { ok: false, issue: "unparseable" }
  }
  if (stats.size > MARKER_MAX_BYTES) {
    return { ok: false, issue: "unparseable" }
  }
  let raw: string
  try {
    const fd = openSync(path, "r")
    try {
      const buffer = Buffer.alloc(Number(stats.size))
      readSync(fd, buffer, 0, buffer.length, 0)
      raw = buffer.toString("utf8")
    } finally {
      closeSync(fd)
    }
  } catch {
    return { ok: false, issue: "unparseable" }
  }
  const decoded = decodeMarker(raw)
  if (Option.isNone(decoded)) return { ok: false, issue: "unparseable" }
  const marker = decoded.value
  if (marker.v !== PGLITE_MARKER_VERSION) {
    return { ok: false, issue: "unsupported-version", marker: { ...marker, v: PGLITE_MARKER_VERSION, engine: "@electric-sql/pglite" } }
  }
  if (marker.engine !== "@electric-sql/pglite") {
    return { ok: false, issue: "engine-mismatch", marker: { ...marker, v: PGLITE_MARKER_VERSION, engine: "@electric-sql/pglite" } }
  }
  return {
    ok: true,
    marker: {
      v: PGLITE_MARKER_VERSION,
      engine: "@electric-sql/pglite",
      engineVersion: marker.engineVersion,
      postgresVersion: marker.postgresVersion,
      pgVersion: marker.pgVersion,
      miraVersion: marker.miraVersion,
      createdAt: marker.createdAt,
      ...(marker.pending === undefined ? {} : { pending: marker.pending }),
      ...(marker.unmarked === undefined ? {} : { unmarked: marker.unmarked }),
      ...(marker.adoptedAt === undefined ? {} : { adoptedAt: marker.adoptedAt })
    }
  }
}

export const readPglitePgVersion = (dataDir: string): string | undefined => {
  try {
    const stats = lstatSync(join(dataDir, PG_VERSION_FILE))
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 32) return undefined
    return readFileSync(join(dataDir, PG_VERSION_FILE), "utf8").trim()
  } catch {
    return undefined
  }
}

const packageVersion = (entry: string): string | undefined => {
  let current = dirname(entry)
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(current, "package.json")
    if (existsSync(candidate)) {
      try {
        const decoded = Schema.decodeOption(PackageJson)(readFileSync(candidate, "utf8"))
        if (Option.isSome(decoded) && decoded.value.name === "@electric-sql/pglite") {
          return decoded.value.version
        }
      } catch {
        return undefined
      }
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
  return undefined
}

export const resolvePgliteEngineVersion = (): string | undefined => {
  try {
    const require = createRequire(import.meta.url)
    const entry = require.resolve("@electric-sql/pglite")
    return packageVersion(entry)
  } catch {
    return undefined
  }
}

export const resolveMiraVersion = (): string => {
  try {
    const decoded = Schema.decodeOption(PackageJson)(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8")
    )
    return Option.isSome(decoded) ? decoded.value.version : "unknown"
  } catch {
    return "unknown"
  }
}

export const checkPgliteMarker = (
  marker: PgliteMarker,
  installed: {
    readonly engineVersion: string | undefined
    readonly postgresVersion: string | undefined
    readonly miraVersion: string
  }
): PgliteMarkerCheck => {
  if (marker.pending === true) return { ok: false, issue: "pending", marker }
  if (installed.miraVersion !== "unknown" && compareVersions(marker.miraVersion, installed.miraVersion) === 1) {
    return { ok: false, issue: "mira-version-newer", marker }
  }
  if (marker.engineVersion === "unknown" || installed.engineVersion === undefined) {
    return { ok: false, issue: "engine-version-mismatch", marker }
  }
  if (minorFamily(marker.engineVersion) !== minorFamily(installed.engineVersion)) {
    return { ok: false, issue: "engine-version-mismatch", marker }
  }
  if (
    installed.postgresVersion !== undefined &&
    major(marker.postgresVersion) !== major(installed.postgresVersion)
  ) {
    return { ok: false, issue: "pg-version-mismatch", marker }
  }
  if (major(marker.pgVersion) !== major(marker.postgresVersion)) {
    return { ok: false, issue: "pg-version-mismatch", marker }
  }
  return { ok: true, marker }
}

const errorCode = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined
  const code = error.code
  return typeof code === "string" ? code : undefined
}

const fsyncParent = (path: string) => {
  try {
    const fd = openSync(dirname(path), "r")
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    const code = errorCode(error)
    if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EBADF" && code !== "EISDIR" && code !== "EPERM") {
      console.warn(`[pglite] directory fsync failed for ${path}: ${String(error)}`)
    }
  }
}

export const writePgliteMarker = (dataDir: string, marker: Omit<PgliteMarker, "v" | "engine">): void => {
  const path = pgliteMarkerPath(dataDir)
  const payload: PgliteMarker = { v: PGLITE_MARKER_VERSION, engine: "@electric-sql/pglite", ...marker }
  const encoded = encodeMarker(payload)
  const temp = `${path}.${randomBytes(8).toString("hex")}.tmp`
  try {
    const fd = openSync(temp, "wx", 0o600)
    try {
      writeSync(fd, encoded)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, path)
    fsyncParent(path)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        console.warn(`[pglite] failed to remove temp marker ${temp}: ${String(error)}`)
      }
    }
    throw PgliteConfigError.new(`cannot write PGlite version marker at ${path}`, {
      reason: "marker",
      cause: error
    })
  }
}

export const quarantinePgliteMarker = (dataDir: string): string | undefined => {
  const path = pgliteMarkerPath(dataDir)
  const target = `${path}.corrupt-${Date.now()}`
  try {
    renameSync(path, target)
    return target
  } catch {
    return undefined
  }
}

export const markerFileExists = (dataDir: string): boolean => {
  try {
    return statSync(pgliteMarkerPath(dataDir)).isFile()
  } catch {
    return false
  }
}
