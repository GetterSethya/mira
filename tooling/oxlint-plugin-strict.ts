/**
 * Local Oxlint rules for the shared strict lint policy.
 */

const bannedRunMembers = [
  "runSync",
  "runSyncExit",
  "runSyncExitWith",
  "runSyncWith",
  "runFork",
  "runForkWith",
  "runCallback",
  "runCallbackWith"
]

const bannedRunSet = new Set(bannedRunMembers)

const moduleMembers = {
  effectRoot: {
    Effect: "effectEffect",
    Runtime: "runtimeModule",
    ManagedRuntime: "managedRuntimeModule"
  },
  platformBunRoot: {
    BunRuntime: "bunRuntime"
  },
  platformNodeRoot: {
    NodeRuntime: "nodeRuntime"
  },
  platformBrowserRoot: {
    BrowserRuntime: "browserRuntime"
  }
}

const bannedByKind = {
  effectRoot: new Set(),
  effectEffect: bannedRunSet,
  runtimeModule: new Set([...bannedRunMembers, "make"]),
  managedRuntimeModule: new Set(["make", ...bannedRunMembers]),
  runtimeValue: bannedRunSet,
  runtimeMaker: new Set(),
  bunRuntime: new Set(["runMain"]),
  nodeRuntime: new Set(["runMain"]),
  browserRuntime: new Set(["runMain"]),
  platformBunRoot: new Set(),
  platformNodeRoot: new Set(),
  platformBrowserRoot: new Set()
}

const kindOfModule = (source) => {
  if (source === "effect") {
    return "effectRoot"
  }
  if (source === "effect/Effect") {
    return "effectEffect"
  }
  if (source === "effect/Runtime") {
    return "runtimeModule"
  }
  if (source === "effect/ManagedRuntime") {
    return "managedRuntimeModule"
  }
  if (source === "@effect/platform-bun") {
    return "platformBunRoot"
  }
  if (source === "@effect/platform-bun/BunRuntime") {
    return "bunRuntime"
  }
  if (source === "@effect/platform-node" || source === "@effect/platform-node-shared") {
    return "platformNodeRoot"
  }
  if (source === "@effect/platform-node/NodeRuntime") {
    return "nodeRuntime"
  }
  if (source === "@effect/platform-browser") {
    return "platformBrowserRoot"
  }
  if (source === "@effect/platform-browser/BrowserRuntime") {
    return "browserRuntime"
  }
  return null
}

const namedKindOf = (moduleKind, importedName) => {
  if (moduleKind === "effectRoot") {
    if (importedName === "Effect") return "effectEffect"
    if (importedName === "Runtime") return "runtimeModule"
    if (importedName === "ManagedRuntime") return "managedRuntimeModule"
    if (importedName === "BunRuntime") return "bunRuntime"
    return null
  }
  if (moduleKind === "platformBunRoot") {
    if (importedName === "BunRuntime") return "bunRuntime"
    return null
  }
  if (moduleKind === "platformNodeRoot") {
    if (importedName === "NodeRuntime") return "nodeRuntime"
    return null
  }
  if (moduleKind === "platformBrowserRoot") {
    if (importedName === "BrowserRuntime") return "browserRuntime"
    return null
  }
  return null
}

const importedIsBanned = (moduleKind, importedName) => {
  if (
    moduleKind === "effectEffect" ||
    moduleKind === "runtimeModule" ||
    moduleKind === "managedRuntimeModule" ||
    moduleKind === "bunRuntime" ||
    moduleKind === "nodeRuntime" ||
    moduleKind === "browserRuntime"
  ) {
    return bannedByKind[moduleKind].has(importedName)
  }
  if (
    moduleKind === "effectRoot" ||
    moduleKind === "platformBunRoot" ||
    moduleKind === "platformNodeRoot" ||
    moduleKind === "platformBrowserRoot"
  ) {
    return bannedRunSet.has(importedName)
  }
  return false
}

const isTypeOnlyImport = (node) => {
  if (node.importKind === "type" || node.importKind === "typeof") {
    return true
  }
  return (
    node.specifiers.length > 0 &&
    node.specifiers.every((specifier) => specifier.importKind === "type" || specifier.importKind === "typeof")
  )
}

