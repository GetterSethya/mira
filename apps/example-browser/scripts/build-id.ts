/**
 * The build-id rule used by the build. `verify:host` recomputes it with its own
 * code, so this helper and the host check do not merely agree with themselves.
 */
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

export const isBuildIdFile = (name: string) =>
  !name.startsWith("index.html") &&
  !name.endsWith(".map") &&
  !name.endsWith(".map.br") &&
  !name.endsWith(".map.gz")

export const computeBuildId = (dir: string) => {
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter(isBuildIdFile)
    .sort()
  const hash = createHash("sha256")
  for (const name of files) {
    hash.update(name).update("\0").update(readFileSync(join(dir, name)))
  }
  return hash.digest("hex").slice(0, 16)
}
