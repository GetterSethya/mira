import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"

import plugin from "./oxlint-plugin-strict.ts"

type NodeShape = Record<string, unknown>

interface ReportRecord {
  readonly messageId: string
  readonly data?: unknown
  readonly node: unknown
}

const makeContext = (filename: string) => {
  const reports: Array<ReportRecord> = []
  const context = {
    filename,
    report: (report: ReportRecord) => {
      reports.push(report)
    }
  }
  return { context, reports }
}

const createRule = (name: string, filename = "/repo/packages/mira/src/sample.ts") => {
  const { context, reports } = makeContext(filename)
  const rule = plugin.rules[name]
  const visitors: Record<string, (node: NodeShape) => void> = rule.create(context)
  return { visitors, reports, rule }
}

const importDeclaration = (source: string, names: ReadonlyArray<string>): NodeShape => ({
  type: "ImportDeclaration",
  source: { value: source },
  importKind: "value",
  specifiers: names.map((name) => ({
    type: "ImportSpecifier",
    importKind: "value",
    imported: { type: "Identifier", name },
    local: { type: "Identifier", name }
  }))
})

const identifier = (name: string): NodeShape => ({ type: "Identifier", name })

const member = (object: NodeShape, property: string, computed = false): NodeShape => ({
  type: "MemberExpression",
  object,
  computed,
  property: computed ? { type: "Literal", value: property } : identifier(property)
})

const call = (callee: NodeShape): NodeShape => ({ type: "CallExpression", callee })

const program = (body: ReadonlyArray<NodeShape>): NodeShape => ({ type: "Program", body })

void test("no-promise-chaining rejects Promise members but permits Effect namespaces", () => {
  const { visitors, reports } = createRule("no-promise-chaining")
  visitors.Program(program([importDeclaration("effect", ["Effect"])]))

  visitors.MemberExpression(member(identifier("promise"), "then"))
  visitors.MemberExpression(member(identifier("Effect"), "catch"))
  assert.equal(reports.length, 1)
  assert.equal(reports[0]?.messageId, "promiseChain")
})

void test("no-promise-chaining rejects destructured Promise catch but not destructured Effect catch", () => {
  const { visitors, reports } = createRule("no-promise-chaining")
  visitors.Program(program([importDeclaration("effect", ["Effect"])]))
  const pattern = {
    type: "ObjectPattern",
    properties: [
      {
        type: "Property",
        computed: false,
        key: identifier("catch"),
        value: identifier("catch")
      }
    ]
  }

  visitors.VariableDeclarator({ type: "VariableDeclarator", id: pattern, init: identifier("promise") })
  assert.equal(reports.length, 1)

  visitors.VariableDeclarator({ type: "VariableDeclarator", id: pattern, init: identifier("Effect") })
  assert.equal(reports.length, 1)
})

void test("no-runtime-bridge catches arbitrary runtimes and platform runMain", () => {
  const { visitors, reports } = createRule("no-runtime-bridge")
  visitors.Program(
    program([
      importDeclaration("effect", ["Effect", "Runtime"]),
      importDeclaration("@effect/platform-node", ["NodeRuntime"])
    ])
  )

  visitors.MemberExpression(member(identifier("Effect"), "runPromise"))
  visitors.MemberExpression(member(member(identifier("Runtime"), "defaultRuntime"), "runSync"))
  visitors.MemberExpression(member(identifier("runtimeParameter"), "runFork"))
  visitors.MemberExpression(member(identifier("NodeRuntime"), "runMain"))
  assert.equal(reports.length, 3)
})

void test("no-global-timers catches computed, aliased, global-object, and sequence timers", () => {
  const { visitors, reports } = createRule("no-global-timers")
  visitors.Program(program([]))

  visitors.CallExpression(call(member(identifier("Bun"), "sleep", true)))
  visitors.CallExpression(call(member(identifier("globalThis"), "setTimeout")))
  visitors.VariableDeclarator({
    type: "VariableDeclarator",
    id: identifier("alias"),
    init: identifier("setTimeout")
  })
  visitors.CallExpression(call(identifier("alias")))
  visitors.CallExpression(
    call({
      type: "SequenceExpression",
      expressions: [{ type: "Literal", value: 0 }, identifier("setInterval")]
    })
  )
  visitors.AssignmentExpression({
    type: "AssignmentExpression",
    left: identifier("assignedTimer"),
    right: identifier("setTimeout")
  })
  visitors.CallExpression(call(identifier("assignedTimer")))
  visitors.VariableDeclarator({
    type: "VariableDeclarator",
    id: {
      type: "ObjectPattern",
      properties: [
        {
          type: "Property",
          computed: false,
          key: identifier("setTimeout"),
          value: identifier("destructuredTimer")
        }
      ]
    },
    init: identifier("globalThis")
  })
  visitors.CallExpression(call(identifier("destructuredTimer")))
  visitors.CallExpression(call(member(identifier("Effect"), "sleep")))
  assert.equal(reports.length, 6)
})

