import type MarkdownIt from "markdown-it"

import { slugify } from "./headings.ts"

const fieldLabels = new Set(["Stores", "Options", "Example", "Note"])

type FieldRow = {
  label: string
  value: string
}

type BlockState = {
  readonly src: string
  readonly bMarks: ArrayLike<number>
  readonly eMarks: ArrayLike<number>
  readonly tShift: ArrayLike<number>
}

function lineText(state: BlockState, line: number) {
  const start = (state.bMarks[line] ?? 0) + (state.tShift[line] ?? 0)
  const end = state.eMarks[line] ?? state.src.length
  return state.src.slice(start, end)
}

function parseFieldRows(lines: ReadonlyArray<string>) {
  const rows: Array<FieldRow> = []

  for (const raw of lines) {
    const line = raw.trim()
    if (line === "") continue

    const match = /^(Stores|Options|Example|Note):\s*(.*)$/.exec(line)
    if (match !== null) {
      rows.push({ label: match[1] ?? "", value: match[2] ?? "" })
      continue
    }

    const last = rows.at(-1)
    if (last !== undefined && fieldLabels.has(last.label)) {
      last.value = `${last.value} ${line}`.trim()
    }
  }

  return rows
}

function renderSpec(md: InstanceType<typeof MarkdownIt>, rows: ReadonlyArray<FieldRow>) {
  if (rows.length === 0) return ""

  return `<dl class="docs-field__spec">${rows
    .map((row) => {
      const cls =
        row.label === "Example"
          ? ' class="docs-field__example"'
          : row.label === "Note"
            ? ' class="docs-field__note"'
            : ""
      return `<dt>${md.utils.escapeHtml(row.label)}</dt><dd${cls}>${md.renderInline(
        row.value
      )}</dd>`
    })
    .join("")}</dl>`
}

// A card grid for a family of builder entries: ::: fields ... :::
export function fieldsPlugin(md: InstanceType<typeof MarkdownIt>) {
  md.block.ruler.before(
    "fence",
    "fields",
    (state, startLine, endLine, silent) => {
      if (!/^:::\s*fields\s*$/.test(lineText(state, startLine).trim())) return false
      if (silent) return true

      let depth = 1
      let nextLine = startLine + 1

      while (nextLine < endLine) {
        const line = lineText(state, nextLine).trim()
        if (/^:::\s*\w/.test(line)) {
          depth++
        } else if (line === ":::") {
          depth--
          if (depth === 0) break
        }
        nextLine++
      }

      if (depth !== 0) return false

      const open = state.push("fields_open", "div", 1)
      open.block = true
      open.map = [startLine, nextLine + 1]

      const innerStart = state.bMarks[startLine + 1] ?? state.src.length
      const innerEnd = state.bMarks[nextLine] ?? state.src.length
      const innerTokens: Array<ReturnType<typeof state.push>> = []
      state.md.block.parse(state.src.slice(innerStart, innerEnd), state.md, state.env, innerTokens)
      state.tokens.push(...innerTokens)

      const close = state.push("fields_close", "div", -1)
      close.block = true

      state.line = nextLine + 1
      return true
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] }
  )

  md.block.ruler.before(
    "fence",
    "field",
    (state, startLine, endLine, silent) => {
      const opening = /^:::\s*field\s+(.+?)\s*$/.exec(lineText(state, startLine).trim())
      if (opening === null) return false
      if (silent) return true

      const signature = opening[1] ?? ""

      let nextLine = startLine + 1
      let closed = false

      while (nextLine < endLine) {
        if (lineText(state, nextLine).trim() === ":::") {
          closed = true
          break
        }
        nextLine++
      }

      if (!closed) return false

      const body: Array<string> = []
      for (let index = startLine + 1; index < nextLine; index++) {
        body.push(lineText(state, index))
      }

      const rows = parseFieldRows(body)
      const examples = rows.filter((row) => row.label === "Example")
      const notes = rows.filter((row) => row.label === "Note")
      const specs = rows.filter((row) => row.label !== "Example" && row.label !== "Note")

      const exampleHtml = examples
        .map(
          (row) =>
            `<div class="docs-field__example"><span>${md.utils.escapeHtml(
              row.label
            )}</span><code>${md.renderInline(row.value)}</code></div>`
        )
        .join("")

      const noteHtml = notes
        .map(
          (row) =>
            `<div class="docs-field__note"><span>Note</span><p>${md.renderInline(
              row.value
            )}</p></div>`
        )
        .join("")

      const token = state.push("field", "article", 0)
      token.block = true
      const id = md.utils.escapeHtml(slugify(signature))
      const label = md.utils.escapeHtml(signature)
      token.content = `<article class="docs-field"><h4 id="${id}"><code>${label}</code><a class="docs-field__anchor" href="#${id}" aria-label="Link to ${label}">#</a></h4>${renderSpec(
        md,
        specs
      )}${exampleHtml}${noteHtml}</article>`
      token.map = [startLine, nextLine + 1]

      state.line = nextLine + 1
      return true
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] }
  )

  md.renderer.rules.fields_open = () => '<div class="docs-field-grid">'
  md.renderer.rules.fields_close = () => "</div>"
  md.renderer.rules.field = (tokens, index) => tokens[index]?.content ?? ""
}

// Returns the line number of the first unclosed `::: field` or `::: fields` block.
export function findUnclosedField(source: string) {
  let depth = 0
  let openLine: number | null = null
  let inFence = false
  let lineNumber = 0

  for (const line of source.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      lineNumber++
      continue
    }

    if (!inFence) {
      const trimmed = line.trim()
      if (/^:::\s*(field|fields)\b/.test(trimmed)) {
        if (depth === 0) openLine = lineNumber
        depth++
      } else if (trimmed === ":::") {
        depth = Math.max(0, depth - 1)
        if (depth === 0) openLine = null
      }
    }

    lineNumber++
  }

  return openLine
}
