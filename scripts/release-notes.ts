import { NodeServices } from "@effect/platform-node"
import { Cause, Data, Effect, FileSystem } from "effect"

/**
 * Prints the changelog section for a release tag so the Publish workflow can
 * use it as the GitHub release body.
 *
 *   node scripts/release-notes.ts v0.1.0-alpha.38
 *
 * The section must exist and contain at least one entry. The release helper
 * enforces the same rule before tagging, so a missing section cannot reach CI.
 */

class ScriptError extends Data.TaggedError("ScriptError")<{ readonly message: string }> {}

const extractReleaseNotes = (changelog: string, version: string) =>
  Effect.gen(function* () {
    const marker = `## [${version}]`
    const start = changelog.indexOf(marker)
    if (start === -1) return yield* new ScriptError({ message: `CHANGELOG.md has no "${marker}" section` })

    const bodyStart = changelog.indexOf("\n", start)
    if (bodyStart === -1) return yield* new ScriptError({ message: `"${marker}" has no content` })

    const next = changelog.indexOf("\n## [", bodyStart)
    const body = changelog.slice(bodyStart, next === -1 ? undefined : next).trim()
    if (body.length === 0) return yield* new ScriptError({ message: `"${marker}" is empty` })
    return body
  })

const program = Effect.gen(function* () {
  const tag = process.argv.at(2)
  if (tag === undefined) return yield* new ScriptError({ message: "usage: node scripts/release-notes.ts <tag>" })
  if (!tag.startsWith("v")) return yield* new ScriptError({ message: `tag "${tag}" must start with "v"` })

  const fs = yield* FileSystem.FileSystem
  const changelog = yield* fs.readFileString("CHANGELOG.md")
  const body = yield* extractReleaseNotes(changelog, tag.slice(1))
  process.stdout.write(`${body}\n`)
}).pipe(Effect.scoped)

void program.pipe(
  Effect.provide(NodeServices.layer),
  Effect.catchTag("ScriptError", (error) =>
    Effect.sync(() => {
      console.error(`release-notes: ${error.message}`)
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
