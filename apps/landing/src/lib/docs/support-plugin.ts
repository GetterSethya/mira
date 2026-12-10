import type MarkdownIt from "markdown-it"

import { renderSupportBlock } from "./support.ts"

const opening = /^:::\s*support\s+([a-z0-9-]+)\s*$/

export function supportPlugin(md: InstanceType<typeof MarkdownIt>) {
  md.block.ruler.before(
    "fence",
    "support",
    (state, startLine, endLine, silent) => {
      const start = state.bMarks[startLine] + state.tShift[startLine]
      const max = state.eMarks[startLine]
      const match = opening.exec(state.src.slice(start, max))
      if (match === null) return false
      if (silent) return true

      const id = match[1]
      if (id === undefined) return false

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

      const token = state.push("support_block", "", 0)
      token.block = true
      token.content = renderSupportBlock(id)
      token.map = [startLine, nextLine + 1]

      state.line = nextLine + 1
      return true
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] }
  )

  md.renderer.rules.support_block = (tokens, index) => tokens[index]?.content ?? ""
}
