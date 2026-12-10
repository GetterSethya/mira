export function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
}

function plainHeadingText(value: string) {
  return value
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_]/g, "")
    .trim()
}

export type DocsHeading = {
  readonly id: string
  readonly text: string
  readonly level: number
}

// Heading ids match markdown-it-anchor: the slug of the plain heading text,
// with -1, -2, ... appended when an id is already taken.
export function headingIds(source: string): Array<DocsHeading> {
  const headings: Array<DocsHeading> = []
  const taken = new Set<string>()
  const nextSuffix = new Map<string, number>()
  let inFence = false

  for (const line of source.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      continue
    }

    if (inFence) continue

    const card = /^:::\s*field\s+(.+?)\s*$/.exec(line)
    const match = card === null ? /^(##|###|####)\s+(.+?)\s*$/.exec(line) : null
    if (card === null && match === null) continue

    const text = plainHeadingText(card?.[1] ?? match?.[2] ?? "")
    if (!text) continue

    const level = card !== null ? 4 : (match?.[1] ?? "##").length
    const base = slugify(text)
    let id = base

    if (taken.has(base)) {
      let suffix = nextSuffix.get(base) ?? 1
      while (taken.has(`${base}-${suffix}`)) suffix++
      id = `${base}-${suffix}`
      nextSuffix.set(base, suffix + 1)
    } else {
      nextSuffix.set(base, 1)
    }

    taken.add(id)
    headings.push({ id, text, level })
  }

  return headings
}

export const extractHeadings = headingIds

export function getHeadings(html: string): Array<DocsHeading> {
  const headings: Array<DocsHeading> = []
  const pattern = /<h([234])\b([^>]*)>([\s\S]*?)<\/h\1>/g

  for (const match of html.matchAll(pattern)) {
    const attributes = match[2] ?? ""
    if (attributes.includes('data-toc="skip"')) continue

    const id = /id="([^"]+)"/.exec(attributes)?.[1]
    if (id === undefined) continue

    const text = (match[3] ?? "")
      .replace(/<[^>]*>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim()

    if (text) headings.push({ id, text, level: Number(match[1]) })
  }

  return headings
}

export function stripMarkdown(source: string) {
  return source
    .replace(/^```.*$/gm, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_>|-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}