const isIndexFile = (context) => {
  const filename = typeof context.filename === "string" ? context.filename : ""
  const normalized = filename.replaceAll("\\", "/")
  return normalized.endsWith("packages/mira/src/index.ts")
}

const unwrapExpression = (node) => {
  let current = node
  while (
    current !== null &&
    current !== undefined &&
    (current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "ChainExpression")
  ) {
    current = current.expression
  }
  return current
}

const staticPropertyName = (node) => {
  if (node.computed) {
    const property = unwrapExpression(node.property)
    if (property === null || property === undefined) {
      return null
    }
    if (property.type === "Literal" && typeof property.value === "string") {
      return property.value
    }
    if (property.type === "TemplateLiteral" && property.expressions.length === 0) {
      const quasi = property.quasis[0]
      return quasi === undefined ? null : (quasi.value.cooked ?? quasi.value.raw)
    }
    return null
  }
  if (node.property.type === "Identifier") {
    return node.property.name
  }
  return null
}

const patternKeyName = (property) => {
  if (property.computed) {
    return staticPropertyName({ computed: true, property: property.key })
  }
  if (property.key.type === "Identifier") {
    return property.key.name
  }
  if (property.key.type === "Literal" && typeof property.key.value === "string") {
    return property.key.value
  }
  return null
}

