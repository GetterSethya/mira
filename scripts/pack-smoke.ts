import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const startedAt = Date.now()
const temp = mkdtempSync(join(tmpdir(), "mira-pack-smoke-"))
const packs = join(temp, "packs")
mkdirSync(packs, { recursive: true })

const jsonIndent = "  "

const quoteJson = (value: string) =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t")}"`

const formatJsonValue = (value: unknown, depth: number): string => {
  if (value === null) return "null"
  if (typeof value === "string") return quoteJson(value)
  if (typeof value === "boolean") return String(value)
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null"
  const pad = jsonIndent.repeat(depth + 1)
  const close = jsonIndent.repeat(depth)
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]"
    const items = value.map((item) => `${pad}${formatJsonValue(item, depth + 1)}`)
    return `[\n${items.join(",\n")}\n${close}]`
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined)
    if (entries.length === 0) return "{}"
    const body = entries.map(([key, item]) => `${pad}${quoteJson(key)}: ${formatJsonValue(item, depth + 1)}`)
    return `{\n${body.join(",\n")}\n${close}}`
  }
  return "null"
}

const formatJson = (value: unknown) => `${formatJsonValue(value, 0)}\n`

const errorOutput = (error: unknown) => {
  if (typeof error === "object" && error !== null && "stdout" in error) {
    const value: unknown = error.stdout
    return typeof value === "string" ? value : ""
  }
  return ""
}

const capture = (command: string, args: ReadonlyArray<string>, cwd: string, shell = process.platform === "win32") => {
  try {
    return execFileSync(command, [...args], { cwd, shell, stdio: "pipe", encoding: "utf8" })
  } catch (error) {
    const output = errorOutput(error)
    if (output.includes("Done in") || output.includes("Bundled")) return output
    throw error
  }
}

const run = (command: string, args: ReadonlyArray<string>, cwd: string, shell = process.platform === "win32") => {
  const output = capture(command, args, cwd, shell)
  if (output.length > 0) process.stdout.write(output)
}

const captureRaw = (command: string, args: ReadonlyArray<string>, cwd: string) => {
  try {
    return execFileSync(command, [...args], { cwd, shell: false, stdio: "pipe", encoding: "utf8" })
  } catch (error) {
    return errorOutput(error)
  }
}

const expect = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message)
}

const findTarball = (tarballs: ReadonlyArray<string>, prefix: string) => {
  const found = tarballs.find((file) => file.split(/[\\/]/).at(-1)?.startsWith(prefix))
  expect(found !== undefined, `missing ${prefix} tarball`)
  return found ?? ""
}

const fileSpec = (from: string, file: string) => `file:${resolve(from, file).replaceAll("\\", "/")}`

const copyHelper = (source: string, targetDir: string) => {
  const name = source.split(/[\\/]/).at(-1) ?? source
  copyFileSync(join(repo, "scripts", source), join(targetDir, name))
  return name
}

const byteSize = (dir: string) => {
  const seen = new Set<string>()
  const walk = (path: string): number => {
    const real = realpathSync(path)
    if (seen.has(real)) return 0
    seen.add(real)
    const stat = statSync(real)
    if (stat.isDirectory()) return readdirSync(real).reduce((sum, name) => sum + walk(join(real, name)), 0)
    return stat.isFile() ? stat.size : 0
  }
  return walk(dir)
}

const binOnlyExports = [
  "BunPlatform",
  "BunPlatformLayer",
  "BunPortablePlatform",
  "BunCryptoLayer",
  "BunAuthServiceLayer",
  "ThumbnailServiceBunLive",
  "makeThumbnailServiceBunLive",
  "BunRuntime"
]

const pgliteRuntimeNames = [
  "PgliteDatabase",
  "PgliteConfigError",
  "PgliteDataDirLockedError",
  "PgliteCloseError",
  "TelemetryConfigError",
  "forceUnlockPglite"
]

const pgliteTypeNames = ["PgliteDatabaseConfig", "PgliteDatabasePreset", "PgliteLockHolder", "ForceUnlockResult"]

const bunExportCheck =
  "if (!m.BunPlatform) throw new Error('Bun entry missing BunPlatform'); if (!m.BunPortablePlatform) throw new Error('Bun entry missing BunPortablePlatform'); if (!m.BunCryptoLayer) throw new Error('Bun entry missing BunCryptoLayer'); if (!m.BunAuthServiceLayer) throw new Error('Bun entry missing BunAuthServiceLayer'); if (!m.ThumbnailServiceBunLive) throw new Error('Bun entry missing ThumbnailServiceBunLive'); if (typeof m.makeTelemetryLayer !== 'function') throw new Error('Bun entry missing makeTelemetryLayer'); if (!m.TelemetryStore) throw new Error('Bun entry missing TelemetryStore'); if (!m.TelemetryStoreError) throw new Error('Bun entry missing TelemetryStoreError'); if (!m.TelemetryDuplicateEntryError) throw new Error('Bun entry missing TelemetryDuplicateEntryError'); if (typeof m.makeSqlTelemetryStoreLayer !== 'function') throw new Error('Bun entry missing makeSqlTelemetryStoreLayer'); if (!m.logCleanupCronDef) throw new Error('Bun entry missing logCleanupCronDef'); if (typeof m.LibsqlDatabase !== 'function') throw new Error('Bun entry missing LibsqlDatabase'); if (m.TursoDatabase !== m.LibsqlDatabase) throw new Error('Bun entry TursoDatabase alias is wrong'); for (const name of ['PgliteDatabase','PgliteConfigError','PgliteDataDirLockedError','PgliteCloseError','TelemetryConfigError','forceUnlockPglite']) { if (!(name in m)) throw new Error('Bun entry missing ' + name) }"

try {
  for (const dir of ["packages/collection", "packages/client", "packages/mira"]) {
    run("pnpm", ["pack", "--pack-destination", packs], join(repo, dir))
  }

  const tarballRank = (file: string) => {
    if (file.startsWith("gettersethya-mira-collection-")) return 0
    if (file.startsWith("gettersethya-mira-client-")) return 1
    return 2
  }
  const tarballs = readdirSync(packs)
    .filter((file) => file.endsWith(".tgz"))
    .sort((a, b) => tarballRank(a) - tarballRank(b))
    .map((file) => join(packs, file))
  expect(tarballs.length === 3, `expected 3 tarballs, found ${tarballs.length}`)

  // Absent Node install.
  writeFileSync(
    join(temp, "package.json"),
    formatJson({
      name: "mira-pack-smoke",
      private: true,
      type: "module",
      pnpm: {
        overrides: {
          "@gettersethya/mira-client": fileSpec(temp, findTarball(tarballs, "gettersethya-mira-client-")),
          "@gettersethya/mira-collection": fileSpec(temp, findTarball(tarballs, "gettersethya-mira-collection-"))
        }
      }
    })
  )
  run("pnpm", ["add", ...tarballs, "effect@4.0.0"], temp, true)

  run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import('@gettersethya/mira').then((m) => { if (!m.NodePlatform) throw new Error('Node entry missing NodePlatform'); if (typeof m.LibsqlDatabase !== 'function') throw new Error('Node entry missing LibsqlDatabase'); if (m.TursoDatabase !== m.LibsqlDatabase) throw new Error('TursoDatabase is not the libSQL alias'); const leaked = [${binOnlyExports.map(quoteJson).join(", ")}].filter((name) => name in m); if (leaked.length > 0) throw new Error('Node entry leaked Bun exports: ' + leaked.join(', ')); for (const name of ${formatJson(pgliteRuntimeNames).trim()}) { if (!(name in m)) throw new Error('Node entry missing ' + name) } })`
    ],
    temp,
    false
  )

  // The root entry must not load the libSQL driver.
  const miraPackageJson = realpathSync(join(temp, "node_modules", "@gettersethya", "mira", "package.json"))
  const resolveFromMira = createRequire(miraPackageJson)
  const libsqlAdapter = dirname(resolveFromMira.resolve("@effect/sql-libsql/package.json"))
  const libsqlClient = dirname(
    dirname(createRequire(realpathSync(join(libsqlAdapter, "package.json"))).resolve("@libsql/client"))
  )
  const libsqlNative = dirname(createRequire(realpathSync(join(libsqlClient, "package.json"))).resolve("libsql"))
  const moved = [libsqlAdapter, libsqlClient, libsqlNative]
  for (const dir of moved) renameSync(dir, `${dir}.bak`)
  try {
    run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "import('@gettersethya/mira').then((m) => { if (typeof m.LibsqlDatabase !== 'function') throw new Error('lazy root import lost LibsqlDatabase') })"
      ],
      temp,
      false
    )
  } finally {
    for (const dir of moved) renameSync(`${dir}.bak`, dir)
  }

  const libsqlHelper = copyHelper("pack-smoke-libsql.ts", temp)
  run(process.execPath, [libsqlHelper], temp, false)

  // PGlite absent assertions in the Node tree.
  const pnpmStore = join(temp, "node_modules", ".pnpm")
  const storeHits = existsSync(pnpmStore)
    ? readdirSync(pnpmStore).filter((name) => name.includes("sql-pglite") || name.includes("electric-sql"))
    : []
  expect(storeHits.length === 0, `absent install contains PGlite packages: ${storeHits.join(", ")}`)
  for (const pkg of ["@effect/sql-pglite", "@electric-sql/pglite"]) {
    let resolved = false
    try {
      resolveFromMira.resolve(`${pkg}/package.json`)
      resolved = true
    } catch {
      resolved = false
    }
    expect(!resolved, `absent install resolves ${pkg}`)
  }

  const miraRoot = dirname(miraPackageJson)
  for (const file of ["databases/index.d.ts", "index.bun.d.ts"]) {
    const dts = readFileSync(join(miraRoot, "dist", file), "utf8")
    for (const name of pgliteTypeNames) expect(dts.includes(name), `missing public type ${name} in ${file}`)
  }
  for (const file of readdirSync(join(miraRoot, "dist"), { recursive: true })) {
    if (typeof file !== "string" || !file.endsWith(".d.ts")) continue
    const dts = readFileSync(join(miraRoot, "dist", file), "utf8")
    const importsPeer =
      /(?:from|import)\s*\(\s*["']@(?:effect\/sql-pglite|electric-sql\/pglite)["']/.test(dts) ||
      /from\s+["']@(?:effect\/sql-pglite|electric-sql\/pglite)["']/.test(dts)
    expect(!importsPeer, `${file} imports an optional peer`)
  }

  const absentHelper = copyHelper("pack-smoke-pglite.ts", temp)
  run(process.execPath, [absentHelper, "absent"], temp, false)

  writeFileSync(
    join(temp, "consumer.ts"),
    [
      `import { ${pgliteRuntimeNames.join(", ")} } from "@gettersethya/mira"`,
      `import type { ${pgliteTypeNames.join(", ")} } from "@gettersethya/mira"`,
      "const config: PgliteDatabaseConfig = { dataDir: 'memory://' }",
      "const preset: PgliteDatabasePreset = PgliteDatabase(config)",
      "console.log(preset, forceUnlockPglite)",
      `export type { ${pgliteTypeNames.join(", ")} }`,
      ""
    ].join("\n")
  )
  writeFileSync(
    join(temp, "tsconfig.json"),
    formatJson({
      compilerOptions: {
        strict: true,
        module: "NodeNext",
        moduleResolution: "NodeNext",
        noEmit: true,
        skipLibCheck: false,
        types: []
      },
      include: ["consumer.ts"]
    })
  )
  const tscOutput = captureRaw(process.execPath, [join(repo, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "-p", "tsconfig.json"], temp)
  const pgliteTsErrors = tscOutput
    .split("\n")
    .filter((line) => line.includes("TS2307") && (line.includes("sql-pglite") || line.includes("electric-sql")))
  expect(pgliteTsErrors.length === 0, `consumer typecheck found PGlite errors: ${pgliteTsErrors.join(" | ")}`)

  const cliCheck = (cwd: string) => run("pnpm", ["exec", "mira-pglite-unlock", "--help"], cwd, true)
  cliCheck(temp)
  const backupCliCheck = (cwd: string) => run("pnpm", ["exec", "mira-pglite-backup", "--help"], cwd, true)
  backupCliCheck(temp)

  // Present Node install with both peers.
  const present = join(temp, "node-present")
  mkdirSync(present, { recursive: true })
  writeFileSync(
    join(present, "package.json"),
    formatJson({
      name: "mira-pack-smoke-present",
      private: true,
      type: "module",
      pnpm: {
        overrides: {
          "@gettersethya/mira-client": fileSpec(present, findTarball(tarballs, "gettersethya-mira-client-")),
          "@gettersethya/mira-collection": fileSpec(present, findTarball(tarballs, "gettersethya-mira-collection-"))
        }
      }
    })
  )
  run("pnpm", ["add", ...tarballs, "effect@4.0.0", "@effect/sql-pglite@4.0.0", "@electric-sql/pglite@0.5.17"], present, true)
  const presentHelper = copyHelper("pack-smoke-pglite.ts", present)
  const fileBacked = join(present, "data")
  run(process.execPath, [presentHelper, "present", fileBacked], present, false)
  cliCheck(present)
  rmSync(fileBacked, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })

  // Wrapper-only install, the literal acceptance command from #81.
  const wrapper = join(temp, "node-wrapper")
  mkdirSync(wrapper, { recursive: true })
  writeFileSync(
    join(wrapper, "package.json"),
    formatJson({
      name: "mira-pack-smoke-wrapper",
      private: true,
      type: "module",
      pnpm: {
        overrides: {
          "@gettersethya/mira-client": fileSpec(wrapper, findTarball(tarballs, "gettersethya-mira-client-")),
          "@gettersethya/mira-collection": fileSpec(wrapper, findTarball(tarballs, "gettersethya-mira-collection-"))
        }
      }
    })
  )
  run("pnpm", ["add", ...tarballs, "effect@4.0.0", "@effect/sql-pglite@4.0.0"], wrapper, true)
  const wrapperHelper = copyHelper("pack-smoke-pglite.ts", wrapper)
  const wrapperData = join(wrapper, "data")
  run(process.execPath, [wrapperHelper, "present", wrapperData], wrapper, false)
  rmSync(wrapperData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })

  // Staged Bun install: peerless checks first, then the peers are added.
  const bunTemp = join(temp, "bun-install")
  mkdirSync(bunTemp, { recursive: true })
  writeFileSync(
    join(bunTemp, "package.json"),
    formatJson({
      name: "mira-pack-smoke-bun",
      private: true,
      type: "module",
      overrides: {
        "@gettersethya/mira-client": fileSpec(bunTemp, findTarball(tarballs, "gettersethya-mira-client-")),
        "@gettersethya/mira-collection": fileSpec(bunTemp, findTarball(tarballs, "gettersethya-mira-collection-"))
      }
    })
  )
  run(bunExecutable(), ["add", ...tarballs, "effect@4.0.0", "@effect/sql-sqlite-bun@4.0.0"], bunTemp, false)
  run(bunExecutable(), ["-e", `import('@gettersethya/mira').then((m) => { ${bunExportCheck} })`], bunTemp, false)
  run(bunExecutable(), ["-e", `import('@gettersethya/mira/bun').then((m) => { if (!m.BunSqliteDatabase) throw new Error('Bun subpath missing BunSqliteDatabase'); ${bunExportCheck} })`], bunTemp, false)

  const bunTelemetry = copyHelper("pack-smoke-bun-telemetry.ts", bunTemp)
  run(bunExecutable(), ["run", bunTelemetry], bunTemp, false)
  const bunLibsql = copyHelper("pack-smoke-bun-libsql.ts", bunTemp)
  run(bunExecutable(), ["run", bunLibsql], bunTemp, false)

  const absentEntry = join(bunTemp, "pglite-absent-entry.ts")
  writeFileSync(absentEntry, 'import { PgliteDatabase } from "@gettersethya/mira"\nconsole.log(PgliteDatabase({ dataDir: "memory://" }))\n')
  const absentBundleEntry = join(bunTemp, "telemetry-absent-entry.ts")
  writeFileSync(absentBundleEntry, 'import { makeTelemetryLayer, TelemetryStore } from "@gettersethya/mira"\nconsole.log(makeTelemetryLayer, TelemetryStore)\n')
  const externals = ["--external", "@electric-sql/pglite", "--external", "@effect/sql-pglite"]
  run(bunExecutable(), ["build", "pglite-absent-entry.ts", "--target=bun", "--outfile=pglite-absent-entry.js", ...externals], bunTemp, false)
  const absentHelperBun = copyHelper("pack-smoke-pglite.ts", bunTemp)
  run(bunExecutable(), [absentHelperBun, "absent"], bunTemp, false)
  run(bunExecutable(), ["build", "telemetry-absent-entry.ts", "--target=bun", "--outfile=telemetry-absent-entry.js", ...externals], bunTemp, false)
  const absentBundle = readFileSync(join(bunTemp, "telemetry-absent-entry.js"), "utf8")
  expect(!/initdb\.wasm|pglite\.data|pglite\.wasm/.test(absentBundle), "absent bundle contains PGlite assets")
  expect(!absentBundle.includes("PGlite.create"), "absent bundle contains PGlite engine code")

  // Preserved negative telemetry chunk with the new barrel in place.
  writeFileSync(
    join(bunTemp, "telemetry-chunk-entry.ts"),
    [
      'import { makeTelemetryLayer, TelemetryStore } from "@gettersethya/mira/bun"',
      'import { SqliteClient } from "@effect/sql-sqlite-bun"',
      "console.log(makeTelemetryLayer, TelemetryStore, SqliteClient)",
      ""
    ].join("\n")
  )
  run(bunExecutable(), ["build", "telemetry-chunk-entry.ts", "--target=bun", "--outfile=telemetry-chunk.js", ...externals], bunTemp, false)
  const telemetryChunk = readFileSync(join(bunTemp, "telemetry-chunk.js"), "utf8")
  for (const forbidden of ["@effect/sql-sqlite-node", "node:sqlite", "@effect/sql-libsql", "@libsql/client", "libsql/"]) {
    expect(!telemetryChunk.includes(forbidden), `Bun telemetry chunk references ${forbidden}`)
  }

  run(bunExecutable(), ["add", "@effect/sql-pglite@4.0.0", "@electric-sql/pglite@0.5.17"], bunTemp, false)
  const bunPglite = copyHelper("pack-smoke-bun-pglite.ts", bunTemp)
  run(bunExecutable(), ["run", bunPglite], bunTemp, false)

  const enginePackage = createRequire(join(bunTemp, "package.json")).resolve("@electric-sql/pglite")
  const engineDist = dirname(enginePackage)
  const cleanDir = join(temp, "bun-clean")
  mkdirSync(cleanDir, { recursive: true })
  const bundleEntry = copyHelper("pack-smoke-bun-pglite-bundle.ts", bunTemp)
  const bundleOut = join(cleanDir, "app.js")
  run(bunExecutable(), ["build", bundleEntry, "--target=bun", "--outfile", bundleOut], bunTemp, false)
  for (const asset of ["initdb.wasm", "pglite.data", "pglite.wasm"]) {
    copyFileSync(join(engineDist, asset), join(cleanDir, asset))
  }
  const cleanData = join(cleanDir, "data")
  const bundleOutput = captureRaw(bunExecutable(), [bundleOut, cleanData], cleanDir)
  expect(bundleOutput.includes("pack-smoke-bun-pglite-bundle ok"), `clean bundle failed: ${bundleOutput.slice(0, 300)}`)
  for (const asset of ["initdb.wasm", "pglite.data", "pglite.wasm"]) {
    expect(existsSync(join(cleanDir, asset)), `missing copied asset ${asset}`)
  }

  const readme = readFileSync(join(repo, "packages", "mira", "README.md"), "utf8")
  for (const required of [
    "@effect/sql-pglite",
    "@electric-sql/pglite",
    "9,321,695",
    "65,245",
    "26,369,652",
    "246,558",
    "26,609,997",
    "relaxedDurability",
    "statementTimeoutMs",
    "memory://",
    "mira-pglite-unlock",
    "mira-pglite-backup",
    "mira-pglite-backup verify",
    "mira-pglite-backup restore",
    "--external",
    "initdb.wasm",
    "pglite.data",
    "pglite.wasm"
  ]) {
    expect(readme.includes(required), `README is missing ${required}`)
  }

  const absentBytes = byteSize(join(temp, "node_modules"))
  const presentBytes = byteSize(join(present, "node_modules"))
  console.log(`PACK_SMOKE_SIZES ${absentBytes} ${presentBytes} ${presentBytes - absentBytes}`)
  const evidence = process.env.MIRA_PACK_SMOKE_EVIDENCE
  if (evidence !== undefined && evidence.length > 0) {
    writeFileSync(
      join(evidence, "install-sizes.json"),
      formatJson({ absentBytes, presentBytes, deltaBytes: presentBytes - absentBytes })
    )
  }
  console.log("pack smoke ok - Node and Bun entries resolve from packed tarballs")
} finally {
  console.log(`PACK_SMOKE_SECONDS ${Math.round((Date.now() - startedAt) / 1000)}`)
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

function bunExecutable() {
  return "bun"
}
