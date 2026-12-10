import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, relative, sep } from "node:path"

const navModule = await import(new URL("../src/lib/docs/nav.ts", import.meta.url).href)
const headingsModule = await import(new URL("../src/lib/docs/headings.ts", import.meta.url).href)
const contentMapModule = await import(
  new URL("../src/lib/docs/content-map.ts", import.meta.url).href
)
const disqualifiersModule = await import(
  new URL("../src/lib/docs/disqualifiers.ts", import.meta.url).href
)
const rulesModule = await import(new URL("../src/lib/docs/check-rules.ts", import.meta.url).href)
const detailsModule = await import(new URL("../src/lib/docs/details.ts", import.meta.url).href)
const fieldReferenceModule = await import(
  new URL("../src/lib/docs/field-reference.ts", import.meta.url).href
)
const fieldPluginModule = await import(
  new URL("../src/lib/docs/field-plugin.ts", import.meta.url).href
)

const { docsPages } = navModule
const { headingIds } = headingsModule
const { contentKeyToPath, findContentOverlap, resolveContentKey } = contentMapModule
const { disqualifiers } = disqualifiersModule
const {
  atAGlanceSection,
  extractLinks,
  firstFenceBeforeSecondH2,
  firstNonEmptyLine,
  h2CountExcludingFinal,
  h2Headings,
  isParagraphLine,
  linesOutsideFences,
  wordCount
} = rulesModule
const { findHeadingInsideDetails, findUnclosedDetails } = detailsModule

const packageRoot = process.cwd()
const repoRoot = join(packageRoot, "../..")
const contentDir = join(packageRoot, "src/lib/docs/content")

function listMarkdown(dir: string): Array<string> {
  const files: Array<string> = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listMarkdown(full))
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(full)
  }
  return files
}

const contentKeys = new Set(
  listMarkdown(contentDir).map((file) => relative(contentDir, file).split(sep).join("/"))
)

const errors: Array<string> = []
const kinds = new Set(["task", "concept", "reference", "generated"])
const seenPaths = new Set<string>()
const idsByPath = new Map<string, Set<string>>()
const sourcesByPath = new Map<string, string>()

const bannedLiterals: ReadonlyArray<{ literal: string; allowedIn: ReadonlyArray<string> }> = [
  { literal: "PostCollection", allowedIn: [] },
  { literal: "UserCollection", allowedIn: [] },
  { literal: "PostsRules", allowedIn: [] },
  { literal: "postRules", allowedIn: [] },
  { literal: "localhost:3000", allowedIn: [] },
  { literal: "127.0.0.1:3000", allowedIn: [] },
  { literal: "port: 3000", allowedIn: [] },
  { literal: "@gettersethya/mira-collection", allowedIn: ["reference/api"] }
]

for (const page of docsPages) {
  if (seenPaths.has(page.path)) {
    errors.push(`${page.path}: duplicate page path`)
    continue
  }
  seenPaths.add(page.path)

  if (!kinds.has(page.kind)) {
    errors.push(`${page.path}: invalid kind "${page.kind}"`)
  }

  for (const child of page.children ?? []) {
    if (!child.path.startsWith(`${page.path}/`)) {
      errors.push(`${child.path}: child path does not start with ${page.path}/`)
    }
  }

  for (const contract of page.contracts) {
    if (!existsSync(join(repoRoot, contract))) {
      errors.push(`${page.path}: missing contract ${contract}`)
    }
  }

  for (const folder of page.sourceFolders) {
    if (!existsSync(join(repoRoot, folder))) {
      errors.push(`${page.path}: missing source folder ${folder}`)
    }
  }

  if (wordCount(page.summary) > 30) {
    errors.push(`${page.path}: summary is longer than 30 words`)
  }

  if (findContentOverlap(page.path, contentKeys)) {
    errors.push(`${page.path}: both ${page.path}.md and ${page.path}/index.md exist`)
    continue
  }

  const key = resolveContentKey(page.path, contentKeys)
  if (key === null) {
    errors.push(`${page.path}: missing content file`)
    continue
  }

  const source = readFileSync(join(contentDir, key), "utf8")
  sourcesByPath.set(page.path, source)
  idsByPath.set(
    page.path,
    new Set(headingIds(source).map((heading) => heading.id))
  )
}

for (const key of contentKeys) {
  const path = contentKeyToPath(key)
  if (!seenPaths.has(path)) {
    errors.push(`${path}: content file is not listed in the nav`)
  }
}

// A content page must open with a paragraph, never an authored H1.
for (const [path, source] of sourcesByPath) {
  const first = firstNonEmptyLine(source)
  if (first === null) {
    errors.push(`${path}: missing goal paragraph`)
  } else if (/^#\s/.test(first.text.trim())) {
    errors.push(`${path}: first content line is an H1; the route renders the only H1`)
  } else if (!isParagraphLine(first.text)) {
    errors.push(`${path}: first content line is not a paragraph`)
  }

  for (const line of linesOutsideFences(source)) {
    if (/^#\s/.test(line.text.trim())) {
      errors.push(`${path}: authored H1 at line ${line.index + 1}`)
      break
    }
  }

  const unclosed = findUnclosedDetails(source)
  if (unclosed !== null) {
    errors.push(`${path}: unclosed or nested ::: details block at line ${unclosed + 1}`)
  }

  const unclosedField = fieldPluginModule.findUnclosedField(source)
  if (unclosedField !== null) {
    errors.push(`${path}: unclosed or nested ::: field block at line ${unclosedField + 1}`)
  }

  const heading = findHeadingInsideDetails(source)
  if (heading !== null) {
    errors.push(`${path}: heading inside a ::: details block at line ${heading + 1}`)
  }
}

