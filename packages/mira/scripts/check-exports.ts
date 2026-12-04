import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Schema } from "effect"

const here = dirname(fileURLToPath(import.meta.url))
const pkgDir = resolve(here, "..")
const pkg = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      bin: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      exports: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
    })
  )
)(readFileSync(resolve(pkgDir, "package.json"), "utf8"))

const missing: Array<string> = []

const visit = (subpath: string, condition: string, value: unknown): void => {
  if (typeof value === "string") {
    if (!value.startsWith("./dist/")) return
    const abs = resolve(pkgDir, value)
    if (!existsSync(abs)) missing.push(`${subpath} [${condition}]: ${value}`)
    return
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, nested] of Object.entries(value)) {
      visit(subpath, condition.length === 0 ? key : `${condition}.${key}`, nested)
    }
  }
}

for (const [subpath, conditions] of Object.entries(pkg.exports ?? {})) {
  visit(subpath, "", conditions)
}

const missingBins = Object.entries(pkg.bin ?? {})
  .filter(([, target]) => !existsSync(resolve(pkgDir, target)))
  .map(([name, target]) => `${name}: ${target}`)

// Fail on stale layouts from previous configs (nested src/, leaked tests/).
// tsc never deletes, so without a clean step these would ship in the tarball.
const stale = ["dist/src", "dist/tests"].filter((rel) => existsSync(resolve(pkgDir, rel)))

// Export parity: the PGlite surface must be reachable from both published
// entries. index.ts re-exports the database barrel, so check source barrels
// rather than dist/index.js, where names arrive through `export *`.
const databasesBarrel = readFileSync(resolve(pkgDir, "src", "databases", "index.ts"), "utf8")
const bunEntry = readFileSync(resolve(pkgDir, "src", "index.bun.ts"), "utf8")
const pgliteValues = [
  "PgliteDatabase",
  "PgliteCloseError",
  "forceUnlockPglite",
  "PgliteConfigError",
  "PgliteDataDirLockedError"
]
const pgliteTypes = ["PgliteDatabaseConfig", "PgliteDatabasePreset", "PgliteLockHolder", "ForceUnlockResult"]
const hasName = (text: string, name: string) => new RegExp(`\\b${name}\\b`).test(text)
const exportDrift = [
  ...[...pgliteValues, ...pgliteTypes].filter((name) => !hasName(databasesBarrel, name)).map((name) => `databases/index.ts: ${name}`),
  ...[...pgliteValues, ...pgliteTypes, "TelemetryConfigError"].filter((name) => !hasName(bunEntry, name)).map((name) => `index.bun.ts: ${name}`)
]

// The browser entry and its peers must stay out of every server entry. A
// bundler that includes the Node entry must never pull `@effect/sql-sqlite-wasm`
// or the browser platform through a static import.
const runtimeEntries = ["src/index.ts", "src/index.bun.ts", "src/index.postgres.ts", "src/index.mysql.ts"]
const browserTokens = [
  "browser/index",
  "databases/sqlite-wasm",
  "@effect/sql-sqlite-wasm",
  "@effect/wa-sqlite"
]
const browserLeaks = runtimeEntries.flatMap((entry) => {
  const text = readFileSync(resolve(pkgDir, entry), "utf8")
  return browserTokens.filter((token) => text.includes(token)).map((token) => `${entry}: ${token}`)
})

// The browser source graph must not reach the Photon thumbnail module, a
// server-side file SDK, the Node mail transport, or any `node:` built-in.
// Scan import specifiers only, so prose in a doc comment cannot trip the guard.
const browserSourceTokens = ["thumbnail/lazy", "@cf-wasm/photon", "files-sdk", "nodemailer", "node:"]

const collectSourceFiles = (dir: string): ReadonlyArray<string> => {
  if (!existsSync(dir)) return []
  const entries = readdirSync(dir, { withFileTypes: true })
  const files: Array<string> = []
  for (const entry of entries) {
    const abs = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(abs))
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(abs)
    }
  }
  return files
}

const importSpecifierPattern = /(?:import|from|require)\s*\(?\s*["']([^"']+)["']/g

const browserSourceLeaks = collectSourceFiles(resolve(pkgDir, "src", "browser")).flatMap((file) => {
  const text = readFileSync(file, "utf8")
  const specifiers = Array.from(text.matchAll(importSpecifierPattern), (match) => match[1] ?? "")
  return browserSourceTokens
    .filter((token) => specifiers.some((specifier) => specifier.includes(token)))
    .map((token) => `${relative(pkgDir, file)}: ${token}`)
})

if (
  missing.length > 0 ||
  stale.length > 0 ||
  exportDrift.length > 0 ||
  missingBins.length > 0 ||
  browserLeaks.length > 0 ||
  browserSourceLeaks.length > 0
) {
  if (missing.length > 0) {
    console.error("pack-exports guard failed - missing built files:")
    for (const m of missing) console.error(`  - ${m}`)
  }
  if (stale.length > 0) {
    console.error("pack-exports guard failed - stale build output present:")
    for (const s of stale) console.error(`  - ${s}`)
    console.error(`hint: dist/ was not cleaned before build (expected flat dist/*.js layout)`)
  }
  if (exportDrift.length > 0) {
    console.error("pack-exports guard failed - missing PGlite exports:")
    for (const item of exportDrift) console.error(`  - ${item}`)
  }
  if (missingBins.length > 0) {
    console.error("pack-exports guard failed - missing built bin files:")
    for (const item of missingBins) console.error(`  - ${item}`)
  }
  if (browserLeaks.length > 0) {
    console.error("pack-exports guard failed - browser-only imports leaked into a server entry:")
    for (const item of browserLeaks) console.error(`  - ${item}`)
  }
  if (browserSourceLeaks.length > 0) {
    console.error("pack-exports guard failed - browser source imports a server-only module:")
    for (const item of browserSourceLeaks) console.error(`  - ${item}`)
  }
  const label = typeof pkg.name === "string" ? pkg.name : "this package"
  console.error(`hint: run "pnpm --filter ${label} build" first`)
  process.exit(1)
}

console.log(
  `pack-exports guard ok - ${Object.keys(pkg.exports ?? {}).length} subpaths and ${Object.keys(pkg.bin ?? {}).length} bins resolve to dist files`
)
