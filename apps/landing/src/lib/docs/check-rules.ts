export type SourceLine = {
  readonly text: string
  readonly index: number
}

export function linesOutsideFences(source: string): Array<SourceLine> {
  const lines: Array<SourceLine> = []
  let inFence = false
  let index = 0

  for (const line of source.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      index++
      continue
    }

    if (!inFence) lines.push({ text: line, index })
    index++
  }

  return lines
}

export function wordCount(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length
}

export function isParagraphLine(line: string) {
  const trimmed = line.trim()
  if (trimmed.length === 0) return false
  if (/^(#{1,6}|```|:::|>|\||[-*+]\s|\d+\.\s|<)/.test(trimmed)) return false
  if (/^---+$/.test(trimmed)) return false
  return true
}

export function firstNonEmptyLine(source: string) {
  return linesOutsideFences(source).find((line) => line.text.trim().length > 0) ?? null
}

export type H2Heading = {
  readonly text: string
  readonly index: number
}

export function h2Headings(source: string): Array<H2Heading> {
  return linesOutsideFences(source)
    .filter((line) => /^##\s+/.test(line.text))
    .map((line) => ({ text: line.text.replace(/^##\s+/, "").trim(), index: line.index }))
}

export function h2CountExcludingFinal(source: string, finalText: string) {
  const headings = h2Headings(source)
  const last = headings.at(-1)
  return last !== undefined && last.text === finalText ? headings.length - 1 : headings.length
}

export type Fence = {
  readonly start: number
  readonly end: number
  readonly info: string
  readonly content: string
  readonly lineCount: number
}

export function firstFenceBeforeSecondH2(source: string): Fence | null {
  const lines = source.split(/\r?\n/)
  let inFence = false
  let start = -1
  let info = ""
  let body: Array<string> = []
  let taskH2Count = 0
  let inGlance = false

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ""

    if (!inFence) {
      if (/^##\s+At a glance\s*$/.test(line)) {
        inGlance = true
        continue
      }

      if (/^##\s+/.test(line)) {
        inGlance = false
        taskH2Count++
        if (taskH2Count >= 2) return null
      }

      if (inGlance) continue

      const open = /^\s*```(\S*)/.exec(line)
      if (open) {
        inFence = true
        start = index
        info = open[1] ?? ""
        body = []
      }
      continue
    }

    if (/^\s*```\s*$/.test(line)) {
      return { start, end: index, info, content: body.join("\n"), lineCount: body.length }
    }

    body.push(line)
  }

  return null
}

export type AtAGlance = {
  readonly bullets: number
  readonly links: ReadonlyArray<string>
}

export function atAGlanceSection(source: string): AtAGlance | null {
  const lines = source.split(/\r?\n/)
  const start = lines.findIndex((line) => /^##\s+At a glance\s*$/.test(line))
  if (start === -1) return null

  let bullets = 0
  const links: Array<string> = []

  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index] ?? ""
    if (/^##\s+/.test(line)) break
    if (/^\s*[-*+]\s+/.test(line)) bullets++
    for (const match of line.matchAll(/\]\(([^)]+)\)/g)) {
      const target = match[1]
      if (target !== undefined) links.push(target)
    }
  }

  return { bullets, links }
}

export type LinkForm = "inline" | "image" | "reference" | "definition" | "autolink" | "html"

export type ScannedLink = {
  readonly form: LinkForm
  readonly target: string
  readonly index: number
}

export function extractLinks(source: string): Array<ScannedLink> {
  const links: Array<ScannedLink> = []
  let inFence = false
  let index = 0

  for (const raw of source.split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence
      index++
      continue
    }

    if (inFence) {
      index++
      continue
    }

    // Inline code spans are literal text, not links.
    const line = raw.replace(/`[^`]*`/g, "")

    for (const match of line.matchAll(/(!?)\[([^\]]*)\]\(([^)]*)\)/g)) {
      const target = (match[3] ?? "").trim().split(/\s+/)[0] ?? ""
      links.push({ form: match[1] === "!" ? "image" : "inline", target, index })
    }

    for (const match of line.matchAll(/\[[^\]]*\]\[[^\]]*\]/g)) {
      links.push({ form: "reference", target: match[0] ?? "", index })
    }

    if (/^\s*\[[^\]]+\]:\s+\S/.test(line)) {
      links.push({ form: "definition", target: "", index })
    }

    for (const match of line.matchAll(/<(https?:\/\/[^>\s]+|mailto:[^>\s]+)>/g)) {
      links.push({ form: "autolink", target: match[1] ?? "", index })
    }

    for (const match of line.matchAll(/<(a|img)\b[^>]*>/gi)) {
      links.push({ form: "html", target: match[0] ?? "", index })
    }

    index++
  }

  return links
}
