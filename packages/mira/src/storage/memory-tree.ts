/**
 * In-memory `FileTree` for the browser backend's memory database mode.
 *
 * The tree is a flat `Map` from slash-separated path to either a directory
 * marker (`null`) or the file bytes. Directory nodes are explicit so an empty
 * directory still reports one entry. This module is DOM-free and only exists
 * so rows and files share one lifetime.
 */
import {
  FileTreeMissingError,
  type DirectoryNode,
  type FileNode,
  type FileTree,
  type FileWriter
} from "@/storage/file-store.js"

const joinPath = (base: string, name: string) => (base === "" ? name : `${base}/${name}`)

const prefixOf = (base: string) => (base === "" ? "" : `${base}/`)

export const makeMemoryFileTree = (): FileTree => {
  const nodes = new Map<string, Uint8Array | null>()
  nodes.set("", null)

  const requireFile = (path: string): Uint8Array => {
    const value = nodes.get(path)
    if (value === undefined || value === null) throw new FileTreeMissingError({ path })
    return value
  }

  const removeTree = (path: string, recursive: boolean) => {
    const value = nodes.get(path)
    if (value === undefined) throw new FileTreeMissingError({ path })
    if (value === null && !recursive) {
      for (const candidate of nodes.keys()) {
        if (candidate.startsWith(`${path}/`)) {
          throw new Error(`directory "${path}" is not empty`)
        }
      }
    }
    if (value !== null) {
      nodes.delete(path)
      return
    }
    for (const candidate of nodes.keys()) {
      if (candidate === path || candidate.startsWith(`${path}/`)) nodes.delete(candidate)
    }
  }

  const fileNode = (path: string): FileNode => ({
    size: async () => requireFile(path).byteLength,
    read: async () => {
      const bytes = requireFile(path)
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      return copy
    },
    openWriter: async () => {
      const chunks: Array<Uint8Array> = []
      let settled = false
      const writer: FileWriter = {
        write: async (chunk) => {
          if (settled) throw new Error("writer is already closed")
          chunks.push(chunk)
        },
        close: async () => {
          if (settled) throw new Error("writer is already closed")
          settled = true
          const total = chunks.reduce((size, chunk) => size + chunk.byteLength, 0)
          const bytes = new Uint8Array(total)
          let offset = 0
          for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
          }
          nodes.set(path, bytes)
        },
        abort: async () => {
          settled = true
          chunks.length = 0
        }
      }
      return writer
    },
    delete: async () => {
      requireFile(path)
      nodes.delete(path)
    }
  })

  const directoryNode = (path: string): DirectoryNode => ({
    directory: async (name, create) => {
      const child = joinPath(path, name)
      const value = nodes.get(child)
      if (value !== undefined) {
        if (value !== null) throw new FileTreeMissingError({ path: child })
        return directoryNode(child)
      }
      if (!create) throw new FileTreeMissingError({ path: child })
      nodes.set(child, null)
      return directoryNode(child)
    },
    file: async (name, create) => {
      const child = joinPath(path, name)
      const value = nodes.get(child)
      if (value !== undefined) {
        if (value === null) throw new FileTreeMissingError({ path: child })
        return fileNode(child)
      }
      if (!create) throw new FileTreeMissingError({ path: child })
      nodes.set(child, new Uint8Array(0))
      return fileNode(child)
    },
    remove: async (name, recursive) => {
      removeTree(joinPath(path, name), recursive)
    },
    async *entries() {
      const base = prefixOf(path)
      const kinds = new Map<string, "file" | "directory">()
      for (const candidate of nodes.keys()) {
        if (candidate === "" || !candidate.startsWith(base)) continue
        const rest = candidate.slice(base.length)
        if (rest === "") continue
        const slash = rest.indexOf("/")
        const name = slash === -1 ? rest : rest.slice(0, slash)
        const value = nodes.get(candidate)
        const kind = slash !== -1 || value === null ? "directory" : "file"
        kinds.set(name, kind)
      }
      for (const name of [...kinds.keys()].sort()) {
        const kind = kinds.get(name)
        if (kind !== undefined) {
          const entry: readonly [string, "file" | "directory"] = [name, kind]
          yield entry
        }
      }
    }
  })

  return {
    root: async () => directoryNode(""),
    quota: async () => undefined
  }
}
