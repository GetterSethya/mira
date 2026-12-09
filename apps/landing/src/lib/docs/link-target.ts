export function depthForPath(path: string) {
  return path.split("/").filter(Boolean).length
}

// Authors write root-relative /docs/... and /api/... links. A page at depth d
// lives under docs/<d segments>/, so it needs d + 1 "../" segments to reach
// the deployment root before the leading slash is stripped.
export function rewriteHref(href: string, depth: number) {
  if (!href.startsWith("/") || href.startsWith("//")) return href

  return `${"../".repeat(depth + 1)}${href.slice(1)}`
}
