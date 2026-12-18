import { NodeServices } from "@effect/platform-node"
import { Cause, Data, Effect, FileSystem, Path, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

/**
 * Publishes the tarballs produced by the build job, in dependency order.
 *
 *   node scripts/publish-tarballs.ts <tarball-dir> <version> <dist-tag>
 *
 * Each tarball is unpacked into a scratch directory and published from there as
 * a normal directory publish, so npm can attach provenance attestations. The
 * tarball was already produced by `pnpm pack`, which rewrites `workspace:*`
 * specifiers to exact versions, so npm never sees the workspace protocol.
 *
 * Publishing is idempotent: a version that already exists on the registry is
 * skipped, so re-running a failed release does not abort on the packages that
 * made it out the first time.
 */

const PACKAGE_ORDER: ReadonlyArray<string> = [
  "gettersethya-mira-collection",
  "gettersethya-mira-client",
  "gettersethya-mira",
  "gettersethya-mira-tanstack-adapter",
  "gettersethya-mira-dashboard"
]

const PackageManifestSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String
})
const PackageManifestJsonSchema = Schema.fromJsonString(PackageManifestSchema)

class ScriptError extends Data.TaggedError("ScriptError")<{ readonly message: string }> {}

/** `npm` is `npm.cmd` on Windows, which must be invoked through a shell. */
const quoteWindowsArg = (arg: string) => (/[\s"]/.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg)

const makeNpmCommand = (args: ReadonlyArray<string>, output: "inherit" | "pipe") => {
  if (process.platform === "win32") {
    const command = ["npm", ...args].map(quoteWindowsArg).join(" ")
    if (output === "inherit") {
      return ChildProcess.make(command, [], { shell: true, stdout: "inherit", stderr: "inherit" })
    }
    return ChildProcess.make(command, [], { shell: true, stdout: "pipe", stderr: "pipe" })
  }
  if (output === "inherit") {
    return ChildProcess.make("npm", [...args], { stdout: "inherit", stderr: "inherit" })
  }
  return ChildProcess.make("npm", [...args], { stdout: "pipe", stderr: "pipe" })
}

const isPublished = (name: string, version: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const command = makeNpmCommand(["view", `${name}@${version}`, "version"], "pipe")
    const handle = yield* spawner.spawn(command)
    const [_stdout, _stderr, exitCode] = yield* Effect.all(
      [
        handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
        handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
        handle.exitCode
      ],
      { concurrency: 3 }
    )
    return exitCode === 0
  }).pipe(Effect.scoped)

const publishPackage = (input: {
  readonly slug: string
  readonly tarballDir: string
  readonly version: string
  readonly distTag: string
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const tarball = path.join(input.tarballDir, `${input.slug}-${input.version}.tgz`)
      if (!(yield* fs.exists(tarball))) {
        return yield* new ScriptError({ message: `missing tarball ${tarball}` })
      }

      const workDir = yield* fs.makeTempDirectoryScoped({ prefix: `${input.slug}-` })
      const tarCode = yield* spawner.exitCode(
        ChildProcess.make("tar", ["-xzf", tarball, "-C", workDir], { stdout: "inherit", stderr: "inherit" })
      )
      if (tarCode !== 0) {
        return yield* new ScriptError({ message: `tar extraction failed for ${tarball} with exit code ${tarCode}` })
      }

      const packageDir = path.join(workDir, "package")
      const manifestPath = path.join(packageDir, "package.json")
      const source = yield* fs.readFileString(manifestPath)
      const manifest = yield* Schema.decodeEffect(PackageManifestJsonSchema)(source).pipe(
        Effect.mapError(
          () => new ScriptError({ message: `${manifestPath} is missing a string "name" or "version"` })
        )
      )

      if (manifest.version !== input.version) {
        return yield* new ScriptError({
          message: `${manifest.name} tarball has version ${manifest.version}, expected ${input.version}`
        })
      }

      if (yield* isPublished(manifest.name, manifest.version)) {
        console.log(`  skip ${manifest.name}@${manifest.version} (already published)`)
        return
      }

      console.log(`  publish ${manifest.name}@${manifest.version}`)
      const extra = process.env["DRY_RUN"] === "1" ? ["--dry-run"] : []
      const args = ["publish", packageDir, "--tag", input.distTag, "--access", "public", ...extra]
      const publishCode = yield* spawner.exitCode(makeNpmCommand(args, "inherit"))
      if (publishCode !== 0) {
        return yield* new ScriptError({
          message: `npm publish failed for ${manifest.name}@${manifest.version} with exit code ${publishCode}`
        })
      }
    })
  )

const program = Effect.gen(function* () {
  const args = process.argv.slice(2)
  const tarballDir = args.at(0)
  const version = args.at(1)
  const distTag = args.at(2)
  if (tarballDir === undefined || version === undefined || distTag === undefined) {
    return yield* new ScriptError({
      message: "usage: node scripts/publish-tarballs.ts <tarball-dir> <version> <dist-tag>"
    })
  }

  console.log(`publish: ${version} with npm dist-tag "${distTag}"`)
  for (const slug of PACKAGE_ORDER) {
    yield* publishPackage({ slug, tarballDir, version, distTag })
  }
  console.log("publish: done")
}).pipe(Effect.scoped)

void program.pipe(
  Effect.provide(NodeServices.layer),
  Effect.catchTag("ScriptError", (error) =>
    Effect.sync(() => {
      console.error(`publish: ${error.message}`)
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
