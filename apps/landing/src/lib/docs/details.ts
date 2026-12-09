import type MarkdownIt from "markdown-it"

export function detailsPlugin(md: InstanceType<typeof MarkdownIt>) {
  md.block.ruler.before(
    "fence",
    "details",
    (state, startLine, endLine, silent) => {
      const start = state.bMarks[startLine] + state.tShift[startLine]
      const max = state.eMarks[startLine]
      const opening = /^:::\s*details(?:\s+(.+?))?\s*$/.exec(state.src.slice(start, max))
      if (!opening) return false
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

      const openToken = state.push("details_open", "details", 1)
      openToken.info = (opening[1] ?? "Details").trim()
      openToken.block = true
      openToken.map = [startLine, nextLine + 1]

      const innerStart = state.bMarks[startLine + 1] ?? state.src.length
      const innerEnd = state.bMarks[nextLine] ?? state.src.length
      const innerTokens: Array<ReturnType<typeof state.push>> = []
      state.md.block.parse(state.src.slice(innerStart, innerEnd), state.md, state.env, innerTokens)
      state.tokens.push(...innerTokens)

      const closeToken = state.push("details_close", "details", -1)
      closeToken.block = true

      state.line = nextLine + 1
      return true
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] }
  )

  md.renderer.rules.details_open = (tokens, index) =>
    `<details class="docs-details"><summary>${md.utils.escapeHtml(
      tokens[index]?.info ?? "Details"
    )}</summary>`

  md.renderer.rules.details_close = () => "</details>"
}

// Returns the line number of the first unclosed or nested `::: details` block.
export function findUnclosedDetails(source: string) {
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
      if (/^:::\s*details\b/.test(trimmed)) {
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

// Returns the line number of the first H2 or H3 inside a details block.
export function findHeadingInsideDetails(source: string) {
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
      if (/^:::\s*details\b/.test(trimmed)) {
        openLine = lineNumber
      } else if (trimmed === ":::") {
        openLine = null
      } else if (openLine !== null && /^(##|###)\s+/.test(line)) {
        return lineNumber
      }
    }

    lineNumber++
  }

  return null
}
