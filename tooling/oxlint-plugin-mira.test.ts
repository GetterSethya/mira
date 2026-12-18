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

const identifier = (name: string): NodeShape => ({ type: "Identifier", name })

const returnType = (typeAnnotation: NodeShape): NodeShape => ({
  type: "TSTypeAnnotation",
  typeAnnotation
})

const promiseType = (): NodeShape => ({
  type: "TSTypeReference",
  typeName: identifier("Promise"),
  typeArguments: null
})

const arrow = (
  annotation: NodeShape,
  body: NodeShape,
  parent?: NodeShape
): NodeShape => ({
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

void test("no-unnecessary-return-type reports simple Promise blocks and skips complex or exported functions", () => {
  const { visitors, reports } = createRule()
  visitors.ArrowFunctionExpression(arrow(promiseType(), singleReturnBody))
  assert.equal(reports.length, 1)

  visitors.ArrowFunctionExpression(arrow(promiseType(), multiStatementBody))
  assert.equal(reports.length, 1)

  const exportedDeclaration = {
    type: "FunctionDeclaration",
    returnType: returnType(promiseType()),
    body: singleReturnBody,
    parent: { type: "ExportNamedDeclaration" }
  }
  visitors.FunctionDeclaration(exportedDeclaration)
  assert.equal(reports.length, 1)

  const exportedArrow = arrow(promiseType(), callBody, {
    type: "VariableDeclarator",
    parent: {
      type: "VariableDeclaration",
      parent: { type: "ExportNamedDeclaration" }
    }
  })
  visitors.ArrowFunctionExpression(exportedArrow)
  assert.equal(reports.length, 1)
})

void test("no-unnecessary-return-type keeps escapes and non-inferable annotations", () => {
  const escaped = createRule(["@explicit-return"])
  escaped.visitors.ArrowFunctionExpression(arrow(promiseType(), callBody))
  assert.equal(escaped.reports.length, 0)

  const effectType: NodeShape = {
    type: "TSTypeReference",
    typeName: identifier("Effect"),
    typeArguments: null
  }
  const nonInferable = createRule()
  nonInferable.visitors.ArrowFunctionExpression(arrow(effectType, callBody))
  assert.equal(nonInferable.reports.length, 0)
})

void test("no-unnecessary-return-type still reports primitive annotations", () => {
  const { visitors, reports } = createRule()
  visitors.ArrowFunctionExpression(
    arrow({ type: "TSBooleanKeyword" }, callBody)
  )
  assert.equal(reports.length, 1)
  assert.equal(reports[0]?.messageId, "unnecessary")
})

void test("oxlint applies no-unnecessary-return-type to Promise annotations", () => {
  const dir = join(process.cwd(), "tooling", "__mira_rule_fixture__")
  const file = join(dir, "sample.ts")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    file,
    [
      "const internal = (): Promise<boolean> => Promise.resolve(true)",
      "export const publicApi = (): Promise<boolean> => Promise.resolve(true)",
      "// @explicit-return",
      "const necessary = (): Promise<boolean> => Promise.resolve(true)",
      "export const use = () => [internal, publicApi, necessary]",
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
    assert.equal((output.match(/mira\(no-unnecessary-return-type\)/g) ?? []).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
