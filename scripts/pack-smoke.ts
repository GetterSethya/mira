import { createRequire } from "node:module"

import { NodeServices } from "@effect/platform-node"
import { Cause, Data, Effect, FileSystem, Path, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

class ScriptError extends Data.TaggedError("ScriptError")<{ readonly message: string }> {}

const encodePrettyJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }))
const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.String))
const decodeMiraManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      dependencies: Schema.Record(Schema.String, Schema.String)
    })
  )
)

const startedAt = Date.now()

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

const bunCommand = "bun"

interface RunCaptureInput {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly shell?: boolean
}

interface JsonWriteInput {
  readonly path: string
  readonly value: unknown
}

interface CopyHelperInput {
  readonly repo: string
  readonly source: string
  readonly targetDir: string
}

interface TarballLookupInput {
  readonly tarballs: ReadonlyArray<string>
  readonly prefix: string
}

interface FileSpecInput {
  readonly from: string
  readonly file: string
}

const check = (condition: boolean, message: string) =>
  condition ? Effect.void : Effect.fail(new ScriptError({ message }))

const logLine = (message: string) =>
  Effect.sync(() => {
    console.log(message)
  })

const writeJson = (input: JsonWriteInput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const content = yield* encodePrettyJson(input.value)
    yield* fs.writeFileString(input.path, `${content}\n`)
  })

const runCapture = (input: RunCaptureInput) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const shell = input.shell ?? process.platform === "win32"
    const handle = yield* spawner.spawn(
      ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, shell })
    )
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
        handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
        handle.exitCode
      ],
      { concurrency: 3 }
    )
    return { stdout, stderr, exitCode }
  }).pipe(Effect.scoped)

const capture = (input: RunCaptureInput) =>
  Effect.gen(function* () {
    const result = yield* runCapture(input)
    if (result.exitCode === 0 || result.stdout.includes("Done in") || result.stdout.includes("Bundled")) {
      return result.stdout
    }
    const detail = result.stderr.trim().length > 0 ? result.stderr.trim() : result.stdout.trim()
    return yield* new ScriptError({
      message: `${input.command} ${input.args.join(" ")} exited with code ${result.exitCode}: ${detail}`
    })
  })

const run = (input: RunCaptureInput) =>
  Effect.gen(function* () {
    const output = yield* capture(input)
    if (output.length > 0) {
      yield* Effect.sync(() => {
        process.stdout.write(output)
      })
    }
  })

const captureRaw = (input: RunCaptureInput) =>
  runCapture({ ...input, shell: false }).pipe(
    Effect.map((result) => result.stdout),
    Effect.orElseSucceed(() => "")
  )

const findTarball = (input: TarballLookupInput) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const found = input.tarballs.find((file) => path.basename(file).startsWith(input.prefix))
    yield* check(found !== undefined, `missing ${input.prefix} tarball`)
    return found ?? ""
  })

const findMiraTarball = (tarballs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const found = tarballs.find((file) => {
      const base = path.basename(file)
      return (
        base.startsWith("gettersethya-mira-") &&
        !base.startsWith("gettersethya-mira-collection-") &&
        !base.startsWith("gettersethya-mira-client-") &&
        !base.startsWith("gettersethya-mira-dashboard-")
      )
    })
    yield* check(found !== undefined, "missing gettersethya-mira- tarball")
    return found ?? ""
  })

const fileSpec = (input: FileSpecInput) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return `file:${path.resolve(input.from, input.file).replaceAll("\\", "/")}`
  })

const copyHelper = (input: CopyHelperInput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const name = path.basename(input.source)
    yield* fs.copy(path.join(input.repo, "scripts", input.source), path.join(input.targetDir, name))
    return name
  })

const listFiles = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files: Array<string> = []
    const pending = [directory]
    while (pending.length > 0) {
      const target = pending.pop()
      if (target === undefined) break
      for (const entry of yield* fs.readDirectory(target)) {
        const full = path.join(target, entry)
        const stat = yield* fs.stat(full)
        if (stat.type === "Directory") {
          pending.push(full)
        } else if (stat.type === "File") {
          files.push(full)
        }
      }
    }
    return files
  })