const noRuntimeBridge = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Effect runtime bridges: runSync/runFork/runCallback, runtime creation, and BunRuntime/NodeRuntime/BrowserRuntime.runMain outside allowed boundaries."
    },
    schema: [],
    messages: {
      noRuntimeBridge:
        "Do not bridge an Effect with a sync or fork runtime method or a runtime creator. Return or yield the Effect instead; use Effect.runPromise only at a Promise-facing API boundary. The only allowed BunRuntime.runMain is in src/index.ts."
    }
  },
  create(context) {
    const scopes = [new Map()]
    let pendingImports = []

    const declare = (name, kind) => {
      scopes[scopes.length - 1].set(name, kind)
    }

    const lookup = (name) => {
      for (let index = scopes.length - 1; index >= 0; index -= 1) {
        const scope = scopes[index]
        if (scope.has(name)) {
          return scope.get(name)
        }
      }
      return null
    }

    const resolveMemberKind = (objectKind, propertyName) => {
      const nested = moduleMembers[objectKind]
      if (nested !== undefined && Object.prototype.hasOwnProperty.call(nested, propertyName)) {
        return nested[propertyName]
      }
      return null
    }

    const kindOf = (node) => {
      const expression = unwrapExpression(node)
      if (expression === null || expression === undefined) {
        return null
      }
      if (expression.type === "Identifier") {
        return lookup(expression.name)
      }
      if (expression.type === "MemberExpression") {
        const objectKind = kindOf(expression.object)
        if (objectKind === null) {
          return null
        }
        const propertyName = staticPropertyName(expression)
        if (propertyName === null) {
          return null
        }
        if ((objectKind === "managedRuntimeModule" || objectKind === "runtimeModule") && propertyName === "make") {
          return "runtimeMaker"
        }
        return resolveMemberKind(objectKind, propertyName)
      }
      if (expression.type === "CallExpression") {
        const callee = unwrapExpression(expression.callee)
        if (callee === null || callee === undefined) {
          return null
        }
        if (callee.type === "Identifier") {
          return lookup(callee.name) === "runtimeMaker" ? "runtimeValue" : null
        }
        if (callee.type !== "MemberExpression") {
          return null
        }
        const objectKind = kindOf(callee.object)
        const propertyName = staticPropertyName(callee)
        if (propertyName !== "make") {
          return null
        }
        if (objectKind === "managedRuntimeModule" || objectKind === "runtimeModule") {
          return "runtimeValue"
        }
        return null
      }
      return null
    }

    const report = (node, messageId = "noRuntimeBridge") => {
      context.report({ node, messageId })
    }

    const shouldReportMember = (kind, member) => {
      if (kind === null) {
        return false
      }
      const banned = bannedByKind[kind]
      if (banned === undefined || !banned.has(member)) {
        return false
      }
      return !(kind === "bunRuntime" && member === "runMain" && isIndexFile(context))
    }

    const importedShouldReport = (moduleKind, importedName) =>
      importedIsBanned(moduleKind, importedName) &&
      !(moduleKind === "bunRuntime" && importedName === "runMain" && isIndexFile(context))

    const nestedKindOf = (kind, member) => {
      if (kind === null) {
        return null
      }
      if ((kind === "managedRuntimeModule" || kind === "runtimeModule") && member === "make") {
        return "runtimeMaker"
      }
      return resolveMemberKind(kind, member)
    }

    const reportMember = (node) => {
      const propertyName = staticPropertyName(node)
      if (propertyName !== null && bannedRunSet.has(propertyName)) {
        report(node)
        return
      }
      const objectKind = kindOf(node.object)
      if (shouldReportMember(objectKind, propertyName)) {
        report(node)
      }
    }

    const trackPattern = (pattern, initKind) => {
      if (pattern.type === "Identifier") {
        if (initKind !== null) {
          declare(pattern.name, initKind)
        }
        return
      }
      if (pattern.type === "ObjectPattern") {
        for (const property of pattern.properties) {
          trackObjectProperty(property, initKind)
        }
        return
      }
      if (pattern.type === "AssignmentPattern") {
        trackPattern(pattern.left, initKind)
        return
      }
      if (pattern.type === "RestElement") {
        trackPattern(pattern.argument, initKind)
      }
    }

    const trackObjectProperty = (property, initKind) => {
      if (property.type !== "Property") {
        return
      }
      const propertyName = patternKeyName(property)
      if (propertyName === null) {
        return
      }
      if (shouldReportMember(initKind, propertyName)) {
        report(property)
      }
      trackPattern(property.value, nestedKindOf(initKind, propertyName))
    }

    const collectImports = (programNode) => {
      const list = []
      for (const statement of programNode.body) {
        if (statement.type === "ImportDeclaration") {
          list.push(statement)
        }
      }
      return list
    }

    const registerSpecifier = (specifier, moduleKind) => {
      if (specifier.type === "ImportNamespaceSpecifier") {
        declare(specifier.local.name, moduleKind)
        return
      }
      if (specifier.type !== "ImportSpecifier") {
        return
      }
      const imported =
        specifier.imported.type === "Identifier" ? specifier.imported.name : String(specifier.imported.value)
      if (importedShouldReport(moduleKind, imported)) {
        report(specifier)
      }
      const exact = namedKindOf(moduleKind, imported)
      if (exact !== null) {
        declare(specifier.local.name, exact)
        return
      }
      if (imported === "make" && (moduleKind === "managedRuntimeModule" || moduleKind === "runtimeModule")) {
        declare(specifier.local.name, "runtimeMaker")
      }
    }

    const registerImports = (declarations) => {
      for (const declaration of declarations) {
        if (isTypeOnlyImport(declaration)) {
          continue
        }
        const moduleKind = kindOfModule(declaration.source.value)
        if (moduleKind === null) {
          continue
        }
        for (const specifier of declaration.specifiers) {
          registerSpecifier(specifier, moduleKind)
        }
      }
    }

    return {
      Program(node) {
        pendingImports = collectImports(node)
        registerImports(pendingImports)
      },
      BlockStatement() {
        scopes.push(new Map())
      },
      "BlockStatement:exit"() {
        scopes.pop()
      },
      FunctionDeclaration(node) {
        scopes.push(new Map())
        for (const param of node.params) {
          if (param.type === "Identifier") {
            scopes[scopes.length - 1].set(param.name, null)
          }
        }
      },
      "FunctionDeclaration:exit"() {
        scopes.pop()
      },
      FunctionExpression(node) {
        scopes.push(new Map())
        for (const param of node.params) {
          if (param.type === "Identifier") {
            scopes[scopes.length - 1].set(param.name, null)
          }
        }
      },
      "FunctionExpression:exit"() {
        scopes.pop()
      },
      ArrowFunctionExpression(node) {
        scopes.push(new Map())
        for (const param of node.params) {
          if (param.type === "Identifier") {
            scopes[scopes.length - 1].set(param.name, null)
          }
        }
      },
      "ArrowFunctionExpression:exit"() {
        scopes.pop()
      },
      ImportDeclaration(node) {
        if (pendingImports.includes(node)) {
          return
        }
        if (isTypeOnlyImport(node)) {
          return
        }
        const moduleKind = kindOfModule(node.source.value)
        if (moduleKind === null) {
          return
        }
        for (const specifier of node.specifiers) {
          registerSpecifier(specifier, moduleKind)
        }
      },
      VariableDeclarator(node) {
        const initKind = kindOf(node.init)
        if (node.id.type === "Identifier") {
          if (initKind !== null) {
            declare(node.id.name, initKind)
          }
          return
        }
        trackPattern(node.id, initKind)
      },
      AssignmentExpression(node) {
        if (node.left.type !== "Identifier") {
          return
        }
        const valueKind = kindOf(node.right)
        if (valueKind !== null) {
          declare(node.left.name, valueKind)
        }
      },
      MemberExpression(node) {
        reportMember(node)
      }
    }
  }
}