void test("no-direct-run-promise allows only boundary modules and catches imports/destructuring", () => {
  const disallowed = createRule("no-direct-run-promise", "/repo/packages/mira/src/browser/client.ts")
  disallowed.visitors.Program(program([importDeclaration("effect", ["Effect"])]))
  disallowed.visitors.MemberExpression(member(identifier("Effect"), "runPromise"))
  disallowed.visitors.MemberExpression(member(identifier("domain"), "runPromise"))
  assert.equal(disallowed.reports.length, 1)

  const pattern = {
    type: "ObjectPattern",
    properties: [
      {
        type: "Property",
        computed: false,
        key: identifier("runPromise"),
        value: identifier("runPromise")
      }
    ]
  }
  disallowed.visitors.VariableDeclarator({ type: "VariableDeclarator", id: pattern, init: identifier("Effect") })
  assert.equal(disallowed.reports.length, 2)

  disallowed.visitors.ImportDeclaration({
    type: "ImportDeclaration",
    source: { value: "effect/Effect" },
    importKind: "value",
    specifiers: [
      {
        type: "ImportSpecifier",
        importKind: "value",
        imported: identifier("runPromise"),
        local: identifier("run")
      }
    ]
  })
  assert.equal(disallowed.reports.length, 3)

  const clientBoundary = createRule("no-direct-run-promise", "/repo/packages/client/src/client/handler.ts")
  assert.equal(clientBoundary.visitors.MemberExpression, undefined)

  const oracleBoundary = createRule(
    "no-direct-run-promise",
    "/repo/packages/mira/tests/storage/file-store.oracle.ts"
  )
  assert.equal(oracleBoundary.visitors.MemberExpression, undefined)

  const scriptBoundary = createRule("no-direct-run-promise", "/repo/scripts/release.ts")
  assert.equal(scriptBoundary.visitors.MemberExpression, undefined)

  const benchmarkBoundary = createRule("no-direct-run-promise", "/repo/apps/benchmarks/src/server.ts")
  assert.equal(benchmarkBoundary.visitors.MemberExpression, undefined)

  const benchmarkTest = createRule("no-direct-run-promise", "/repo/apps/benchmarks/tests/sample.test.ts")
  assert.notEqual(benchmarkTest.visitors.MemberExpression, undefined)

  const packageScript = createRule("no-direct-run-promise", "/repo/packages/mira/scripts/demo.ts")
  assert.notEqual(packageScript.visitors.MemberExpression, undefined)
})

void test("no-empty-try-catch rejects empty try, catch, and finally blocks", () => {
  const { visitors, reports } = createRule("no-empty-try-catch")
  const block = (body: ReadonlyArray<NodeShape>): NodeShape => ({
    type: "BlockStatement",
    body
  })
  const statement: NodeShape = { type: "ExpressionStatement" }

  visitors.TryStatement({
    type: "TryStatement",
    block: block([]),
    handler: { type: "CatchClause", body: block([statement]) },
    finalizer: null
  })
  visitors.TryStatement({
    type: "TryStatement",
    block: block([statement]),
    handler: { type: "CatchClause", body: block([]) },
    finalizer: null
  })
  visitors.TryStatement({
    type: "TryStatement",
    block: block([statement]),
    handler: null,
    finalizer: block([])
  })
  visitors.TryStatement({
    type: "TryStatement",
    block: block([statement]),
    handler: { type: "CatchClause", body: block([statement]) },
    finalizer: block([statement])
  })
  assert.equal(reports.length, 3)
  assert.ok(reports.every((report) => report.messageId === "emptyBlock"))
})

