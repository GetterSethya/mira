import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, relative, sep } from "node:path"

const landingRoot = join(import.meta.dirname, "..")
const repoRoot = join(landingRoot, "../..")
const contentRoot = join(landingRoot, "src/lib/docs/content")

const matrix = await import(new URL("../src/lib/docs/support-matrix.ts", import.meta.url).href)
const markers = await import(new URL("../src/lib/docs/support-blocks.ts", import.meta.url).href)

const {
  databaseFeatures,
  databases,
  runtimeFeatures,
  runtimes,
  supportBlocks
} = matrix
const { supportMarkerEnd, supportMarkerIds, supportMarkerStart } = markers

const packageText = readFileSync(join(repoRoot, "packages/mira/package.json"), "utf8")
const ciText = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8")
const evidenceText = `${packageText}\n${ciText}`
const errors: Array<string> = []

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

function listMarkdown(dir: string): Array<string> {
  const files: Array<string> = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listMarkdown(full))
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(full)
  }
  return files
}

const blockFileById = new Map<string, string>()
for (const block of supportBlocks) {
  if (blockFileById.has(block.id)) {
    errors.push(`duplicate support block id: ${block.id}`)
  }
  blockFileById.set(block.id, block.file)
}

const usedDatabases: Array<string> = []
for (const block of supportBlocks) {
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

function readContent(file: string) {
  return readFileSync(join(contentRoot, file), "utf8").replace(/\r\n/g, "\n")
}

function blockRegion(source: string, id: string, rendered: string) {
  const start = supportMarkerStart(id)
  const end = supportMarkerEnd(id)
  const startAt = source.indexOf(start)
  const endAt = source.indexOf(end)

  if (startAt === -1 || endAt === -1 || endAt < startAt) return null
  if (source.indexOf(start, startAt + start.length) !== -1) return null
  if (source.indexOf(end, endAt + end.length) !== -1) return null

  return {
    bodyStart: startAt + start.length,
    endAt,
    expected: `\n${rendered}\n`
  }
}

const stale: Array<string> = []
const changed = new Map<string, string>()
const blocksByFile = new Map<string, Array<(typeof supportBlocks)[number]>>()

for (const block of supportBlocks) {
  const blocks = blocksByFile.get(block.file) ?? []
  blocks.push(block)
  blocksByFile.set(block.file, blocks)
}

for (const [file, blocks] of blocksByFile) {
  const path = join(contentRoot, file)

  if (!existsSync(path)) {
    errors.push(`${file}: missing support block page`)
    continue
  }

  const source = readContent(file)
  const regions: Array<{ bodyStart: number; endAt: number; expected: string; id: string }> = []

  for (const block of blocks) {
    const region = blockRegion(source, block.id, block.render())

    if (region === null) {
      errors.push(
        `${block.id}: ${file} needs one ${supportMarkerStart(block.id)} and ${supportMarkerEnd(block.id)} pair`
      )
      continue
    }

    regions.push({ ...region, id: block.id })
  }

  if (regions.length !== blocks.length) continue

  regions.sort((a, b) => a.bodyStart - b.bodyStart)

  let cursor = 0
  let next = ""
  let staleInFile = false
  let valid = true

  for (const region of regions) {
    if (region.bodyStart < cursor) {
      errors.push(`${file}: support block ${region.id} overlaps the previous block`)
      valid = false
      break
    }

    if (source.slice(region.bodyStart, region.endAt) !== region.expected) staleInFile = true
    next += source.slice(cursor, region.bodyStart) + region.expected
    cursor = region.endAt
  }

  if (!valid) continue

  next += source.slice(cursor)

  if (staleInFile) {
    stale.push(file)
    changed.set(file, next)
  }
}

for (const file of listMarkdown(contentRoot)) {
  const key = relative(contentRoot, file).split(sep).join("/")
  const source = readFileSync(file, "utf8").replace(/\r\n/g, "\n")
  const ids: Array<string> = supportMarkerIds(source)
  const uniqueIds: Array<string> = []

  for (const id of ids) {
    if (!uniqueIds.includes(id)) uniqueIds.push(id)
  }

  for (const id of uniqueIds) {
    const owner = blockFileById.get(id)
    if (owner === undefined) {
      errors.push(`${key}: unknown support block marker ${id}`)
    } else if (owner !== key) {
      errors.push(`${key}: support block marker ${id} belongs in ${owner}`)
    }

    if (ids.filter((candidate) => candidate === id).length !== 2) {
      errors.push(`${key}: support block marker ${id} needs exactly one start and one end`)
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error)
  process.exit(1)
}

if (process.argv.includes("--check")) {
  if (stale.length > 0) {
    for (const file of stale) {
      console.error(
        `src/lib/docs/content/${file} is stale; run pnpm --filter @gettersethya/mira-landing docs:matrix`
      )
    }
    process.exit(1)
  }

  console.log(
    `support blocks ok: ${supportBlocks.length} blocks across ${new Set(supportBlocks.map((block) => block.file)).size} pages`
  )
} else {
  for (const [file, source] of changed) {
    writeFileSync(join(contentRoot, file), source)
  }

  console.log(
    `support blocks written: ${supportBlocks.length} blocks across ${new Set(supportBlocks.map((block) => block.file)).size} pages`
  )
}