const noTopLevelAwait = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow await and for await outside an async function; use Effect."
    },
    schema: [],
    messages: {
      topLevelAwait:
        "Do not use top-level await or for await. Return or yield an Effect instead; top-level await is only permitted inside an async function, which is also banned."
    }
  },
  create(context) {
    const functionStack = []
    const insideAsyncFunction = () => functionStack.some((isAsync) => isAsync)
    const enterFunction = (node) => {
      functionStack.push(node.async === true)
    }
    const exitFunction = () => {
      functionStack.pop()
    }
    return {
      FunctionDeclaration: enterFunction,
      "FunctionDeclaration:exit": exitFunction,
      FunctionExpression: enterFunction,
      "FunctionExpression:exit": exitFunction,
      ArrowFunctionExpression: enterFunction,
      "ArrowFunctionExpression:exit": exitFunction,
      AwaitExpression(node) {
        if (!insideAsyncFunction()) {
          context.report({ node, messageId: "topLevelAwait" })
        }
      },
      ForOfStatement(node) {
        if (node.await === true && !insideAsyncFunction()) {
          context.report({ node, messageId: "topLevelAwait" })
        }
      }
    }
  }
}

const maxIfDepth = 3

const isLiteralUnionAnnotation = (node) => {
  if (node === null || node === undefined) return false
  if (node.type === "TSLiteralType") return true
  if (node.type === "TSUnionType") return node.types.some(isLiteralUnionAnnotation)
  if (node.type === "TSParenthesizedType") return isLiteralUnionAnnotation(node.typeAnnotation)
  return false
}

const noManualTagLiteral = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow hand-written literal tag properties; use Schema.TaggedStruct with _tag."
    },
    schema: [],
    messages: {
      manualTag:
        "Do not hand-write a literal `tag` on a domain type. Use Schema.TaggedStruct with `_tag` and construct with `.make(...)`, or a Schema.TaggedClass."
    }
  },
  create(context) {
    return {
      TSPropertySignature(node) {
        const key = node.key
        const name = key.type === "Identifier" ? key.name : key.type === "Literal" ? key.value : undefined
        if (name !== "tag") return
        const annotation = node.typeAnnotation?.typeAnnotation
        if (!isLiteralUnionAnnotation(annotation)) return
        context.report({ node, messageId: "manualTag" })
      }
    }
  }
}

const promiseChainMembers = new Set(["then", "catch", "finally"])

const effectNamespacesOf = (programNode) => {
  const names = new Set()
  for (const statement of programNode.body) {
    if (statement.type !== "ImportDeclaration") continue
    const source = statement.source.value
    if (typeof source !== "string") continue
    if (source !== "effect" && !source.startsWith("effect/")) continue
    for (const specifier of statement.specifiers) {
      if (specifier.local !== undefined && specifier.local !== null) {
        names.add(specifier.local.name)
      }
    }
  }
  return names
}

const noDynamicImport = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow dynamic import() and lazy imports; use static imports only."
    },
    schema: [],
    messages: {
      dynamicImport:
        "Do not use dynamic import() or lazy imports. Use a static import at the module boundary, even when that requires changing the package dependency or entrypoint contract."
    }
  },
  create(context) {
    return {
      ImportExpression(node) {
        context.report({ node, messageId: "dynamicImport" })
      }
    }
  }
}