function checkLink(pagePath: string, target: string) {
  if (target === "") {
    errors.push(`${pagePath}: empty link target`)
    return
  }

  if (target.startsWith("#")) {
    const anchor = target.slice(1)
    if (!idsByPath.get(pagePath)?.has(anchor)) {
      errors.push(`${pagePath}: same-page link #${anchor} does not resolve`)
    }
    return
  }

  if (target === "/api" || target.startsWith("/api/")) return
  if (target.startsWith("//")) return
  if (/^https?:\/\//.test(target) || target.startsWith("mailto:")) return

  if (target.startsWith("/docs/")) {
    const hashAt = target.indexOf("#")
    const rawPath = hashAt === -1 ? target : target.slice(0, hashAt)
    const anchor = hashAt === -1 ? "" : target.slice(hashAt + 1)

    if (!rawPath.endsWith("/")) {
      errors.push(`${pagePath}: docs link must end with a slash: ${target}`)
      return
    }

    const path = rawPath.slice("/docs/".length).replace(/\/+$/, "")
    if (path === "") {
      if (anchor !== "") errors.push(`${pagePath}: docs index link has an anchor: ${target}`)
      return
    }

    const targetIds = idsByPath.get(path)
    if (targetIds === undefined) {
      errors.push(`${pagePath}: link target is not a docs page: ${target}`)
      return
    }

    if (anchor !== "" && !targetIds.has(anchor)) {
      errors.push(`${pagePath}: link anchor does not resolve: ${target}`)
    }
    return
  }

  if (target.startsWith("/")) {
    errors.push(`${pagePath}: root-relative link must start with /docs/ or /api/: ${target}`)
    return
  }

  errors.push(`${pagePath}: docs links must be root-relative: ${target}`)
}

for (const [path, source] of sourcesByPath) {
  const page = docsPages.find((candidate) => candidate.path === path)
  if (page === undefined) continue

  for (const link of extractLinks(source)) {
    if (link.form !== "inline") {
      errors.push(`${path}: unsupported ${link.form} link at line ${link.index + 1}`)
      continue
    }
    checkLink(path, link.target)
  }

  const headings = h2Headings(source)
  const last = headings.at(-1)?.text

  if (page.kind === "task" || page.kind === "concept") {
    if (last !== "Continue") {
      errors.push(`${path}: last H2 must be "## Continue"`)
    }

    if (h2CountExcludingFinal(source, "Continue") > 6) {
      errors.push(`${path}: more than six H2 sections before Continue`)
    }

    const fence = firstFenceBeforeSecondH2(source)
    if (fence === null) {
      errors.push(`${path}: missing a primary fenced example in the first H2`)
    } else if (fence.lineCount > 20) {
      errors.push(`${path}: primary example is ${fence.lineCount} lines, cap is 20`)
    }
  }

  if (page.kind === "reference" || page.kind === "generated") {
    if (last === "Continue" || last === "Next") {
      errors.push(`${path}: reference and generated pages must not author a final section`)
    }
  }

  if (page.disqualifierAnchor !== undefined) {
    const glance = atAGlanceSection(source)
    if (glance === null) {
      errors.push(`${path}: missing "## At a glance" for its disqualifier`)
    } else {
      if (glance.bullets === 0) {
        errors.push(`${path}: "## At a glance" has no bullets`)
      }
      const wanted = `#${page.disqualifierAnchor}`
      if (!glance.links.some((link) => link === wanted || link.endsWith(wanted))) {
        errors.push(`${path}: "## At a glance" does not link to ${wanted}`)
      }
      if (!idsByPath.get(path)?.has(page.disqualifierAnchor)) {
        errors.push(`${path}: disqualifier anchor ${wanted} is not a heading`)
      }
    }
  }

  for (const { literal, allowedIn } of bannedLiterals) {
    if (source.includes(literal) && !allowedIn.includes(path)) {
      errors.push(`${path}: banned literal "${literal}"`)
    }
  }
}

// The Fields reference must document every builder and its serialized defaults.
const fieldsReference = sourcesByPath.get("core/fields")
if (fieldsReference !== undefined) {
  const fieldSource = readFileSync(
    join(repoRoot, "packages/collection/src/collection/field.ts"),
    "utf8"
  )
  const serializeSource = readFileSync(
    join(repoRoot, "packages/collection/src/collection/serialize.ts"),
    "utf8"
  )
  const builders = fieldReferenceModule.fieldBuilders(fieldSource)

  if (builders.length === 0) {
    errors.push("core/fields: could not read the Field builders from field.ts")
  }

  for (const error of fieldReferenceModule.fieldReferenceErrors(
    builders,
    fieldReferenceModule.fieldMaxLengthDefaults(serializeSource),
    fieldsReference
  )) {
    errors.push(error)
  }
}

const registryPaths = new Set<string>()
for (const entry of disqualifiers) {
  registryPaths.add(entry.path)

  const page = docsPages.find((candidate) => candidate.path === entry.path)
  if (page === undefined) {
    errors.push(`${entry.path}: disqualifier is not a docs page`)
    continue
  }

  if (page.disqualifierAnchor !== entry.anchor) {
    errors.push(`${entry.path}: nav disqualifier anchor does not match the registry`)
  }

  if (!idsByPath.get(entry.path)?.has(entry.anchor)) {
    errors.push(`${entry.path}: registry anchor #${entry.anchor} is not a heading`)
  }
}

for (const page of docsPages) {
  if (page.disqualifierAnchor !== undefined && !registryPaths.has(page.path)) {
    errors.push(`${page.path}: nav disqualifier is missing from the registry`)
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error)
  process.exitCode = 1
} else {
  console.log(`docs manifest ok: ${docsPages.length} pages`)
}
