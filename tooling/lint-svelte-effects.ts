import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import ts from "typescript"

export interface SvelteViolation {
  readonly file: string
  readonly line: number
  readonly column: number
  readonly rule: string
  readonly message: string
}

const EFFECT_MESSAGE =
  "Do not use async work, await, or Promise chaining inside $effect. Use $derived, TanStack Query, or an explicit event handler for async state."

const emptyBlockMessage = (block: string) =>
  `Do not use an empty ${block} block. Handle the error, rethrow it, or remove the try/catch instead of declaring a block with no code.`

const ASYNC_STATE_NAMES = new Set([
  "adding",
  "busy",
  "deleting",
  "error",
  "failed",
  "fetching",
  "loading",
  "pending",
  "saved",
  "saving",
  "sending",
  "submitted",
  "submitting",
  "success"
])

const skippedDirectories = new Set(["node_modules", "dist", ".svelte-kit", "coverage"])

const countNewlines = (text: string) => {
  let count = 0
  for (const character of text) {
    if (character === "\n") count += 1
  }
  return count
}

const asyncStateBaseName = (name: string) => {
  const stripped = name.replace(/^[#_]/, "").toLowerCase()
  return stripped.replace(/^(?:is|has|was)/, "")
}

const isManualAsyncStateName = (name: string) => ASYNC_STATE_NAMES.has(asyncStateBaseName(name))

const asyncStateMessage = (name: string) =>
  `Do not manage async state with $state (${name}). Use TanStack Query or TanStack Mutation state (isPending, isFetching, isError, isSuccess, data, error) or derive it with $derived.`

const hasAsyncModifier = (node: ts.FunctionLikeDeclaration) =>
  ts
    .getModifiers(node)
    ?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) === true

const isEffectCall = (node: ts.CallExpression) => {
  const callee = node.expression
  if (ts.isIdentifier(callee)) return callee.text === "$effect"
  if (!ts.isPropertyAccessExpression(callee)) return false
  if (!ts.isIdentifier(callee.expression) || callee.expression.text !== "$effect") return false
  return callee.name.text === "pre"
}

const isStateCall = (node: ts.Expression | undefined) => {
  if (node === undefined || !ts.isCallExpression(node)) return false
  const callee = node.expression
  if (ts.isIdentifier(callee)) return callee.text === "$state"
  if (!ts.isPropertyAccessExpression(callee)) return false
  if (!ts.isIdentifier(callee.expression) || callee.expression.text !== "$state") return false
  return callee.name.text === "raw" || callee.name.text === "frozen"
}

const isPromiseChainMember = (node: ts.PropertyAccessExpression) => {
  const name = node.name.text
  if (name !== "then" && name !== "catch" && name !== "finally") return false
  if (ts.isIdentifier(node.expression) && node.expression.text === "Effect") return false
  return true
}

const findAsyncWork = (node: ts.Node): ts.Node | undefined => {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) {
    if (hasAsyncModifier(node)) return node
  }
  if (ts.isAwaitExpression(node)) return node
  if (ts.isPropertyAccessExpression(node) && isPromiseChainMember(node)) return node

  let found: ts.Node | undefined
  ts.forEachChild(node, (child) => {
    if (found !== undefined) return
    found = findAsyncWork(child)
  })
  return found
}

const collectFromSource = (
  file: string,
  source: string,
  lineOffset: number
): ReadonlyArray<SvelteViolation> => {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const violations: Array<SvelteViolation> = []

  const report = (node: ts.Node, rule: string, message: string) => {
    const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    violations.push({
      file,
      line: lineOffset + position.line + 1,
      column: position.character + 1,
      rule,
      message
    })
  }

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isEffectCall(node)) {
      const callback = node.arguments[0]
      if (
        callback !== undefined &&
        (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
      ) {
        const offending = findAsyncWork(callback)
        if (offending !== undefined) report(offending, "no-async-effect", EFFECT_MESSAGE)
      }
    }

    if (ts.isTryStatement(node)) {
      if (node.tryBlock.statements.length === 0) {
        report(node.tryBlock, "no-empty-try-catch", emptyBlockMessage("try"))
      }
      if (node.catchClause !== undefined && node.catchClause.block.statements.length === 0) {
        report(node.catchClause.block, "no-empty-try-catch", emptyBlockMessage("catch"))
      }
      if (node.finallyBlock !== undefined && node.finallyBlock.statements.length === 0) {
        report(node.finallyBlock, "no-empty-try-catch", emptyBlockMessage("finally"))
      }
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      isStateCall(node.initializer) &&
      isManualAsyncStateName(node.name.text)
    ) {
      report(node.name, "no-manual-async-state", asyncStateMessage(node.name.text))
    }

    if (ts.isPropertyDeclaration(node) && isStateCall(node.initializer)) {
      const name =
        ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name) ? node.name.text : undefined
      if (name !== undefined && isManualAsyncStateName(name)) {
        report(node.name, "no-manual-async-state", asyncStateMessage(name))
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return violations
}

export const collectSvelteViolationsInSource = (
  file: string,
  source: string
): ReadonlyArray<SvelteViolation> => {
  if (file.endsWith(".svelte.ts")) return collectFromSource(file, source, 0)

  const violations: Array<SvelteViolation> = []
  const scriptPattern = /<script\b[^>]*>([\s\S]*?)<\/script>/gi
  let match = scriptPattern.exec(source)

  while (match !== null) {
    const script = match[1] ?? ""
    const contentStart = match.index + match[0].indexOf(">") + 1
    const lineOffset = countNewlines(source.slice(0, contentStart))
    violations.push(...collectFromSource(file, script, lineOffset))
    match = scriptPattern.exec(source)
  }

  return violations
}

const collectSvelteFiles = (directory: string, files: Array<string>): void => {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (skippedDirectories.has(entry.name)) continue
      collectSvelteFiles(join(directory, entry.name), files)
      continue
    }
    if (entry.isFile() && (entry.name.endsWith(".svelte") || entry.name.endsWith(".svelte.ts"))) {
      files.push(join(directory, entry.name))
    }
  }
}

const lineFor = (file: string, violation: SvelteViolation) =>
  `${file}:${violation.line}:${violation.column}: error svelte(${violation.rule}): ${violation.message}`

const main = (): void => {
  const root = process.cwd()
  const files: Array<string> = []
  collectSvelteFiles(join(root, "packages"), files)
  collectSvelteFiles(join(root, "apps"), files)

  const violations = files.flatMap((file) =>
    collectSvelteViolationsInSource(file, readFileSync(file, "utf8"))
  )
  for (const violation of violations) {
    console.error(lineFor(resolve(root, violation.file), violation))
  }
  if (violations.length > 0) {
    process.exitCode = 1
  }
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  main()
}