const noPromiseChaining = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow Promise .then(), .catch(), and .finally() chaining; write Effect control flow instead."
    },
    schema: [],
    messages: {
      promiseChain:
        "Do not chain promises with .{{member}}(). Write the control flow as an Effect with Effect.gen, Effect.match, Effect.catchAll, or another Effect combinator, and use a boundary runner only where allowed."
    }
  },
  create(context) {
    let effectNamespaces = new Set()
    const isEffectNamespace = (object) =>
      object !== null &&
      object !== undefined &&
      object.type === "Identifier" &&
      effectNamespaces.has(object.name)
    const reportPattern = (node) => {
      for (const property of node.properties) {
        if (property.type !== "Property") continue
        const member = patternKeyName(property)
        if (member === null || !promiseChainMembers.has(member)) continue
        context.report({ node: property, messageId: "promiseChain", data: { member } })
      }
    }
    return {
      Program(node) {
        effectNamespaces = effectNamespacesOf(node)
      },
      MemberExpression(node) {
        const member = staticPropertyName(node)
        if (member === null || !promiseChainMembers.has(member)) return
        if (isEffectNamespace(unwrapExpression(node.object))) return
        context.report({ node, messageId: "promiseChain", data: { member } })
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern") return
        if (isEffectNamespace(node.init)) return
        reportPattern(node.id)
      },
      AssignmentExpression(node) {
        if (node.left.type !== "ObjectPattern") return
        if (isEffectNamespace(node.right)) return
        reportPattern(node.left)
      }
    }
  }
}

const directRunPromiseMembers = new Set([
  "runPromise",
  "runPromiseExit",
  "runPromiseWith",
  "runPromiseExitWith"
])

const isRootScriptBoundary = (filename: string) =>
  filename.includes("/scripts/") &&
  !filename.includes("/packages/") &&
  !filename.includes("/apps/") &&
  !filename.includes("/tooling/")

const isBenchmarkBoundary = (filename: string) =>
  filename.includes("/apps/benchmarks/src/")

const isAllowedRunPromiseBoundary = (context) => {
  const filename = typeof context.filename === "string" ? context.filename.replaceAll("\\", "/") : ""
  return (
    filename.includes("packages/client/src/client/handler.ts") ||
    filename.includes("packages/client/src/client/auth.ts") ||
    filename.includes("packages/mira/src/platforms/") ||
    isRootScriptBoundary(filename) ||
    isBenchmarkBoundary(filename) ||
    (filename.includes("packages/mira/tests/") && filename.endsWith(".oracle.ts")) ||
    (filename.includes("packages/collection/tests/") && filename.endsWith(".oracle.ts"))
  )
}

const noDirectRunPromise = {
  meta: {
    type: "problem",
    docs: {
      description: "Allow direct Effect.runPromise only in the client SDK Promise boundary and oracle driver adapters."
    },
    schema: [],
    messages: {
      directRunPromise:
        "Do not call or destructure {{member}}. Return or yield the Effect; direct Effect.runPromise is allowed only in the client SDK Promise boundary modules, platform bootstrap modules, and oracle test driver adapters."
    }
  },
  create(context) {
    if (isAllowedRunPromiseBoundary(context)) return {}
    let effectNamespaces = new Set()
    const isEffectNamespace = (node) => {
      const expression = unwrapExpression(node)
      return (
        expression !== null &&
        expression !== undefined &&
        expression.type === "Identifier" &&
        effectNamespaces.has(expression.name)
      )
    }
    const reportPattern = (pattern) => {
      for (const property of pattern.properties) {
        if (property.type !== "Property") continue
        const member = patternKeyName(property)
        if (member === null || !directRunPromiseMembers.has(member)) continue
        context.report({ node: property, messageId: "directRunPromise", data: { member } })
      }
    }
    return {
      Program(node) {
        effectNamespaces = effectNamespacesOf(node)
      },
      ImportDeclaration(node) {
        if (isTypeOnlyImport(node)) return
        if (node.source.value !== "effect" && node.source.value !== "effect/Effect") return
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") continue
          const importedName =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : String(specifier.imported.value)
          if (!directRunPromiseMembers.has(importedName)) continue
          context.report({
            node: specifier,
            messageId: "directRunPromise",
            data: { member: importedName }
          })
        }
      },
      MemberExpression(node) {
        const member = staticPropertyName(node)
        if (member === null || !directRunPromiseMembers.has(member)) return
        if (!isEffectNamespace(node.object)) return
        context.report({ node, messageId: "directRunPromise", data: { member } })
      },
      VariableDeclarator(node) {
        if (node.id.type === "ObjectPattern") {
          if (isEffectNamespace(node.init)) reportPattern(node.id)
          return
        }
        if (node.id.type === "Identifier" && isEffectNamespace(node.init)) {
          effectNamespaces.add(node.id.name)
        }
      },
      AssignmentExpression(node) {
        if (node.left.type === "ObjectPattern") {
          if (isEffectNamespace(node.right)) reportPattern(node.left)
          return
        }
        if (node.left.type === "Identifier" && isEffectNamespace(node.right)) {
          effectNamespaces.add(node.left.name)
        }
      }
    }
  }
}

