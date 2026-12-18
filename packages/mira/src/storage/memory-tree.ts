/**
 * In-memory `FileTree` for the browser backend's memory database mode.
 *
 * The tree is a flat `Map` from slash-separated path to either a directory
 * marker (`null`) or the file bytes. Directory nodes are explicit so an empty
 * directory still reports one entry. This module is DOM-free and only exists
 * so rows and files share one lifetime.
 */
import { Effect } from "effect"

import {
  FileTreeIOError,
  FileTreeMissingError,
  type DirectoryNode,
  type FileNode,
  type FileTree,
  type FileWriter
} from "@/storage/file-store.js"

type TreeEntry = readonly [string, "file" | "directory"]

const joinPath = (base: string, name: string) => (base === "" ? name : `${base}/${name}`)

const prefixOf = (base: string) => (base === "" ? "" : `${base}/`)

const collectEntries = (
  nodes: ReadonlyMap<string, Uint8Array | null>,
  path: string
): ReadonlyArray<TreeEntry> => {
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
  const entries: Array<TreeEntry> = []
  for (const name of [...kinds.keys()].sort()) {
    const kind = kinds.get(name)
    if (kind !== undefined) entries.push([name, kind])
  }
  return entries
}

const closedWriter = (operation: string, path: string) =>
  new FileTreeIOError({ operation: `${operation} ${path}`, cause: new Error("writer is already closed") })

export const makeMemoryFileTree = (): FileTree => {
  const nodes = new Map<string, Uint8Array | null>()
  nodes.set("", null)

  const requireFile = (path: string): Effect.Effect<Uint8Array, FileTreeMissingError> =>
    Effect.gen(function* () {
      const value = nodes.get(path)
      if (value === undefined || value === null) return yield* new FileTreeMissingError({ path })
      return value
    })

  const removeTree = (
    path: string,
    recursive: boolean
  ): Effect.Effect<void, FileTreeMissingError | FileTreeIOError> =>
    Effect.gen(function* () {
      const value = nodes.get(path)
      if (value === undefined) return yield* new FileTreeMissingError({ path })
      if (value === null && !recursive) {
        for (const candidate of nodes.keys()) {
          if (candidate.startsWith(`${path}/`)) {
            return yield* new FileTreeIOError({
              operation: `remove directory ${path}`,
              cause: new Error(`directory "${path}" is not empty`)
            })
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
    })

  const fileNode = (path: string): FileNode => ({
    size: () => requireFile(path).pipe(Effect.map((bytes) => bytes.byteLength)),
    read: () =>
      requireFile(path).pipe(
        Effect.map((bytes) => {
          const copy = new Uint8Array(bytes.byteLength)
          copy.set(bytes)
          return copy
        })
      ),
    openWriter: () =>
      Effect.sync(() => {
        const chunks: Array<Uint8Array> = []
        let settled = false
        const writer: FileWriter = {
          write: (chunk) =>
            Effect.gen(function* () {
              if (settled) return yield* closedWriter("write", path)
              chunks.push(chunk)
            }),
          close: () =>
            Effect.gen(function* () {
              if (settled) return yield* closedWriter("close", path)
              settled = true
              const total = chunks.reduce((size, chunk) => size + chunk.byteLength, 0)
              const bytes = new Uint8Array(total)
              let offset = 0
              for (const chunk of chunks) {
                bytes.set(chunk, offset)
                offset += chunk.byteLength
              }
              nodes.set(path, bytes)
            }),
          abort: () =>
            Effect.sync(() => {
              settled = true
              chunks.length = 0
            })
        }
        return writer
      }),
    delete: () =>
      Effect.gen(function* () {
        yield* requireFile(path)
        nodes.delete(path)
      })
  })

  const directoryNode = (path: string): DirectoryNode => ({
    directory: (name, create) =>
      Effect.gen(function* () {
        const child = joinPath(path, name)
        const value = nodes.get(child)
        if (value !== undefined) {
          if (value !== null) return yield* new FileTreeMissingError({ path: child })
          return directoryNode(child)
        }
        if (!create) return yield* new FileTreeMissingError({ path: child })
        nodes.set(child, null)
        return directoryNode(child)
      }),
    file: (name, create) =>
      Effect.gen(function* () {
        const child = joinPath(path, name)
        const value = nodes.get(child)
        if (value !== undefined) {
          if (value === null) return yield* new FileTreeMissingError({ path: child })
          return fileNode(child)
        }
        if (!create) return yield* new FileTreeMissingError({ path: child })
        nodes.set(child, new Uint8Array(0))
        return fileNode(child)
      }),
    remove: (name, recursive) => removeTree(joinPath(path, name), recursive),
    entries: () => Effect.sync(() => collectEntries(nodes, path))
  })

  return {
    root: () => Effect.succeed(directoryNode("")),
    quota: () => Effect.succeed<number | undefined>(undefined)
  }
}
