import { brandData } from "./brand-data.ts"

type BrandData = {
  readonly title: string
  readonly hex: string
  readonly path: string
}

export type BrandName =
  | "bun"
  | "node"
  | "chrome"
  | "sqlite"
  | "turso"
  | "postgres"
  | "mysql"
  | "mariadb"
  | "readme"

const brands: Record<BrandName, BrandData> = brandData

const displayHex: Partial<Record<BrandName, string>> = {
  bun: "FBF0DF"
}

function brandColor(brand: BrandName) {
  return displayHex[brand] ?? brands[brand].hex
}

function channel(value: number) {
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string) {
  const red = channel(Number.parseInt(hex.slice(0, 2), 16) / 255)
  const green = channel(Number.parseInt(hex.slice(2, 4), 16) / 255)
  const blue = channel(Number.parseInt(hex.slice(4, 6), 16) / 255)
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function contrastRatio(first: string, second: string) {
  const one = luminance(first)
  const two = luminance(second)
  const high = Math.max(one, two)
  const low = Math.min(one, two)
  return (high + 0.05) / (low + 0.05)
}

function keycapFor(color: string) {
  const dark = "101014"
  const light = "f4f4f5"
  return contrastRatio(color, dark) >= contrastRatio(color, light) ? dark : light
}

export function brandHex(brand: BrandName) {
  return brandColor(brand)
}

export function brandKeycap(brand: BrandName) {
  return keycapFor(brandColor(brand))
}

export function brandIconColor(brand: BrandName) {
  return brandColor(brand)
}

export function brandForeground(brand: BrandName) {
  return brandColor(brand)
}

export function runtimeBrand(name: string): BrandName {
  if (name === "Bun") return "bun"
  if (name === "Browser") return "chrome"
  return "node"
}

export function databaseBrand(name: string): { readonly brand: BrandName; readonly badge?: BrandName } {
  if (name === "SQLite") return { brand: "sqlite" }
  if (name === "SQLite WASM") return { brand: "sqlite", badge: "chrome" }
  if (name === "libSQL / Turso") return { brand: "turso" }
  if (name === "PostgreSQL") return { brand: "postgres" }
  if (name === "PGlite") return { brand: "postgres" }
  if (name === "PGlite (browser)") return { brand: "postgres", badge: "chrome" }
  if (name === "MySQL 8.4+") return { brand: "mysql" }
  if (name === "MariaDB") return { brand: "mariadb" }
  return { brand: "postgres" }
}

export function pageBrand(path: string): BrandName {
  if (path.startsWith("runtime/bun")) return "bun"
  if (path.startsWith("runtime/browser")) return "chrome"
  if (path.startsWith("database/sqlite")) return "sqlite"
  if (path.startsWith("database/postgresql")) return "postgres"
  if (path.startsWith("database/pglite")) return "postgres"
  if (path.startsWith("database/mysql")) return "mysql"
  return "readme"
}

export function pageHeadingIcon(path: string): BrandName | undefined {
  if (path.startsWith("runtime/bun")) return "bun"
  if (path.startsWith("runtime/browser")) return "chrome"
  if (path.startsWith("database/sqlite")) return "sqlite"
  if (path.startsWith("database/postgresql")) return "postgres"
  if (path.startsWith("database/pglite")) return "postgres"
  if (path.startsWith("database/mysql")) return "mysql"
  return undefined
}

export function renderBrandMark(brand: BrandName, className = "docs-brand-mark") {
  const icon = brands[brand]
  return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${icon.path}"/></svg>`
}

export function renderBrandMarkColored(brand: BrandName, className = "docs-brand-mark") {
  const icon = brands[brand]
  return `<svg class="${className} docs-brand-mark--brand" viewBox="0 0 24 24" aria-hidden="true" style="color:#${brandColor(
    brand
  )}"><path fill="currentColor" d="${icon.path}"/></svg>`
}

export function renderBrandBadge(
  brand: BrandName,
  options: {
    readonly size?: "hero" | "pair" | "runtime" | "mini" | "alert"
    readonly badge?: BrandName
  } = {}
) {
  const icon = brands[brand]
  const size = options.size ?? "runtime"
  const child =
    options.badge === undefined
      ? ""
      : `<span class="docs-brand__badge">${renderBrandBadge(options.badge, { size: "mini" })}</span>`

  return `<span class="docs-brand docs-brand--${size}" style="--brand-keycap:#${brandKeycap(
    brand
  )};--brand-icon:#${brandColor(brand)}" aria-hidden="true" title="${
    icon.title
  }"><svg viewBox="0 0 24 24"><path fill="currentColor" d="${icon.path}"/></svg>${child}</span>`
}

export function renderPageBrand(path: string, size: "hero" | "alert" = "alert") {
  return renderBrandBadge(pageBrand(path), { size })
}
