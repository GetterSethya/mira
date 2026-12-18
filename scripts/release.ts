import { NodeServices } from "@effect/platform-node"
import { Cause, Data, Effect, FileSystem, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

/**
 * Release helper for the Mira workspace.
 *
 *   node scripts/release.ts alpha           bump the alpha counter, commit, tag
 *   node scripts/release.ts stable          strip the prerelease, commit, tag
 *   node scripts/release.ts info <tag>      validate a tag against the manifests
 *
 * `info` is also what the publish workflow runs before building anything: it
 * fails unless every publishable manifest version is identical and the tag is
 * `v<version>`. It writes `version`, `channel`, `dist_tag` and `prerelease` to
 * `$GITHUB_OUTPUT` when that variable is present.
 */

const MANIFEST_PATHS: ReadonlyArray<string> = [
  "packages/collection/package.json",
  "packages/client/package.json",
  "packages/mira/package.json",
  "packages/tanstack-adapter/package.json",
  "packages/dashboard/package.json"
]

const ALPHA_VERSION = /^(\d+)\.(\d+)\.(\d+)-alpha\.(\d+)$/
const STABLE_VERSION = /^(\d+)\.(\d+)\.(\d+)$/

const ManifestSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String
})
const ManifestJsonSchema = Schema.fromJsonString(ManifestSchema)

class ScriptError extends Data.TaggedError("ScriptError")<{ readonly message: string }> {}

interface Manifest {
  readonly path: string
  readonly name: string
  readonly version: string
}

type Channel = "alpha" | "stable"

const readManifests = (fs: FileSystem.FileSystem) =>
  Effect.gen(function* () {
    const manifests: Array<Manifest> = []
    for (const path of MANIFEST_PATHS) {
      const source = yield* fs.readFileString(path)
      const parsed = yield* Schema.decodeEffect(ManifestJsonSchema)(source).pipe(
        Effect.mapError(
          () => new ScriptError({ message: `${path} is missing a string "name" or "version"` })
        )
      )
      manifests.push({ path, name: parsed.name, version: parsed.version })
    }
    return manifests
  })

const synchronizedVersion = (manifests: ReadonlyArray<Manifest>) =>
  Effect.gen(function* () {
    const first = manifests.at(0)
    if (first === undefined) return yield* new ScriptError({ message: "no package manifests configured" })
    for (const manifest of manifests) {
      if (manifest.version !== first.version) {
        return yield* new ScriptError({
          message: `versions are out of sync: ${first.name}@${first.version} vs ${manifest.name}@${manifest.version}`
        })
      }
    }
    return first.version
  })

const detectChannel = (version: string) =>
  Effect.gen(function* () {
    if (ALPHA_VERSION.test(version)) return "alpha"
    if (STABLE_VERSION.test(version)) return "stable"
    return yield* new ScriptError({ message: `unsupported version "${version}" (expected X.Y.Z or X.Y.Z-alpha.N)` })
  })

const nextVersion = (current: string, channel: Channel) =>
  Effect.gen(function* () {
    const alpha = ALPHA_VERSION.exec(current)
    const stable = STABLE_VERSION.exec(current)

    if (channel === "alpha") {
      if (alpha !== null) return `${alpha[1]}.${alpha[2]}.${alpha[3]}-alpha.${Number(alpha[4]) + 1}`
      if (stable !== null) return `${stable[1]}.${stable[2]}.${Number(stable[3]) + 1}-alpha.0`
      return yield* new ScriptError({ message: `cannot derive an alpha version from "${current}"` })
    }

    if (alpha !== null) return `${alpha[1]}.${alpha[2]}.${alpha[3]}`
    return yield* new ScriptError({ message: `"${current}" is already a stable version` })
  })

const assertCleanTree = Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const command = ChildProcess.make("git", ["status", "--porcelain"], { stdout: "pipe", stderr: "pipe" })
    const handle = yield* spawner.spawn(command)
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
        handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
        handle.exitCode
      ],
      { concurrency: 3 }
    )
    if (exitCode !== 0) {
      return yield* new ScriptError({ message: `git status failed with exit code ${exitCode}: ${stderr}` })
    }
    const status = stdout.trim()
    if (status.length > 0) {
      return yield* new ScriptError({
        message: `uncommitted changes detected, commit or stash them first:\n\n${status}`
      })
    }
  }).pipe(Effect.scoped)

const runGit = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const command = ChildProcess.make("git", args, { stdout: "inherit", stderr: "inherit" })
    const exitCode = yield* spawner.exitCode(command)
    if (exitCode !== 0) {
      return yield* new ScriptError({ message: `git ${args.join(" ")} failed with exit code ${exitCode}` })
    }
  })

