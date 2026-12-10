import { readFileSync, readdirSync } from "node:fs"
import { join, relative, sep } from "node:path"

import MarkdownIt from "markdown-it"
import anchor from "markdown-it-anchor"

const checkRules = await import(
  new URL("../src/lib/docs/check-rules.ts", import.meta.url).href
)
const contentMap = await import(
  new URL("../src/lib/docs/content-map.ts", import.meta.url).href
)
const details = await import(new URL("../src/lib/docs/details.ts", import.meta.url).href)
const fieldPluginModule = await import(
  new URL("../src/lib/docs/field-plugin.ts", import.meta.url).href
)
const glanceModule = await import(new URL("../src/lib/docs/glance.ts", import.meta.url).href)
const fieldReferenceModule = await import(
  new URL("../src/lib/docs/field-reference.ts", import.meta.url).href
)
const headingsModule = await import(new URL("../src/lib/docs/headings.ts", import.meta.url).href)
const linkTarget = await import(new URL("../src/lib/docs/link-target.ts", import.meta.url).href)
const supportModule = await import(
  new URL("../src/lib/docs/support-plugin.ts", import.meta.url).href
)
const supportData = await import(new URL("../src/lib/docs/support.ts", import.meta.url).href)

const {
  atAGlanceSection,
  extractLinks,
  firstFenceBeforeSecondH2,
  firstNonEmptyLine,
  h2CountExcludingFinal,
  isParagraphLine,
  wordCount
} = checkRules
const { contentKeyToPath, findContentOverlap, resolveContentKey } = contentMap
const { detailsPlugin, findUnclosedDetails } = details
const { renderGlance } = glanceModule
const {
  fieldBuilders,
  fieldEntrySections,
  fieldMaxLengthDefaults,
  fieldReferenceErrors
} = fieldReferenceModule
const { supportPlugin } = supportModule
const { headingIds, getHeadings, slugify } = headingsModule
const { depthForPath, rewriteHref } = linkTarget

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message)
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`)
  }
}

function renderer() {
  const md = new MarkdownIt({ html: false, linkify: true })
  md.use(anchor, { slugify })
  md.use(detailsPlugin)
  md.use(fieldPluginModule.fieldsPlugin)
  md.use(supportPlugin)
  return md
}

// Path resolver
const keys = ["hooks.md", "runtime/browser/index.md", "runtime/browser/storage.md"]
assertEqual(resolveContentKey("hooks", keys), "hooks.md", "resolver direct")
assertEqual(
  resolveContentKey("runtime/browser", keys),
  "runtime/browser/index.md",
  "resolver index"
)
assertEqual(resolveContentKey("missing", keys), null, "resolver miss")
assertEqual(contentKeyToPath("runtime/browser/index.md"), "runtime/browser", "index key to path")
assertEqual(contentKeyToPath("hooks.md"), "hooks", "file key to path")
assert(
  findContentOverlap("hooks", ["hooks.md", "hooks/index.md"]),
  "resolver overlap is detected"
)
assert(!findContentOverlap("hooks", keys), "resolver overlap is not a false positive")

// Link rewrite
assertEqual(depthForPath("getting-started"), 1, "depth 1")
assertEqual(depthForPath("runtime/browser/storage"), 3, "depth 3")
assertEqual(rewriteHref("/docs/core/", 1), "../../docs/core/", "depth 1 prefix")
assertEqual(rewriteHref("/docs/core/", 2), "../../../docs/core/", "depth 2 prefix")
assertEqual(rewriteHref("/api/", 3), "../../../../api/", "depth 3 prefix")
assertEqual(rewriteHref("#quota", 2), "#quota", "anchor unchanged")
assertEqual(rewriteHref("https://example.com", 2), "https://example.com", "external unchanged")
assertEqual(rewriteHref("mailto:team@example.com", 1), "mailto:team@example.com", "mailto unchanged")
assertEqual(rewriteHref("//cdn.example.com/x", 1), "//cdn.example.com/x", "protocol relative unchanged")

// Heading ids match the renderer, including duplicate suffixes and inline markup.
const headingSource = [
  "## Hello World",
  "",
  "## Hello World",
  "",
  "## Hello World",
  "",
  "## `code` and [link](/x)"
].join("\n")
const expectedIds = ["hello-world", "hello-world-1", "hello-world-2", "code-and-link"]
assertEqual(
  headingIds(headingSource).map((heading) => heading.id).join(","),
  expectedIds.join(","),
  "heading ids"
)
const renderedIds = [...renderer().render(headingSource).matchAll(/<h2 id="([^"]+)"/g)].map(
  (match) => match[1]
)
assertEqual(renderedIds.join(","), expectedIds.join(","), "heading ids match the renderer")

assertEqual(
  getHeadings('<h3 id="skip" data-toc="skip">Skip</h3><h2 id="keep">Keep</h2>')
    .map((heading) => heading.id)
    .join(","),
  "keep",
  "data-toc skip is excluded from the TOC"
)
assertEqual(
  getHeadings('<h3 class="x" id="order">Order</h3>')[0]?.id,
  "order",
  "heading ids parse after other attributes"
)

// Details block
const detailsMd = renderer()
const detailsHtml = detailsMd.render("::: details More\n\nHidden body.\n\n:::")
assert(detailsHtml.includes('<details class="docs-details"><summary>More</summary>'), "details opens")
assert(detailsHtml.includes("Hidden body."), "details renders its body")
assert(detailsHtml.includes("</details>"), "details closes")
assertEqual(findUnclosedDetails("::: details More\n\nbody"), 0, "unclosed details is found")
assertEqual(findUnclosedDetails("::: details More\n\nbody\n\n:::"), null, "closed details passes")
assert(
  !detailsMd.render("::: details More\n\nbody").includes("<details"),
  "unclosed details is not rendered"
)

// At a glance replacement must not treat `$&` in escaped code as a backreference.
const glanceSource =
  "## At a glance\n\n- Passwords are `scrypt$<salt>$<hash>` rows.\n\n## Quick start\n"
const glanceHtml = renderer().render(glanceSource)
const glanceOut = renderGlance(
  glanceHtml,
  (list) => `<section class="docs-alert">${list}</section>`
)
assertEqual(
  glanceOut.split("Passwords are").length,
  2,
  "at a glance list is not duplicated by a $& insertion"
)
assert(
  glanceOut.includes("scrypt$&lt;salt&gt;$&lt;hash&gt;"),
  "escaped code survives the at a glance replacement"
)
assert(
  !glanceOut.includes('<h2 id="at-a-glance">At a glance</h2>'),
  "the authored at a glance heading is replaced"
)

// Field cards: a grid container wraps signature cards with aligned spec rows.
const fieldHtml = renderer().render(
  "::: fields\n::: field Field.text(opts?)\nStores: a `string`\nOptions: `minLength`, `maxLength`\nExample: `title: Field.text()`\n:::\n:::"
)
assert(fieldHtml.includes('<div class="docs-field-grid">'), "field grid renders")
assert(fieldHtml.includes('<article class="docs-field">'), "field card renders")
assert(fieldHtml.includes('<h4 id="fieldtextopts">'), "field card carries a heading anchor")
assert(fieldHtml.includes("<dt>Stores</dt>"), "field stores row renders")
assert(fieldHtml.includes("<code>string</code>"), "field value keeps inline markdown")
assert(!fieldHtml.includes("::: field"), "field directive is consumed")

// Field reference guard: builders and defaults are read from source and scoped per entry.
const sampleField = [
  "export const Field = {",
  '  text: (opts) => makeField("text", opts),',
  '  seqId: (opts) => ({ kind: "seqId" }),',
  "}"
].join("\n")
assertEqual(fieldBuilders(sampleField).join(","), "text,seqId", "field builders are read")

const sampleSerialize = [
  'case "date":',
  "  return { maxLength: field.maxLength ?? 64 }",
  'case "email":',
  "  return { maxLength: field.maxLength ?? 320 }"
].join("\n")
const fieldDefaults = fieldMaxLengthDefaults(sampleSerialize)
assertEqual(fieldDefaults.get("date"), 64, "date maxLength default is read")
assertEqual(fieldDefaults.get("email"), 320, "email maxLength default is read")

const samplePage = [
  "::: field Field.text(opts?)",
  "Stores: a string",
  "Options: `maxLength` (default 64)",
  ":::",
  "",
  "::: field Field.email(opts?)",
  "Stores: a string",
  "Options: `maxLength` (default 320)",
  ":::"
].join("\n")
assertEqual(
  fieldEntrySections(samplePage).size,
  2,
  "field entry sections are keyed by builder"
)
assertEqual(
  fieldReferenceErrors(["text", "email"], new Map([["text", 64]]), samplePage).length,
  0,
  "documented builders pass the guard"
)
assertEqual(
  fieldReferenceErrors(["text", "missing"], new Map(), samplePage).length,
  1,
  "a missing builder entry fails the guard"
)
assertEqual(
  fieldReferenceErrors(["text"], new Map([["text", 320]]), samplePage).length,
  1,
  "a stale maxLength default fails the guard"
)

// Support section
const supportHtml = renderer().render("::: support runtime-bun\n:::")
assert(supportHtml.includes('class="docs-compat"'), "support block renders a console")
assert(supportHtml.includes('class="docs-compat__verdict"'), "support block renders a verdict")
assert(supportHtml.includes('class="docs-compat__spec"'), "support block renders a spec strip")
assert(supportHtml.includes('class="docs-compat__rail"'), "support block renders a runtime rail")
assert(supportHtml.includes('class="docs-brand'), "support block renders an engine mark")
assert(!supportHtml.includes("<section"), "support block uses div groups, not landmarks")
assert(!supportHtml.includes("docs-support__value-label"), "support values have no label span")
assert(supportHtml.includes("Works here"), "support block renders its working capabilities")
assert(supportHtml.includes("Databases"), "support block renders the database list")
assert(!supportHtml.includes("<table"), "support block renders no table")
assert(!supportHtml.includes("::: support"), "support block consumes the directive")

const sqliteSupport = renderer().render("::: support database-sqlite-libsql\n:::")
assert(sqliteSupport.includes("Shared behavior"), "two-engine support renders shared behavior")
assert(sqliteSupport.includes("Also supported"), "database group has a clear title")
assert(
  sqliteSupport.includes("Values marked both engines apply to every listed engine"),
  "lead pins the shared-scope wording"
)
assert(sqliteSupport.includes("(both engines)"), "shared values carry a visible scope")
assert(sqliteSupport.includes("On every listed engine."), "fully supported rows name their scope")
assert(
  !sqliteSupport.includes("<dt>Shared telemetry</dt>"),
  "fully supported rows are not repeated in behavior"
)
assert(
  (sqliteSupport.match(/both engines/g) ?? []).length <= 2,
  "identical behavior is not reprinted with an engine label"
)
assert(
  !sqliteSupport.includes("aria-describedby"),
  "scope notes are read once in document order"
)
assert(sqliteSupport.includes('class="docs-compat__group"'), "support groups are tagged")
const sqliteText = supportData.supportPlainText("database-sqlite-libsql")
assert(
  sqliteText.includes("Also supported on every listed engine"),
  "search text matches the quiet group scope"
)
assert(sqliteText.includes("Shared telemetry"), "search text keeps supported behavior facts")
const pgliteText = supportData.supportPlainText("database-pglite")
assert(pgliteText.includes("PGlite runtimes"), "search text keeps per-preset runtimes")

assert(!sqliteSupport.includes("<table"), "two-engine support renders no table")

const pgliteSupport = renderer().render("::: support database-pglite\n:::")
assert(pgliteSupport.includes("Differences"), "differing database behavior is singled out")
assert(pgliteSupport.includes('class="docs-compat__ink"'), "differences sit in the ink field")
assert(pgliteSupport.includes('class="docs-compat__diff-values"'), "differences compare engines")
assert(!pgliteSupport.includes("<section"), "pglite groups are divs, not landmarks")
assert(pgliteSupport.includes('class="docs-compat__count"'), "groups carry a visible count")
assert(
  !pgliteSupport.includes("Values marked both engines"),
  "pglite lead does not promise shared markings"
)
assert(
  pgliteSupport.includes("Dedicated telemetry"),
  "the differing row stays in the comparison"
)
assert(pgliteSupport.includes('class="docs-compat__slot"'), "runtime rail renders slots")
assert(pgliteSupport.includes(">PGlite"), "the first engine is named")
assert(pgliteSupport.includes("PGlite (browser)"), "the browser engine is named")
assert(
  pgliteSupport.includes('id="support-database-pglite-rail-pglite"'),
  "the server preset labels its runtime row"
)
assert(
  pgliteSupport.includes('aria-labelledby="support-database-pglite-rail-pglite"'),
  "the server runtime rail is named by its row label"
)
assert(
  pgliteSupport.includes('id="support-database-pglite-rail-pglite-browser"'),
  "the browser preset labels its runtime row"
)

// Check predicates
assertEqual(wordCount(" one two   three "), 3, "word count")
assertEqual(isParagraphLine("A short goal."), true, "paragraph")
assertEqual(isParagraphLine("## Heading"), false, "heading is not a paragraph")
assertEqual(isParagraphLine("```ts"), false, "fence is not a paragraph")
assertEqual(firstNonEmptyLine("\n\nGoal text.\n")?.text, "Goal text.", "first non-empty line")
assertEqual(
  firstFenceBeforeSecondH2("## One\n\n```ts\nconst a = 1\n```\n\n## Two\n\n```ts\nconst b = 2\n```")
    ?.lineCount,
  1,
  "first fence before second H2"
)
assertEqual(
  firstFenceBeforeSecondH2("## One\n\nNo example.\n\n## Two\n\n```ts\nconst b = 2\n```"),
  null,
  "no fence in the first H2"
)
assertEqual(
  firstFenceBeforeSecondH2(
    "## At a glance\n\n- Bullet.\n\n## One\n\n```ts\nconst a = 1\n```\n\n## Two"
  )?.lineCount,
  1,
  "at a glance is skipped when finding the first task H2"
)
assertEqual(
  h2CountExcludingFinal("## One\n\n## Two\n\n## Continue", "Continue"),
  2,
  "h2 count excludes Continue"
)
const glance = atAGlanceSection("## At a glance\n\n- Needs Node. [Details](#before-you-start)\n")
assertEqual(glance?.bullets, 1, "at a glance bullets")
assertEqual(glance?.links[0], "#before-you-start", "at a glance link")