const directRunPromiseNamesOf = (programNode) => {
  const names = new Set()
  for (const statement of programNode.body) {
    if (statement.type !== "ImportDeclaration") continue
    if (isTypeOnlyImport(statement)) continue
    const source = statement.source.value
    if (source !== "effect" && source !== "effect/Effect") continue
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier") continue
      const imported =
        specifier.imported.type === "Identifier"
          ? specifier.imported.name
          : String(specifier.imported.value)
      if (directRunPromiseMembers.has(imported)) names.add(specifier.local.name)
    }
  }
  return names
}

const noEmptyTryCatch = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject empty try, catch, and finally blocks; both the try body and the catch handler must do real work."
    },
    schema: [],
    messages: {
      emptyBlock:
        "Do not use an empty {{block}} block. Handle the error, rethrow it, or remove the try/catch instead of declaring a block with no code."
    }
  },
  create(context) {
    const reportIfEmpty = (node, block) => {
      if (node === null || node === undefined) return
      if (!Array.isArray(node.body) || node.body.length > 0) return
      context.report({ node, messageId: "emptyBlock", data: { block } })
    }
    return {
      TryStatement(node) {
        reportIfEmpty(node.block, "try")
        if (node.handler !== null && node.handler !== undefined) {
          reportIfEmpty(node.handler.body, "catch")
        }
        reportIfEmpty(node.finalizer, "finally")
      }
    }
  }
}

