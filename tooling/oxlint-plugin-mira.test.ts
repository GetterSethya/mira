import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"

import plugin from "./oxlint-plugin-mira.ts"

type NodeShape = Record<string, unknown>

interface ReportRecord {
  readonly messageId: string
  readonly node: unknown
}

const makeContext = (comments: ReadonlyArray<string> = []) => {
  const reports: Array<ReportRecord> = []
  const context = {
    sourceCode: {
      getCommentsBefore: () => comments.map((value) => ({ value }))
    },
    report: (report: ReportRecord) => {
      reports.push(report)
    }
  }
  return { context, reports }
}

const createRule = (comments: ReadonlyArray<string> = []) => {
  const { context, reports } = makeContext(comments)
  const rule = plugin.rules["no-unnecessary-return-type"]
  const visitors = rule.create(context)
  return { visitors, reports }
}

const identifier = (name: string) => ({ type: "Identifier", name })

const returnType = (typeAnnotation: NodeShape) => ({
  type: "TSTypeAnnotation",
  typeAnnotation
})

const promiseType = () => ({
  type: "TSTypeReference",
  typeName: identifier("Promise"),
  typeArguments: null
})

const arrow = (
  annotation: NodeShape,
  body: NodeShape,
  parent?: NodeShape
) => ({
  type: "ArrowFunctionExpression",
  returnType: returnType(annotation),
  body,
  parent
})

const callBody: NodeShape = { type: "CallExpression" }

const singleReturnBody: NodeShape = {
  type: "BlockStatement",
  body: [{ type: "ReturnStatement" }]
}

const multiStatementBody: NodeShape = {
  type: "BlockStatement",
  body: [{ type: "ReturnStatement" }, { type: "ExpressionStatement" }]
}

void test("no-unnecessary-return-type reports Promise annotations on internal arrows", () => {
  const { visitors, reports } = createRule()
  visitors.ArrowFunctionExpression(arrow(promiseType(), callBody))
  assert.equal(reports.length, 1)
  assert.equal(reports[0]?.messageId, "unnecessary")
})

void test("no-unnecessary-return-type reports Promise annotations and exported simple annotations", () => {
  const { visitors, reports } = createRule()
  visitors.ArrowFunctionExpression(arrow(promiseType(), singleReturnBody))
  assert.equal(reports.length, 1)

  visitors.ArrowFunctionExpression(arrow(promiseType(), multiStatementBody))
  assert.equal(reports.length, 2)

  const exportedDeclaration = {
    type: "FunctionDeclaration",
    returnType: returnType(promiseType()),
    body: singleReturnBody,
    parent: { type: "ExportNamedDeclaration" }
  }
  visitors.FunctionDeclaration(exportedDeclaration)
  assert.equal(reports.length, 3)

  const exportedArrow = arrow(promiseType(), callBody, {
    type: "VariableDeclarator",
    parent: {
      type: "VariableDeclaration",
      parent: { type: "ExportNamedDeclaration" }
    }
  })
  visitors.ArrowFunctionExpression(exportedArrow)
  assert.equal(reports.length, 4)
})

void test("no-unnecessary-return-type reports @internal exports with named types and complex bodies", () => {
  const named = {
    type: "TSTypeReference",
    typeName: identifier("BrowserAuth"),
    typeArguments: null
  }
  const internal = createRule(["* @internal Use the public factory instead."])
  internal.visitors.FunctionDeclaration({
    type: "FunctionDeclaration",
    returnType: returnType(named),
    body: multiStatementBody,
    parent: { type: "ExportNamedDeclaration" }
  })
  assert.equal(internal.reports.length, 1)

  const escaped = createRule(["* @internal", "@explicit-return"])
  escaped.visitors.FunctionDeclaration({
    type: "FunctionDeclaration",
    returnType: returnType(named),
    body: multiStatementBody,
    parent: { type: "ExportNamedDeclaration" }
  })
  assert.equal(escaped.reports.length, 0)
})

void test("no-unnecessary-return-type propagates @internal to nested functions", () => {
  const internal = createRule(["* @internal"])
  const wrapper = {
    type: "FunctionDeclaration",
    returnType: null,
    body: multiStatementBody,
    parent: { type: "ExportNamedDeclaration" }
  }
  const nested = {
    type: "ArrowFunctionExpression",
    returnType: returnType({ type: "TSVoidKeyword" }),
    body: multiStatementBody,
    parent: wrapper
  }
  internal.visitors.FunctionDeclaration(wrapper)
  internal.visitors.ArrowFunctionExpression(nested)
  assert.equal(internal.reports.length, 1)
})

