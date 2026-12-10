export type DocsDisqualifier = {
  readonly path: string
  readonly anchor: string
}

// Pages whose main path works only for a subset. The nav reads this registry,
// and check-docs validates every anchor against the page headings.
export const disqualifiers: ReadonlyArray<DocsDisqualifier> = [
  { path: "getting-started", anchor: "before-you-start" },
  { path: "core/files", anchor: "browser-differences" },
  { path: "runtime", anchor: "choose-a-runtime" },
  { path: "runtime/bun", anchor: "moving-between-runtimes" },
  { path: "runtime/browser", anchor: "security-model" },
  { path: "runtime/browser/setup", anchor: "worker-and-wasm-assets" },
  { path: "runtime/browser/storage", anchor: "quotas-and-eviction" },
  { path: "runtime/browser/security", anchor: "security-model" },
  { path: "database", anchor: "choose-a-database" },
  { path: "database/sqlite-wasm", anchor: "support" },
  { path: "database/pglite", anchor: "limits" },
  { path: "database/mysql", anchor: "roles-and-grants" },
  { path: "database/migrations", anchor: "destructive-work" },
  { path: "client-sdk/writes", anchor: "files" },
  { path: "plugins/dashboard", anchor: "first-boot-registration" },
  { path: "operations/configuration", anchor: "config" },
  { path: "operations/storage", anchor: "s3-compatible-storage" },
  { path: "operations/email", anchor: "select-the-transport" },
  { path: "operations/security", anchor: "admin-bypass" }
]

const anchorByPath = new Map(disqualifiers.map((entry) => [entry.path, entry.anchor]))

export function disqualifierAnchor(path: string) {
  return anchorByPath.get(path)
}
