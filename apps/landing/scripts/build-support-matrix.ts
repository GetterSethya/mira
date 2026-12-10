import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, relative, sep } from "node:path"

const landingRoot = join(import.meta.dirname, "..")
const repoRoot = join(landingRoot, "../..")
const contentRoot = join(landingRoot, "src/lib/docs/content")

const matrix = await import(new URL("../src/lib/docs/support-matrix.ts", import.meta.url).href)

const { databaseFeatures, databases, runtimeFeatures, runtimes, supportBlocks } = matrix

const packageText = readFileSync(join(repoRoot, "packages/mira/package.json"), "utf8")
const ciText = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8")
const evidenceText = `${packageText}\n${ciText}`
const errors: Array<string> = []
const directivePattern = /^:::\s*support\s+([a-z0-9-]+)\s*$/

for (const row of databases) {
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

for (const row of runtimes) {
  for (const token of row.evidence) {
    if (!evidenceText.includes(token)) {
      errors.push(`${row.name}: version evidence "${token}" is not in the manifest or CI workflow`)
    }
  }
}

for (const feature of runtimeFeatures) {
  for (const name of Object.keys(feature.cells)) {
    if (!runtimes.some((row) => row.name === name)) {
      errors.push(`${feature.feature}: unknown runtime cell "${name}"`)
    }
  }

  for (const row of runtimes) {
    if (feature.cells[row.name] === undefined) {
      errors.push(`${feature.feature}: missing cell for ${row.name}`)
    }
  }
}

for (const feature of databaseFeatures) {
  for (const row of databases) {
    if (feature.cells[row.name] === undefined) {
      errors.push(`${feature.feature}: missing cell for ${row.name}`)
    }
  }

  for (const name of Object.keys(feature.cells)) {
    if (!databases.some((row) => row.name === name)) {
      errors.push(`${feature.feature}: unknown database cell "${name}"`)
    }
  }
}

const sqliteWasm = databases.find((row: { name: string }) => row.name === "SQLite WASM")
if (sqliteWasm === undefined || sqliteWasm.browser !== "Supported") {
  errors.push("SQLite WASM must list Browser as Supported after #39 ships")
}

const runtimeNames = new Set<string>()
for (const row of runtimes) {
  if (runtimeNames.has(row.name)) errors.push(`duplicate runtime name: ${row.name}`)
  runtimeNames.add(row.name)
}

const databaseNames = new Set<string>()
for (const row of databases) {
  if (databaseNames.has(row.name)) errors.push(`duplicate database name: ${row.name}`)
  databaseNames.add(row.name)
}

const runtimeFeatureNames = new Set<string>()
for (const feature of runtimeFeatures) {
  if (runtimeFeatureNames.has(feature.feature)) {
    errors.push(`duplicate runtime feature: ${feature.feature}`)
  }
  runtimeFeatureNames.add(feature.feature)
}

const databaseFeatureNames = new Set<string>()
for (const feature of databaseFeatures) {
  if (databaseFeatureNames.has(feature.feature)) {
    errors.push(`duplicate database feature: ${feature.feature}`)
  }
  databaseFeatureNames.add(feature.feature)
}

function listMarkdown(dir: string): Array<string> {
  const files: Array<string> = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listMarkdown(full))
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(full)
  }
  return files
}

function readContent(file: string) {
  return readFileSync(join(contentRoot, file), "utf8").replace(/\r\n/g, "\n")
}

function blockFiles(block: (typeof supportBlocks)[number]): Array<string> {
  return "databases" in block ? [block.file, ...(block.additionalFiles ?? [])] : [block.file]
}

const blockFilesById = new Map<string, Set<string>>()
const usedDatabases: Array<string> = []

for (const block of supportBlocks) {
  if (blockFilesById.has(block.id)) {
    errors.push(`duplicate support block id: ${block.id}`)
  }
  blockFilesById.set(block.id, new Set(blockFiles(block)))

  if ("databases" in block) {
    if (block.databases.length === 0) {
      errors.push(`${block.id}: a database block needs at least one database`)
    }
    for (const name of block.databases) usedDatabases.push(name)
  }

  if ("runtime" in block && !runtimes.some((row) => row.name === block.runtime)) {
    errors.push(`${block.id}: unknown runtime ${block.runtime}`)
  }
}

for (const name of usedDatabases) {
  if (!databases.some((row) => row.name === name)) {
    errors.push(`support block references unknown database ${name}`)
  }
}

for (const row of databases) {
  const count = usedDatabases.filter((name) => name === row.name).length
  if (count !== 1) {
    errors.push(`${row.name}: expected exactly one support block column, found ${count}`)
  }
}

for (const block of supportBlocks) {
  if (!("databases" in block)) continue

  const statuses = block.databases.map(
    (name) => databases.find((row) => row.name === name)?.status
  )
  if (new Set(statuses).size > 1) {
    errors.push(`${block.id}: database rows have mixed statuses; aggregate explicitly`)
  }
}

for (const block of supportBlocks) {
  for (const file of blockFiles(block)) {
    const path = join(contentRoot, file)

    if (!existsSync(path)) {
      errors.push(`${block.id}: missing ${file}`)
      continue
    }

    const lines = readContent(file).split("\n")
    const ids = lines
      .map((line) => directivePattern.exec(line.trim())?.[1])
      .filter((id): id is string => id !== undefined)
    const count = ids.filter((id) => id === block.id).length

    if (count !== 1) {
      errors.push(`${block.id}: ${file} needs exactly one ::: support ${block.id} directive, found ${count}`)
      continue
    }

    const heading = lines.findIndex((line) => /^##\s+Support\s*$/.test(line))
    const start = lines.findIndex((line) => directivePattern.exec(line.trim())?.[1] === block.id)

    if (heading === -1) {
      errors.push(`${file}: missing a ## Support heading`)
    } else if (start !== -1 && start < heading) {
      errors.push(`${block.id}: the support directive must follow the ## Support heading`)
    }

    let end = start + 1
    while (end < lines.length && (lines[end] ?? "").trim() !== ":::") end++

    if (end >= lines.length) {
      errors.push(`${block.id}: missing closing ::: in ${file}`)
    } else if (lines.slice(start + 1, end).some((line) => line.trim() !== "")) {
      errors.push(`${block.id}: the support directive body in ${file} must be empty`)
    }
  }
}

for (const file of listMarkdown(contentRoot)) {
  const key = relative(contentRoot, file).split(sep).join("/")
  const lines = readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n")

  for (const line of lines) {
    const id = directivePattern.exec(line.trim())?.[1]
    if (id === undefined) continue

    const owners = blockFilesById.get(id)
    if (owners === undefined) {
      errors.push(`${key}: unknown support directive ${id}`)
    } else if (!owners.has(key)) {
      errors.push(`${key}: support directive ${id} belongs in ${[...owners].join(", ")}`)
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error)
  process.exit(1)
}

console.log(
  `support blocks ok: ${supportBlocks.length} blocks across ${new Set(supportBlocks.flatMap((block) => blockFiles(block))).size} pages`
)