void test("no-unnecessary-return-type keeps escapes and non-inferable public annotations", () => {
  const escaped = createRule(["@explicit-return"])
  escaped.visitors.ArrowFunctionExpression(arrow(promiseType(), callBody))
  assert.equal(escaped.reports.length, 0)

  const effectType: NodeShape = {
    type: "TSTypeReference",
    typeName: identifier("Effect"),
    typeArguments: null
  }
  const nonInferable = createRule()
  nonInferable.visitors.ArrowFunctionExpression(
    arrow(effectType, callBody, { type: "ExportNamedDeclaration" })
  )
  assert.equal(nonInferable.reports.length, 0)

  const predicate = createRule()
  predicate.visitors.FunctionDeclaration({
    type: "FunctionDeclaration",
    returnType: returnType({ type: "TSTypePredicate" }),
    body: singleReturnBody,
    parent: null
  })
  assert.equal(predicate.reports.length, 0)
})

void test("no-unnecessary-return-type reports named returns on private function declarations", () => {
  const { visitors, reports } = createRule()
  const named = {
    type: "TSTypeReference",
    typeName: identifier("Effect"),
    typeArguments: null
  }
  visitors.FunctionDeclaration({
    type: "FunctionDeclaration",
    returnType: returnType(named),
    body: singleReturnBody,
    parent: null
  })
  assert.equal(reports.length, 1)

  visitors.FunctionDeclaration({
    type: "FunctionDeclaration",
    returnType: returnType({
      type: "TSUnionType",
      types: [{ type: "TSNumberKeyword" }, { type: "TSNullKeyword" }]
    }),
    body: multiStatementBody,
    parent: null
  })
  assert.equal(reports.length, 2)

  visitors.ArrowFunctionExpression(
    arrow({ type: "TSTypeLiteral", members: [] }, multiStatementBody)
  )
  assert.equal(reports.length, 3)

  visitors.ArrowFunctionExpression(
    arrow(
      {
        type: "TSUnionType",
        types: [{ type: "TSNumberKeyword" }, { type: "TSUndefinedKeyword" }]
      },
      multiStatementBody
    )
  )
  assert.equal(reports.length, 4)

  visitors.ArrowFunctionExpression(arrow(named, multiStatementBody))
  assert.equal(reports.length, 5)
})

void test("no-unnecessary-return-type still reports primitive annotations", () => {
  const { visitors, reports } = createRule()
  visitors.ArrowFunctionExpression(
    arrow({ type: "TSBooleanKeyword" }, callBody)
  )
  assert.equal(reports.length, 1)
  assert.equal(reports[0]?.messageId, "unnecessary")
})

void test("oxlint applies no-unnecessary-return-type to exported and @internal annotations", () => {
  const dir = join(process.cwd(), "tooling", "__mira_rule_fixture__")
  const file = join(dir, "sample.ts")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    file,
    [
      "const internal = (): Promise<boolean> => Promise.resolve(true)",
      "export const publicApi = (): Promise<boolean> => Promise.resolve(true)",
      "export const publicNamed = (): Set<string> => new Set()",
      "/** @internal Use the public factory instead. */",
      "export const internalNamed = (): Set<string> => new Set()",
      "/** @internal */",
      "export const internalFactory = () => {",
      "  const nested = (): boolean => { const value = true; return value }",
      "  return nested",
      "}",
      "function privateNamed(): Set<string> { return new Set() }",
      "function privateMulti(): number | null { const value: number | null = null; return value }",
      "const privateArrow = (): { readonly flag?: boolean } => ({})",
      "const privateNamedArrow = (): Set<string> => new Set()",
      "const privatePrimitive = (): number | undefined => { const value: number | undefined = 1; return value }",
      "export const publicObject = { method: (): Set<string> => new Set() }",
      "function isNamed(value: unknown): value is Set<string> { return value instanceof Set }",
      "// @explicit-return",
      "const necessary = (): Promise<boolean> => Promise.resolve(true)",
      "export const use = () => [internal, publicApi, publicNamed, internalNamed, internalFactory, privateNamed, privateMulti, privateArrow, privateNamedArrow, privatePrimitive, publicObject, isNamed, necessary]",
      ""
    ].join("\n")
  )
  try {
    const command = process.platform === "win32" ? "pnpm.cmd" : "pnpm"
    const result = spawnSync(
      command,
      ["exec", "effect-tsgo", "oxlint", "-c", ".oxlintrc.json", "--format", "default", file],
      { cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32" }
    )
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`
    assert.notEqual(result.status, 0)
    assert.equal((output.match(/mira\(no-unnecessary-return-type\)/g) ?? []).length, 9)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
