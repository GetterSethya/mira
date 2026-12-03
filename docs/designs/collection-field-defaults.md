# Carry field defaults through collection serialization

- **Issue:** [#94](https://github.com/GetterSethya/mira/issues/94), a follow-up from [#89](https://github.com/GetterSethya/mira/issues/89)
- **Author:** GetterSethya
- **Date:** 2026-12-03
- **Status:** Accepted; council round 3 mean 90.7 (91 / 90 / 91)
- **Reviewers:** Goldfish design 94, Goldfish implementation readiness 93, council 90.7
- **Superseded in part:** [#97](https://github.com/GetterSethya/mira/issues/97) supersedes the non-goal "Do not apply defaults in application code", Alternative C, the create-response limitation, and the auth-system non-goal. The serializer and migrator design below still applies.

--------------------------------------------------------------------------------

## Overview

`Field.text({ default: "untitled" })`, `Field.integer({ default: 0 })`, and the
other non-boolean builders accept a `default`, but the collection serializer
drops it. Only `Field.boolean` writes `default` into the collection JSON Schema.
The schema is the source of truth for input schemas, clients, and the migrator,
so a default that exists only in TypeScript has no physical effect.

This design makes the serializer carry the default for every field kind whose
stored column can render it, and explicitly excludes the two kinds that cannot:
`json` and `seqId`. It also proves that adding a default to an existing field
produces a non-destructive `alterColumn`, and that the new default applies to
rows inserted without that column.

## The Problem

`packages/collection/src/collection/serialize.ts` builds each property in
`fieldToProperty`. Only the `boolean` arm spreads `field.default` into the
property. The `text`, `literalText`, `number`, `integer`, `email`, `date`,
`json`, `relation`, and `file` arms omit it.

The consequences are visible in four places:

1. **Introspection loses the default.** `GET /api/_schema`, the client SDK, and
   the dashboard see a property with no default, so a form cannot pre-fill it
   and a generated client cannot document it.
2. **The physical column has no default.** `schemaToColumns` copies
   `prop.default` into `ColumnDef.default`; with no property default there is
   nothing to copy. `INSERT` statements that omit the column store `NULL`, not
   the value the author declared.
3. **The migrator cannot see a default change.** `diffSchemas` compares
   `sc.default` and `dc.default`. Both are `undefined` for text, number, and
   integer fields, so a change from `default: "a"` to `default: "b"` produces no
   `alterColumn` step.
4. **The behavior contradicts the docs.** The landing field table lists
   `default` as a shared option, and examples use it on `Field.literalText` and
   `Field.integer`. Boolean is the only kind that matches the documentation.

This surfaced while verifying the SQLite table rebuild on OPFS in #89. The
rebuild path itself is sound; the serializer never gave it a default to rebuild.

A spike also exposed a second defect on the same journey. `jsonKeysDiffer` in
`schema-diff.ts` compares defaults by JSON-encoding each side, so it throws
`SchemaError: Expected a JSON-serializable value` when one side is `undefined`
("no default") and the other is a value. Adding a default to an existing field
therefore fails before the migrator can emit `alterColumn`. Boolean defaults had
the same latent path. This design fixes the comparator because the primary user
journey cannot complete without it.

## Goals

- Serialize `default` for `text`, `literalText`, `email`, `date`, `relation`,
  `file`, `number`, and `integer`, matching the existing `boolean` behavior.
- Keep `json` and `seqId` defaults out of the property, with explicit tests that
  document the exclusion.
- Preserve the existing `required` rule: a field with a default is optional on
  create.
- Make a default-only change produce a non-destructive `alterColumn`:
  SQLite rebuilds the table and keeps its rows; PostgreSQL sets the default;
  MySQL and MariaDB modify the column definition.
- Prove that an `INSERT` that omits the column receives the default after the
  migration, and that existing `NULL` values are not rewritten.
- Cover the serializer, the schema diff, the real SQLite migrator, and the
  PostgreSQL and MySQL renderers.
- Update the client type comment, the EGM contract, the landing docs, and the
  changelog so they describe the behavior that ships.

## Acceptance Map

| Issue requirement | Where it is proved |
|---|---|
| `text`, `integer`, `number`, and `literalText` serialize `default` | `serialize.test.ts` kind matrix |
| Every other literal-capable kind serializes it too | `serialize.test.ts` email, date, relation, file, boolean |
| Defaulted fields stay optional on create | `serialize.test.ts` `required` assertion, plus the existing rule |
| `json` and `seqId` do not serialize a default | `serialize.test.ts` exclusion test |
| An invalid scalar default does not produce broken DDL | `serialize.test.ts` invalid-default test |
| A text default change produces `alterColumn` | `schema-diff.test.ts` and the real SQLite `alter-column.test.ts` |
| Existing rows survive and new inserts use the default | `alter-column.test.ts` text and numeric cases |
| A second plan is empty | `alter-column.test.ts` idempotence assertion |
| `Field.*` definitions reach the physical table | `integration.test.ts` serializer-to-database case |
| The schema endpoint and service read expose the applied default | `http/schema.test.ts` and `collection-service.test.ts` |
| PostgreSQL and MySQL render the default | Existing `postgres-ddl.test.ts`, the MySQL case and preflight case, and S4 |
| A MySQL `maxLength` text default survives the next plan | MySQL `translatePlan` preflight case |
| Docs and changelog match the code | Landing collections doc, collection EGM contract, changelog |

## Non-Goals

- Do not apply defaults in application code. The database default remains the
  single mechanism, as it already is for boolean fields. **Superseded by #97:**
  the collection service now writes declared defaults into the insert so the
  create response can carry them without a re-read. The database default remains
  for raw SQL and for callers that go straight to the repository.
- Do not validate the default's length, range, format, relation target, or file
  existence. The serializer does apply one narrow guard: it emits a default only
  when the value matches the kind's scalar type, so an unrenderable value does
  not become broken DDL.
- Do not encode `json` object or array defaults as JSON text. That is a larger
  semantic change and is not needed for #94.
- Do not change `required`, nullability, or input-schema semantics. A default
  already makes a field optional; this design only makes the physical column
  agree with that.
- Do not change auth system fields or any system-managed property. **Superseded
  in part by #97:** an omitted `emailVerified` now appears in the create
  response as `false`, because the service materializes the declared system
  default. Passwords and other generated fields are still never materialized.
- Do not add a public API, a route, or a diagnostics surface.

## Open Questions

None. Two scope decisions were resolved before drafting:

- **Which kinds?** All literal-capable kinds: `text`, `literalText`, `email`,
  `date`, `relation`, `file`, `number`, `integer`, and `boolean`. `json` and
  `seqId` are excluded.
- **Do existing collections migrate?** Yes. A default added to an existing
  field produces a non-destructive `alterColumn`, and the stored schema is
  updated to match the definition.
- **What about invalid defaults?** The serializer emits only a default whose
  scalar value matches the kind. A mismatched value is ignored, preserving the
  previous inert behavior instead of producing broken DDL or a boot failure.

## Critical User Journeys (CUJs)

### CUJ 1: Define a default and see it everywhere

- **Given:** An application defines `note: Field.text({ default: "untitled" })`
  and boots against an empty database.
- **When:** The migrator creates the table and a client reads
  `GET /api/_schema` or creates a record without `note`.
- **Then:** The property carries `default: "untitled"`, the column DDL contains
  `DEFAULT 'untitled'`, and the created record stores `"untitled"`.

### CUJ 2: Add a default to an existing collection

- **Given:** A collection exists without a default on `note`, and the table has
  rows where `note` is `NULL` and where `note` is a custom string.
- **When:** The application adds `default: "untitled"` and boots.
- **Then:** `migrator.plan` reports an `alterColumn` and `destructive: false`.
  The migration preserves the custom value and the `NULL`, and a new insert that
  omits `note` stores `"untitled"`. On SQLite the table is rebuilt in one
  transaction; on PostgreSQL the default changes in place; on MySQL the column
  definition changes, and a text column uses `ALGORITHM=COPY`.

### CUJ 3: Keep unsupported defaults out of the schema

- **Given:** A definition uses `Field.json({ default: { a: 1 } })` or
  `Field.seqId({ default: 7 })`.
- **When:** The collection is serialized.
- **Then:** The property has no `default` key. The JSON value is not turned into
  a text literal, and the auto-increment column is not given a default.

## Technical Plan (Architecture)

```text
Field.text({ default: "untitled" })
          |
          v
fieldToProperty(field)
  base = { type: "string", ...length rules }
  supportsDefault(kind) = kind !== "json" && kind !== "seqId"
  property = { ...base, ...(default defined ? { default } : {}) }
          |
          v
CollectionSchema.properties.note.default = "untitled"
          |
          +--> GET /api/_schema, client SDK, dashboard
          |
          +--> schemaToColumns -> ColumnDef.default
                    |
                    +--> createTable DDL: DEFAULT 'untitled'
                    |
                    +--> diffSchemas: stored undefined vs desired "untitled"
                              -> alterColumn (non-destructive)
                              -> SQLite rebuild / PostgreSQL SET DEFAULT
                                 / MySQL MODIFY COLUMN
```

### Serializer shape

`fieldToProperty` keeps its per-kind `base` switch, but it no longer owns the
default. After the switch it applies one shared rule:

- A default is emitted when `field.default !== undefined` and the value matches
  the kind's scalar type.
- The scalar guard accepts a string for `text`, `literalText`, `email`, `date`,
  `relation`, and `file`; a finite number for `number`; an integer for `integer`;
  a boolean, the runtime `0`/`1` form, or the dialect-coerced
  `"true"`/`"false"`/`"0"`/`"1"` strings for `boolean`; and a member of `literal`
  for `literalText`. `null` is allowed because the column is nullable. Anything
  else is left out, which matches the previous inert behavior instead of
  producing unrenderable DDL.
- `json` and `seqId` never emit a default.
- The `boolean` arm stops spreading `default` itself, so there is one place that
  decides.
- `hidden` and `viewOnly` continue to spread after the default, unchanged.

A single shared rule is preferable to four new branch spreads because it cannot
drift again when a builder is added. The scalar guard is a switch over the kind,
so a new kind must make an explicit decision; there is no silent fallthrough.

`json` is excluded because its property has no JSON Schema `type`; the column is
text-backed, while the default value can be an object or array. MySQL and
PostgreSQL reject a non-string default on a text column, so writing the object
through would turn a currently harmless annotation into a boot-time migration
failure. `seqId` is excluded because it is an auto-increment system column.

For the same reason, the scalar guard drops an invalid default instead of
serializing it. A `Field.text({ default: { a: 1 } })` would otherwise reach
SQLite as the string `[object Object]`, while PostgreSQL and MySQL would reject
it during the migration. Dropping it preserves the old inert behavior and keeps
the upgrade path safe. A JSON field that sets a default is still optional on
create (the existing `required` rule), but it has no physical default; the docs
state that explicitly.

`default: null` is a defined value and is serialized as `default: null`. A
nullable column can use it; a `NOT NULL` column is rejected by the dialect
validators at migration time. `default: undefined` is treated as absent, as it
is today.

### Required and nullability

The `required` computation does not change: a user field is required only when
`field.required !== false` and `field.default === undefined`. A defaulted field
stays out of `required`, so `schemaToColumns` marks the column nullable. The
default applies to inserts that omit the column; it does not backfill existing
`NULL` rows, which matches SQL semantics and the boolean behavior that already
ships.

View-only properties (`.view()`) still carry a default if the field defines one.
`schemaToColumns` filters `x-view-only` before it reads defaults, so a view
property never becomes a column or DDL. This also preserves the existing boolean
behavior rather than introducing a second rule for views.

### Comparing a defined default with no default

`diffSchemas` treats a property as changed when
`jsonKeysDiffer(sc.default, dc.default)` is true. The helper currently encodes
both sides as JSON. `undefined` means "no default" and cannot be encoded, so a
stored property without a default compared with a desired property that has one
throws `SchemaError` instead of producing `alterColumn`.

The fix compares presence first:

- `a === b` is no change.
- if either side is `undefined`, the presence difference is the change.
- otherwise, compare the JSON encoding as today for two defined values. The
  encoding does not sort object keys, but key order is not a concern for the
  scalar defaults this issue emits; hand-written object defaults keep the
  existing comparison behavior.

Removing a default has a second effect: because a default makes a field
optional, removing it without `required: false` also puts the field back in
`required`. That tightens the column to `NOT NULL`, which is a destructive
change and can fail on existing `NULL` rows. Removing a default while keeping
the field optional (`required: false`) is a non-destructive default-only change.

### MySQL/MariaDB text-default preflight

MySQL renders a text default as `DEFAULT ('x')` because the engine rejects a
bare literal on `TEXT` and `LONGTEXT`. The catalog then reports the same
parenthesized form. `textDataPreflight` classified any value that did not start
with a quote or `_` as an expression, so `('x')` looked like an expression on
the next plan and failed with "has an expression default". That would make a
`maxLength` text default usable exactly once.

The fix strips one outer parenthesis pair before classifying the value. A
parenthesized value is a literal only when the whole stripped value is a single
quoted string (including a charset introducer). `('x')` is a literal;
`('x' + 1)`, `(uuid())`, and `'x' COLLATE ...` remain expressions. The preflight
also reads the engine's `DEFAULT_GENERATED` marker and accepts a bare unquoted
VARCHAR literal that MariaDB reports, including an empty value and a literal
that starts with `_`. `normalizeTextDefault` strips a charset introducer only
when a quote follows it, and strips the same parenthesis pair, so comparison and
reconciliation stay aligned.

### Migration behavior by dialect

| Dialect | Default-only change | Data preserved | Notes |
|---|---|---|---|
| SQLite / libSQL | `alterColumn` triggers the scratch-table rebuild | Yes, the copy is by column | `columnSql` renders `DEFAULT`, `rebuildStatements` copies rows, and `sqlite_sequence` is preserved |
| PostgreSQL / PGlite | `ALTER COLUMN ... SET DEFAULT` or `DROP DEFAULT` | Yes, no rewrite | `alterColumnSql` compares rendered literals |
| MySQL / MariaDB | `ALTER TABLE ... MODIFY COLUMN ... DEFAULT ...` | Numeric: no rewrite. Text: `ALGORITHM=COPY` | Text defaults are parenthesized; integer and real defaults are bare |
| View collections | No change | N/A | View-only properties are filtered before columns are built |

A default-only `alterColumn` is non-destructive: `isDestructiveStep` returns
true only for a type change or a nullable-to-`NOT NULL` change. The migration
therefore applies without `allowDestructive`. On SQLite it still rebuilds the
table, which is the existing cost of any default change. The #89 browser check
already exercises the rebuild machinery for a type change; this design proves
the same path for a default change in the SQLite migrator test.

### Field kind support matrix

| Kind | Serialized type | Default emitted | Reason |
|---|---|---|---|
| `text` | string | Yes | Literal string |
| `literalText` | string | Yes | Literal string from the union |
| `email` | string | Yes | Literal string |
| `date` | string | Yes | Literal ISO string |
| `relation` | string | Yes | Literal target value |
| `file` | string | Yes | Literal filename |
| `number` | number | Yes | Numeric literal |
| `integer` | integer | Yes | Numeric literal |
| `boolean` | boolean | Yes | Already shipped |
| `json` | text (no `type`) | No | Value can be an object or array |
| `seqId` | integer | No | Auto-increment system column |

`Yes` means the value matches the scalar guard described above. An invalid value
is left out rather than rendered.

## Alternatives Considered

### Alternative A: Add `default` to the four named branches only

- **Pros:** Smallest diff; exactly matches the issue title.
- **Cons:** `email`, `date`, `relation`, and `file` also accept `default` through
  `BaseFieldOptions` and would keep dropping it. The docs describe `default` as a
  shared option, so the inconsistency would remain and a future issue would
  repeat this one.
- **Reason for Rejection:** Rejected by author: the shared option should behave
  the same for every literal-capable kind.

### Alternative B: Spread `default` in every branch, including `json`

- **Pros:** The simplest mechanical change; no exclusion list.
- **Cons:** A JSON default can be an object or array. The physical column is
  text-backed, and MySQL and PostgreSQL reject a non-string text default, so a
  definition that works today would start failing a migration.
- **Reason for Rejection:** Rejected by author: it turns a silent omission into
  a boot-time failure for a kind the issue did not ask to change.

### Alternative C: Apply defaults in `CollectionService` on create

- **Pros:** Works even when the database is not reachable at definition time.
- **Cons:** Duplicates the database behavior, misses raw SQL and bulk paths, and
  leaves the schema and migrator blind to the default. The collection schema is
  the source of truth, and the boolean default already relies on the column
  default.
- **Reason for Rejection:** Rejected by author: the database default is the
  existing contract; application code should not become a second source of
  truth.
- **Superseded by #97:** after #97 the serializer carries the default, so
  applying the same value at insert time does not create a second source of
  truth. #97 chooses this alternative to keep the create response aligned
  without a re-read. Rule and credential checks still run before defaults.

### Alternative D: Emit defaults only for new tables

- **Pros:** Avoids a rebuild for existing collections.
- **Cons:** The stored schema would disagree with the definition, so the same
  migration would be attempted forever or require a separate "ignore this
  default" marker. It also contradicts the decision that existing columns
  migrate.
- **Reason for Rejection:** Rejected by author: the stored schema must converge
  to the definition.

### Alternative E: Full validation at definition time

- **Pros:** Fails earlier, at definition time, and catches length, range, format,
  and literal membership problems before a migration.
- **Cons:** Duplicates every dialect's rules (integer range, MySQL text length,
  boolean coercion, email format) in a dialect-neutral layer. It also turns an
  invalid definition that booted before into a startup failure.
- **Reason for Rejection:** Rejected in favor of the narrow scalar guard. The
  guard drops a value that cannot be rendered without trying to mirror every
  dialect rule. Full validation remains a future improvement.

--------------------------------------------------------------------------------

## Non-Functional Requirements

- **Backward compatibility:** A collection that already declared a default will
  now migrate on its next boot. The step is non-destructive, so it does not
  require `allowDestructive`. On SQLite the table is rebuilt once; PostgreSQL
  changes the default in place; MySQL modifies the column, copying a text
  column.
- **Rollback:** SQLite and PostgreSQL apply the plan in a transaction, so a
  failed default change rolls back. MySQL/MariaDB use statement-mode DDL with a
  session lock; a failure part-way through a multi-statement change is not
  rolled back by the migrator. The preflight runs before DDL, the change is
  non-destructive, and a retry is safe. The SQLite rebuild path has rollback
  coverage from #89.
- **Performance:** There is no per-request cost. The only new work is a one-time
  migration for collections whose definitions already contained a default.
- **Security and privacy:** No new input surface, route, or secret. Defaults are
  author-controlled literals, and the scalar guard drops a value that cannot be
  rendered for the field kind. No new telemetry is required.
- **Observability:** The existing migration logs report the `alterColumn` step.
  No new telemetry is required.

--------------------------------------------------------------------------------

## Risks and Limits

- **Existing collections migrate once.** Adding a default to a field that already
  exists produces an `alterColumn` on the next boot. SQLite rebuilds the table;
  MySQL copies a text column. The step is non-destructive, so it applies without
  `allowDestructive`.
- **JSON and seqId defaults remain unsupported.** A JSON default is not encoded,
  and `seqId` is auto-increment. A JSON field that sets a default is still
  optional on create, but it has no physical default; the docs state this.
- **The serializer validates only the scalar shape.** It does not check a text
  default's length, an email's format, a relation's target, or a file's
  existence. MySQL/MariaDB reject a text default longer than the `maxLength` of
  an indexed text column; PostgreSQL and SQLite do not enforce text length.
  PostgreSQL and MySQL reject a 32-bit integer default outside range. The guard
  is also stricter than the dialect numeric-string coercion:
  `Field.integer({ default: "7" })` and `Field.number({ default: "1.5" })` stay
  unserialized, matching the previous behavior. A mismatched scalar default is
  ignored; because the definition still declares a default, the field stays
  optional under the existing `required` rule.
- **Removing a default can be destructive.** A default makes a field optional.
  Removing it without `required: false` puts the field back in `required`,
  tightens the column to `NOT NULL`, and can fail on existing `NULL` rows.
  Removing it while keeping the field optional is the non-destructive case.
- **View-only defaults are annotations.** A `.view()` property carries the
  default in the schema, but it never becomes a column.
- **The built-in dashboard collection is affected.** `_superadmin.name` already
  declares `default: ""`, so an upgraded app rebuilds that admin table once on
  SQLite and sets the physical default. The table is small and the step is
  non-destructive.
- **The migration is not retroactive for NULL rows.** Existing `NULL` values
  stay `NULL`; only inserts that omit the column use the default.
- **A release rollback after the migration needs care.** The previous release's
  default comparator cannot encode `undefined`, so rolling back to a Mira build
  older than this change after the new defaults are stored can fail at boot.
  Restore the database from before the upgrade or apply the comparator fix to
  the older build. This is a one-release compatibility window, not a runtime
  path in this change.
- **A create response does not re-read the row.** `Repository.create` returns the
  input record plus `id`, `created`, and `updated`, so a field omitted by the
  caller is absent from the create response even when the database applied a
  default. This matches the existing boolean behavior. **Superseded by #97:**
  the service now writes the declared defaults into the insert, so they appear
  in the create response. The response still does not read the row; trigger or
  external changes remain visible only on a later view.
- **The MariaDB keyed-text catalog shape is now covered by the preflight tests.**
  The tests accept both `('untitled')` and a bare `untitled`, and still reject a
  `DEFAULT_GENERATED` expression. The engine behavior itself is still checked by
  CI, not locally.
- **A null default assumes a nullable column.** The serializer allows
  `default: null` because a defaulted field is normally optional and therefore
  nullable. A hand-written schema that also puts the field in `required` is not
  guarded here; PostgreSQL and MySQL reject the null default, and SQLite may
  accept the DDL while inserts that omit the column fail. Use a nullable column.
- **CI engine evidence:** PR #96 passes Browser smoke, Bun smoke,
  MySQL/MariaDB e2e, PGlite (e2e, packaging, Docker lock), PostgreSQL (e2e, 18
  parity), and libSQL. The MySQL `textTableSchema` second migration exercises
  the escaped empty-default catalog form.

--------------------------------------------------------------------------------

### Additional Resources

- Issue [#94](https://github.com/GetterSethya/mira/issues/94)
- Parent browser rebuild work: `docs/designs/browser-table-rebuild-opfs.md`
- `packages/collection/src/collection/serialize.ts`
- `packages/mira/src/migrator/schema-diff.ts`
- `packages/mira/src/dialect/dialect-sqlite.ts`
- `packages/mira/src/dialect/dialect-postgres.ts`
- `packages/mira/src/dialect/dialect-mysql-migrations.ts`
- `apps/landing/src/lib/docs/content/collections.md`

### Future Improvements

- **JSON defaults:** Decide whether a JSON default should be encoded as JSON
  text, and add dialect coverage if it is.
- **Default validation:** A `Field.*` builder could reject a default that does
  not match its own type before a migration is attempted.
- **Dashboard pre-fill:** Once the schema carries the default, the dashboard can
  use it when creating records.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `packages/collection/src/collection/serialize.ts` (Modify)

- **Type / Scope:** Collection serializer.
- **Proposed Changes:** Remove the boolean-only `default` spread. Add one shared
  rule after the per-kind `base` object. It emits `default` when the field
  defines one, the kind is not `json` or `seqId`, and the value matches the
  kind's scalar type (`string`, finite `number`, integer, `boolean`, a
  `literalText` member, or `null`). Keep `hidden` and `viewOnly` after it.

#### 2. `packages/collection/tests/collection/serialize.test.ts` (Modify)

- **Type / Scope:** Serializer unit tests.
- **Proposed Changes:** Add tests that assert `default` on `text`, `literalText`,
  `number`, `integer`, `email`, `date`, `relation`, and `file`; keep the boolean
  assertion; assert `json` and `seqId` do not emit it; assert falsy values
  (`""`, `0`, `false`) and `null` survive; assert an invalid scalar is dropped;
  assert a defaulted field is absent from `required`; assert `.view()` preserves
  the default annotation.

#### 3. `packages/mira/src/migrator/schema-diff.ts` (Modify)

- **Type / Scope:** Schema comparison.
- **Proposed Changes:** In `jsonKeysDiffer`, compare presence before JSON
  encoding: return true when exactly one side is `undefined`. Without this,
  adding or removing a default throws `SchemaError` before an `alterColumn`
  step is produced. Keep the JSON encoding path for two defined values.

#### 4. `packages/mira/tests/migrator/schema-diff.test.ts` (Modify)

- **Type / Scope:** Schema diff unit tests.
- **Proposed Changes:** Cover an added text default, a changed defined default, a
  removal that keeps the field optional (non-destructive), and a removal that
  puts the field back in `required` (destructive). Add an integer default case.

#### 5. `packages/mira/src/dialect/dialect-mysql-migrations.ts` (Modify)

- **Type / Scope:** MySQL/MariaDB migration preflight.
- **Proposed Changes:** `isExpressionDefault` strips one outer parenthesis pair
  before classifying the catalog value, so `('x')` is a literal and not a
  computed expression. Without this, a `maxLength` text default fails the next
  plan's text preflight. Keep `(uuid())` classified as an expression.

#### 6. `packages/mira/tests/dialect/mysql-migration-dialect.test.ts` (Modify)

- **Type / Scope:** MySQL/MariaDB migration renderer and preflight.
- **Proposed Changes:** Add a default-only `alterColumn` case for a text column
  and assert the parenthesized `DEFAULT ('...')` in `MODIFY COLUMN`. Add a
  `translatePlan` case with a `varchar(200)` catalog column whose default is
  `('untitled')` and assert the plan is accepted. The PostgreSQL renderer
  already has a text default set/drop case in `postgres-ddl.test.ts`.

#### 7. `packages/mira/tests/migrator/alter-column.test.ts` (Modify)

- **Type / Scope:** Real SQLite migrator integration.
- **Proposed Changes:** Add a test that starts from a `todos` table without a
  category default, inserts one `NULL` row and one custom-value row, migrates to
  a nullable category with `default: "fallback"` without `allowDestructive`, and
  asserts: the plan is non-destructive and contains `alterColumn`; the two rows
  are unchanged; `PRAGMA table_info` reports the new default; a new insert that
  omits `category` stores `"fallback"`; a second plan is empty. Add a second case
  for integer and number defaults on a small collection.

#### 8. `packages/mira/tests/migrator/integration.test.ts` (Modify)

- **Type / Scope:** End-to-end serializer-to-database test.
- **Proposed Changes:** Define a collection with `Field.text({ default })`,
  `Field.integer({ default })`, `Field.number({ default })`, and
  `Field.boolean({ default })`. Assert the serialized schema carries each
  default, migrate it, assert the physical defaults, insert a row that omits all
  four, and assert the database returns the default values. Also add
  `tests/http/schema.test.ts` to prove `schemaSnapshot` exposes the default, and
  a `collection-service.test.ts` case that reads a database-applied default back
  through `view`.

#### 9. `packages/client/src/client/telemetry.ts` (Modify)

- **Type / Scope:** Client schema type comment.
- **Proposed Changes:** Replace "Only emitted for boolean fields today" with a
  statement that the default is emitted for every literal-capable field kind
  except `json` and `seqId`, when the value matches the kind.

#### 10. `packages/collection/src/collection/EGM.md` (Modify)

- **Type / Scope:** Component contract.
- **Proposed Changes:** Record that `fieldToProperty` writes the default for all
  literal-capable kinds, excludes `json` and `seqId`, applies the scalar guard,
  and that `required` already omits defaulted fields. Cite
  `serialize.ts:fieldToProperty`.

#### 11. `apps/landing/src/lib/docs/content/collections.md` (Modify)

- **Type / Scope:** User-facing docs.
- **Proposed Changes:** Add a short paragraph after the field table: a default is
  stored in the JSON Schema and becomes the column default when its value fits
  the field; adding or changing only a default on an existing collection
  produces a non-destructive migration; SQLite rebuilds the table once,
  PostgreSQL sets the default in place, MySQL modifies the column (copying a
  text column), and existing `NULL` rows are not rewritten. State that `json` and
  `seqId` never serialize a default and that removing a default can make the
  field required.

#### 12. `CHANGELOG.md` (Modify)

- **Type / Scope:** Release notes.
- **Proposed Changes:** Add a `### Fixed` entry under `## [Unreleased]` that
  names the newly serialized kinds, the excluded kinds, the scalar guard, and the
  non-destructive `alterColumn` behavior.

#### 13. `docs/designs/collection-field-defaults.md` (Create)

- **Type / Scope:** Accepted design record.
- **Proposed Changes:** Copy this draft after review and append the Goldfish and
  council outcomes, following the existing design records.

### Verification Plan

- **Build:** `pnpm --filter @gettersethya/mira-collection build`,
  `pnpm --filter @gettersethya/mira-client build`,
  `pnpm --filter @gettersethya/mira build`.
- **Unit tests:** `pnpm --filter @gettersethya/mira-collection test` and the
  focused migrator and dialect test files.
- **Full server suite:** `pnpm --filter @gettersethya/mira test`.
- **Static analysis:** `pnpm lint`.
- **Docs:** `pnpm --filter @gettersethya/mira-landing check:docs`.
- **Spikes:** S1 baseline, S2 serializer after the change, S3 real SQLite
  default-only migration, S4 PostgreSQL and MySQL renderers, S5 MySQL keyed text
  default on a second plan.
- **CI:** The workspace test matrix, including the database e2e jobs.

--------------------------------------------------------------------------------

## Review Outcomes

- **Goldfish design:** 94/100. No blocker or major after the classifier was
  tightened to accept only whole quoted literals and to handle the empty,
  escaped charset, leading-underscore, and `COLLATE` catalog forms.
- **Goldfish implementation readiness:** 93/100. No blocker or major. The
  typecheck, design-record, MySQL expression-default, and overclaim findings
  were resolved.
- **Council round 3:** architect 91, skeptic 90, operator 91; mean 90.7. All
  members at or above the target, no holdout.
- **CI:** PR #96 passes Browser smoke, Bun smoke, MySQL/MariaDB e2e, PGlite
  (e2e, packaging, Docker lock), PostgreSQL (e2e, 18 parity), and libSQL.
- **Accepted follow-ups:** boolean string normalization on SQLite (new creates
  are handled by #97; historical rows and raw SQL inserts are not repaired), and
  the remaining narrow classifier edges (`now`/parenthesized literals). Full
  length/range/format validation remains a future improvement. The
  create-response omission is resolved by #97.

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
