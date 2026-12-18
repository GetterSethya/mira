import assert from "node:assert/strict"
import test from "node:test"

import { collectSvelteViolationsInSource } from "./lint-svelte-effects.ts"

const wrapScript = (script: string) => `<script lang="ts">\n${script}\n</script>\n`

void test("lint-svelte-effects reports async work inside $effect", () => {
  const violations = collectSvelteViolationsInSource(
    "/repo/example.svelte",
    wrapScript(
      [
        "$effect(() => {",
        "  const load = async () => {",
        "    await highlight(code)",
        "  }",
        "  void load()",
        "})"
      ].join("\n")
    )
  )
  assert.equal(violations.length, 1)
  assert.equal(violations[0]?.rule, "no-async-effect")
  assert.equal(violations[0]?.line, 3)
  assert.match(violations[0]?.message ?? "", /Do not use async work/)
})

void test("lint-svelte-effects reports async callbacks and promise chains in $effect", () => {
  const asyncCallback = collectSvelteViolationsInSource(
    "/repo/example.svelte",
    wrapScript("$effect(async () => { await load() })")
  )
  assert.equal(asyncCallback.length, 1)

  const promiseChain = collectSvelteViolationsInSource(
    "/repo/example.svelte",
    wrapScript("$effect(() => { void tick().then(() => focus()) })")
  )
  assert.equal(promiseChain.length, 1)

  const preEffect = collectSvelteViolationsInSource(
    "/repo/example.svelte",
    wrapScript("$effect.pre(() => { void Promise.resolve().then(() => focus()) })")
  )
  assert.equal(preEffect.length, 1)
})

void test("lint-svelte-effects allows synchronous DOM effects and Effect catch", () => {
  const violations = collectSvelteViolationsInSource(
    "/repo/example.svelte",
    wrapScript(
      [
        "$effect(() => {",
        "  if (editing === null) return",
        "  popoverEl?.querySelector('input')?.focus()",
        "})",
        "$effect(() => {",
        "  Effect.catch(() => Effect.void)",
        "})"
      ].join("\n")
    )
  )
  assert.equal(violations.length, 0)
})

void test("lint-svelte-effects rejects manual async lifecycle state", () => {
  const violations = collectSvelteViolationsInSource(
    "/repo/example.svelte",
    wrapScript(
      [
        "let loading = $state(false)",
        "let isLoading = $state(false)",
        "let error = $state('')",
        "let submitted = $state(false)",
        "let saved = $state(false)",
        "let results = $state<Array<string>>([])"
      ].join("\n")
    )
  )
  assert.equal(violations.length, 5)
  assert.ok(violations.every((violation) => violation.rule === "no-manual-async-state"))
})

void test("lint-svelte-effects allows query state, derived state, and regular component state", () => {
  const violations = collectSvelteViolationsInSource(
    "/repo/example.svelte",
    wrapScript(
      [
        "const highlightQuery = createQuery(() => ({ queryKey: ['x'], queryFn: () => load() }))",
        "const loading = $derived(highlightQuery.isLoading)",
        "const error = $derived(highlightQuery.isError)",
        "let open = $state(false)",
        "let progress = $state<number | null>(null)",
        "let results = $state<Array<string>>([])"
      ].join("\n")
    )
  )
  assert.equal(violations.length, 0)
})

void test("lint-svelte-effects rejects empty try, catch, and finally blocks", () => {
  const violations = collectSvelteViolationsInSource(
    "/repo/example.svelte",
    wrapScript(
      [
        "try {",
        "  // comment-only try",
        "} catch {",
        "  // comment-only catch",
        "} finally {",
        "  // comment-only finally",
        "}"
      ].join("\n")
    )
  )
  assert.equal(violations.length, 3)
  assert.ok(violations.every((violation) => violation.rule === "no-empty-try-catch"))
})

void test("lint-svelte-effects scans .svelte.ts modules for manual async state", () => {
  const violations = collectSvelteViolationsInSource(
    "/repo/store.svelte.ts",
    ["export class Store {", "  isLoading = $state(false)", "}"].join("\n")
  )
  assert.equal(violations.length, 1)
  assert.equal(violations[0]?.rule, "no-manual-async-state")
})
