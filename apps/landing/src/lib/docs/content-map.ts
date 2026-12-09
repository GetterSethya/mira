export function resolveContentKey(path: string, keys: Iterable<string>) {
  const set = keys instanceof Set ? keys : new Set(keys)
  const direct = `${path}.md`
  if (set.has(direct)) return direct

  const index = `${path}/index.md`
  if (set.has(index)) return index

  return null
}

export function contentKeyToPath(key: string) {
  const normalized = key.replace(/\\/g, "/").replace(/^\.\//, "")

  if (normalized.endsWith("/index.md")) {
    return normalized.slice(0, -"/index.md".length)
  }

  return normalized.slice(0, -".md".length)
}

export function findContentOverlap(path: string, keys: Iterable<string>) {
  const set = keys instanceof Set ? keys : new Set(keys)
  return set.has(`${path}.md`) && set.has(`${path}/index.md`)
}
