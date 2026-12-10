import {
  databaseFeatures,
  databases,
  runtimeFeatures,
  runtimes,
  supportBlocks,
  type DatabaseRow,
  type RuntimeRow,
  type SupportLevel
} from "./support-matrix.ts"

type SupportValue = {
  readonly label: string
  readonly value: string
}

type SupportRow = {
  readonly label: string
  readonly values: ReadonlyArray<SupportValue>
}

type RuntimeChip = {
  readonly name: string
  readonly status: SupportLevel
}

export type SupportView = {
  readonly id: string
  readonly kind: "runtime" | "database"
  readonly name: string
  readonly status: SupportLevel
  readonly spec: ReadonlyArray<SupportRow>
  readonly runtimes: ReadonlyArray<RuntimeChip>
  readonly runtimeRows: ReadonlyArray<{
    readonly label: string
    readonly runtimes: ReadonlyArray<RuntimeChip>
  }>
  readonly common: ReadonlyArray<string>
  readonly limits: ReadonlyArray<SupportRow>
  readonly unavailable: ReadonlyArray<string>
  readonly databases: ReadonlyArray<string>
  readonly behaviorSupported: ReadonlyArray<string>
  readonly behavior: ReadonlyArray<SupportRow>
  readonly differences: ReadonlyArray<SupportRow>
  readonly engines: ReadonlyArray<string>
}

function runtimeAt(name: string) {
  const row = runtimes.find((candidate) => candidate.name === name)
  if (row === undefined) throw new Error(`support block: no runtime ${name}`)
  return row
}

function databaseAt(name: string) {
  const row = databases.find((candidate) => candidate.name === name)
  if (row === undefined) throw new Error(`support block: no database ${name}`)
  return row
}

function blockAt(id: string) {
  const block = supportBlocks.find((candidate) => candidate.id === id)
  if (block === undefined) throw new Error(`support block: no block ${id}`)
  return block
}

function aggregateStatus(rows: ReadonlyArray<DatabaseRow>): SupportLevel {
  if (rows.some((row) => row.status === "Limited")) return "Limited"
  if (rows.every((row) => row.status === "Supported")) return "Supported"
  return "Not supported"
}

function runtimeChips(row: DatabaseRow): ReadonlyArray<RuntimeChip> {
  return [
    { name: "Node", status: row.node },
    { name: "Bun", status: row.bun },
    { name: "Browser", status: row.browser }
  ]
}

function perEngine(
  rows: ReadonlyArray<DatabaseRow>,
  read: (row: DatabaseRow) => string
): ReadonlyArray<SupportValue> {
  if (rows.length === 1) {
    const row = rows[0]
    return row === undefined ? [] : [{ label: "", value: read(row) }]
  }

  const first = rows[0]
  if (first === undefined) return []

  const firstValue = read(first)
  if (rows.every((row) => read(row) === firstValue)) {
    return [{ label: rows.length === 2 ? "Both engines" : "All engines", value: firstValue }]
  }

  return rows.map((row) => ({ label: row.name, value: read(row) }))
}

function databasesForRuntime(name: string) {
  const key = name === "Bun" ? "bun" : name === "Browser" ? "browser" : "node"

  return databases.filter((row) => row[key] === "Supported").map((row) => row.name)
}

function runtimeView(block: { readonly id: string; readonly file: string; readonly runtime: string }) {
  const runtime: RuntimeRow = runtimeAt(block.runtime)
  const features = runtimeFeatures.map((row) => {
    const cell = row.cells[runtime.name]
    return {
      label: row.feature,
      status: cell?.status ?? "Not supported",
      ...(cell?.detail === undefined ? {} : { detail: cell.detail })
    }
  })
  const common = features
    .filter((row) => row.status === "Supported")
    .map((row) => (row.detail === undefined ? row.label : `${row.label} (${row.detail})`))
  const unavailable = features
    .filter((row) => row.status === "Not supported")
    .map((row) => row.label)
  const limits = features
    .filter((row) => row.status === "Limited")
    .map((row) => ({
      label: row.label,
      values: [{ label: "", value: row.detail ?? "Limited" }]
    }))

  return {
    id: block.id,
    kind: "runtime" as const,
    name: runtime.name,
    status: runtime.status,
    spec: [
      { label: "Version", values: [{ label: "", value: runtime.version }] },
      { label: "Tested", values: [{ label: "", value: runtime.tested }] }
    ],
    runtimes: [],
    runtimeRows: [],
    common,
    limits,
    unavailable,
    databases: databasesForRuntime(runtime.name),
    behaviorSupported: [],
    behavior: [],
    differences: [],
    engines: []
  }
}