void test("no-run-promise-wrapper rejects runner calls around pipe chains", () => {
  const { visitors, reports } = createRule("no-run-promise-wrapper")
  visitors.Program(program([importDeclaration("effect", ["Effect"])]))
  const callWithArgs = (callee: NodeShape, args: ReadonlyArray<NodeShape>): NodeShape => ({
    type: "CallExpression",
    callee,
    arguments: args
  })
  const pipeCall = (): NodeShape => call(member(identifier("program"), "pipe"))

  visitors.CallExpression(callWithArgs(member(identifier("Effect"), "runPromise"), [pipeCall()]))
  assert.equal(reports.length, 1)

  visitors.CallExpression(callWithArgs(member(identifier("Effect"), "runPromise"), [identifier("program")]))
  assert.equal(reports.length, 1)

  visitors.CallExpression(callWithArgs(member(identifier("Effect"), "runPromiseExit"), [pipeCall()]))
  assert.equal(reports.length, 2)

  const nestedPipe = callWithArgs(member(identifier("Effect"), "scoped"), [pipeCall()])
  visitors.CallExpression(callWithArgs(member(identifier("Effect"), "runPromise"), [nestedPipe]))
  assert.equal(reports.length, 3)

  const alias = createRule("no-run-promise-wrapper")
  alias.visitors.Program(program([importDeclaration("effect/Effect", ["runPromise"])]))
  alias.visitors.CallExpression(callWithArgs(identifier("runPromise"), [pipeCall()]))
  assert.equal(alias.reports.length, 1)
})

void test("no-dynamic-import, no-top-level-await, and no-manual-tag-literal report their targets", () => {
  const dynamic = createRule("no-dynamic-import")
  dynamic.visitors.ImportExpression({ type: "ImportExpression", source: { type: "Literal", value: "./x.js" } })
  assert.equal(dynamic.reports.length, 1)

  const awaitRule = createRule("no-top-level-await")
  awaitRule.visitors.AwaitExpression({ type: "AwaitExpression" })
  assert.equal(awaitRule.reports.length, 1)
  awaitRule.visitors.FunctionDeclaration({ type: "FunctionDeclaration", async: true })
  awaitRule.visitors.AwaitExpression({ type: "AwaitExpression" })
  assert.equal(awaitRule.reports.length, 1)

  const tagRule = createRule("no-manual-tag-literal")
  const signature = (name: string, annotation: NodeShape) => ({
    type: "TSPropertySignature",
    key: identifier(name),
    typeAnnotation: { typeAnnotation: annotation }
  })
  const literal = { type: "TSLiteralType" }
  const union = { type: "TSUnionType", types: [literal, literal] }
  tagRule.visitors.TSPropertySignature(signature("tag", literal))
  tagRule.visitors.TSPropertySignature(signature("tag", union))
  tagRule.visitors.TSPropertySignature(signature("_tag", literal))
  assert.equal(tagRule.reports.length, 2)
})

void test("no-deep-nested-if resets at function boundaries", () => {
  const { visitors, reports } = createRule("no-deep-nested-if")
  const outer = { type: "IfStatement", alternate: null }
  const middle = { type: "IfStatement", alternate: null }
  const inner = { type: "IfStatement", alternate: null }

  visitors.IfStatement(outer)
  visitors.IfStatement(middle)
  visitors.IfStatement(inner)
  visitors["IfStatement:exit"]()
  visitors["IfStatement:exit"]()
  visitors["IfStatement:exit"]()
  assert.equal(reports.length, 1)

  visitors.IfStatement(outer)
  visitors.IfStatement(middle)
  visitors.FunctionDeclaration({ type: "FunctionDeclaration" })
  visitors.IfStatement(inner)
  visitors["IfStatement:exit"]()
  visitors["FunctionDeclaration:exit"]()
  visitors["IfStatement:exit"]()
  visitors["IfStatement:exit"]()
  assert.equal(reports.length, 1)
})

void test("oxlint applies strict rules to an end-to-end fixture", () => {
  const dir = join(process.cwd(), "packages", "mira", "tests", "__strict_rule_fixture__")
  const file = join(dir, "bad.ts")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    file,
    [
      'import { Effect } from "effect"',
      "export const bad = (promise: Promise<number>) => {",
      "  const { runPromise } = Effect",
      "  const { setTimeout: alias } = globalThis",
      "  const { then: chain } = promise",
      "  alias(() => void chain, 1)",
      "  try {} catch {}",
      "  return runPromise(Effect.succeed(1).pipe(Effect.as(2)))",
      "}",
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
    assert.match(output, /strict\(no-promise-chaining\)/)
    assert.match(output, /strict\(no-global-timers\)/)
    assert.match(output, /strict\(no-direct-run-promise\)/)
    assert.match(output, /strict\(no-run-promise-wrapper\)/)
    assert.match(output, /strict\(no-empty-try-catch\)/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
