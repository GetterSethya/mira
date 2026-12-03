# Materialize declared defaults in create responses

- **Issue:** [#97](https://github.com/GetterSethya/mira/issues/97), a follow-up from [#94](https://github.com/GetterSethya/mira/issues/94)
- **Author:** GetterSethya
- **Date:** 2026-12-03
- **Status:** Accepted; council round 1 mean 93.3 (93 / 94 / 93)
- **Decision owner:** Author
- **Reviewers:** Goldfish design 90, Goldfish implementation readiness 95, council 93.3
- **Supersedes in part:** the #94 non-goal "Do not apply defaults in application code" and #94 Alternative C

--------------------------------------------------------------------------------

## Overview

A collection field can declare a `default`. After #94 the serializer writes that
default into the collection JSON Schema and the migrator gives the physical
column the same default. A create that omits the field therefore stores the
default in the database, but the create response does not contain it, because
`Repository.create` returns the record it built from the caller payload instead
of reading the stored row. A later `view` or `list` shows the value.

This design makes create and bulk-create responses include declared defaults by
writing those defaults into the inserted row after validation, rule checks, and
credential checks. The response echoes the values Mira writes; it does not
re-read the row. That removes the application-layer disagreement without an
extra read. A trigger or an external writer can still change the stored row
after the insert, and a later view shows that change. Rules still evaluate the
caller payload, so rule enforcement does not change.

## Relationship to #94

#94 made the serializer carry literal defaults and deliberately rejected
applying defaults in the collection service (its non-goal and Alternative C).
That kept the database default as the only mechanism, but it left the create
response without the value. #97 supersedes those two parts: the schema remains
the source of truth, and the service now writes the same declared default into
the insert so the response does not need a re-read. The serializer, migrator, and
physical column default remain as #94 designed them.

## The Problem

The create path in `packages/mira/src/collection-service/collection-service.ts`
does this:

1. `prepareCreate` validates the payload with the input schema, evaluates the
   create rule, enforces credentials, hashes the password, and encodes the row.
2. `insertPrepared` calls `repo.create`, decodes the returned record, and strips
   hidden fields for non-admin callers.
3. `packages/mira/src/repository/repository.ts` builds
   `{ ...data, id, created, updated }`, inserts that object, and returns it.

The input schema marks a field with a default as optional, but it does not fill
the default. The insert object therefore has no key for the field. The database
applies its column default, but the response cannot show a value that was never
read back. The same gap exists for every literal-capable kind, and it predates
#94 for boolean fields.

Three consequences follow:

1. A client that creates a record and uses the response sees a different shape
   from a client that creates and then views the record.
2. Bulk create returns the same incomplete records.
3. The behavior contradicts the user-facing documentation, which says a default
   applies when a create omits the field.

## Goals

- Return every declared scalar literal default the serializer renders in a create
  response for a field the caller omitted.
- Return the same values from bulk create.
- Write the same values that the response echoes. The insert writes the default;
  the create does not re-read the row.
- Include auth system defaults that are not generated, such as
  `emailVerified: false`.
- Never materialize a password default. Defaults are applied after hashing, so a
  password default would write plaintext.
- Keep explicit caller values, including `null`, authoritative.
- Keep create-rule, credential, hook, hidden-field, and admin semantics
  unchanged.
- Avoid an extra database round trip per create, including batched and bulk
  creates.
- Work on every backend through the existing encoder and dialect boundary.

## Non-Goals

- No change to the serializer or migrator. #94 already carries the default into
  the schema and the column.
- No support for `json` or `seqId` defaults. Those remain unsupported by design.
- No re-read of values changed by database triggers or by defaults applied
  outside Mira. A later view shows those.
- No change to update semantics. Defaults apply on create only.
- No change to raw SQL inserts. The physical column default still covers those.
- No change to direct `Repository.create` callers. The behavior lives in
  `CollectionService.prepareCreate`; a plugin that calls the repository directly
  still gets the input record.
- No repair of historical rows or physical column defaults that already store a
  boolean as text. This change is create-write only.
- No new validation of default length, range, format, or relation targets.
- No definition-time failure for an unrecognized or scalar-mismatched default.
  Those are out of contract and are skipped, matching the serializer.

## Open Questions

None. The decisions the review raised are recorded here:

| Decision | Choice | Rationale |
|---|---|---|
| Auth system defaults | In scope | `emailVerified` has `default: false` and is not generated; omitting it produced the same create/view mismatch. |
| Password defaults | Skipped | Defaults run after hashing; materializing a password here would write plaintext. The supported auth builder cannot define one. |
| Explicit `undefined` | Treated as absent | Effect Schema can keep the key with `undefined`; the helper fills it so the insert and response do not store `NULL` for a defaulted field. |
| Unrecognized or scalar-mismatched defaults | Out of contract, skipped with a startup warning | The serializer does not emit them; the service logs the skipped field names so the mismatch is visible. Definition-time validation is future work. |
| Null on an `x-system` property | Skipped | System columns are `NOT NULL` even when not required; a null default would fail at the column. |
| Cross-dialect evidence | SQLite, PGlite, and MySQL/MariaDB e2e | The MySQL bulk test and the shared PostgreSQL/PGlite HTTP harness assert the response and a raw SELECT; both ran locally. |
| Direct `Repository.create` callers | Unchanged | The public collection service owns the create contract; the repository stays schema-agnostic. |

## Critical User Journeys (CUJs)

### CUJ 1: Create with omitted defaults

- **Given**: A collection with `note: Field.text({ default: "untitled" })` and
  `published: Field.boolean({ default: false })`.
- **When**: The caller creates `{ title: "Hello" }`.
- **Then**: The 201 response contains `note: "untitled"` and
  `published: false`; a raw SELECT of the row contains the same values; a later
  view returns them too.

### CUJ 2: Explicit value wins

- **Given**: The same collection.
- **When**: The caller creates `{ title: "Hello", note: null, published: true }`,
  or sends `note: ""`, or sends an explicit value.
- **Then**: The response and the stored row contain the explicit `null`, the
  explicit empty string, or the explicit value. The default is not substituted
  for an explicit `null`, an empty string, or a present value.

### CUJ 3: Bulk create

- **Given**: The same collection and the bulk endpoint.
- **When**: The caller submits three records, some omitting the defaulted fields.
- **Then**: Every returned record contains the defaults; the transaction and
  per-record rule behavior are unchanged.

### CUJ 4: Rule ordering

- **Given**: A collection whose create rule reads a defaulted field.
- **When**: The caller omits that field.
- **Then**: The rule sees the caller payload, not the materialized default, so
  the allow or deny decision is the same as before this change.

### CUJ 5: Hidden default

- **Given**: A hidden field with a default.
- **When**: A non-admin creates a record.
- **Then**: The default is written, but the hidden field is stripped from the
  response. An admin caller sees it.

### CUJ 6: Batched create

- **Given**: Transparent create batching is enabled.
- **When**: Concurrent creates omit a defaulted field.
- **Then**: Each response contains the default, and the batch still commits once.

### CUJ 7: Auth system default

- **Given**: An auth collection whose `emailVerified` system field has
  `default: false`.
- **When**: A caller creates a user with `email`, `password`, and
  `passwordConfirm`, omitting `emailVerified`.
- **Then**: The response contains `emailVerified: false` and no `password`; the
  stored row has the boolean default and a password hash.

## Technical Plan (Architecture)

### Data flow

```text
HTTP create or bulk create
  -> CollectionService.prepareCreate
       decode input schema
       evaluate create rule against the payload
       enforce credentials
       hash auth password
       apply declared defaults to missing keys      <-- new
       encode row for the dialect
  -> Repository.create
       INSERT the encoded row
  -> decode row
  -> strip hidden fields for non-admin callers
  -> response contains the values Mira wrote
```

### Default materialization

A new helper module owns the rule:

```text
collectCreateDefaults(schema) -> { values: ReadonlyMap<fieldName, value>, skipped: string[] }
applyCreateDefaults(defaults, record) -> record
```

`collectCreateDefaults` records an invalid or unsafe declared default in
`skipped`. Deliberate structural exclusions (generated, view-only, `json`,
`seqId`, `password`, and a null default on a system column) are not warnings.
The service logs one warning per collection at startup for the invalid or unsafe
names, so a hand-written or stored schema cannot silently keep the old
create/view mismatch.

`collectCreateDefaults` iterates `schema.properties` and keeps a property when:

- it has `default !== undefined`, so an explicit `null` is kept;
- it is not `x-generated`, so `id`, `seqId`, `created`, and `updated` are never
  filled;
- it is not `x-view-only`;
- its `x-kind` is not `json`, `seqId`, or `password`;
- its name is not `__proto__`, so a schema cannot mutate the result prototype;
- its value can be normalized for the field type.

Boolean defaults are normalized to a real `true` or `false`. The serializer
accepts `true`, `false`, `0`, `1`, `"true"`, `"false"`, `"0"`, and `"1"` for
boolean fields, case-insensitively for strings. Writing the raw string or number
would store text on SQLite and could be coerced differently on PostgreSQL or
MySQL, so the helper maps all recognized forms to a boolean before the encoder
runs. A form the serializer would not emit is out of contract; the helper skips
it rather than writing an unportable value. Definition-time validation is a
future improvement.

Other kinds keep their declared value when it matches the property's scalar
type: strings for text-like fields, a finite number for `number`, an integer for
`integer`, and a member of `x-literal` for `literalText`. A mismatch is skipped,
matching the serializer, so a hand-written or stored schema cannot turn an
unsupported value into an insert failure. A value that is skipped is not a
declared default the serializer rendered; definition-time validation is the
follow-up that would turn it into a visible error.

`applyCreateDefaults` fills a key that is absent or whose value is `undefined`.
A key that is present with a value, including an explicit `null`, is left alone.
The `defaults` argument may be `undefined` for a collection outside the layer
map, in which case the record is returned unchanged. The input object is
returned unchanged when nothing is missing, so the common case with no defaults
allocates nothing.

The service builds one map per collection at layer construction, beside the
existing encoder and decoder maps. `prepareCreate` applies the map after
`hashAuthPassword` and before `getEncoder`, so rules and credential checks still
see the caller payload. `create` and `createMany` both go through
`prepareCreate`, so both paths get the behavior without separate code.

The helper also skips a `null` default on an `x-system` property, because a
system column is `NOT NULL` even when it is not in `schema.required`; materializing
`null` there would fail at the column. A user field with `default: null` is
optional and nullable, so it is kept.

### Optionality dependency

The feature relies on `buildInputSchemas` marking a property with a default as
optional. The serializer omits a field with a default from `schema.required`,
and `buildInputSchemas` uses that set. A create that omits the field therefore
decodes successfully. The HTTP and service create tests fail if this changes,
because the request would be rejected before default materialization.

### Why the insert and the response agree

The default is part of the row Mira sends to the insert. `Repository.create`
adds `id`, `created`, and `updated`, inserts that record, and returns it.
`decodeRow` converts stored booleans back to booleans, and `stripHidden` removes
hidden fields only for non-admin callers.

This is not a read of the stored row. A trigger, an expression default, an
external writer, or a database coercion can still make the stored row differ
from the response. The contract is "the response echoes the row Mira wrote",
not "the response equals the stored row". A later view is the source of truth
for post-insert changes.

Success observers receive the same stripped record as the response. A hidden
default is stored but is not visible to a non-admin observer, matching the
non-admin API response.

### Rules, hooks, and credentials

The order is unchanged:

1. Input validation.
2. Create rule pre-check against the payload.
3. Credential checks.
4. Password hashing.
5. Default materialization.
6. Encode and insert.

Pre-hooks and execute-hooks receive the caller payload as before. Success
observers receive the returned record, which now includes the defaults. The
hidden-field strip and the admin bypass are unchanged.

### Default precedence

For service creates, the collection schema default is authoritative. The
physical column default still covers raw SQL and direct `Repository.create`
callers. If an operator changes a column default outside Mira, the schema
default wins for service creates. A trigger that branches on column absence or
`NULL` now sees the materialized value on Mira inserts; previously it saw the
column omitted. That is a behavior change for such triggers and is part of the
"echoes the row Mira wrote" contract.

### No schema or migration change

The JSON Schema already holds the default after #94. This design reads that
property at runtime. No DDL, stored schema, or migration behavior changes.

There is still a deploy-order requirement. The insert now includes a column that
an older build would have omitted. If `migrateAtStartup: false` is used, run the
migration job that adds the column before the new server serves creates.
Otherwise a create for a newly defaulted field can fail with a missing-column
error. This is the same ordering requirement as any code that starts writing a
new column; it is not a new migration model.

## Alternatives Considered

### Alternative A: Re-read the row after insert

- **Mechanism**: After `repo.create`, run a primary-key `SELECT` and use that row
  when a defaulted field was omitted.
- **Pros**: Reflects the actual stored value, including trigger rewrites and
  defaults changed outside Mira.
- **Cons**: Adds one read per affected create, including each record in a bulk
  create and inside the batcher transaction. It also needs a "was a defaulted
  field omitted" decision on every path.
- **Reason for Rejection**: Rejected by author: the extra read is avoidable
  because Mira already knows the literal default it declared. The response only
  needs to agree with what Mira inserted.

### Alternative B: Merge defaults into the response only

- **Mechanism**: Leave the insert unchanged and add declared defaults to the
  returned object.
- **Pros**: No insert change and no extra read.
- **Cons**: The response can disagree with the stored row, for example when the
  database rejects or coerces a value. It also documents a value the insert
  never sent, so a raw SELECT can contradict it.
- **Reason for Rejection**: Rejected by author: a response that is not based on
  the row Mira sent is harder to reason about. Writing the default into the
  insert keeps the response and the encoded row aligned without claiming a
  read-back.

### Alternative C: Fill defaults in the input schema

- **Mechanism**: Mark optional properties with the default during
  `buildInputSchemas`, so decoded payloads already contain them.
- **Pros**: Every consumer of the decoded payload sees the default.
- **Cons**: Create rules and credential checks would start seeing values the
  caller did not send, which changes rule outcomes. It also makes the default a
  property of validation rather than insertion.
- **Reason for Rejection**: Rejected by author: the issue requires rule
  enforcement to stay unchanged.

### Alternative D: `INSERT ... RETURNING`

- **Mechanism**: Ask the database to return the stored row in the insert
  statement.
- **Pros**: One round trip and the true stored value on engines that support it.
- **Cons**: MySQL and MariaDB do not support `RETURNING` for this shape, so the
  implementation would need two paths and would still need a fallback.
- **Reason for Rejection**: Rejected by author: the portability cost is larger
  than the benefit for literal defaults.

### Alternative E: Keep the database default and document the omission

- **Mechanism**: Change only the docs and require clients to view after create.
- **Pros**: No code change.
- **Cons**: The create response remains inconsistent with the docs and with the
  view response, and every affected client needs an extra request.
- **Reason for Rejection**: Rejected by author: the behavior is a defect, not a
  contract worth preserving.

## Non-Functional Requirements

### Performance and latency

- The helper is O(number of declared defaults) per create and runs in memory.
- There is no extra database query.
- Bulk create and batched create keep their existing transaction shape.
- The inserted row grows by the defaulted fields, which is small for scalar
  literal defaults.
- No benchmark gate is required. The only added work is one object copy when a
  key is missing and a slightly larger INSERT. The 20-record batched test
  confirms the commit shape rather than a timing threshold.

### Compatibility

- The encoded default uses the existing row encoder. SQLite converts booleans to
  `0` or `1`; PostgreSQL keeps real booleans.
- Explicit `null` is preserved, so nullable columns behave as before.
- All supported backends use the same code path.
- The change is additive: a response gains keys it did not have. Clients that
  relied on absence should read the field from a view or treat an absent value
  and a defaulted value the same.

### Security

- Defaults are written before hidden-field stripping, so a hidden default never
  reaches a non-admin response.
- Rule and credential checks run before defaults, so a default cannot satisfy a
  rule the caller did not satisfy.
- Password defaults are never materialized. Defaults are applied after hashing,
  so skipping `x-kind: "password"` avoids writing plaintext.
- Admin behavior is unchanged.

### Rollout and rollback

- No migration and no stored-schema change.
- Deploy the migration before the build that writes the new default into the
  insert. With `migrateAtStartup: false`, run the migration job first; otherwise
  a create for a newly defaulted column can fail with a missing-column error.
- Rolling back to a build before this change leaves rows that already contain
  the defaults, which older builds read normally through view and list.
- No cache invalidation is needed.

### Observability

- No new span or metric is required. The insert path and its existing spans are
  unchanged. The inserted record is the only changed value.

## Risks and Limits

- **Trigger rewrites are not reflected.** A database trigger that changes a
  column after insert is visible only on a later view.
- **External default changes are not reflected.** If someone changes a column
  default outside Mira, the schema default still wins for Mira creates.
- **Constraint violations are not re-validated.** Input validation runs on the
  caller payload before defaults. The helper checks the scalar type and
  `literalText` membership, but not `maxLength`, a numeric range, a format, or a
  relation target. A `Field.text({ maxLength: 5, default: "toolong" })` create can
  store and return the longer value on SQLite, which does not enforce text
  length. A `Field.integer({ min: 1, default: 0 })` create can store `0`.
  PostgreSQL and MySQL reject some scalar or range problems at the column, but
  not all of them. Definition-time default validation is a future improvement.
- **Boolean string and numeric forms are normalized on create only.** TypeScript
  only accepts a boolean, but a stored or hand-written schema can contain the
  other forms the serializer accepts. Normalizing them keeps new inserts
  portable. Existing rows and raw SQL inserts can still store `"true"` as text
  on SQLite, and a later view can return the string. This design does not repair
  historical data or rewrite the physical column default.
- **Unrecognized or scalar-mismatched defaults are out of contract.** The
  serializer does not emit them, so the helper skips them instead of writing a
  value that may fail at the database. The service logs the skipped field names
  at startup. A TypeScript-defined invalid boolean default therefore leaves the
  field optional with no physical default; that is a definition problem, not a
  create-response problem. Definition-time validation is the follow-up.
- **JSON and seqId defaults remain unsupported.** A JSON field with a default is
  still optional on create and still has no physical default.
- **Auth system defaults become visible.** An omitted `emailVerified` now
  appears in the create response as `false`. This matches what a view returns
  and is covered by an auth create test.
- **Trigger logic can observe the change.** A trigger that branches on column
  absence or `NULL` now sees the materialized value on Mira inserts instead of an
  omitted column. The response still echoes what Mira wrote; a later view is the
  source of truth for a trigger rewrite.
- **Date, file, and relation defaults are checked as strings only.** The helper
  does not validate a date format, a file's existence, or a relation target. The
  scalar check matches the serializer; those semantics remain the caller's
  responsibility, as they are for an explicit value.
- **Explicit `undefined` is treated as absent.** Effect Schema can keep an
  optional key with `undefined`; the helper fills it so the insert and response
  do not store `NULL` for a defaulted field. The service test verifies the
  outcome, not whether Schema keeps or drops the key, because the helper handles
  both shapes.
- **Direct `Repository.create` callers are unchanged.** They still receive the
  input record and rely on the physical column default. The public collection
  service owns the create-response contract.

## Additional Resources

- `docs/designs/collection-field-defaults.md` (the #94 design and its accepted
  limits)
- `apps/landing/src/lib/docs/content/collections.md`
- `packages/mira/src/collection-service/collection-service.ts`
- `packages/mira/src/repository/repository.ts`
- `packages/mira/src/collection-service/decode.ts`

## Future Improvements

- Re-read the row behind a per-collection flag for applications that use
  database triggers to rewrite create-time values.
- Add length, range, format, and relation validation for defaults at definition
  time so a bad default fails before a migration.
- Consider expression defaults if the schema format ever grows a trusted
  expression type.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `packages/mira/src/collection-service/create-defaults.ts` (Create)

- **Type / Scope**: TypeScript module in the collection service.
- **Proposed Changes**: Export `collectCreateDefaults(schema)` and
  `applyCreateDefaults(defaults, record)`. The first returns a readonly map of
  field name to normalized value. It skips generated, view-only, `json`,
  `seqId`, and `password` properties and properties whose `default` is
  `undefined`. It normalizes boolean forms to `true` or `false`, keeps `null`,
  checks the scalar type of the other kinds, and checks `x-literal` membership
  for `literalText`. The second fills a key that is absent or `undefined`, leaves
  an explicit value or `null` alone, and accepts `defaults: undefined` for a
  collection outside the layer map.

#### 2. `packages/mira/src/collection-service/collection-service.ts` (Modify)

- **Type / Scope**: Service layer construction and create preparation.
- **Proposed Changes**: Import the helper. Build a
  `Map<collectionName, ReadonlyMap<string, unknown>>` beside `encoderMap`.
  In `prepareCreate`, after `hashAuthPassword`, apply the collection's defaults
  to the hashed row before `getEncoder`. Do not change the rule, credential, or
  password-hashing order.

#### 3. `packages/mira/tests/collection-service/create-defaults.test.ts` (Create)

- **Type / Scope**: Unit and service tests.
- **Proposed Changes**: Cover the helper directly: generated, `json`, `seqId`,
  `password`, and view-only properties are skipped; an absent `default` is
  skipped; `null` is kept; boolean `true`/`false`/`0`/`1`/string forms normalize;
  scalar type and `literalText` mismatches are skipped; an explicit value wins;
  an absent key and an explicit `undefined` value are filled. Cover the service
  with a dedicated collection, a real SQLite table, and the layer wiring from
  `collection-service.test.ts:200-210`: text, number, integer, boolean, `date`,
  and `literalText` defaults; explicit override and explicit `null`; hidden
  field for non-admin and admin; `createMany`; explicit `undefined`; the create
  rule seeing the payload before defaults; and an auth create that returns
  `emailVerified: false` while stripping `password`. The HTTP fixtures use
  `published` and `note` as the defaulted fields.

#### 4. `packages/mira/tests/collection-service/collection-service.test.ts` (Modify)

- **Type / Scope**: Existing default test.
- **Proposed Changes**: The current test asserts that a create response omits
  `published` and that a view returns it. Change it to assert that the create
  response already contains `published: false`, and keep the view assertion.

#### 5. `packages/mira/tests/collection-service/mutation-batch.test.ts` (Modify)

- **Type / Scope**: Batched create tests.
- **Proposed Changes**: Add a `note` text default to the `posts` fixture and
  table. In the 20-record batched create test, assert that every returned row
  contains `published: false` and `note: "untitled"`. Keep the existing batch and
  commit assertions.

#### 6. `packages/mira/tests/http/router.test.ts` (Modify)

- **Type / Scope**: HTTP single-create test.
- **Proposed Changes**: Add `published: Field.boolean({ default: false })` and
  `note: Field.text({ default: "untitled" })` to the test `posts` collection and
  its table. Add a create test that posts only `title` and asserts the 201 body
  contains both defaults. Keep the existing create and view tests.

#### 7. `packages/mira/tests/http/bulk.test.ts` (Modify)

- **Type / Scope**: HTTP bulk-create test.
- **Proposed Changes**: Add the same `published` and `note` fields to the `posts`
  fixture and table. Extend the "inserts every record" test to assert both
  defaults on every returned record, not only one field on one record.

#### 8. `apps/landing/src/lib/docs/content/collections.md` (Modify)

- **Type / Scope**: User documentation.
- **Proposed Changes**: State that a create or bulk-create response contains the
  declared default because the server writes it on insert; an explicit value or
  `null` wins; hidden fields are still stripped; values changed by a trigger or
  an external writer appear only after a view. Replace the later paragraph that
  says the create response "does not re-read the row" and a database default
  appears only in the next view, because that now contradicts the create
  behavior.

#### 9. `apps/landing/src/lib/docs/content/getting-started.md` (Modify)

- **Type / Scope**: User documentation.
- **Proposed Changes**: Update the create example's expected result. It currently
  says the `published` default shows up on the next read. It should show
  `published: false` in the create response and leave trigger or external
  changes to the next read.

#### 10. `README.md` (Modify)

- **Type / Scope**: Project documentation.
- **Proposed Changes**: Change the field option table's `default` description
  from "used when the field is omitted on create" to say the value is written
  and returned when the field is omitted on create.

#### 11. `packages/mira/src/collection-service/EGM.md` (Modify)

- **Type / Scope**: Collection-service contract.
- **Proposed Changes**: Add `collectCreateDefaults` and `applyCreateDefaults` to
  the interface list and add the create behavior: defaults are written after
  validation, rule checks, and credentials; explicit values and `null` win;
  hidden defaults are stripped; generated, `json`, `seqId`, and `password`
  properties are excluded; a trigger or external writer shows up only on a
  later view.

#### 12. `packages/mira/tests/databases/mysql.e2e.test.ts` (Modify)

- **Type / Scope**: MySQL/MariaDB e2e.
- **Proposed Changes**: Extend the bulk create schema to include `published` and
  `views`. Assert the bulk response contains `published: false` and `views: 0`
  for every record, and run a raw `SELECT` for the first record to confirm the
  stored values. The bulk records already omit both fields.

#### 13. `packages/mira/tests/databases/_harness/http.ts` (Modify)

- **Type / Scope**: PostgreSQL and PGlite e2e harness.
- **Proposed Changes**: Extend the bulk create schema to include `id`, `title`,
  `published`, and `views`. Assert every bulk record has `published: false` and
  `views: 0`, and run a raw `SELECT` for the first record. This harness runs for
  both PostgreSQL and PGlite.

#### 14. `CHANGELOG.md` (Modify)

- **Type / Scope**: Release notes.
- **Proposed Changes**: Add an Unreleased Fixed entry describing that create and
  bulk-create responses now include declared field defaults.

#### 15. `docs/designs/create-field-defaults.md` (Create)

- **Type / Scope**: Accepted design record.
- **Proposed Changes**: Copy the approved draft with the final Goldfish and
  council outcomes. Add a supersede note to
  `docs/designs/collection-field-defaults.md` at the non-goal, Alternative C,
  the create-response limitation, and the accepted follow-up list so the #94
  record points at this one instead of contradicting it.

### Verification Plan

- **Build**: `pnpm build` for the full package graph, including collection,
  client, server, adapter, and dashboard server.
- **Unit and service tests**: the new `create-defaults` test file, the updated
  collection-service and mutation-batch tests.
- **HTTP tests**: the updated router and bulk test files.
- **PostgreSQL semantics**: `MIRA_PGLITE_E2E=1 pnpm --filter @gettersethya/mira
  exec vitest run tests/databases/pglite.e2e.test.ts`.
- **MySQL/MariaDB**: run the two engine containers and
  `pnpm --filter @gettersethya/mira exec vitest run
  tests/databases/mysql.e2e.test.ts` with `MIRA_TEST_MYSQL_URL` and
  `MIRA_TEST_MARIADB_URL` set.
- **Full server suite**: `pnpm --filter @gettersethya/mira test`.
- **Collection suite**: `pnpm --filter @gettersethya/mira-collection test`.
- **Static analysis**: `pnpm lint` and `pnpm -r typecheck`. Remove
  `apps/landing/.svelte-kit` before a full test run after lint, as the telemetry
  API rename gate walks `apps/`.
- **Docs**: `pnpm --filter @gettersethya/mira-landing check:docs`.
- **Spikes**: the S1 to S7 records below.
- **CI**: the workspace matrix, including the database e2e jobs. The MySQL and
  MariaDB job runs the new bulk response and raw SELECT assertions.

### Spike Plan

- **S1: Baseline.** Confirm on a real SQLite table that a create omitting
  `published` and `note` returns neither key, that a raw SELECT contains the
  column defaults, and that a view returns them. This is the defect the design
  removes.
- **S2: Prototype materialization.** Apply the helper in `prepareCreate` and
  confirm single create, explicit value, explicit `null`, hidden field, admin
  response, and `createMany` behavior.
- **S3: Rule ordering.** Add a create rule that reads a defaulted field and
  confirm an omitted field is judged on the caller payload, not the default.
- **S4: Batcher.** Enable transparent create batching and confirm every batched
  response contains the default with one commit.
- **S5: Boolean and PostgreSQL semantics.** Exercise the normalized boolean forms
  on SQLite and run the PGlite e2e harness, which uses the same assertions as
  PostgreSQL, to confirm the stored and returned types match. MySQL and MariaDB
  coverage comes from the new e2e assertions.
- **S6: HTTP create and bulk create.** Confirm the single-create and bulk-create
  responses contain the defaults, and that the existing status, rule, and
  rollback tests still pass.
- **S7: MySQL and MariaDB e2e.** Run the two engine containers and the existing
  MySQL/MariaDB e2e suite against both engines. The bulk create omits the
  defaulted fields; the test asserts the response and a raw SELECT. Both engines
  passed locally.

Each spike records the command, the observed output, and the conclusion under
`.egm/collection-97-create-defaults-2026-12-03/spikes/`.

### Acceptance Map

| Issue acceptance item | Coverage |
|---|---|
| Decide and document the contract | This design; `collections.md`; `getting-started.md`; README; changelog |
| Add an HTTP or service test for an omitted default | Router test, bulk test, and `create-defaults.test.ts` |
| Preserve bulk-create behavior and measure cost | Bulk and batched create tests; no extra query in the data flow |
| Keep hidden-field stripping and rule enforcement unchanged | Hidden, auth, and rule-ordering tests; ordering unchanged in `prepareCreate` |
| Verify the response on every engine family | SQLite service/HTTP tests, PGlite e2e, and MySQL/MariaDB e2e assertions |

--------------------------------------------------------------------------------

## Review Outcomes

- **Goldfish design:** 90/100 on re-review. No blockers or majors; the remaining
  nits were the null-default service path, deliberate-vs-invalid skip reporting,
  and cross-engine date coverage.
- **Goldfish implementation readiness:** 95/100 on re-review. No blockers or
  majors; the remaining nits were documentation wording, the startup-warning
  assertion, and the accepted design-record status.
- **Council round 1:** architect 93, skeptic 94, operator 93; mean 93.3. All
  three members voted agree and the run closed `READY` with no holdout.
- **CI:** PR #98 run `47046617031` passed Browser smoke, Bun smoke,
  MySQL/MariaDB e2e, PGlite e2e/packaging/Docker lock, PostgreSQL e2e/18 parity,
  and libSQL.
- **Accepted limits:** schema-default precedence for service creates, trigger
  branches on column absence, direct repository callers unchanged, scalar-only
  matching for date/file/relation, no repair of historical boolean strings, and
  the `migrateAtStartup: false` ordering note.

--------------------------------------------------------------------------------

<!-- Provenance: Drafted with EGM. -->