const byteSize = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const seen = new Set<string>()
    const pending = [directory]
    let total = 0
    while (pending.length > 0) {
      const target = pending.pop()
      if (target === undefined) break
      const real = yield* fs.realPath(target)
      if (seen.has(real)) continue
      seen.add(real)
      const stat = yield* fs.stat(real)
      if (stat.type === "Directory") {
        const entries = yield* fs.readDirectory(real)
        for (const entry of entries) {
          pending.push(path.join(real, entry))
        }
      } else if (stat.type === "File") {
        total += Number(stat.size)
      }
    }
    return total
  })

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repo = path.resolve(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))), "..")
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "mira-pack-smoke-" })
  const packs = path.join(temp, "packs")
  yield* fs.makeDirectory(packs, { recursive: true })

  for (const dir of ["packages/collection", "packages/client", "packages/mira", "packages/dashboard"]) {
    yield* run({ command: "pnpm", args: ["pack", "--pack-destination", packs], cwd: path.join(repo, dir) })
  }

  const tarballRank = (file: string) => {
    if (file.startsWith("gettersethya-mira-collection-")) return 0
    if (file.startsWith("gettersethya-mira-client-")) return 1
    if (file.startsWith("gettersethya-mira-dashboard-")) return 3
    return 2
  }
  const tarballs = (yield* fs.readDirectory(packs))
    .filter((file) => file.endsWith(".tgz"))
    .sort((a, b) => tarballRank(a) - tarballRank(b))
    .map((file) => path.join(packs, file))
  yield* check(tarballs.length === 4, `expected 4 tarballs, found ${tarballs.length}`)

  const clientTarball = yield* findTarball({
    tarballs,
    prefix: "gettersethya-mira-client-"
  })
  const collectionTarball = yield* findTarball({
    tarballs,
    prefix: "gettersethya-mira-collection-"
  })
  const miraTarball = yield* findMiraTarball(tarballs)
  const clientOverride = yield* fileSpec({ from: temp, file: clientTarball })
  const collectionOverride = yield* fileSpec({ from: temp, file: collectionTarball })
  const miraOverride = yield* fileSpec({ from: temp, file: miraTarball })

  // Bundled Node install: PGlite and libSQL are regular dependencies of the
  // packed package, so the tarballs alone must bring every driver.
  yield* writeJson({
    path: path.join(temp, "package.json"),
    value: {
      name: "mira-pack-smoke",
      private: true,
      type: "module",
      pnpm: {
        overrides: {
          "@gettersethya/mira": miraOverride,
          "@gettersethya/mira-client": clientOverride,
          "@gettersethya/mira-collection": collectionOverride
        }
      }
    }
  })
  yield* run({ command: "pnpm", args: ["add", ...tarballs, "effect@4.0.0"], cwd: temp, shell: true })

  const quotedBinOnlyExports = (yield* Effect.forEach(binOnlyExports, (name) => encodeJsonString(name))).join(", ")
  const pgliteRuntimeJson = (yield* encodePrettyJson(pgliteRuntimeNames)).trim()
  yield* run({
    command: process.execPath,
    args: [
      "--input-type=module",
      "-e",
      `(async () => { const m = await import('@gettersethya/mira'); if (!m.NodePlatform) throw new Error('Node entry missing NodePlatform'); if (typeof m.LibsqlDatabase !== 'function') throw new Error('Node entry missing LibsqlDatabase'); if (m.TursoDatabase !== m.LibsqlDatabase) throw new Error('TursoDatabase is not the libSQL alias'); const leaked = [${quotedBinOnlyExports}].filter((name) => name in m); if (leaked.length > 0) throw new Error('Node entry leaked Bun exports: ' + leaked.join(', ')); for (const name of ${pgliteRuntimeJson}) { if (!(name in m)) throw new Error('Node entry missing ' + name) } })()`
    ],
    cwd: temp,
    shell: false
  })

  const dashboardPackageJson = yield* fs.realPath(
    path.join(temp, "node_modules", "@gettersethya", "mira-dashboard", "package.json")
  )
  const dashboardRoot = path.dirname(dashboardPackageJson)
  const dashboardFiles = (yield* listFiles(path.join(dashboardRoot, "dist"))).filter(
    (file) => file.endsWith(".js") || file.endsWith(".d.ts")
  )
  for (const file of dashboardFiles) {
    const source = yield* fs.readFileString(file)
    const hasUnresolvedAlias = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']@\//.test(source)
    yield* check(!hasUnresolvedAlias, `published dashboard dist contains unresolved @/ alias: ${file}`)
  }
  const dashboardNodeHelper = yield* copyHelper({
    repo,
    source: "pack-smoke-dashboard.ts",
    targetDir: temp
  })
  yield* run({ command: process.execPath, args: [dashboardNodeHelper], cwd: temp, shell: false })

  // Both drivers are static imports of the root entry, so the packed tarball
  // must resolve them from its own dependencies.
  const miraPackageJson = yield* fs.realPath(path.join(temp, "node_modules", "@gettersethya", "mira", "package.json"))
  const resolveFromMira = createRequire(miraPackageJson)
  const miraManifest = yield* fs.readFileString(miraPackageJson)
  const manifest = yield* decodeMiraManifest(miraManifest)
  for (const pkg of ["@effect/sql-libsql", "@libsql/client", "@effect/sql-pglite", "@electric-sql/pglite"]) {
    const resolved = yield* Effect.try({
      try: () => {
        resolveFromMira.resolve(pkg)
        return true
      },
      catch: () => "resolve failed"
    }).pipe(Effect.orElseSucceed(() => false))
    yield* check(resolved, `packed install does not resolve ${pkg}`)
  }
  for (const pkg of ["@effect/sql-pglite", "@electric-sql/pglite"]) {
    yield* check(
      Object.hasOwn(manifest.dependencies, pkg),
      `packed manifest does not list ${pkg} as a dependency`
    )
  }

  const libsqlHelper = yield* copyHelper({ repo, source: "pack-smoke-libsql.ts", targetDir: temp })
  yield* run({ command: process.execPath, args: [libsqlHelper], cwd: temp, shell: false })

  // PGlite is a regular dependency: the install must contain both packages.
  const pnpmStore = path.join(temp, "node_modules", ".pnpm")
  let storeHits: ReadonlyArray<string> = []
  if (yield* fs.exists(pnpmStore)) {
    const storeEntries = yield* fs.readDirectory(pnpmStore)
    storeHits = storeEntries.filter((name) => name.includes("sql-pglite") || name.includes("electric-sql"))
  }
  yield* check(storeHits.length >= 2, `bundled install is missing PGlite packages: ${storeHits.join(", ")}`)

  const miraRoot = path.dirname(miraPackageJson)
  for (const file of ["databases/index.d.ts", "index.bun.d.ts"]) {
    const dts = yield* fs.readFileString(path.join(miraRoot, "dist", file))
    for (const name of pgliteTypeNames) {
      yield* check(dts.includes(name), `missing public type ${name} in ${file}`)
    }
  }

  const bundledHelper = yield* copyHelper({ repo, source: "pack-smoke-pglite.ts", targetDir: temp })
  yield* run({ command: process.execPath, args: [bundledHelper], cwd: temp, shell: false })

  yield* fs.writeFileString(
    path.join(temp, "consumer.ts"),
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
  yield* writeJson({
    path: path.join(temp, "tsconfig.json"),
    value: {
      compilerOptions: {
        strict: true,
        module: "NodeNext",
        moduleResolution: "NodeNext",
        noEmit: true,
        skipLibCheck: false,
        types: []
      },
      include: ["consumer.ts"]
    }
  })
  const tscOutput = yield* captureRaw({
    command: process.execPath,
    args: [
      path.join(repo, "node_modules", "typescript", "bin", "tsc"),
      "--noEmit",
      "-p",
      "tsconfig.json"
    ],
    cwd: temp
  })
  const pgliteTsErrors = tscOutput
    .split("\n")
    .filter((line) => line.includes("TS2307") && (line.includes("sql-pglite") || line.includes("electric-sql")))
  yield* check(pgliteTsErrors.length === 0, `consumer typecheck found PGlite errors: ${pgliteTsErrors.join(" | ")}`)

  yield* run({ command: "pnpm", args: ["exec", "mira-pglite-unlock", "--help"], cwd: temp, shell: true })
  yield* run({ command: "pnpm", args: ["exec", "mira-pglite-backup", "--help"], cwd: temp, shell: true })

  // The packed tarballs already carry PGlite and libSQL, so the Bun install
  // below uses the same dependency set as the Node install.
  const bunTemp = path.join(temp, "bun-install")
  yield* fs.makeDirectory(bunTemp, { recursive: true })
  const bunClientOverride = yield* fileSpec({ from: bunTemp, file: clientTarball })
  const bunCollectionOverride = yield* fileSpec({ from: bunTemp, file: collectionTarball })
  const bunMiraOverride = yield* fileSpec({ from: bunTemp, file: miraTarball })
  yield* writeJson({
    path: path.join(bunTemp, "package.json"),
    value: {
      name: "mira-pack-smoke-bun",
      private: true,
      type: "module",
      overrides: {
        "@gettersethya/mira": bunMiraOverride,
        "@gettersethya/mira-client": bunClientOverride,
        "@gettersethya/mira-collection": bunCollectionOverride
      }
    }
  })
  yield* run({
    command: bunCommand,
    args: ["add", ...tarballs, "effect@4.0.0", "@effect/sql-sqlite-bun@4.0.0"],
    cwd: bunTemp,
    shell: false
  })
  yield* run({
    command: bunCommand,
    args: ["-e", `(async () => { const m = await import('@gettersethya/mira'); ${bunExportCheck} })()`],
    cwd: bunTemp,
    shell: false
  })
  yield* run({
    command: bunCommand,
    args: [
      "-e",
      `(async () => { const m = await import('@gettersethya/mira/bun'); if (!m.BunSqliteDatabase) throw new Error('Bun subpath missing BunSqliteDatabase'); ${bunExportCheck} })()`
    ],
    cwd: bunTemp,
    shell: false
  })

  const bunDashboard = yield* copyHelper({
    repo,
    source: "pack-smoke-bun-dashboard.ts",
    targetDir: bunTemp
  })
  yield* run({ command: bunCommand, args: ["run", bunDashboard], cwd: bunTemp, shell: false })

  const bunTelemetry = yield* copyHelper({
    repo,
    source: "pack-smoke-bun-telemetry.ts",
    targetDir: bunTemp
  })
  yield* run({ command: bunCommand, args: ["run", bunTelemetry], cwd: bunTemp, shell: false })
  const bunLibsql = yield* copyHelper({ repo, source: "pack-smoke-bun-libsql.ts", targetDir: bunTemp })
  yield* run({ command: bunCommand, args: ["run", bunLibsql], cwd: bunTemp, shell: false })

  // The Bun barrel now statically loads PGlite and libSQL. Only Node-only
  // SQLite drivers must stay out of the Bun telemetry chunk.
  yield* fs.writeFileString(
    path.join(bunTemp, "telemetry-chunk-entry.ts"),
    [
      'import { makeTelemetryLayer, TelemetryStore } from "@gettersethya/mira/bun"',
      'import { SqliteClient } from "@effect/sql-sqlite-bun"',
      "console.log(makeTelemetryLayer, TelemetryStore, SqliteClient)",
      ""
    ].join("\n")
  )
  yield* run({
    command: bunCommand,
    args: ["build", "telemetry-chunk-entry.ts", "--target=bun", "--outfile=telemetry-chunk.js"],
    cwd: bunTemp,
    shell: false
  })
  const telemetryChunk = yield* fs.readFileString(path.join(bunTemp, "telemetry-chunk.js"))
  for (const forbidden of ["@effect/sql-sqlite-node", "node:sqlite"]) {
    yield* check(!telemetryChunk.includes(forbidden), `Bun telemetry chunk references ${forbidden}`)
  }

  const bunPglite = yield* copyHelper({ repo, source: "pack-smoke-bun-pglite.ts", targetDir: bunTemp })
  yield* run({ command: bunCommand, args: ["run", bunPglite], cwd: bunTemp, shell: false })

  const enginePackage = createRequire(path.join(bunTemp, "package.json")).resolve("@electric-sql/pglite")
  const engineDist = path.dirname(enginePackage)
  const cleanDir = path.join(temp, "bun-clean")
  yield* fs.makeDirectory(cleanDir, { recursive: true })
  const bundleEntry = yield* copyHelper({
    repo,
    source: "pack-smoke-bun-pglite-bundle.ts",
    targetDir: bunTemp
  })
  const bundleOut = path.join(cleanDir, "app.js")
  yield* run({
    command: bunCommand,
    args: ["build", bundleEntry, "--target=bun", "--outfile", bundleOut],
    cwd: bunTemp,
    shell: false
  })
  for (const asset of ["initdb.wasm", "pglite.data", "pglite.wasm"]) {
    yield* fs.copy(path.join(engineDist, asset), path.join(cleanDir, asset))
  }
  const cleanData = path.join(cleanDir, "data")
  const bundleOutput = yield* captureRaw({
    command: bunCommand,
    args: [bundleOut, cleanData],
    cwd: cleanDir
  })
  yield* check(
    bundleOutput.includes("pack-smoke-bun-pglite-bundle ok"),
    `clean bundle failed: ${bundleOutput.slice(0, 300)}`
  )
  for (const asset of ["initdb.wasm", "pglite.data", "pglite.wasm"]) {
    const present = yield* fs.exists(path.join(cleanDir, asset))
    yield* check(present, `missing copied asset ${asset}`)
  }

  const readme = yield* fs.readFileString(path.join(repo, "packages", "mira", "README.md"))
  for (const required of [
    "@effect/sql-pglite",
    "@electric-sql/pglite",
    "9,321,695",
    "65,245",
    "26,369,652",
    "246,558",
    "relaxedDurability",
    "statementTimeoutMs",
    "memory://",
    "mira-pglite-unlock",
    "mira-pglite-backup",
    "mira-pglite-backup verify",
    "mira-pglite-backup restore",
    "initdb.wasm",
    "pglite.data",
    "pglite.wasm"
  ]) {
    yield* check(readme.includes(required), `README is missing ${required}`)
  }

  // One install now carries the database drivers, so there is no optional-peer
  // delta to report.
  const installBytes = yield* byteSize(path.join(temp, "node_modules"))
  yield* logLine(`PACK_SMOKE_INSTALL_BYTES ${installBytes}`)
  const evidence = process.env.MIRA_PACK_SMOKE_EVIDENCE
  if (evidence !== undefined && evidence.length > 0) {
    yield* writeJson({
      path: path.join(evidence, "install-sizes.json"),
      value: { installBytes }
    })
  }
  yield* logLine("pack smoke ok - Node and Bun entries and dashboard plugin resolve from packed tarballs")
}).pipe(
  Effect.ensuring(
    Effect.sync(() => {
      console.log(`PACK_SMOKE_SECONDS ${Math.round((Date.now() - startedAt) / 1000)}`)
    })
  ),
  Effect.scoped
)

void program.pipe(
  Effect.provide(NodeServices.layer),
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      console.error(Cause.pretty(cause))
      process.exitCode = 1
    })
  ),
  Effect.runPromise
)