// Link forms
const linkSample = [
  "[Docs](/docs/core/)",
  "![image](/x.png)",
  "[Reference][ref]",
  "<https://example.com>",
  '<a href="/x">raw</a>',
  "[Definition]: https://example.com",
  "`[code](/docs/)`",
  "```",
  "[fenced](/docs/)",
  "```",
  "<img src=\"/x.png\">"
].join("\n")
const forms = extractLinks(linkSample).map((link) => link.form)
assert(forms.includes("inline"), "inline link is found")
assert(forms.includes("image"), "image is found")
assert(forms.includes("reference"), "reference link is found")
assert(forms.includes("autolink"), "autolink is found")
assert(forms.includes("html"), "raw HTML is found")
assert(forms.includes("definition"), "definition is found")
assertEqual(
  extractLinks(linkSample).filter((link) => link.target === "/docs/core/").length,
  1,
  "the real inline link is found"
)
assertEqual(
  extractLinks(linkSample).filter((link) => link.target === "/docs/").length,
  0,
  "fenced and inline code links are ignored"
)

// Rendered-page fixture: every content page renders no H1 from markdown and
// every H2 carries tabindex="-1" from the shared anchor configuration.
const contentDir = join(import.meta.dirname, "../src/lib/docs/content")
const contentFiles: Array<string> = []
function walk(dir: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (entry.isFile() && entry.name.endsWith(".md")) contentFiles.push(full)
  }
}
walk(contentDir)

assert(contentFiles.length > 0, "content pages exist")

for (const file of contentFiles) {
  const source = readFileSync(file, "utf8")
  const html = renderer().render(source)
  const label = relative(contentDir, file).split(sep).join("/")

  assert(!/<h1[\s>]/.test(html), `${label}: content renders an H1`)
  for (const match of html.matchAll(/<h2\b([^>]*)>/g)) {
    assert(
      (match[1] ?? "").includes('tabindex="-1"'),
      `${label}: an H2 is missing tabindex="-1"`
    )
  }
}

console.log(`docs fixtures ok: ${contentFiles.length} pages rendered`)
