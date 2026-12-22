import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const distDir = resolve(pkgDir, "dist")
if (!existsSync(distDir)) {
  console.error("pack-dist guard failed - missing dist directory")
  process.exit(1)
}

const files: Array<string> = []
const walk = (directory: string) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) {
      walk(full)
      continue
    }
    files.push(full)
  }
}
walk(distDir)

const importsAlias = (source: string) => /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']@\//.test(source)
const checked = files.filter((file) => file.endsWith(".js") || file.endsWith(".d.ts"))
const hits = checked.flatMap((file) =>
  importsAlias(readFileSync(file, "utf8")) ? [relative(pkgDir, file)] : []
)

if (hits.length > 0) {
  console.error("pack-dist guard failed - unresolved @/ alias imports:")
  for (const hit of hits) console.error(`  - ${hit}`)
  process.exit(1)
}

console.log(`pack-dist guard ok - ${checked.length} files, no @/ alias imports`)