function databaseView(block: {
  readonly id: string
  readonly file: string
  readonly databases: ReadonlyArray<string>
}) {
  const rows = block.databases.map((name) => databaseAt(name))
  const runtimeRows = rows.map((row) => ({ label: row.name, runtimes: runtimeChips(row) }))
  const firstRuntimes = runtimeRows[0]?.runtimes ?? []
  const identicalRuntimes = runtimeRows.every((row) =>
    row.runtimes.every((chip, index) => chip.status === firstRuntimes[index]?.status)
  )
  const behavior = databaseFeatures.map((feature) => ({
    label: feature.feature,
    values: perEngine(rows, (row) => feature.cells[row.name] ?? "Not supported")
  }))
  const isFullySupported = (row: SupportRow) =>
    row.values.every((value) => value.value === "Supported")
  const behaviorSupported = behavior.filter(isFullySupported).map((row) => row.label)
  const rest = behavior.filter((row) => !isFullySupported(row))
  const differences = rest.filter((row) => row.values.length > 1)
  const sharedBehavior = rest
    .filter((row) => row.values.length === 1)
    .map((row) => ({
      label: row.label,
      values: row.values.map((value) => ({ label: "", value: value.value }))
    }))

  return {
    id: block.id,
    kind: "database" as const,
    name: rows.map((row) => row.name).join(", "),
    status: aggregateStatus(rows),
    spec: [
      { label: "Tested", values: perEngine(rows, (row) => row.tested) },
      { label: "Install", values: perEngine(rows, (row) => row.install) }
    ],
    runtimes: identicalRuntimes ? firstRuntimes : [],
    runtimeRows: identicalRuntimes ? [] : runtimeRows,
    common: [],
    limits: [],
    unavailable: [],
    databases: [],
    behaviorSupported,
    behavior: sharedBehavior,
    differences,
    engines: rows.map((row) => row.name)
  }
}

