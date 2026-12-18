import { createHash } from "node:crypto"

import { NodeServices } from "@effect/platform-node"
import { Cause, Effect, FileSystem, Path } from "effect"
import ts from "typescript"

const baselineRelativePath = ["packages", "mira", "tests", "databases", "_harness", "baseline.txt"]
const files = [
  "packages/mira/tests/databases/_harness/http.ts",
  "packages/mira/tests/databases/_harness/cursor.ts",
  "packages/mira/tests/databases/_harness/migrator.ts",
  "packages/mira/tests/databases/_harness/batch.ts",
  "packages/mira/tests/databases/_harness/telemetry-store.ts"
]

interface TestRecord {
  readonly file: string
  readonly title: string
  readonly expectCount: number
  readonly assertionHash: string
}

const testCallNames = new Set(["it", "test"])
const testModifiers = new Set(["effect", "live"])

const isTestCall = (node: ts.CallExpression): boolean => {
  if (ts.isIdentifier(node.expression)) return testCallNames.has(node.expression.text)
  if (!ts.isPropertyAccessExpression(node.expression)) return false
  if (!ts.isIdentifier(node.expression.expression)) return false
  return testCallNames.has(node.expression.expression.text) && testModifiers.has(node.expression.name.text)
}

const titleOf = (node: ts.CallExpression): string | undefined => {
  const first = node.arguments[0]
  if (first === undefined) return undefined
  if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) return first.text
  return undefined
}

const collect = (file: string, source: string): ReadonlyArray<TestRecord> => {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  const records: Array<TestRecord> = []

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isTestCall(node)) {
      const title = titleOf(node)
      const body = node.arguments[1]
      if (title !== undefined && body !== undefined) {
        const assertions: Array<string> = []
        const walkBody = (child: ts.Node): void => {
          if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) && child.expression.text === "expect") {
            const first = child.arguments[0]
            assertions.push(first === undefined ? "" : first.getText(sourceFile).replaceAll(/\s+/g, " ").trim())
          }
          ts.forEachChild(child, walkBody)
        }
        walkBody(body)
        const hash = createHash("sha256").update(assertions.join("\n")).digest("hex")
        records.push({ file, title, expectCount: assertions.length, assertionHash: hash })
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return records
}

const render = (records: ReadonlyArray<TestRecord>) =>
  [...records]
    .sort((left, right) => `${left.file}\u0000${left.title}`.localeCompare(`${right.file}\u0000${right.title}`))
    .map((record) => `${record.file}\t${record.title}\t${record.expectCount}\t${record.assertionHash}`)
    .join("\n") + "\n"

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const root = path.resolve(here, "..")
  const baselinePath = path.join(root, ...baselineRelativePath)

  const actual: Array<TestRecord> = []
  for (const file of files) {
    const source = yield* fs.readFileString(path.join(root, file))
    actual.push(...collect(file, source))
  }

  if (process.argv.includes("--write")) {
    yield* fs.writeFileString(baselinePath, render(actual))
    console.log(`harness baseline written - ${actual.length} tests`)
    return
  }

  const baselineText = yield* fs.readFileString(baselinePath)
  const baseline = new Map(
    baselineText
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const [file, title, count, hash] = line.split("\t")
        return [`${file}\u0000${title}`, { count: Number(count), hash }]
      })
  )

  const problems: Array<string> = []
  for (const record of actual) {
    const expected = baseline.get(`${record.file}\u0000${record.title}`)
    if (expected === undefined) {
      problems.push(`new test: ${record.file} :: ${record.title}`)
      continue
    }
    if (expected.count !== record.expectCount) {
      problems.push(`changed expect count: ${record.file} :: ${record.title} (${expected.count} -> ${record.expectCount})`)
    }
    if (expected.hash !== record.assertionHash) {
      problems.push(`changed assertions: ${record.file} :: ${record.title}`)
    }
  }
  const actualKeys = new Set(actual.map((record) => `${record.file}\u0000${record.title}`))
  for (const key of baseline.keys()) {
    if (!actualKeys.has(key)) {
      const [file, title] = key.split("\u0000")
      problems.push(`removed test: ${file} :: ${title}`)
    }
  }

  if (problems.length > 0) {
    console.error("harness baseline guard failed:")
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exitCode = 1
    return
  }
  console.log(`harness baseline guard ok - ${actual.length} tests`)
}).pipe(Effect.scoped)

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