const noRunPromiseWrapper = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow wrapping a piped Effect in Effect.runPromise(...) or another runner; add the runner to the pipe chain instead."
    },
    schema: [],
    messages: {
      runPromiseWrapper:
        "Do not wrap a piped Effect in {{member}}(). Add {{member}} to the end of the pipe chain: effect.pipe(..., {{member}})."
    }
  },
  create(context) {
    let effectNamespaces = new Set()
    let runPromiseNames = new Set()
    const isEffectNamespace = (node) => {
      const expression = unwrapExpression(node)
      return (
        expression !== null &&
        expression !== undefined &&
        expression.type === "Identifier" &&
        effectNamespaces.has(expression.name)
      )
    }
    const runPromiseMemberOf = (node) => {
      const expression = unwrapExpression(node)
      if (expression === null || expression === undefined) return null
      if (expression.type === "Identifier" && runPromiseNames.has(expression.name)) {
        return expression.name
      }
      if (expression.type !== "MemberExpression") return null
      const member = staticPropertyName(expression)
      if (member === null || !directRunPromiseMembers.has(member)) return null
      return isEffectNamespace(expression.object) ? member : null
    }
    const containsPipeCall = (node) => {
      const expression = unwrapExpression(node)
      if (expression === null || expression === undefined || expression.type !== "CallExpression") {
        return false
      }
      const callee = unwrapExpression(expression.callee)
      if (
        callee !== null &&
        callee !== undefined &&
        callee.type === "MemberExpression" &&
        staticPropertyName(callee) === "pipe"
      ) {
        return true
      }
      return (expression.arguments ?? []).some((argument) => containsPipeCall(argument))
    }
    const reportIfWrapped = (node, member) => {
      if (!containsPipeCall(node.arguments[0])) return
      context.report({ node, messageId: "runPromiseWrapper", data: { member } })
    }
    const trackPattern = (pattern, init) => {
      if (pattern.type === "Identifier") {
        const initValue = unwrapExpression(init)
        if (
          initValue !== null &&
          initValue !== undefined &&
          initValue.type === "Identifier" &&
          effectNamespaces.has(initValue.name)
        ) {
          effectNamespaces.add(pattern.name)
          return
        }
        const member = runPromiseMemberOf(init)
        if (member !== null) runPromiseNames.add(pattern.name)
        return
      }
      if (pattern.type !== "ObjectPattern" || !isEffectNamespace(init)) return
      for (const property of pattern.properties) {
        if (property.type !== "Property") continue
        const member = patternKeyName(property)
        if (member === null || !directRunPromiseMembers.has(member)) continue
        const value = unwrapExpression(property.value)
        if (value !== null && value !== undefined && value.type === "Identifier") {
          runPromiseNames.add(value.name)
        }
      }
    }
    return {
      Program(node) {
        effectNamespaces = effectNamespacesOf(node)
        runPromiseNames = directRunPromiseNamesOf(node)
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee)
        if (callee === null || callee === undefined) return
        if (callee.type === "MemberExpression") {
          const member = runPromiseMemberOf(callee)
          if (member !== null) reportIfWrapped(node, member)
          return
        }
        if (callee.type === "Identifier") {
          const member = runPromiseMemberOf(callee)
          if (member !== null) reportIfWrapped(node, member)
        }
      },
      VariableDeclarator(node) {
        trackPattern(node.id, node.init)
      },
      AssignmentExpression(node) {
        if (node.left.type !== "Identifier") return
        const right = unwrapExpression(node.right)
        if (
          right !== null &&
          right !== undefined &&
          right.type === "Identifier" &&
          effectNamespaces.has(right.name)
        ) {
          effectNamespaces.add(node.left.name)
          return
        }
        const member = runPromiseMemberOf(node.right)
        if (member !== null) runPromiseNames.add(node.left.name)
      }
    }
  }
}

const noDeepNestedIf = {
  meta: {
    type: "problem",
    docs: {
      description: "Report if statements nested three or more levels deep; prefer Match for branching logic."
    },
    schema: [],
    messages: {
      deepIf:
        "This if is nested {{depth}} levels deep. Flatten the guards, extract a function, or use Match on the discriminated value."
    }
  },
  create(context) {
    const stacks = [[]]
    const enterFunction = () => {
      stacks.push([])
    }
    const exitFunction = () => {
      stacks.pop()
    }
    return {
      FunctionDeclaration: enterFunction,
      "FunctionDeclaration:exit": exitFunction,
      FunctionExpression: enterFunction,
      "FunctionExpression:exit": exitFunction,
      ArrowFunctionExpression: enterFunction,
      "ArrowFunctionExpression:exit": exitFunction,
      IfStatement(node) {
        const stack = stacks[stacks.length - 1]
        const parent = stack.at(-1)
        const isElseIf = parent !== undefined && parent.node.alternate === node
        const depth = (parent === undefined ? 0 : parent.depth) + (isElseIf ? 0 : 1)
        if (depth >= maxIfDepth) {
          context.report({ node, messageId: "deepIf", data: { depth: String(depth) } })
        }
        stack.push({ node, depth })
      },
      "IfStatement:exit"() {
        stacks[stacks.length - 1].pop()
      }
    }
  }
}

const bannedTimers = new Set(["setTimeout", "setInterval"])
const globalObjects = new Set(["globalThis", "window", "global", "self"])
const timerModule = "node:timers/promises"

