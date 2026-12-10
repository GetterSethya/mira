import type MarkdownIt from "markdown-it"

const fieldLabels = new Set(["Stores", "Adds", "Example", "Note"])

type FieldRow = {
  label: string
  value: string
}

function parseFieldRows(lines: ReadonlyArray<string>) {
  const rows: Array<FieldRow> = []

  for (const raw of lines) {
    const line = raw.trim()
    if (line === "") continue

    const match = /^(Stores|Adds|Example|Note):\s*(.*)$/.exec(line)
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

// A structured builder entry: Stores, Adds, and Example as aligned rows, plus an optional Note.
export function fieldPlugin(md: InstanceType<typeof MarkdownIt>) {
  md.block.ruler.before(
    "fence",
    "field",
    (state, startLine, endLine, silent) => {
      const start = state.bMarks[startLine] + state.tShift[startLine]
      const max = state.eMarks[startLine]
      if (!/^:::\s*field\s*$/.test(state.src.slice(start, max))) return false
      if (silent) return true

      let nextLine = startLine + 1
      let closed = false

      while (nextLine < endLine) {
        const lineStart = state.bMarks[nextLine] + state.tShift[nextLine]
        const lineEnd = state.eMarks[nextLine]
        if (state.src.slice(lineStart, lineEnd).trim() === ":::") {
          closed = true
          break
        }
        nextLine++
      }

      if (!closed) return false

      const body: Array<string> = []
      for (let index = startLine + 1; index < nextLine; index++) {
        const lineStart = state.bMarks[index] + state.tShift[index]
        const lineEnd = state.eMarks[index]
        body.push(state.src.slice(lineStart, lineEnd))
      }

      const rows = parseFieldRows(body)
      const specs = rows.filter((row) => row.label !== "Note")
      const notes = rows.filter((row) => row.label === "Note")

      const specHtml =
        specs.length === 0
          ? ""
          : `<dl class="docs-field__spec">${specs
              .map((row) => {
                const example = row.label === "Example" ? ' class="docs-field__example"' : ""
                return `<dt>${md.utils.escapeHtml(row.label)}</dt><dd${example}>${md.renderInline(
                  row.value
                )}</dd>`
              })
              .join("")}</dl>`

      const noteHtml = notes
        .map((row) => `<p class="docs-field__note">${md.renderInline(row.value)}</p>`)
        .join("")

      const token = state.push("field", "div", 0)
      token.block = true
      token.content = `<div class="docs-field">${specHtml}${noteHtml}</div>`
      token.map = [startLine, nextLine + 1]

      state.line = nextLine + 1
      return true
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] }
  )

  md.renderer.rules.field = (tokens, index) => tokens[index]?.content ?? ""
}

// Returns the line number of the first unclosed `::: field` block.
export function findUnclosedField(source: string) {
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
      if (/^:::\s*field\b/.test(trimmed)) {
        if (openLine !== null) return openLine
        openLine = lineNumber
      } else if (trimmed === ":::") {
        openLine = null
      }
    }

    lineNumber++
  }

  return openLine
}
