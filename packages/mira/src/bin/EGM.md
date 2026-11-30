# Published bin

## Overview

`mira-pglite-unlock` is the operator recovery command for a stuck PGlite
data-directory lock. It is built from `src/bin/pglite-unlock.ts` to
`dist/bin/pglite-unlock.js` and declared under `bin` in `package.json`.

## Interface

- `mira-pglite-unlock <dataDir> [--force]` - move `<dataDir>.lock` aside.
  Without `--force`, a live or unfamiliar holder is refused.
- `mira-pglite-unlock --help` - print usage and exit 0.
- Exit codes: 0 moved or help, 1 no lock or refused holder, 2 usage.

## Invariants

- The command never creates a missing data directory.
- It resolves and prints the path it inspected.
- It refuses the current process (`in-process`) even with `--force`.
- `--force` on a live writer is the documented way to get two writers; the help
  text says so.
- The moved artifact is `<dataDir>.lock.stale.<token>.<timestamp>.<random>`.

## Side Effects

- Renames the lock file. It does not open PGlite or the database.
- Prunes `.stale.*` files older than 7 days on a forced move.

## Verification

- `node packages/mira/dist/bin/pglite-unlock.js --help`
- `pnpm --filter @gettersethya/mira exec vitest run tests/bin/pglite-unlock.test.ts`