const noGlobalTimers = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow setTimeout, setInterval, and Bun.sleep; use Effect.sleep, Schedule, or TestClock."
    },
    schema: [],
    messages: {
      globalTimer:
        "Do not use {{name}}. This project is Effect end to end: use Effect.sleep or Schedule in code, and TestClock in tests so time is virtual."
    }
  },
  create(context) {
    let timerAliases = new Set()
    const report = (node, name) => {
      context.report({ node, messageId: "globalTimer", data: { name } })
    }
    const timerName = (value) => {
      const expression = unwrapExpression(value)
      if (expression === null || expression === undefined) return null
      if (expression.type === "Identifier" && (bannedTimers.has(expression.name) || timerAliases.has(expression.name))) {
        return expression.name
      }
      if (expression.type === "SequenceExpression" && expression.expressions.length > 0) {
        return timerName(expression.expressions[expression.expressions.length - 1])
      }
      return null
    }
    const globalTimerName = (node) => {
      if (node.type !== "MemberExpression") return null
      const property = staticPropertyName(node)
      if (property === null || !bannedTimers.has(property)) return null
      const object = unwrapExpression(node.object)
      if (object !== null && object !== undefined && object.type === "Identifier" && globalObjects.has(object.name)) {
        return `${object.name}.${property}`
      }
      return null
    }
    const bunSleepName = (node) => {
      if (node.type !== "MemberExpression") return null
      if (staticPropertyName(node) !== "sleep") return null
      const object = unwrapExpression(node.object)
      if (object !== null && object !== undefined && object.type === "Identifier" && object.name === "Bun") {
        return "Bun.sleep"
      }
      return null
    }
    const timerValueName = (value) => {
      const expression = unwrapExpression(value)
      if (expression === null || expression === undefined) return null
      const direct = timerName(expression)
      if (direct !== null) return direct
      if (expression.type === "MemberExpression") {
        return globalTimerName(expression) ?? bunSleepName(expression)
      }
      return null
    }
    const trackDestructuredTimers = (pattern, init) => {
      const expression = unwrapExpression(init)
      if (expression === null || expression === undefined || expression.type !== "Identifier") return
      const isGlobal = globalObjects.has(expression.name)
      const isBun = expression.name === "Bun"
      if (!isGlobal && !isBun) return
      for (const property of pattern.properties) {
        if (property.type !== "Property") continue
        const key = patternKeyName(property)
        if (key === null) continue
        if (!(bannedTimers.has(key) || (isBun && key === "sleep"))) continue
        const value = unwrapExpression(property.value)
        if (value !== null && value !== undefined && value.type === "Identifier") {
          timerAliases.add(value.name)
        }
      }
    }
    return {
      Program() {
        timerAliases = new Set()
      },
      VariableDeclarator(node) {
        if (node.id.type === "ObjectPattern") {
          trackDestructuredTimers(node.id, node.init)
          return
        }
        if (node.id.type !== "Identifier") return
        const initName = timerValueName(node.init)
        if (initName !== null) timerAliases.add(node.id.name)
      },
      AssignmentExpression(node) {
        if (node.left.type === "ObjectPattern") {
          trackDestructuredTimers(node.left, node.right)
          return
        }
        if (node.left.type !== "Identifier") return
        if (timerValueName(node.right) !== null) timerAliases.add(node.left.name)
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee)
        const name = timerName(callee)
        if (name !== null) {
          report(node, name)
          return
        }
        if (callee.type !== "MemberExpression") return
        const globalName = globalTimerName(callee)
        if (globalName !== null) {
          report(node, globalName)
          return
        }
        const property = staticPropertyName(callee)
        const object = unwrapExpression(callee.object)
        if (
          property === "sleep" &&
          object !== null &&
          object !== undefined &&
          object.type === "Identifier" &&
          object.name === "Bun"
        ) {
          report(node, "Bun.sleep")
          return
        }
      },
      ImportExpression(node) {
        if (node.source.type === "Literal" && node.source.value === "bun") {
          report(node, "Bun.sleep via dynamic import")
        }
      },
      ImportDeclaration(node) {
        if (node.source.value === timerModule) {
          report(node, timerModule)
        }
      }
    }
  }
}

const plugin = {
  meta: { name: "strict" },
  rules: {
    "no-runtime-bridge": noRuntimeBridge,
    "no-top-level-await": noTopLevelAwait,
    "no-deep-nested-if": noDeepNestedIf,
    "no-manual-tag-literal": noManualTagLiteral,
    "no-global-timers": noGlobalTimers,
    "no-promise-chaining": noPromiseChaining,
    "no-dynamic-import": noDynamicImport,
    "no-direct-run-promise": noDirectRunPromise,
    "no-run-promise-wrapper": noRunPromiseWrapper,
    "no-empty-try-catch": noEmptyTryCatch
  }
}

export default plugin
