import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const landingRoot = join(import.meta.dirname, "..")
const repoRoot = join(landingRoot, "../..")
const pagePath = join(landingRoot, "src/lib/docs/content/reference/support-matrix.md")

const matrixUrl = new URL("../src/lib/docs/support-matrix.ts", import.meta.url)
const matrix = await import(matrixUrl.href)

const packageText = readFileSync(join(repoRoot, "packages/mira/package.json"), "utf8")
const ciText = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8")
const evidenceText = `${packageText}\n${ciText}`
const errors: Array<string> = []

for (const row of matrix.databases) {
  for (const dependency of row.packages) {
    if (!packageText.includes(`"${dependency}"`)) {
      errors.push(`${row.name}: ${dependency} is not in packages/mira/package.json`)
    }
  }

  if (row.status === "Supported" && row.sourceFile.length === 0) {
    errors.push(`${row.name}: a supported database needs a sourceFile`)
  }

  if (row.sourceFile.length > 0 && !existsSync(join(repoRoot, row.sourceFile))) {
    errors.push(`${row.name}: missing ${row.sourceFile}`)
  }

  if (row.browserSourceFile !== undefined && !existsSync(join(repoRoot, row.browserSourceFile))) {
    errors.push(`${row.name}: missing browser source ${row.browserSourceFile}`)
  }

  if (row.browser === "Supported" && row.browserSourceFile === undefined) {
    errors.push(`${row.name}: a browser-supported row needs a browserSourceFile`)
  }

  for (const token of row.evidence) {
    if (!evidenceText.includes(token)) {
      errors.push(`${row.name}: version evidence "${token}" is not in the manifest or CI workflow`)
    }
  }
}

for (const row of matrix.runtimes) {
  for (const token of row.evidence) {
    if (!evidenceText.includes(token)) {
      errors.push(`${row.name}: version evidence "${token}" is not in the manifest or CI workflow`)
    }
  }
}

const sqliteWasm = matrix.databases.find((row: { name: string }) => row.name === "SQLite WASM")
if (sqliteWasm === undefined || sqliteWasm.browser !== "Supported") {
  errors.push("SQLite WASM must list Browser as Supported after #39 ships")
}

if (errors.length > 0) {
  for (const error of errors) console.error(error)
  process.exit(1)
}

const rendered = matrix.renderSupportMatrix()

if (process.argv.includes("--check")) {
  if (!existsSync(pagePath)) {
    console.error(`missing src/lib/docs/content/reference/support-matrix.md; run pnpm --filter @gettersethya/mira-landing docs:matrix`)
    process.exit(1)
  }

  const actual = readFileSync(pagePath, "utf8").replace(/\r\n/g, "\n")
  if (actual !== rendered) {
    console.error("src/lib/docs/content/reference/support-matrix.md is stale; run pnpm --filter @gettersethya/mira-landing docs:matrix")
    process.exit(1)
  }

  console.log(`support matrix ok: ${matrix.runtimes.length} runtimes, ${matrix.databases.length} databases`)
} else {
  mkdirSync(dirname(pagePath), { recursive: true })
  writeFileSync(pagePath, rendered)
  console.log(`support matrix written: ${matrix.runtimes.length} runtimes, ${matrix.databases.length} databases`)
}