const writeGithubOutput = (fs: FileSystem.FileSystem, values: Record<string, string>) =>
  Effect.gen(function* () {
    const file = process.env["GITHUB_OUTPUT"]
    if (file === undefined) {
      for (const [key, value] of Object.entries(values)) console.log(`${key}=${value}`)
      return
    }
    const lines = Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")
    yield* fs.writeFileString(file, `${lines}\n`, { flag: "a" })
  })

const changelogReleaseNotes = (fs: FileSystem.FileSystem, version: string) =>
  Effect.gen(function* () {
    const changelog = yield* fs.readFileString("CHANGELOG.md")
    const marker = `## [${version}]`
    const start = changelog.indexOf(marker)
    if (start === -1) return undefined

    const bodyStart = changelog.indexOf("\n", start)
    if (bodyStart === -1) return undefined

    const next = changelog.indexOf("\n## [", bodyStart)
    const body = changelog.slice(bodyStart, next === -1 ? undefined : next).trim()
    return body.length === 0 ? undefined : body
  })

const printInfo = (fs: FileSystem.FileSystem, tag: string) =>
  Effect.gen(function* () {
    if (!tag.startsWith("v")) {
      return yield* new ScriptError({ message: `tag "${tag}" must start with "v" (e.g. v0.1.0-alpha.33)` })
    }

    const tagVersion = tag.slice(1)
    const version = yield* synchronizedVersion(yield* readManifests(fs))
    if (tagVersion !== version) {
      return yield* new ScriptError({ message: `tag "${tag}" does not match the package versions (${version})` })
    }

    const channel = yield* detectChannel(version)
    const distTag = channel === "alpha" ? "alpha" : "latest"

    yield* writeGithubOutput(fs, {
      version,
      channel,
      dist_tag: distTag,
      prerelease: String(channel === "alpha")
    })

    console.log(`release: ${version} -> npm dist-tag "${distTag}" (${channel})`)
  })

const bumpAndTag = (fs: FileSystem.FileSystem, channel: Channel, dryRun: boolean) =>
  Effect.gen(function* () {
    const manifests = yield* readManifests(fs)
    const current = yield* synchronizedVersion(manifests)
    const next = yield* nextVersion(current, channel)

    if (dryRun) {
      if ((yield* changelogReleaseNotes(fs, next)) === undefined) {
        console.log(`release: note: CHANGELOG.md has no non-empty "## [${next}]" section`)
      }
      console.log(`release: would bump ${current} -> ${next} and tag v${next}`)
      return
    }

    yield* assertCleanTree

    if ((yield* changelogReleaseNotes(fs, next)) === undefined) {
      return yield* new ScriptError({
        message: `CHANGELOG.md has no non-empty "## [${next}]" section; add release notes before tagging`
      })
    }

    for (const manifest of manifests) {
      const source = yield* fs.readFileString(manifest.path)
      const updated = source.replace(/"version"\s*:\s*"[^"]*"/, `"version": "${next}"`)
      if (updated === source) {
        return yield* new ScriptError({ message: `${manifest.path} has no version field to update` })
      }
      yield* fs.writeFileString(manifest.path, updated)
      console.log(`  ${manifest.name} -> ${next}`)
    }

    yield* runGit(["add", ...MANIFEST_PATHS])
    yield* runGit(["commit", "-m", `chore: release v${next}`])
    yield* runGit(["tag", "-a", `v${next}`, "-m", `v${next}`])

    console.log(`\nrelease: tagged v${next}`)
    console.log("push it with: git push origin HEAD --follow-tags")
  })

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const args = process.argv.slice(2)
  const command = args[0]
  const rest = args.slice(1)

  if (command === "info") {
    const tag = rest[0] ?? process.env["RELEASE_TAG"]
    if (tag === undefined) return yield* new ScriptError({ message: "usage: node scripts/release.ts info <tag>" })
    yield* printInfo(fs, tag)
    return
  }

  if (command === "alpha" || command === "stable") {
    yield* bumpAndTag(fs, command, rest.includes("--dry-run"))
    return
  }

  return yield* new ScriptError({ message: "usage: node scripts/release.ts <alpha|stable|info> [tag] [--dry-run]" })
}).pipe(Effect.scoped)

void program.pipe(
  Effect.provide(NodeServices.layer),
  Effect.catchTag("ScriptError", (error) =>
    Effect.sync(() => {
      console.error(`release: ${error.message}`)
      process.exitCode = 1
    })
  ),
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      console.error(Cause.pretty(cause))
      process.exitCode = 1
    })
  ),
  Effect.runPromise
)
