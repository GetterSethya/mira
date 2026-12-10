const fieldBlockStart = "export const Field = {"

// Read the builder keys from the Field object in packages/collection.
export function fieldBuilders(source: string) {
  const start = source.indexOf(fieldBlockStart)
  if (start === -1) return []

  return [...source.slice(start).matchAll(/^ {2}(\w+):/gm)].map((match) => match[1] ?? "")
}

// Read the serialized maxLength fallback for each kind from serialize.ts.
export function fieldMaxLengthDefaults(source: string) {
  const defaults = new Map<string, number>()
  const parts = source.split(/case "(\w+)":/)

  for (let index = 1; index < parts.length; index += 2) {
    const kind = parts[index]
    const body = parts[index + 1] ?? ""
    const match = /maxLength: field\.maxLength \?\? (\d+)/.exec(body)

    if (kind !== undefined && match?.[1] !== undefined) {
      defaults.set(kind, Number(match[1]))
    }
  }

  return defaults
}

// Split the page at H3 entries and key each one by its Field builder.
export function fieldEntrySections(page: string) {
  const sections = new Map<string, string>()

  for (const part of page.split(/^:::\s*field\s+/m).slice(1)) {
    const heading = part.split("\n", 1)[0] ?? ""
    const builder = /Field\.(\w+)/.exec(heading)?.[1]

    if (builder !== undefined && !sections.has(builder)) {
      sections.set(builder, part)
    }
  }

  return sections
}

export function fieldReferenceErrors(
  builders: ReadonlyArray<string>,
  defaults: ReadonlyMap<string, number>,
  page: string
) {
  const sections = fieldEntrySections(page)
  const errors: Array<string> = []

  for (const builder of builders) {
    if (!sections.has(builder)) {
      errors.push(`core/fields: missing the Field.${builder}() entry`)
    }
  }

  for (const [builder, value] of defaults) {
    const section = sections.get(builder)

    if (section !== undefined && !section.includes(`default ${value}`)) {
      errors.push(`core/fields: Field.${builder}() must state maxLength default ${value}`)
    }
  }

  return errors
}
