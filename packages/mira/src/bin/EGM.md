# Published bins

## Overview

`mira-pglite-unlock` is the operator recovery command for a stuck PGlite
data-directory lock. It is built from `src/bin/pglite-unlock.ts` to
`dist/bin/pglite-unlock.js` and declared under `bin` in `package.json`.

`mira-pglite-backup` is the offline backup, verify, restore, and version
command. It is built from `src/bin/pglite-backup.ts` and calls the tested core
in `src/databases/pglite-backup.ts`.

## Interface

- `mira-pglite-unlock <dataDir> [--force]` - move `<dataDir>.lock` aside.
  Without `--force`, a live or unfamiliar holder is refused.
- `mira-pglite-unlock --help` - print usage and exit 0.
- Exit codes: 0 moved or help, 1 no lock or refused holder, 2 usage.

## Backup CLI

- `mira-pglite-backup backup <dataDir> <outputFile>` - offline dump with a
  checksummed sidecar. It verifies the temp dump by loading it before publish.
- `mira-pglite-backup verify <dumpFile>` - checksum, size, version, and a
  staging load.
- `mira-pglite-backup restore <dumpFile> <dataDir>` - staged, locked, journaled
  restore. `--replace` is required for an existing marked target.
- `mira-pglite-backup restore --resume <dataDir>` - finish or roll back a
  crashed swap. `--cleanup-previous` removes the retained previous directory.
- `mira-pglite-backup version <dataDir>` - print engine, Mira, `PG_VERSION`, and
  marker versions without creating a directory.
- Exit codes: 0 success or help, 1 refusal or runtime failure, 2 usage.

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
- `node packages/mira/dist/bin/pglite-backup.js --help`
- `pnpm --filter @gettersethya/mira exec vitest run tests/bin/pglite-unlock.test.ts tests/bin/pglite-backup.test.ts --no-file-parallelism`
- `pnpm pack:smoke`
