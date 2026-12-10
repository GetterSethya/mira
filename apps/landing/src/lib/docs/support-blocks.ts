const markerPattern = /^<!--\s*docs:matrix:(?:start|end)\s+[a-z0-9-]+\s*-->\s*$/
const markerIdPattern = /^<!--\s*docs:matrix:(?:start|end)\s+([a-z0-9-]+)\s*-->\s*$/

export function supportMarkerStart(id: string) {
  return `<!-- docs:matrix:start ${id} -->`
}

export function supportMarkerEnd(id: string) {
  return `<!-- docs:matrix:end ${id} -->`
}

export function stripSupportMarkers(source: string) {
  return source
    .split(/\r?\n/)
    .filter((line) => !markerPattern.test(line))
    .join("\n")
}

export function supportMarkerIds(source: string): Array<string> {
  const ids: Array<string> = []

  for (const line of source.split(/\r?\n/)) {
    const match = markerIdPattern.exec(line)
    const id = match?.[1]
    if (id !== undefined) ids.push(id)
  }

  return ids
}