export function supportView(id: string): SupportView {
  const block = blockAt(id)

  if ("runtime" in block) return runtimeView(block)
  return databaseView(block)
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function formatInline(value: string) {
  return value
    .split("`")
    .map((part, index) => (index % 2 === 1 ? `<code>${escapeHtml(part)}</code>` : escapeHtml(part)))
    .join("")
}

function labelText(value: string) {
  return `${formatInline(value)}<span class="docs-support__separator" aria-hidden="true">:</span>`
}

function statusSlug(status: SupportLevel) {
  if (status === "Supported") return "supported"
  if (status === "Limited") return "limited"
  return "not-supported"
}

function glyph(status: SupportLevel) {
  if (status === "Supported") {
    return '<svg class="docs-support__glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>'
  }

  if (status === "Limited") {
    return '<svg class="docs-support__glyph" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M8 2.5a5.5 5.5 0 0 0 0 11Z" fill="currentColor"/></svg>'
  }

  return '<svg class="docs-support__glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8"/></svg>'
}

function renderValues(
  values: ReadonlyArray<SupportValue>,
  layout: "stack" | "split" = "stack"
) {
  if (values.length === 0) return ""

  const first = values[0]
  if (first === undefined) return ""

  if (values.length === 1) {
    if (first.label === "") return formatInline(first.value)
    return `${formatInline(first.value)} <span class="docs-support__scope">(${escapeHtml(
      first.label.toLowerCase()
    )})</span>`
  }

  return `<dl class="docs-support__values" data-layout="${layout}">${values
    .map(
      (value) =>
        `<div><dt>${labelText(value.label)}</dt><dd>${formatInline(value.value)}</dd></div>`
    )
    .join("")}</dl>`
}

function countText(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`
}

function groupHead(id: string, slug: string, title: string, count: string) {
  const countHtml =
    count === ""
      ? ""
      : `<span class="docs-support__count" aria-hidden="true">${escapeHtml(count)}</span>`

  return `<div class="docs-support__group-head"><h3 class="docs-support__group-title" id="support-${id}-${slug}" data-toc="skip">${title}</h3>${countHtml}</div>`
}

function renderRows(
  id: string,
  slug: string,
  title: string,
  rows: ReadonlyArray<SupportRow>,
  count: string,
  layout: "stack" | "split" = "stack",
  note = ""
) {
  const noteId = note === "" ? "" : `support-${id}-${slug}-note`
  const noteHtml =
    note === "" ? "" : `<p class="docs-support__note" id="${noteId}">${escapeHtml(note)}</p>`
  const headingId = `support-${id}-${slug}`

  return `<div class="docs-support__group" role="group" aria-labelledby="${headingId}"${
    layout === "split" ? ' data-emphasis="differences"' : ""
  }>
    ${groupHead(id, slug, title, count)}${noteHtml}
    <dl class="docs-support__rows">${rows
      .map(
        (row) =>
          `<div class="docs-support__row"><dt>${labelText(row.label)}</dt><dd>${renderValues(
            row.values,
            layout
          )}</dd></div>`
      )
      .join("")}</dl>
  </div>`
}

function renderNames(
  id: string,
  slug: string,
  title: string,
  names: ReadonlyArray<string>,
  count: string,
  quiet = false,
  note = ""
) {
  const noteId = note === "" ? "" : `support-${id}-${slug}-note`
  const noteHtml =
    note === "" ? "" : `<p class="docs-support__note" id="${noteId}">${escapeHtml(note)}</p>`
  const headingId = `support-${id}-${slug}`

  return `<div class="docs-support__group" role="group" aria-labelledby="${headingId}" data-tone="${
    quiet ? "quiet" : "normal"
  }">
    ${groupHead(id, slug, title, count)}${noteHtml}
    <ul class="docs-support__names" role="list">${names
      .map((name) => `<li>${formatInline(name)}</li>`)
      .join("")}</ul>
  </div>`
}

function renderSpec(
  id: string,
  rows: ReadonlyArray<SupportRow>,
  sharedRuntimes: ReadonlyArray<RuntimeChip>,
  runtimeRows: ReadonlyArray<{
    readonly label: string
    readonly runtimes: ReadonlyArray<RuntimeChip>
  }>
) {
  const shared =
    sharedRuntimes.length === 0
      ? ""
      : `<div class="docs-support__spec-row"><dt>${labelText(
          "Runs on"
        )}</dt><dd>${renderRuntimeList(sharedRuntimes)}</dd></div>`

  const runtimes =
    runtimeRows.length === 0
      ? ""
      : `<div class="docs-support__spec-row" data-multi="true"><dt>${labelText(
          "Runs on"
        )}</dt><dd><dl class="docs-support__values" data-layout="stack">${runtimeRows
          .map((row, index) => {
            const rowLabelId = `support-${id}-runtime-${index}`
            return `<div><dt id="${rowLabelId}">${labelText(row.label)}</dt><dd>${renderRuntimeList(
              row.runtimes,
              rowLabelId
            )}</dd></div>`
          })
          .join("")}</dl></dd></div>`

  return `<dl class="docs-support__spec">${shared}${runtimes}${rows
    .map(
      (row) =>
        `<div class="docs-support__spec-row"${
          row.values.length > 1 ? ' data-multi="true"' : ""
        }><dt>${labelText(row.label)}</dt><dd>${renderValues(row.values)}</dd></div>`
    )
    .join("")}</dl>`
}

function renderRuntimeList(runtimes: ReadonlyArray<RuntimeChip>, labelledBy = "") {
  const labelAttr =
    labelledBy === "" ? "" : ` aria-labelledby="${escapeHtml(labelledBy)}"`

  return `<ul class="docs-support__runtimes" role="list"${labelAttr}>${runtimes
    .map(
      (runtime) =>
        `<li data-status="${statusSlug(runtime.status)}">${glyph(runtime.status)}<span>${escapeHtml(
          runtime.name
        )}</span><span class="sr-only">: ${escapeHtml(runtime.status)}</span></li>`
    )
    .join("")}</ul>`
}

export function renderSupportBlock(id: string) {
  const view = supportView(id)
  const status = statusSlug(view.status)
  const groups: Array<string> = []
  const scope = view.engines.length === 2 ? "both engines" : "all engines"
  const hasSharedSpec = view.spec.some((row) =>
    row.values.some((value) => value.label === "Both engines" || value.label === "All engines")
  )
  const sharedNote = hasSharedSpec
    ? ` Values marked ${scope} apply to every listed engine.`
    : ""
  const lead =
    view.kind === "database" && view.engines.length > 1
      ? `<p class="sr-only">Comparing ${view.engines
          .map((engine) => escapeHtml(engine))
          .join(" and ")}.${sharedNote}</p>`
      : ""

  const statusLine = `<p class="docs-support__status" data-status="${status}">${glyph(
    view.status
  )}<span>${escapeHtml(view.status)}</span></p>
  ${renderSpec(
    id,
    view.spec,
    view.kind === "database" ? view.runtimes : [],
    view.runtimeRows
  )}`

  if (view.differences.length > 0) {
    groups.push(
      renderRows(
        id,
        "differences",
        "Differences",
        view.differences,
        countText(view.differences.length, "difference", "differences"),
        "split"
      )
    )
  }

  if (view.limits.length > 0) {
    groups.push(
      renderRows(
        id,
        "limits",
        "With limits",
        view.limits,
        countText(view.limits.length, "limit", "limits")
      )
    )
  }

  if (view.unavailable.length > 0) {
    groups.push(
      renderNames(
        id,
        "unavailable",
        "Not available",
        view.unavailable,
        countText(view.unavailable.length, "unavailable capability", "unavailable capabilities")
      )
    )
  }

  if (view.databases.length > 0) {
    groups.push(
      renderNames(
        id,
        "databases",
        "Databases",
        view.databases,
        countText(view.databases.length, "database", "databases")
      )
    )
  }

  if (view.common.length > 0) {
    groups.push(
      renderNames(
        id,
        "common",
        "Also supported",
        view.common,
        countText(view.common.length, "capability", "capabilities"),
        true
      )
    )
  }

  if (view.behavior.length > 0) {
    groups.push(
      renderRows(
        id,
        "behavior",
        view.engines.length > 1 ? "Shared behavior" : "Behavior",
        view.behavior,
        countText(view.behavior.length, "behavior", "behaviors"),
        "stack",
        view.engines.length > 1 ? "These rows apply to every listed engine." : ""
      )
    )
  }

  if (view.behaviorSupported.length > 0) {
    groups.push(
      renderNames(
        id,
        "supported",
        "Also supported",
        view.behaviorSupported,
        countText(view.behaviorSupported.length, "capability", "capabilities"),
        true,
        view.engines.length > 1 ? "On every listed engine." : ""
      )
    )
  }

  return `<div class="docs-support" data-kind="${view.kind}" data-status="${status}">
    ${lead}
    ${statusLine}
    ${groups.join("")}
  </div>`
}

function plain(value: string) {
  return value.replace(/`/g, "")
}

