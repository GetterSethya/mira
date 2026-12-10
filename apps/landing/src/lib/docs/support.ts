import {
  databaseBrand,
  renderBrandBadge,
  runtimeBrand,
  type BrandName
} from "./icons.ts"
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
    name: rows.map((row) => row.name).join(" and "),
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

function statusSlug(status: SupportLevel) {
  if (status === "Supported") return "supported"
  if (status === "Limited") return "limited"
  return "not-supported"
}

function glyph(status: SupportLevel, className = "docs-compat__glyph") {
  if (status === "Supported") {
    return `<svg class="${className}" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>`
  }

  if (status === "Limited") {
    return `<svg class="${className}" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M8 2.5a5.5 5.5 0 0 0 0 11Z" fill="currentColor"/></svg>`
  }

  return `<svg class="${className}" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8"/></svg>`
}

function countText(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`
}

function specIcon(label: string) {
  if (label === "Version") {
    return '<svg class="docs-compat__spec-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v9h-11z"/><path d="M5 6.5h6M5 9.5h4"/></svg>'
  }

  if (label === "Tested") {
    return '<svg class="docs-compat__spec-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2.5h4M6.5 2.5v4L3.5 12a1 1 0 0 0 .9 1.5h7.2a1 1 0 0 0 .9-1.5L9.5 6.5v-4"/><path d="M5 9.5h6"/></svg>'
  }

  return '<svg class="docs-compat__spec-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 13 5v6L8 13.5 3 11V5z"/><path d="M3 5l5 2.5L13 5M8 7.5v6"/></svg>'
}

function scopeText(label: string) {
  return `<span class="docs-compat__scope">(${escapeHtml(label.toLowerCase())})</span>`
}

function engineBadge(name: string, size: "pair" | "runtime" | "mini" = "mini") {
  const brand = databaseBrand(name)
  return renderBrandBadge(brand.brand, {
    size,
    ...(brand.badge === undefined ? {} : { badge: brand.badge })
  })
}

function engineName(name: string) {
  const brand = databaseBrand(name)
  return `<span class="docs-compat__engine">${renderBrandBadge(brand.brand, {
    size: "mini",
    ...(brand.badge === undefined ? {} : { badge: brand.badge })
  })}<span>${formatInline(name)}</span></span>`
}

function renderSpecValue(values: ReadonlyArray<SupportValue>) {
  if (values.length === 0) return ""

  const first = values[0]
  if (first === undefined) return ""

  if (values.length === 1) {
    return first.label === ""
      ? formatInline(first.value)
      : `${formatInline(first.value)} ${scopeText(first.label)}`
  }

  return `<span class="docs-compat__spec-values">${values
    .map(
      (value) =>
        `<span class="docs-compat__spec-value">${engineBadge(
          value.label
        )}<span class="docs-compat__spec-engine">${formatInline(
          value.label
        )}</span><span>${formatInline(value.value)}</span></span>`
    )
    .join("")}</span>`
}

function renderSpec(view: SupportView) {
  return `<dl class="docs-compat__spec">${view.spec
    .map(
      (row) =>
        `<div class="docs-compat__spec-item"><dt>${specIcon(
          row.label
        )}${formatInline(row.label)}</dt><dd>${renderSpecValue(row.values)}</dd></div>`
    )
    .join("")}</dl>`
}

function renderHero(view: SupportView, status: string) {
  const uniqueBrands = new Map<BrandName, { brand: BrandName; badge?: BrandName }>()
  for (const item of view.engines.map((name) => databaseBrand(name))) {
    const existing = uniqueBrands.get(item.brand)
    uniqueBrands.set(item.brand, {
      brand: item.brand,
      ...(item.badge !== undefined
        ? { badge: item.badge }
        : existing?.badge === undefined
          ? {}
          : { badge: existing.badge })
    })
  }

  const marks =
    view.kind === "runtime"
      ? renderBrandBadge(runtimeBrand(view.name), { size: "hero" })
      : [...uniqueBrands.values()]
          .map((item) =>
            renderBrandBadge(item.brand, {
              size: uniqueBrands.size > 1 ? "pair" : "hero",
              ...(item.badge === undefined ? {} : { badge: item.badge })
            })
          )
          .join("")

  const kicker = view.kind === "runtime" ? "Runtime support" : "Database support"

  return `<div class="docs-compat__hero">
    <div class="docs-compat__marks">${marks}</div>
    <div class="docs-compat__identity">
      <p class="docs-compat__kicker">${kicker}</p>
      <p class="docs-compat__name">${escapeHtml(view.name)}</p>
    </div>
    <p class="docs-compat__verdict" data-status="${status}">${glyph(
      view.status
    )}<span>${escapeHtml(view.status)}</span></p>
  </div>`
}

type RailRow = {
  readonly label?: string
  readonly chips: ReadonlyArray<RuntimeChip>
  readonly current?: string
}

function railRows(view: SupportView): ReadonlyArray<RailRow> {
  if (view.kind === "runtime") {
    return [
      {
        chips: runtimes.map((row) => ({
          name: row.name === "Node.js" ? "Node" : row.name,
          status: row.status
        })),
        current: view.name
      }
    ]
  }

  if (view.runtimeRows.length > 0) {
    return view.runtimeRows.map((row) => ({ label: row.label, chips: row.runtimes }))
  }

  return [{ chips: view.runtimes }]
}

function renderRail(view: SupportView) {
  const rows = railRows(view)
  if (rows.every((row) => row.chips.length === 0)) return ""

  const title = "Runtimes"

  return `<div class="docs-compat__rail-block">
    <p class="docs-compat__label">${title}</p>
    ${rows
      .map((row) => {
        const labelId =
          row.label === undefined
            ? ""
            : `support-${view.id}-rail-${row.label
                .replace(/[^a-z0-9]+/gi, "-")
                .replace(/^-+|-+$/g, "")
                .toLowerCase()}`
        const label =
          row.label === undefined
            ? ""
            : `<p class="docs-compat__rail-engine" id="${labelId}">${engineName(row.label)}</p>`
        const listLabel =
          labelId === "" ? ` aria-label="${title}"` : ` aria-labelledby="${labelId}"`

        return `<div class="docs-compat__rail-row">${label}<ul class="docs-compat__rail" role="list"${listLabel}>${row.chips
          .map(
            (chip) =>
              `<li class="docs-compat__slot" data-status="${statusSlug(chip.status)}"${
                chip.name === row.current ? ' data-current="true" aria-current="true"' : ""
              }><span class="docs-compat__slot-mark">${renderBrandBadge(
                runtimeBrand(chip.name),
                { size: "runtime" }
              )}</span><span class="docs-compat__slot-name">${escapeHtml(
                chip.name
              )}${
                chip.name === row.current
                  ? '<span class="sr-only"> (current runtime)</span>'
                  : ""
              }</span><span class="docs-compat__slot-state">${glyph(
                chip.status
              )}<span>${escapeHtml(chip.status)}</span></span></li>`
          )
          .join("")}</ul></div>`
      })
      .join("")}
  </div>`
}

function renderDifferences(view: SupportView) {
  if (view.differences.length === 0) return ""

  return `<div class="docs-compat__ink">
    <div class="docs-compat__ink-head"><h3>Differences</h3><span class="docs-compat__count">${countText(
      view.differences.length,
      "difference",
      "differences"
    )}</span></div>
    ${view.differences
      .map(
        (row) =>
          `<div class="docs-compat__diff-row"><p class="docs-compat__diff-label">${formatInline(
            row.label
          )}</p><div class="docs-compat__diff-values">${row.values
            .map(
              (value) =>
                `<span class="docs-compat__diff-value">${engineBadge(
                  value.label
                )}<span class="docs-compat__diff-engine">${formatInline(
                  value.label
                )}</span><span>${formatInline(value.value)}</span></span>`
            )
            .join("")}</div></div>`
      )
      .join("")}
  </div>`
}

function renderLimits(view: SupportView) {
  if (view.limits.length === 0) return ""

  return `<div class="docs-compat__group docs-compat__group--limits">
    <div class="docs-compat__group-head"><h3>With limits</h3><span class="docs-compat__count">${countText(
      view.limits.length,
      "limit",
      "limits"
    )}</span></div>
    <ul class="docs-compat__caps" role="list">${view.limits
      .map(
        (row) =>
          `<li class="docs-compat__cap" data-status="limited"><span class="docs-compat__cap-state">${glyph(
            "Limited"
          )}</span><span class="docs-compat__cap-body"><span class="docs-compat__cap-label">${formatInline(
            row.label
          )}</span><span class="docs-compat__cap-detail">${row.values
            .map((value) => formatInline(value.value))
            .join(" ")}</span></span></li>`
      )
      .join("")}</ul>
  </div>`
}

function renderUnavailable(view: SupportView) {
  if (view.unavailable.length === 0) return ""

  return `<div class="docs-compat__group">
    <div class="docs-compat__group-head"><h3>Not available</h3><span class="docs-compat__count">${countText(
      view.unavailable.length,
      "unavailable capability",
      "unavailable capabilities"
    )}</span></div>
    <ul class="docs-compat__caps docs-compat__caps--grid" role="list">${view.unavailable
      .map(
        (name) =>
          `<li class="docs-compat__cap" data-status="not-supported"><span class="docs-compat__cap-state">${glyph(
            "Not supported"
          )}</span><span class="docs-compat__cap-label">${formatInline(name)}</span></li>`
      )
      .join("")}</ul>
  </div>`
}

function renderDatabases(view: SupportView) {
  if (view.databases.length === 0) return ""

  return `<div class="docs-compat__group">
    <div class="docs-compat__group-head"><h3>Databases</h3><span class="docs-compat__count">${countText(
      view.databases.length,
      "database",
      "databases"
    )}</span></div>
    <ul class="docs-compat__databases" role="list">${view.databases
      .map((name) => {
        const brand = databaseBrand(name)
        return `<li>${renderBrandBadge(brand.brand, {
          size: "runtime",
          ...(brand.badge === undefined ? {} : { badge: brand.badge })
        })}<span>${formatInline(name)}</span></li>`
      })
      .join("")}</ul>
  </div>`
}

function renderCapabilityGrid(
  title: string,
  names: ReadonlyArray<string>,
  count: string,
  note = ""
) {
  if (names.length === 0) return ""

  return `<div class="docs-compat__group">
    <div class="docs-compat__group-head"><h3>${title}</h3><span class="docs-compat__count">${escapeHtml(
      count
    )}</span></div>
    ${note === "" ? "" : `<p class="docs-compat__note">${escapeHtml(note)}</p>`}
    <ul class="docs-compat__caps docs-compat__caps--grid" role="list">${names
      .map(
        (name) =>
          `<li class="docs-compat__cap" data-status="supported"><span class="docs-compat__cap-state">${glyph(
            "Supported"
          )}</span><span class="docs-compat__cap-label">${formatInline(name)}</span></li>`
      )
      .join("")}</ul>
  </div>`
}

function renderShared(view: SupportView) {
  if (view.behavior.length === 0) return ""

  return `<div class="docs-compat__group">
    <div class="docs-compat__group-head"><h3>${
      view.engines.length > 1 ? "Shared behavior" : "Behavior"
    }</h3><span class="docs-compat__count">${countText(
      view.behavior.length,
      "behavior",
      "behaviors"
    )}</span></div>
    ${
      view.engines.length > 1
        ? '<p class="docs-compat__note">These rows apply to every listed engine.</p>'
        : ""
    }
    <dl class="docs-compat__shared">${view.behavior
      .map(
        (row) =>
          `<div><dt><span class="docs-compat__shared-state">${glyph(
            "Supported"
          )}</span>${formatInline(row.label)}</dt><dd>${row.values
            .map((value) => formatInline(value.value))
            .join(" ")}</dd></div>`
      )
      .join("")}</dl>
  </div>`
}

export function renderSupportBlock(id: string) {
  const view = supportView(id)
  const status = statusSlug(view.status)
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

  const supported = view.common.length > 0 ? view.common : view.behaviorSupported
  const supportedTitle = view.kind === "runtime" ? "Works here" : "Also supported"
  const supportedNote =
    view.kind === "database" && view.engines.length > 1 ? "On every listed engine." : ""

  return `<div class="docs-compat" data-kind="${view.kind}" data-status="${status}">
    ${lead}
    <div class="docs-compat__header">
      ${renderHero(view, status)}
      ${renderSpec(view)}
      ${renderRail(view)}
    </div>
    ${renderCapabilityGrid(
      supportedTitle,
      supported,
      countText(supported.length, "capability", "capabilities"),
      supportedNote
    )}
    ${renderDatabases(view)}
    ${renderLimits(view)}
    ${renderUnavailable(view)}
    ${renderShared(view)}
    ${renderDifferences(view)}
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
