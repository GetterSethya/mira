# Linting

`pnpm lint` runs Oxlint over the workspace, including package `src`/`tests`
and root scripts. The shared configuration is `.oxlintrc.json`; package scripts
pass it explicitly so each workspace package resolves the same rules.

## Custom rules

`tooling/oxlint-plugin-mira.ts` adds two project rules:

- `mira/no-unnecessary-return-type` flags every explicit return annotation on
  private functions, including arrow functions, and flags primitive and
  `Promise` annotations on exported functions when the body already makes the
  type obvious. It also flags every return annotation on functions marked
  `@internal` and their nested functions. Type predicates are always allowed
  because TypeScript requires the predicate syntax. Public exports with complex
  or named return types stay allowed because the annotation is the API
  contract. Use `// @explicit-return` with a short reason when a private
  function needs its annotation for inference, recursion, or widening.
- `mira/no-unnecessary-comment` flags comments that only restate code, comment
  out code, or carry no information. Comments that explain intent, trade-offs,
  or non-obvious constraints are allowed.

## Strict package policy

`tooling/oxlint-plugin-strict.ts` adds the strict rules enabled in the `.oxlintrc.json` overrides for package `src`/`tests`, root `scripts/**/*.ts`, and `apps/benchmarks`:

- `strict/no-runtime-bridge` rejects sync, fork, callback, and runtime-creation bridges; platform runtime bridges are limited to `packages/mira/src/platforms/**`.
- `strict/no-top-level-await` rejects top-level `await` and `for await`.
- `strict/no-deep-nested-if` reports if statements nested three or more levels deep within a function.
- `strict/no-manual-tag-literal` rejects hand-written literal `tag` type properties; use `_tag`.
- `strict/no-global-timers` rejects `setTimeout`, `setInterval`, `Bun.sleep`, global-object timer calls, aliases, and `node:timers/promises`.
- `strict/no-promise-chaining` rejects `.then()`, `.catch()`, and `.finally()` accesses except on Effect namespace imports. It is enabled globally for all TypeScript and TSX files.
- `strict/no-empty-try-catch` rejects empty `try`, `catch`, and `finally` blocks, including comment-only blocks. It is enabled globally for all TypeScript and TSX files.
- `strict/no-dynamic-import` rejects dynamic `import()` expressions.
- `strict/no-direct-run-promise` allows direct `Effect.runPromise` only in the client SDK Promise boundary modules, platform bootstrap modules, root script and benchmark source entrypoints, and oracle test driver adapters.
- `strict/no-run-promise-wrapper` rejects `Effect.runPromise(effect.pipe(...))` wrappers; add the runner to the end of the pipe chain instead.

## Svelte rules

Oxlint does not parse `.svelte` files, so `tooling/lint-svelte-effects.ts` parses each `.svelte` and `.svelte.ts` script block with the TypeScript AST and enforces these rules as part of `pnpm lint`:

- `svelte/no-async-effect` rejects async functions, `await`, and Promise chaining inside `$effect` and `$effect.pre`. Use `$derived`, TanStack Query, or an explicit event handler for async state instead.
- `svelte/no-manual-async-state` rejects `$state` variables that hand-roll async lifecycle state (`loading`, `pending`, `fetching`, `error`, `success`, `saving`, `submitting`, `deleting`, `adding`, `submitted`, `saved`, `failed`, `busy`, and their `is`/`has`/`was` variants). Use TanStack Query or TanStack Mutation state (`isPending`, `isFetching`, `isError`, `isSuccess`, `data`, `error`) or derive it with `$derived`.
- `svelte/no-empty-try-catch` rejects empty `try`, `catch`, and `finally` blocks in Svelte script blocks, matching the global Oxlint rule.

## Escape hatches

Use a directive comment directly above the function or statement:

```ts
// @explicit-return
function narrowsUnion(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}
```

The same rule also honors Oxlint's standard disable directive:

```ts
// oxlint-disable-next-line mira/no-unnecessary-return-type
function publicHelper(): number {
  return 1
}
```

Use the standard form for every other rule, for example:

```ts
// oxlint-disable-next-line typescript/no-non-null-assertion
const forcedValue = maybeValue!
```

## AGENTS.md coverage

The configuration maps the enforceable TypeScript conventions from
`AGENTS.md`:

- no relative parent imports
- no type assertions (`as` and angle-bracket forms)
- no non-null assertions
- no explicit `any`
- no inferrable variable or parameter type annotations
- no inline `import()` type expressions
- no bare `TODO` / `FIXME` comments
- no `JSON.parse` / `JSON.stringify` in Effect code
- `@ts-expect-error` must include a description

Rules that need semantic knowledge of Effect generators, tagged errors, or
`sql.unsafe` call sites are not represented yet. Add custom rules when the
project is ready to handle their violation baseline.