function valueText(value: SupportValue) {
  return value.label === "" ? plain(value.value) : `${plain(value.label)} ${plain(value.value)}`
}

function valuesText(values: ReadonlyArray<SupportValue>) {
  return values.map(valueText).join("; ")
}

export function supportPlainText(id: string) {
  const view = supportView(id)
  const parts: Array<string> = [`${view.name}: ${view.status}.`]

  for (const row of view.spec) {
    parts.push(`${row.label}: ${valuesText(row.values)}.`)
  }

  if (view.runtimeRows.length > 0) {
    for (const row of view.runtimeRows) {
      parts.push(
        `${row.label} runtimes: ${row.runtimes
          .map((runtime) => `${runtime.name} ${runtime.status}`)
          .join("; ")}.`
      )
    }
  } else if (view.runtimes.length > 0) {
    parts.push(
      `Runtimes: ${view.runtimes.map((runtime) => `${runtime.name} ${runtime.status}`).join("; ")}.`
    )
  }

  if (view.common.length > 0) {
    parts.push(`Also supported: ${view.common.map(plain).join(", ")}.`)
  }

  for (const row of view.limits) {
    parts.push(`With limits: ${row.label} ${valuesText(row.values)}.`)
  }

  if (view.unavailable.length > 0) {
    parts.push(`Not available: ${view.unavailable.map(plain).join(", ")}.`)
  }

  if (view.databases.length > 0) {
    parts.push(`Databases: ${view.databases.map(plain).join(", ")}.`)
  }

  for (const row of view.differences) {
    parts.push(`Differences: ${row.label} ${valuesText(row.values)}.`)
  }

  for (const row of view.behavior) {
    parts.push(`${row.label}: ${valuesText(row.values)}.`)
  }

  if (view.behaviorSupported.length > 0) {
    const scope = view.engines.length > 1 ? " on every listed engine" : ""
    parts.push(`Also supported${scope}: ${view.behaviorSupported.map(plain).join(", ")}.`)
  }

  return parts.join(" ")
}

export function expandSupportForSearch(source: string) {
  const lines = source.split(/\r?\n/)
  const output: Array<string> = []

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ""
    const match = /^:::\s*support\s+([a-z0-9-]+)\s*$/.exec(line.trim())

    if (match === null) {
      output.push(line)
      continue
    }

    const id = match[1]
    if (id !== undefined) output.push(supportPlainText(id))

    let next = index + 1
    while (next < lines.length && (lines[next] ?? "").trim() !== ":::") next++
    index = next
  }

  return output.join("\n")
}
