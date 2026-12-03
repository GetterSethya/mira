# Verify the SQLite table rebuild on OPFS

- **Issue:** [#89](https://github.com/GetterSethya/mira/issues/89), sub-issue of [#32](https://github.com/GetterSethya/mira/issues/32)
- **Author:** GetterSethya
- **Date:** 2026-12-02
- **Status:** Accepted; council round 1 mean 91.7 (92 / 92 / 91)
- **Reviewers:** Goldfish design 93, Goldfish implementation readiness 95, council 91.7

## The Problem

S2b proved that the two-worker OPFS topology persists rows across a reload, but it
used raw SQL. It did not run Mira's migrator. The SQLite dialect has only one path
for changing an existing column's type, nullability, or default: rebuild the table
through a scratch table. That path is tested on Node SQLite and on file-backed
SQLite, but not through the WASM/OPFS driver in a browser.

The gap matters because the rebuild is not a single statement. It creates a scratch
table, copies rows, drops the original, recreates it, copies rows back, restores the
`sqlite_sequence` high-water mark for autoincrement tables, drops the scratch table,
and recreates every index. If OPFS or the WASM driver handles any of those steps
differently, the browser backend can lose rows or leave the database in a broken
state on the next boot. A verification that only checks a raw `CREATE TABLE` does
not cover that.

The issue asks for one end-to-end scenario:

1. Create a collection in OPFS and insert rows.
2. Change a column so the SQLite dialect takes the rebuild path.
3. Boot again with `migrations: { allowDestructive: true }`.
4. List the rows.
5. Confirm rows, indexes, and views survive.
6. Confirm the OPFS journal mode is still `delete`.
7. Confirm a failed rebuild rolls back and leaves the previous table intact.

## Goals

- Run the real `createBrowserApp` boot and migrator against OPFS, not raw SQL.
- Force a real `alterColumn` step so `sqliteDialect.translatePlan` rebuilds the table.
- Prove rows, indexes, views, the autoincrement high-water mark, and scratch-table
  cleanup survive the rebuild.
- Prove the journal mode stays `delete` after the rebuild.
- Prove a failing rebuild rolls back and the previous table still lists.
- Keep the check permanent and run it in the existing `Browser smoke` CI job.
- Record the spike evidence under `.egm/` and publish the result in the browser docs.

## Non-Goals

- No new public database API, diagnostics route, or SQL endpoint in `@gettersethya/mira`.
- No OPFS file storage or file routes. That is #90.
- No eviction marker or Reset flow. That is #92.
- No change to the rebuild SQL unless the verification exposes a real defect.
- No multi-tab, Firefox, or Safari coverage.
- No benchmark of rebuild time at large row counts.

## Decisions

- **Permanent automated check.** Add a Playwright script to `apps/example-browser`
  and run it before the existing smoke step in the `Browser smoke` workflow.
- **Query-param schema versions.** The example request worker selects a collection
  set from a `schema` query parameter only when `verify=1`: `v1`, `v2`, or `broken`.
  The SQLite worker accepts a `db` query parameter so the verification uses its own
  OPFS database and does not disturb the demo data.
- **Separate database for the rollback case.** The v1 -> v2 success path and the
  v1 -> broken -> v1 rollback path use different OPFS databases. Starting the broken
  boot at v1 is what forces a real rebuild before the unique index fails.
- **Real view collection.** Add a `published_items` view over the rebuilt table and
  assert it lists after the rebuild. Do not only inspect `sqlite_master`.
- **Policy check for journal mode.** Read `PRAGMA journal_mode` before and after the
  rebuild, but describe it as a browser-pragma-policy guard, not a property the
  rebuild changes.
- **Sequence and scratch probes.** Read `sqlite_sequence` and the scratch-table prefix
  through view collections. The sequence check inserts a post-rebuild row; the scratch
  check proves the rebuild cleans up and the failed rebuild rolls back.
- **Fix only defects exposed by S1 to S4.** A contained defect gets a fix and a
  regression test here. A larger change becomes a follow-up.
- **No product diagnostics surface.** Journal mode, index shape, sequence, and scratch
  state are exposed through read-only verification view collections, not a new route.

## Technical Plan

### Topology

```text
Playwright (Node)
  -> static server on an ephemeral port
  -> Chrome page ?verify=1&schema=v1&db=verify-rebuild-<id>
       -> page creates request worker with ?verify=1&schema=v1
       -> page creates SQLite worker with ?db=verify-rebuild-<id>
       -> OPFS database verify-rebuild-<id>.sqlite3
       -> page exposes window.__miraVerify.request(path, init)
  -> Playwright drives create/list calls through that API
  -> page reloads with schema=v2 on the same database (successful rebuild)
  -> page opens schema=v1 on verify-<id>-broken, seeds two duplicate titles,
     then reloads schema=broken on that database (failed rebuild), then v1 again
```

The normal demo path stays unchanged. `schema` is absent, so the request worker
uses the existing `[Users, Posts]` set and `allowDestructive: false`. The normal
smoke test keeps using the default database name.

### Schema versions

All three verification versions use the same collection names so the stored schema
row is diffed into an `alterColumn` step.

`rebuild_items` v1:

- `title`: text, required, indexed.
- `note`: text, optional.

`rebuild_items` v2:

- `title`: text, required, indexed (unchanged).
- `note`: integer, optional (text to integer type change).

The type change produces an `alterColumn` step. The verification inserts the text
note `"42"`, a `NULL` note, and a third row, then deletes the third row. The rebuild
copies the two survivors into the `INTEGER` column, so the v2 list returns the number
`42` and a `NULL`. The deleted row leaves the `sqlite_sequence` high-water at 3 while
the surviving maximum is 2; the post-rebuild insert must use 4. `column_probe` reports
the new `INTEGER` type. The indexed `title` proves indexes are recreated.

`rebuild_items` broken:

- `title`: text, required, unique.
- `note`: integer, optional.

The broken version keeps the text-to-integer change on `note`, so the rebuild runs,
and adds a unique index on `title`. The verification seeds a second OPFS database at
v1 with two rows that share a title, then boots the broken set on that database. The
rebuild's `CREATE UNIQUE INDEX` fails inside the rebuild, the migrator transaction
rolls back, and the boot fails. The next v1 boot on the same database proves the old
table, index, view, sequence high-water mark, and `TEXT` column survive.

### View collections

Seven read-only view collections are added only for the verification schemas:

- `published_items` reads `id`, `seqId`, and `title` from `rebuild_items`. It proves
  a view over the rebuilt table still lists. The list API hides `seqId` from
  non-admin responses, so the title is asserted here and `sequence_probe` carries the
  high-water check.
- `journal_probe` reads `journal_mode` from `pragma_journal_mode` and synthesizes
  `id` and `seqId`. It proves the OPFS connection still reports `delete` after the
  rebuild. This is a connection-policy check, not a property the rebuild changes.
- `index_probe` reads `name` and `"unique"` from `pragma_index_list('rebuild_items')`.
  It proves the index exists after the rebuild.
- `column_probe` reads `name`, `type`, `"notnull"`, and `dflt_value` from
  `pragma_table_info('rebuild_items')`. It proves the physical column changed and
  the old rows were copied.
- `sequence_probe` reads `seq` from `sqlite_sequence` for `rebuild_items`. It proves
  the autoincrement high-water mark survives a gap: three rows are inserted, the
  highest is deleted, the rebuild runs, and the next insert uses 4, not the deleted 3.
- `scratch_probe` counts `sqlite_master` names with the `_mira_rebuild_*` prefix. It
  proves the rebuild drops its scratch table and the failed rebuild rolls the scratch
  table back.
- `stored_schema_probe` reads `_collections` for `rebuild_items` and extracts
  `properties.note.type`. It proves the stored metadata commits on v2 and stays on the
  v1 JSON Schema type (`string`) after the failed rebuild, so a metadata write outside
  the transaction cannot pass.

The table-valued `pragma_*` functions work in a view on the SQLite version bundled
with the WASM driver. A local check confirmed `pragma_journal_mode` and
`pragma_index_list` in a view.

### Page verification hook

`page.ts` already owns the client and the fetch wrapper. When `verify=1`:

- It sets `window.__miraVerify` with `ready` and a `request(path, init)` method.
- `request` waits for the boot promise, calls the client fetch without a bearer
  token, and returns `{ status, body }`.
- The normal `listPosts(true)` call after boot is skipped, because the verification
  schemas do not define `posts`.

This hook lives in the example app, not in the library. The page bundle still does
not import any SQLite module, so the existing page-bundle leak gate stays valid.

### Verification script

`scripts/verify-rebuild.ts` starts the existing static server on an ephemeral port,
launches Chrome with `playwright-core`, and uses two unique database names per run. It
performs these steps:

1. Open `?verify=1&schema=v1&db=verify-<id>`.
2. Wait for `Ready (OPFS)`.
3. Create three `rebuild_items` rows with the same title. One has the text note
   `"42"`, one omits `note` so the stored value is `NULL`, and one has the text note
   `"7"`. Delete the third row so the high-water mark is 3 but the maximum surviving
   `seqId` is 2.
4. Read `rebuild_items` and assert two rows, one text note, and one null note.
5. Read `journal_probe` and assert `journal_mode === "delete"`.
6. Read `index_probe` and assert the title index exists and is non-unique.
7. Read `column_probe` and assert `note.type === "TEXT"`.
8. Read `stored_schema_probe` and assert the stored JSON Schema note type is `string`.
9. Read `published_items` and assert two rows with the expected title.
10. Read `sequence_probe` and assert the high-water mark is 3.
11. Read `scratch_probe` and assert no rebuild scratch table is left.
12. Close the client, reload with `schema=v2` on the same database, and wait for
    `Ready (OPFS)`.
13. Read `rebuild_items` and assert two rows, the number `42`, and one null note.
14. Read `journal_probe` and assert one row with `delete`.
15. Read `index_probe` and assert the title index still exists and is non-unique.
16. Read `column_probe` and assert `note.type === "INTEGER"`.
17. Read `stored_schema_probe` and assert the stored JSON Schema note type is
    `integer`.
18. Read `published_items` and assert two rows with the expected title.
19. Read `sequence_probe` and assert the high-water mark is still 3.
20. Read `scratch_probe` and assert no scratch table is left.
21. Create a fourth row, close the client, reload v2, and assert the high-water mark
    is 4 and the view lists 3. The gap proves the rebuild preserved the sequence
    instead of letting the copy reset it to the surviving max. The reload is needed
    because a write nukes the written collection's list cache, not a view's list
    cache.
22. Open `?verify=1&schema=v1&db=verify-<id>-broken` and seed two duplicate titles
    with the same note shapes.
23. Close the client, reload with `schema=broken` on that database; assert
    `Boot failed` with `UNIQUE constraint failed: rebuild_items.title`, and that it
    failed in under 15 seconds, so a 20-second ready timeout cannot stand in for the
    rebuild failure.
24. Close the client, reload with `schema=v1` on that database, and assert two rows,
    the text note and null note, the non-unique title index, the view, `note.type ===
    "TEXT"`, the stored schema note type `string`, the high-water mark 2, and no
    scratch table.

Every assertion failure exits non-zero with the step name and the observed value.

### Demo database guard

The page passes `verify=1` and `schema` to the request worker only in verification
mode. It also replaces a missing, malformed, or demo `db` name with a `verify-*`
database name when verification is on, and uses a database-derived Web Lock name. An
unknown `schema` maps to `verify-manual` for the derived name, and the request worker
falls back to the normal demo set with `allowDestructive: false`. A manual
`?verify=1&schema=v2` therefore cannot open the demo database, and `?schema=v2` alone
is ignored. If the SQLite worker receives a malformed `db` directly, it uses
`verify-invalid`, never the demo database. Concurrent coexistence with an open demo
tab is not tested; the derived lock is a test-harness exception, not a supported
multi-app mode.

### CI

Add a step to `.github/workflows/browser-smoke.yml`:

```text
- name: Verify OPFS table rebuild
  run: pnpm --filter mira-example-browser verify:rebuild
```

The job already builds collection, client, mira, and the example, and Chrome is
already installed on the runner. The new step reuses that build.

### Docs and changelog

- `apps/example-browser/README.md`: document the schema/db parameters and the
  verification command.
- `apps/landing/src/lib/docs/content/browser.md`: replace the "covered by #89"
  limit row with the verified statement and the run command.
- `CHANGELOG.md`: add the verification entry under Unreleased.

## Alternatives Considered

### Raw SQL in a standalone page

Rejected because S2b already did that. Raw SQL does not exercise the migrator, the
stored schema diff, the `_migrations` table, or the app boot path.

### A test-only diagnostics route in the library

Rejected because it adds public surface for a test. The `pragma_*` view collections
already expose the needed read-only facts through the normal collection API.

### Two prebuilt request-worker bundles

Rejected because it duplicates the worker build and makes the schema versions easy
to drift. One worker that reads a query parameter keeps one bundle and one code path.

### A separate verification app

Rejected because the example already owns the static server, the OPFS worker
topology, and the Playwright setup. A second app adds build and CI cost without
covering a different path.

### A synthetic failing layer instead of a failing rebuild

Rejected because it would not prove SQLite rollback. The unique-index collision runs
inside the real migration transaction and exercises the real rollback.

## Detailed Implementation Plan

### `packages/mira/src/browser/worker.ts`

- Add a small `errorText` helper that walks the error cause chain and reports the
  deepest message. The SQLite driver wraps the constraint text three levels down, so
  the boot error now says `UNIQUE constraint failed: rebuild_items.title` instead of
  the generic `Failed to execute statement`.
- Use the helper in the request-worker boot catch and the SQLite-worker catch.
- Keep `errorTag` unchanged.

### `packages/mira/tests/browser/worker-boot-error.test.ts`

- New test: a fake `WorkerScope` and a `createApp` that throws a nested `SqlError`
  with a `ConstraintError` cause. Assert the posted boot error carries the deepest
  message. This covers the cause-chain walker without exporting it.

### `apps/example-browser/src/collections.ts`

- Add `RebuildItemsV1`, `RebuildItemsV2`, and `RebuildItemsBroken` base collections.
- Add `PublishedItems`, `JournalProbe`, `IndexProbe`, `ColumnProbe`,
  `SequenceProbe`, `ScratchProbe`, and `StoredSchemaProbe` view collections.
- Add public list/view rules for the views and public list/view/create rules for
  `rebuild_items`. One rule binding per collection name is enough because all
  versions share the name.
- Keep `Users`, `Posts`, and their rules unchanged.

### `apps/example-browser/src/request-worker.ts`

- Read `schema` and `verify` from `self.location.search`.
- Select `[Users, Posts]` for the default path and the verification set for `v1`,
  `v2`, and `broken` only when `verify=1`.
- Set `allowDestructive: true` only for `v2` and `broken`.
- Pass the matching rules.

### `apps/example-browser/src/sqlite-worker.ts`

- Read `db` from `self.location.search` and use it as `dbName`.
- Default to `example-browser.sqlite3` only when `db` is absent, so the normal demo
  and smoke are unchanged.
- If `db` is present but does not match the simple name pattern, use
  `verify-invalid` instead of the demo database. The request worker may have selected
  a destructive verification schema, so a bad name must fail away from the demo.
  This is a local demo guard, not a security boundary.

### `apps/example-browser/src/page.ts`

- Read `verify` and `schema` from the page URL.
- Pass `verify=1` and `schema` to the request worker only in verification mode.
- Append `db` to the SQLite worker URL when present.
- In verification mode, replace a missing, malformed, or demo `db` name with a
  `verify-*` name, so verification cannot touch the demo database.
- In verification mode, derive the Web Lock name from the verification database, so
  the check does not collide with an open demo tab on the default lock.
- Set `window.__miraVerify` when `verify=1`, including `request` and `dispose`.
- Skip the normal `listPosts(true)` call in verification mode.
- Keep the existing UI, auth, telemetry, and disposal behavior for the demo path.

### `apps/example-browser/scripts/serve.ts`

- Support `port: 0` and report the bound port, so the verification script does not
  collide with the smoke test on 4173.

### `apps/example-browser/scripts/verify-rebuild.ts`

- New Playwright script with the 24 steps above.
- Reuse `startStaticServer({ port: 0 })`.
- Await `window.__miraVerify.dispose()` before every navigation, so the old SQLite
  worker releases the OPFS access handle before the next boot.
- Use two unique `db` values per run: one for v1 -> v2, one for v1 -> broken -> v1.
- Print one `PASS` line and close the browser and server in `finally`.

### `apps/example-browser/scripts/build.ts`

- No new entry point is needed. The existing three entries cover the verification
  path because the schema and database are selected at runtime.

### `apps/example-browser/package.json`

- Add `"verify:rebuild": "node scripts/verify-rebuild.ts"`.

### `.github/workflows/browser-smoke.yml`

- Add the `Verify OPFS table rebuild` step before the smoke step, so the new check
  reports even if the older smoke fails.

### `apps/example-browser/README.md`

- Document the `schema` and `db` query parameters.
- Document `pnpm --filter mira-example-browser verify:rebuild`.
- List the assertions: rows, index, view, sequence, journal mode, and rollback.

### `apps/landing/src/lib/docs/content/browser.md`

- Replace the #89 limit row with the verified behavior and the OPFS journal mode
  statement.
- Keep #92 and #90 as open limits.

### `CHANGELOG.md`

- Add a `### Added` or `### Changed` entry for the OPFS rebuild verification.

### Evidence

- Write `.egm/browser-89-rebuild-2026-12-02/spikes/S1.md` through `S4.md` for the
  four checks: rebuild, views/journal mode, rollback, and CI wiring.
- Include the Chrome version, the observed probe rows, and the exact commands.

## Acceptance Mapping

| Acceptance criterion | Evidence |
|---|---|
| Create a collection in OPFS, insert rows, change a column, boot again, list the rows | `verify-rebuild.ts` steps 1 to 13 |
| Row count survives | steps 4 and 13 |
| Indexes survive | steps 6 and 15 |
| Views survive | steps 9 and 18 |
| Autoincrement high-water mark survives a gap and advances | steps 10, 19, and 21 |
| Scratch table is removed and rolled back | steps 11, 20, and 24 |
| Stored schema commits on v2 and stays v1 after the failure | steps 8, 17, and 24 |
| OPFS journal mode is still `delete` after the rebuild | steps 5 and 14 |
| A failed rebuild rolls back and leaves the previous table intact | steps 22 to 24 |

## Discovery Outside This Scope

The spike found that `Field.text({ default: "x" })` and `Field.integer({ default: 0 })`
did not write `default` into the collection schema. At the time, only `Field.boolean`
did. The docs already promise defaults for text and integer fields. That was a
collection serializer defect, not an OPFS defect. It was not fixed here because it
changes schema output for every app that uses those defaults and deserved its own
tests and release note. The verification uses a column type change instead. The
serializer defect was fixed in
[#94](https://github.com/GetterSethya/mira/issues/94).

## Risks and Limits

- **WASM driver behavior can differ from Node SQLite.** The spike runs first; if the
  rebuild fails on OPFS, the result is recorded and a contained fix is attempted.
- **The `pragma_*` table-valued functions must exist in the bundled SQLite.** The
  spike confirms this. If a function is missing, the fallback is a narrow test-only
  SQLite worker probe, not a public route.
- **A failed boot can leave telemetry rows unflushed.** The verification database is
  separate and disposable, so this does not affect demo data.
- **The journal mode assertion is a policy check.** It confirms the OPFS connection
  still reports `delete` after the rebuild. The rebuild does not change the journal
  mode; the acceptance asks for the post-rebuild value.
- The failed-boot status is now specific: `UNIQUE constraint failed:
  rebuild_items.title`. The worker walks the error cause chain, so a preflight or
  unrelated boot failure cannot masquerade as the rebuild failure. The recovery boot
  also asserts the recovered column is still `TEXT`, the notes are unchanged, the
  index is non-unique, the stored schema is still `string`, and the sequence
  high-water mark is unchanged, so it is the v1 table, not the v2 table.
- **The high-water check uses a gap.** Three rows are inserted, the highest is
  deleted, and the rebuild runs. The surviving max is 2 while `sqlite_sequence` is 3;
  the next insert must be 4. This distinguishes the sequence move from a copy that
  merely resets the sequence to the surviving max.
- **View list caches are not invalidated by writes to their source table.** The
  post-insert sequence check reloads the page before it reads the probe views. This
  is existing cache behavior, not a rebuild defect. A future cache change could make
  the reload unnecessary.
- **Unique database names accumulate in OPFS.** Each run is small (a few rows) and
  the browser quota is large. Cleanup is intentionally out of scope; a Reset flow is
  #92.
- **The verification does not measure rebuild time.** It is a correctness check.
- **One browser and one origin.** Chromium only, matching the browser slice.

## Open Questions

None. The decisions above settle the rollback database and order, the sequence and
scratch probes, the journal-mode framing, and the verification-database isolation.
The only pending item is the first CI run of the new step.
