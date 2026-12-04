# Oracle coverage for the filter compiler, the collection serializer, and cursors

- **Author:** GetterSethya
- **Status:** Tracked and set up; council final 89 / 90 / 91, mean 90.0, READY
- **Date:** 2026-12-04

--------------------------------------------------------------------------------

## Overview

Mira has three small contracts that many other parts depend on:

1. `filterNodeToWhereClause` turns a filter tree into a SQL fragment and its
   bound values.
2. `toJSONSchema` turns field definitions into the collection JSON Schema that
   the database stores and the migrator reads.
3. `cursorFromSeqId` and `parseCursor` turn a `seqId` into a pagination cursor
   and back.

Each one is covered today by example-based tests. This design adds one oracle
per contract. An oracle states the contract as laws, generates many inputs and
sequences, computes the expected result with an independent model, and calls
the real code. It also runs a gap check, which changes the owned code in small
ways and reports every change that no law notices.

The oracle files are tracked and run in CI. They are linted with the oracles
ESLint preset, listed in the `AGENTS.md` oracle block, and pointed to from
`.agents/skills`. The dependency edits in `package.json` and `pnpm-lock.yaml`
are committed with them.

## The Problem

The existing tests pin examples that someone thought of. They do not cover the
interactions that matter most:

- The filter compiler builds two outputs, SQL text and a parameter array, by
  walking a tree. A value that lands in the wrong slot still produces valid SQL,
  so no test that only checks a few strings catches it. Null comparisons need
  SQL three-valued logic, not JavaScript truthiness.
- The serializer decides `required`, `x-indexes`, and whether to emit a default
  from several field flags at once. A mismatch between those decisions and the
  documentation produces a wrong column, a missing index, or a default that
  one code path honors and another ignores.
- Cursors cross a JSON boundary and a 64-bit integer boundary. A rounding or
  sign mistake silently skips or repeats rows during pagination.

Example tests cannot show the size of these input spaces. A generated check
can, and it can keep the answer stable while the code changes.

## Goals

- Three oracle files, each with prose laws, a model, generated histories, a
  driver that calls the real code, and a check with at least one calibration.
- Laws stated as user-visible promises, with the document or test that states
  each promise, not as restatements of the implementation.
- A filter model that judges row sets from real SQLite and PGlite execution,
  not SQL text.
- A serializer model that computes the keys, required set, indexes, defaults,
  and kind fields from the field definitions; the exact shapes are a stated
  limit covered by the existing serializer tests.
- A cursor model built on bigint range arithmetic and the documented numeric
  forms.
- The gap check run for every owned function, with each gap either closed or
  reported with its evidence.
- The smallest production fix for every bug the author confirms, oracle first.
- A design record that a later maintainer can use without replaying this
  session.

## Non-Goals

- Committing the oracle files, the Vitest configs, or the test dependencies.
- Changing the existing test suites, the lint gate, or CI.
- Validating default formats: relation targets, ISO dates, file existence,
  `maxLength`, or numeric ranges in defaults. The serializer already drops a
  value of the wrong scalar type, and the #94 design accepts the rest.
- Covering the rule compiler, the migrator, the dialect renderers, or the HTTP
  layer in this pass.
- Deciding the open questions below. They stay limits until the author decides.

## Open Questions

1. **What should a comparison with `null` mean?** Every comparison operator
   compiles its value as a bound `?`, so `eq(null)` is `= ?` and `neq(null)` is
   `!= ?`, both with a null parameter. SQL never treats either as true, so both
   match no row, and `not(eq(x))` on a row with a null `x` also drops it. The
   `.null()` and `.notNull()` operators exist for this. Reading one: that is
   correct SQL, and callers must use the null operators. Reading two: `eq(null)`
   should mean `IS NULL` and `neq(null)` should mean `IS NOT NULL`, as many
   query builders do. The two readings predict different row sets for every
   table with nulls.
2. **What should an empty or blank `after=` mean?** `parseCursor("")` and
   `parseCursor("  ")` return `0`, because `Number` maps both to `0`. On a
   `seqId` sort that is harmless. On any other sort, `?sort=title&after=`
   reaches the list service with cursor 0, finds no row 0, and fails with
   `Invalid cursor: row 0 no longer exists`, while omitting `after` starts from
   the beginning. Telemetry already treats an empty filter as absent, so the
   two request paths disagree. Reading one: empty means "from the beginning",
   and the list service should treat cursor 0 as no cursor. Reading two: the
   parser should return `null` for an empty or blank value, as the
   `parseCursor` doc's "absent cursor" wording suggests. A related value, `-0`,
   also passes the creator and the parser as a non-negative safe integer.
3. **Should a view field's index flag be ignored?** A view field declared
   `unique: true` or `indexed: true` still emits an `x-indexes` entry, while
   `ViewCollection.define` says "No indexes are supported." Reading one: the
   serializer should skip index collection for views. Reading two: the flag is
   preserved and inert because views are not migrated. The oracle strips the
   flags from its view histories until this is decided.

Two questions that look open are already decided by accepted records, so the
oracle pins them as they are:

- **Non-boolean boolean defaults.** `collection-field-defaults.md` accepts
  `0`, `1`, `"true"`, `"false"`, `"0"`, and `"1"` as defaults and emits the
  declared value; the create path normalizes it. SQLite repair of historical
  rows and raw inserts is an accepted follow-up.
- **Invalid defaults.** `collection-field-defaults.md` states that a mismatched
  default is ignored and the field stays optional because the definition still
  declares one. The oracle pins that pair; changing it is a new decision.

## Critical User Journeys

### CUJ 1: A maintainer runs an oracle

- **Given:** A clean checkout with the oracle files present and the test
  dependencies installed.
- **When:** The maintainer runs the package's oracle command.
- **Then:** Every law passes on the current code, the run prints how many
  histories entered each declared state, and the calibration proves the check
  rejects a wrong answer.

### CUJ 2: A change breaks a law

- **Given:** A branch that changes one owned function.
- **When:** The oracle runs.
- **Then:** The failure names the law, prints the smallest history, and gives a
  replay command. The maintainer can reproduce it without reading the model.

### CUJ 3: The gap check shows what the laws miss

- **Given:** A passing oracle.
- **When:** `oracle-gaps` runs on the owned source.
- **Then:** Each surviving mutant prints as one gap with one instruction. A gap
  under the approved laws is closed by widening a history or the check. A gap
  that needs a new rule is brought to the author as a design question.

## Technical Plan

### Shared shape

Each oracle file is a literate program. The opening comment states what the
oracle owns and the contract at a glance, then the mechanism, the laws, how the
oracle knows, and the limits. The code follows with the same order: model,
histories, driver, check, calibrations. Every property owns a literal list of
source entries, so the gap check knows which code to mutate.

The owned functions are:

| Oracle | Owns |
|---|---|
| Filter | `packages/collection/src/filter/compiler.ts#filterNodeToWhereClause` |
| Serializer | `packages/collection/src/collection/serialize.ts#toJSONSchema` |
| Cursor | `packages/mira/src/collection-service/cursor.ts#cursorFromSeqId`, `#parseCursor` |

The filter oracle builds the tree with the public `Filter` builder and passes
it to the compiler. The serializer oracle calls `toJSONSchema` directly with
the field definitions the builders produce, and supplies the system fields,
auth, and index options explicitly, so the serializer is the owned unit. The
cursor oracle calls both exported functions directly.

### Model provenance and limits

- **Filter, A2.** The model evaluates SQL three-valued semantics over rows; the
  compiler emits a string. The model does not import or call the compiler, and
  the engine (SQLite or PGlite) is the independent executor. The same model
  would answer for any SQL emitter with the same documented semantics. This is
  the strongest independence in the design.
- **Filter, A3.** The model restates the documented accept/reject rule table and
  the issue text; it is a specification, not an independent derivation. Zero
  gaps mean the generated inputs cover the table, not that the model was
  derived independently. The design states this as a limit.
- **Filter, A5.** The model applies the cast semantics directly (`String` for
  text, `Number` for numeric, normalized `0`/`1` for boolean) and the driver
  executes the cast SQL against SQLite. It is independent of the compiler's
  option calls.
- **Serializer.** The model is relational: it computes the property keys and
  order, the required set, the index list, the default presence, and the
  collection-kind fields from the field specs. It does not compare the exact
  property shapes, which are a stated limit covered by the existing serializer
  tests. Zero gaps means the relational model matches the output on the
  generated domain, not that it was derived independently.
- **Cursor.** C1 to C4 restate the documented conversion and its round trip.
  The model functions call neither production function, and the 2^63-1 bound is
  defined locally. There is no independent cursor model; the round-trip
  relation is the strongest check. The design states this as a limit.

### Oracle A: filter compiler

**What it owns.** `filterNodeToWhereClause`'s promise that a filter tree
becomes SQL that selects exactly the rows the filter describes, with every
value bound in order and every field validated against the collection schema.

**Contract at a glance.**

```ts
filterNodeToWhereClause(Filter.field("title").eq("hello"), schema, "posts", opts)
// → { sql: 't."title" = ?', params: ["hello"] }
filterNodeToWhereClause(Filter.field("status").in([]), schema, "posts", opts)
// → { sql: "1 = 0", params: [] }
filterNodeToWhereClause(Filter.field("secret").eq("x"), schema, "posts", opts)
// → ValidationError: hidden field cannot be filtered
```

**The hook.** The SQL string looks right for a tree with two comparisons, but
the interesting case is a nested `or` under a `not`: the params must come out in
the same left-to-right order as the tree, and a null on either side must make
the comparison unknown rather than false.

**The mechanism.** Three parts produce the result: the tree walk, which emits
one SQL fragment per node and concatenates params; the field table, which
decides each field's scalar type and whether it may be referenced; and the
dialect options, which quote identifiers, render the case-insensitive pattern,
cast placeholders, and encode values before binding.

**Laws.**

- **A1. Binding alignment.** For every filter that compiles, the number of
  placeholder tokens in `sql` equals `params.length`, and the params follow the
  tree's left-to-right order. A placeholder token is a `?` outside a quoted
  identifier; a field name that contains `?` is not a placeholder. The law is
  judged on the oracle's own option sets, where the pattern renderer consumes
  the placeholder once and emits it once; a caller-supplied renderer that adds
  its own `?` is outside this law. Authority:
  the JSDoc at `compiler.ts:149-152`, the operator construction at
  `compiler.ts:303-414`, and the "placeholder and params" cases in
  `tests/filter/compiler.test.ts`.
- **A2. Row selection.** For every filter, schema, and row set, the emitted SQL
  with its params, executed by SQLite and by PGlite with the PostgreSQL option
  set, selects exactly the rows for which the filter is true under SQL
  three-valued logic: a comparison with `null` is unknown, `and`/`or`/`not`
  follow the SQL truth tables, and a row is selected only when the result is
  true. The histories vary the row values, nulls included, but not the
  comparison value `null`, which is the open question below; a comparison whose
  value is null is outside this law until it is decided. Authority:
  `compiler.ts:133-164`, the operator table at `filter/types.ts:32-71`, and
  `packages/mira/src/dialect/dialect-postgres.ts:30, 63-65`.
- **A3. Rejection.** For every filter that names an unknown field, names a
  hidden field without `allowHiddenFields`, or carries a non-scalar value, or a
  value the field's type cannot accept (a boolean on a text field, a malformed
  numeric or boolean string, or an unsafe `seqId` number), compilation fails
  with `ValidationError` and produces no SQL. A real bigint in the signed
  64-bit range is accepted for a `seqId` field; the scalar message names
  bigint. A number on a text field and a numeric string on an integer field are
  accepted and cast, not rejected. Authority: `compiler.ts:137-147` and
  `compiler.ts:206-301`.
- **A4. Dialect profiles.** For every compile with the SQLite, PostgreSQL, or
  MySQL option profile, every field reference is quoted by the profile's
  identifier function and the pattern is rendered by the profile's pattern
  function with the value bound verbatim. Comparison and `IN` placeholders are
  cast to the field type except when their value is `null`, which stays uncast.
  A non-text `like` column and its pattern are cast to text when the profile
  casts. `encodeValue` sees each bound comparison or `IN` value exactly once,
  in order, and the `like` pattern bypasses it. Authority: the
  `FilterCompileOptions` JSDoc at `compiler.ts:8-38`, the option paths at
  `compiler.ts:124-131, 322-373` (null branches at 322 and 345, `like` at
  362-372), and the dialect option implementations at
  `dialect-postgres.ts:30, 63-65` and `dialect-mysql-core.ts:68-75`.
- **A5. Cross-type casts.** For every accepted cross-type value, the SQL
  compiled with a cast profile selects exactly the rows where the cast value
  matches: a number on a text field compares as its text, a numeric string on
  an integer or number field compares as its number, and a boolean string on a
  boolean field compares as a normalized `0`/`1`. Authority:
  `compiler.ts:303-328` and the dialect cast implementations.

**How the oracle knows.** The model is a three-valued evaluator over the same
tree. It has one rule per operator: comparison, `in`, `like`, `null` checks,
and the three combinators. It reads the column type from a fixed schema table
and applies the documented validation rules. The driver builds the tree with
the public `Filter` builder, compiles it with the base option set for row
selection and with the cast set for A4 and A5, creates an in-memory SQLite
table, inserts the generated rows, and executes the emitted statements with
their params. It records the compile result, the placeholder token count, the
params and cast sequences, and the selected row ids. The check compares the row
sets and the ordered sequences with the
model, checks the binding alignment, and checks that the dialect profile made
one cast call for every typed placeholder and one encode call per bound value
in order. A compilation error is an observation, so the model predicts it for
invalid histories.

**Histories.** A history is a set of rows plus a filter tree. Rows are drawn
from per-column domains that include nulls, empty strings, boundary numbers,
and text that exercises `%` and `_`. The tree grammar covers every operator,
nesting up to depth three, and invalid inputs (hidden field, unknown field,
`constructor`, array value, wrong scalar type). Constructed histories force an
empty `IN`, a null comparison, a `like` on a non-text column, a field name that
needs quote escaping, and a tree with two comparisons on the same field so a
swapped param is visible.

**States and calibrations.** A1 declares `compiled` and compares the params
sequence; A2 `compiled` and `rows` on SQLite, plus `compiled`, `rows`, `like`,
`empty-in`, and `nested` on PGlite; A3 `rejected`, `hidden`, and `compiled`;
A4 `compiled` and
`like` on SQLite, plus `sqlite`, `postgres`, `mysql`, `like`, and `value-free`
on the profile oracle; A5 `compiled`, `rows`, `text-cast`, `integer-cast`,
`number-cast`, and `boolean-cast`. Each property carries one calibration that
corrupts its observation: A1 the params sequence, A2 the selected ids, A3 the
error issue, A4 the cast-value sequence, A5 the selected ids.

**Dialect coverage.** The compiler is engine-neutral: it emits `?` placeholders
and an option bag. The oracle covers that boundary in four places:

- **SQLite execution** in `compiler.oracle.ts`, with `node:sqlite`, `LIKE`,
  identity casts, and boolean `0`/`1` encoding.
- **PostgreSQL execution** in `compiler.pglite.oracle.ts`, with in-process
  PGlite, `ILIKE`, `::` casts, boolean binding, and a `?` to `$n` rewrite.
- **Option profiles** in `compiler.dialects.oracle.ts`, checking SQLite,
  PostgreSQL, and MySQL identifier quoting, pattern operator, cast style, and
  parameter count.
- **Server engines** in the e2e suites: the shared HTTP harness runs PGlite and
  PostgreSQL, and the MySQL/MariaDB and libSQL suites each add an empty `IN`, a
  case-folding `like`, and a nested `and`/`not` filter with exact rows.

**Limits.** The row-set model runs on SQLite and PGlite, not on a server
PostgreSQL, MySQL, MariaDB, or sqld process; those engines' execution is the
e2e suites' contract. The profile oracle checks the emitted fragment, not its
execution on MySQL. `json` fields are compared as text. The model does not test
storage-class ordering across different SQL types, because the grammar keeps
each comparison's value in the column's own type. A comparison value of `null`
is the open question below and is not generated. A2 keeps each comparison value
in the column's own type; A5 covers the accepted cross-type casts with the cast
profile. The rejection grammar covers the numeric, bigint, and boolean
string edges, the check observes the validation issue text, and a real bigint
is now an accepted scalar for a `seqId` field. The gap check is 0 after that
fix and the validator simplification. A5 uses a synthetic cast profile because
SQLite's real cast is identity; it checks the compiler's cast argument and the
casted comparison, not a server dialect.

### Oracle B: collection serializer

**What it owns.** `toJSONSchema`'s promise that a field map becomes one JSON
Schema whose properties, required list, indexes, defaults, and kind-specific
system fields match the field definitions and the documented conventions.

**Contract at a glance.**

```ts
BaseCollection.define("posts", { title: Field.text(), views: Field.integer({ default: 0 }) }).schema
// → properties id, seqId, title, views, created, updated;
//   required [title]; views property has default 0
BaseCollection.define("posts", { email: Field.email({ unique: true }) }).schema
// → x-indexes [{ fields: ["email"], unique: true }]; no unique key on the property
ViewCollection.define("v", "SELECT 1", { id: Field.text().view(), seqId: Field.integer().view() }).schema
// → no injected system fields; both properties carry x-view-only
```

**The hook.** A field with a declared default that does not match its kind is
dropped from the property, but it is also removed from `required`, because the
two decisions read different things. The schema then says "optional, no
default", and a create writes `NULL`. The #94 design calls this "ignored"; the
oracle must pin exactly which declaration produces which pair.

**The mechanism.** The serializer walks the field map once. For each field it
builds a property from the kind table, then adds the default when the value is
renderable and the flags. In the same pass it appends the field name to
`required` when the field is not optional and declares no default, and appends
its index entries. System fields are inserted before user fields, and the
collection-level indexes are appended after the field-level ones.

**Laws.**

- **B1. Property map.** For every kind and field map, `properties` contains
  `id` and `seqId` for base and auth collections but not views, the system
  fields for the collection kind, every user field under `name ?? key`, and
  `created` and `updated` for non-view collections, in that order. The exact
  property shapes (types, constraints, relation target, file options) are a
  stated limit: the existing serializer tests cover them. Authority:
  `serialize.ts:30-40, 86-99, 140-205` and the `AGENTS.md` design conventions.
- **B2. Required list.** For every schema, `required` is the
  `options.systemFields` entries without a default, which for auth means email
  and password, followed by every field in the map in declaration order that is
  not optional and declares no default. For a view, that map is the view's own
  field map, so its declared `id` and `seqId` come first. `id`, `seqId`,
  `created`, and `updated` are never required for a base or auth collection,
  and the key is absent when the list is empty. Authority:
  `serialize.ts:57-70, 98` and `serialize.test.ts:19-20`.
- **B3. Index normalization.** For every schema, `x-indexes` walks the fields
  in declaration order and, for each field, appends its `unique` entry when it
  is unique and then its `indexed` entry when it is indexed. An indexed field
  declared before a unique field therefore puts its entry first. The
  collection-level indexes follow, in the order given. The key is absent when
  empty, and a system field appears only when the collection declared it. The
  `unique` and `indexed` flags never appear on a property. Authority:
  `serialize.ts:72-88` and `AGENTS.md` ("normalized into `x-indexes` ... never
  appear on properties").
- **B4. Defaults.** For every field, a `default` is emitted exactly when the
  declared value is renderable for the kind: a string for the string-backed
  kinds, a member of the literal list for `literalText`, a finite number for
  `number`, an integer for `integer`, and a boolean, `0`, `1`, or one of the
  four boolean strings, case-insensitive, for `boolean`. `null` is renderable.
  `json` and `seqId` never emit a default. Authority:
  `serialize.ts:104-138` and `docs/designs/collection-field-defaults.md`.
- **B5. Collection kind.** For every auth collection, the email, password, and
  `emailVerified` properties appear, `required` contains email and password,
  the email unique index is the first collection-level index, and it comes
  after any field-level index the author declared. For every view whose fields
  are all declared with `.view()` and carry no index flags, no system fields
  are injected, every property carries `x-view-only`, the query is present, and
  there is no `x-indexes`. A view field without `.view()`, or with `unique` or
  `indexed`, is outside this law: the builder type enforces `.view()` only for
  `id` and `seqId`, and the serializer would emit the flag it is given.
  Authority: `auth.ts:45-101`, `view.ts:22-44`, and `AGENTS.md`.

**How the oracle knows.** The model reads the field spec map, applies the kind
table, and computes the property objects, the required list, and the index
list. It never imports the serializer. The driver calls `toJSONSchema` for the
chosen kind and observes the schema. The check
compares the property keys and order, the required array in order, and the
index array in order.

**Histories.** A history is a collection kind, an optional auth email option
set, a map of field specs (one to five fields), and optional collection-level
indexes. Field specs vary kind, `name`, `required`, `unique`, `indexed`,
`hidden`, `viewOnly`, constraints, relation target, file options, and defaults
that are valid, invalid, `null`, or absent. Constructed histories force a text
default, a `literalText` default outside its list, a boolean string default, a
`json` default, a field under an alternate name, a view collection, and an auth
collection with a unique user field so the email index is not first. States:
B1 `base`, `auth`, `view`; B2 `optional`, `required`; B3 `indexed`,
`auth-email`; B4 `emitted`, `dropped`; B5 `auth`, `view`.

**Calibrations.** B2 sorts `required`; B3 reverses the index list; B4 drops an
emitted default; B5 moves the email index position. B1 has no shape calibration
because the exact shapes are a stated limit.

**Limits.** The oracle checks the schema object, not the DDL a dialect renders
from it, and not the input schemas the service builds. It does not validate
default values beyond the renderable check. It does not test duplicate field
names or two fields that map to one column; that is an author error and a
separate question.

### Oracle C: cursors

**What it owns.** `cursorFromSeqId` and `parseCursor`'s promise that a
non-negative 64-bit `seqId` becomes a JSON-safe cursor and comes back without
loss, while everything outside that domain becomes `null`.

**Contract at a glance.**

```ts
cursorFromSeqId(42) // → 42
cursorFromSeqId(9223372036854775807n) // → "9223372036854775807"
cursorFromSeqId(-1) // → null
parseCursor("9223372036854775807") // → "9223372036854775807"
parseCursor("1.9") // → 1
parseCursor("nope") // → null
```

**The hook.** A `seqId` above 2^53 is exact as a bigint but loses precision as
a JavaScript number. The cursor must therefore keep it as a decimal string, and
the parser must not route it through `Number`.

**The mechanism.** Two conversions. The creator maps a number only when it is a
safe integer, maps a bigint inside the 64-bit range to its decimal string, and
accepts a canonical string. The parser first tries `Number` and floors a finite
non-negative result when the floor is a safe integer, then falls back to the
canonical decimal string, and returns `null` otherwise.

**Laws.**

- **C1. Cursor creation.** For every safe non-negative integer the cursor is
  that number; for every non-negative bigint at or below 2^63-1 it is the
  decimal string; a canonical decimal string stays itself; anything negative,
  fractional, non-finite, unsafe, or above 2^63-1 is `null`. The two ranges
  differ: a JavaScript number must be a safe integer at or below 2^53-1, while
  a bigint may go to 2^63-1. Authority: `cursor.ts:16-38`.
- **C2. Canonical input.** For every canonical decimal string at or below
  2^63-1, `parseCursor` returns the same numeric value: a number when the value
  is a safe integer, and the same string when it is larger, so no precision is
  lost. Authority: `cursor.ts:40-59` and the canonical-string cases in
  `tests/collection-service/cursor.test.ts`.
- **C3. Numeric input.** For every string or null, `parseCursor` returns `null`
  for null, parses a string with JavaScript's `Number` and floors a finite
  non-negative result when the floor is a safe integer (empty and blank become
  0), otherwise falls back to the canonical string rule, then to `null`.
  Authority: `cursor.ts:40-59`. A decimal within one `Number` ulp of an integer
  can round up, so `0.99999999999999999` parses as 1; the doc makes `Number`
  the contract, and exact decimal flooring would be a different one.
- **C4. Round trip.** For every cursor the system emits, feeding its string
  form back to `parseCursor` returns a cursor that denotes the same `seqId`:
  the two are equal as decimal values. The JavaScript type may change, because
  a bigint cursor is a string and a small value comes back as a number.
  Authority: `cursor.ts` and the pagination use at `http/params.ts:58-63`.

**How the oracle knows.** The model uses bigint arithmetic and the documented
canonical-decimal grammar. It never calls either function. The driver calls the
real function and observes the returned value together with its type, number,
string, or `null`, so a lossless string and a rounded number cannot be confused.
The check compares both.

**Histories.** The creator accepts generated numbers (safe, unsafe, negative,
fractional, `-0`, `NaN`, infinities), bigints (zero, boundary, out of range), and
other values (canonical strings, non-canonical strings, `null`, booleans,
objects). The parser accepts generated strings built from digits, signs,
decimal points, exponents, hex prefixes, surrounding whitespace, and long
digit runs, plus `null`. The round-trip property takes a creator input and feeds
the cursor's string form back.

**States.** C1 `number-cursor`, `string-cursor`, `rejected`; C2 `safe`,
`large`; C3 `number`, `string`, `null`; C4 `number`, `bigint`.

**Calibrations.** C1 swaps the cursor type; C2 swaps the parsed type; C3
shifts the floored value; C4 drops the parsed cursor.

**Limits.** The oracle tests both functions directly, not the HTTP route that
passes `after`. It does not test a tampered or signed cursor because the
format has no signature. It does not decide the empty-`after=` question.

### Running the oracles

Each package gets a separate Vitest config, so the existing suite is unchanged:

- `packages/collection/vitest.oracle.config.ts` with
  `include: ["tests/**/*.oracle.ts"]` and the existing `@` alias.
- `packages/mira/vitest.oracle.config.ts` with
  `include: ["tests/collection-service/*.oracle.ts"]` and the existing `@`
  alias.

The oracle command per package is
`pnpm --filter <package> exec vitest run --config vitest.oracle.config.ts`.
The gap check is the only way the oracles are run for evidence, and it needs
the oracle config explicitly because the package's default config selects only
`*.test.ts`:

- `pnpm exec oracle-gaps --package packages/collection --source src/filter/compiler.ts,src/collection/serialize.ts --config vitest.oracle.config.ts --test-timeout 150000 --seed 20261204`
- `pnpm exec oracle-gaps --package packages/mira --source src/collection-service/cursor.ts --config vitest.oracle.config.ts --test-timeout 150000 --seed 20261204`

The oracle files and configs are tracked. `package.json` and
`pnpm-lock.yaml` include `@tanstack/oracles`, `fast-check`,
`@electric-sql/pglite`, `eslint`, `@tanstack/eslint-plugin-oracles`, and
`@typescript-eslint/parser`. The files are inside the packages' lint and
typecheck globs; `pnpm lint:oracles` runs the oracles ESLint preset, and
`pnpm test:oracles` runs both configs. The CI `Oracles` job runs both.

A failed law prints the history as the framework's data encoding, which for
the filter oracle is the filter tree and the rows, and for the other two is the
input under test. The check's difference text names the stage that disagreed
(compile, execute, or model) and includes the SQL, the params, and the expected
and actual row ids or values, so a harness mistake is distinguishable from a
compiler mistake.

### Bug policy

Every bug the oracle confirms is written into the oracle first, then fixed in
production with the smallest change that makes the failing law pass. The design
record and the pull request list each bug with the before and after run. No
oracle is weakened to make a run pass. A gap that needs a rule no approved law
states becomes a design question for the author.

### Repository setup

The oracles are tracked and set up:

- The two Vitest configs and the `test:oracles` script.
- The oracles ESLint preset (`eslint.oracle.config.mjs`) and the
  `lint:oracles` script.
- The `AGENTS.md` oracle block, which records the laws, the workflow, the lint
  and typecheck rules, the oracle glob, and the gap-check commands.
- Five `.agents/skills/oracles-*` pointers. The `.claude` directory is
  gitignored, so no pointer was written there.
- The CI `Oracles` job: it installs, builds collection and client, runs
  `pnpm test:oracles`, and runs `pnpm lint:oracles`.

## Alternatives Considered

### Alternative A: More example-based tests

- **Pros:** Fast, no new dependency, familiar to maintainers.
- **Cons:** Each test pins one example. The gaps are in interactions: param
  order in a nested tree, three-valued null logic, the split between `required`
  and the renderable default, and precision above 2^53.
- **Reason for Rejection:** Rejected by author. The existing suite already has
  the examples, and they did not catch the interactions the probes had to
  model.

### Alternative B: Property tests with hand-written predicates

- **Pros:** Uses the repository's Vitest, small files, fast runs.
- **Cons:** The predicate usually repeats the implementation, so it agrees with
  the code by construction. There is no model to compare, no calibration, and
  no gap check.
- **Reason for Rejection:** Rejected by author. An oracle needs an answer
  computed the simple way, not a second copy of the code.

### Chosen design: an oracle with a model, generated histories, and the gap check

The two rejected alternatives above were weighed against this one, which the
author chose:

- **Pros:** The independent A2 and C4 checks state the user-visible rules; the
  histories cover the domain, calibrations prove the check can fail, and the gap
  check shows what the laws still miss. The A3 and serializer tables are
  disclosed specification limits.
- **Cons:** Three files, two configs, and a new test dependency. The filter
  oracle needs a real SQLite table, which adds setup and a few hundred
  milliseconds per run.

## Non-Functional Requirements

- **Runtime.** Each oracle file should finish in a few seconds. The filter
  oracle creates one in-memory table per history; the model and driver are
  synchronous. The cursor and serializer oracles are pure and fast.
- **Determinism.** Every property uses at least one fixed seed. The driver
  records values, not clock readings or random ids, so a replay reproduces the
  same trace.
- **Isolation.** The oracle configs select only `*.oracle.ts`, so
  `pnpm -r test` and the lint gate keep their current behavior. The existing
  Vitest configs are not edited.
- **Rollback.** The oracle files and configs are tracked, so rollback is a
  normal revert. Production fixes are ordinary commits.
- **Security.** The filter oracle executes only generated SQL from the
  compiler under test, against an in-memory database with fixture data. It does
  not open a network port or touch a file.

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `packages/collection/tests/filter/compiler.oracle.ts` (Create, tracked)

- **Type / Scope:** Oracle file for the filter compiler.
- **Proposed Changes:** Law block, three-valued model, history grammar over
  rows and trees, SQLite driver, check, and calibrations. Owns
  `src/filter/compiler.ts#filterNodeToWhereClause`.

#### 2. `packages/collection/tests/collection/serialize.oracle.ts` (Create, tracked)

- **Type / Scope:** Oracle file for the collection serializer.
- **Proposed Changes:** Law block, field-spec model, generated collections,
  direct `toJSONSchema` driver, check, and calibrations. Owns
  `src/collection/serialize.ts#toJSONSchema`.

#### 3. `packages/collection/vitest.oracle.config.ts` (Create, tracked)

- **Type / Scope:** Vitest config for the collection oracles.
- **Proposed Changes:** `include: ["tests/**/*.oracle.ts"]` and the `@` alias,
  mirroring `vitest.config.ts`.

#### 4. `packages/mira/tests/collection-service/cursor.oracle.ts` (Create, tracked)

- **Type / Scope:** Oracle file for cursor creation and parsing.
- **Proposed Changes:** Law block, bigint model, generated inputs, direct
  driver, check, and calibrations. Owns
  `src/collection-service/cursor.ts#cursorFromSeqId` and `#parseCursor`.

#### 5. `packages/mira/vitest.oracle.config.ts` (Create, tracked)

- **Type / Scope:** Vitest config for the Mira oracle.
- **Proposed Changes:** `include: ["tests/collection-service/*.oracle.ts"]` and
  the `@` alias, mirroring `vitest.config.ts`.

#### 6. `package.json`, `pnpm-lock.yaml` (Modify, committed)

- **Type / Scope:** Test dependencies and scripts.
- **Proposed Changes:** Add `@tanstack/oracles`, `fast-check`,
  `@electric-sql/pglite`, `eslint`, `@tanstack/eslint-plugin-oracles`, and
  `@typescript-eslint/parser` as dev dependencies at the workspace root, and
  add `test:oracles` and `lint:oracles`. The package manifests are not modified;
  the root install resolves for both packages. The versions are in the
  lockfile.

#### 7. `docs/designs/oracle-coverage.md` (Create, committed)

- **Type / Scope:** Design record.
- **Proposed Changes:** This document, with the probe evidence, the approved
  laws, the limits, the review outcomes, and the gap-check result.

#### 8. `CHANGELOG.md` (Modify, committed only if a production fix ships)

- **Type / Scope:** Release note.
- **Proposed Changes:** One `Fixed` entry per confirmed bug, naming the
  behavior and the law that now holds it.

#### 9. `packages/collection/src/filter/builder.ts` (Modify, committed)

- **Type / Scope:** JSDoc example.
- **Proposed Changes:** Replace the `Filter.field("tags").contains("effect")`
  line with `.like("%effect%")`. The filter operand has no `contains` method;
  only the rule builder does. A user who copies the example gets a type error.
  This is a documentation bug found while reading, not a behavior change, and
  no law covers it.

#### 10. `packages/collection/tests/filter/compiler.pglite.oracle.ts` (Create, tracked)

- **Type / Scope:** PostgreSQL execution oracle.
- **Proposed Changes:** The same three-valued row-set law over the five typed
  columns, run against in-process PGlite with the PostgreSQL options and a
  `?` to `$n` rewrite.

#### 11. `packages/collection/tests/filter/compiler.dialects.oracle.ts` (Create, tracked)

- **Type / Scope:** Dialect-profile oracle.
- **Proposed Changes:** Generated filters across the SQLite, PostgreSQL, and
  MySQL option profiles, comparing identifier quoting, pattern operator, cast
  style, and parameter count.

#### 11a. `packages/collection/tests/filter/compiler.cross-type.oracle.ts` (Create, tracked)

- **Type / Scope:** Cross-type cast oracle.
- **Proposed Changes:** Generated accepted cross-type filters with the SQLite
  cast profile, executed against an in-memory table, compared to an independent
  cast-value model. Covers a number on text, a numeric string on integer and
  number, and a boolean string on boolean.

#### 12. `packages/mira/src/collection-service/decode.ts` (Modify, committed)

- **Type / Scope:** Production fix, found by the filter oracle's model.
- **Proposed Changes:** The row encoder normalizes the four lowercase forms the
  filter compiler accepts (`"true"`, `"false"`, `"0"`, `"1"`) and the uppercase
  equivalents a write may carry to `0`/`1` for boolean columns. The compiler
  still rejects uppercase, so uppercase is a write form only. The oracle's
  model predicted the match and the production encoder did not provide it; the
  fix is verified by the decode unit test and the e2e suites, since the encoder
  is outside the collection oracle's owned code.

#### 13. `packages/mira/tests/collection-service/decode.test.ts` (Modify, committed)

- **Type / Scope:** Unit test for the encoder fix.
- **Proposed Changes:** Assert that each boolean string form becomes `0` or `1`,
  including an uppercase form.

#### 14. `packages/collection/src/collection/serialize.ts` and
`packages/mira/src/collection-service/cursor.ts` (Modify, committed)

- **Type / Scope:** Small production simplifications the gap check requested.
- **Proposed Changes:** `isRenderableDefault` checks `json`/`seqId` first and
  drops the always-false `undefined` guard; `parseCursor` drops the
  `Number.isNaN` check that `>= 0` already rejects; `isCanonicalCursorString`
  becomes one boolean expression. No behavior changes, and the oracles pass
  before and after.

#### 15. E2E filter assertions (Modify, committed)

- **Type / Scope:** `packages/mira/tests/databases/_harness/http.ts`,
  `mysql.e2e.test.ts`, `libsql.test.ts`, `libsql-sqld.e2e.test.ts`.
- **Proposed Changes:** Add an empty `IN` (zero rows), a case-folding `like`,
  and a nested `and`/`not` filter with exact expected titles, through the HTTP
  filter parameter, for PGlite/PostgreSQL, MySQL/MariaDB, and libSQL.

#### 16. `eslint.oracle.config.mjs` (Create, committed)

- **Type / Scope:** Oracles lint config.
- **Proposed Changes:** The oracles plugin's recommended and production presets
  with the TypeScript parser, scoped to the repository. `pnpm lint:oracles` runs
  it.

#### 17. `AGENTS.md` (Modify, committed)

- **Type / Scope:** Agent instructions.
- **Proposed Changes:** The `@tanstack/oracles` block: laws and code ownership,
  probe-first and red-first workflow, the lint and typecheck rules, the oracle
  glob, and the gap-check commands.

#### 18. `.agents/skills/oracles-*` (Create, committed)

- **Type / Scope:** Repository skill pointers.
- **Proposed Changes:** Five pointers (`explore`, `design`, `review`,
  `evaluate-review`, `setup`) that read the installed package skills. `.claude`
  is gitignored, so no pointer is written there.

#### 19. `.github/workflows/ci.yml` (Modify, committed)

- **Type / Scope:** CI.
- **Proposed Changes:** The `Oracles` job: install, build collection and client,
  run `pnpm test:oracles`, and run `pnpm lint:oracles`.

### Verification Plan

- **Compilation/Build:** build the collection and client packages first, because
  the Mira typecheck resolves the client's `dist` declarations:
  `pnpm --filter @gettersethya/mira-collection build` and
  `pnpm --filter @gettersethya/mira-client build`. Then run the package
  typecheck for both packages.
- **Oracle runs:** `oracle-gaps` on each owned source with the seed and the
  oracle config above. A pass means every law held on every generated history;
  the report lists the gaps.
- **Unit tests:** the existing package suites must keep passing:
  `pnpm --filter @gettersethya/mira-collection test` and
  `pnpm --filter @gettersethya/mira test`.
- **Static analysis and lint:** `pnpm lint` for any committed production file.
  The oracle files are typechecked with the package `tsc --noEmit`.
- **End-to-end:** not applicable. The oracles call library code directly and do
  not start a server.
- **Test coverage requirement:** every property has at least one calibration,
  and every owned function appears in the gap report with its gaps closed or
  reported.

## Review Outcomes

Four independent Goldfish reviews covered the concepts brief and this draft:
YAGNI and maintenance, compatibility and cost, developer ergonomics, and the
inventive catalyst. Their blockers and majors are resolved as follows:

- **Auth index order.** The law no longer says the email index is first in the
  whole array. Field-level entries come first; the email index is the first
  collection-level entry. A constructed history adds a unique user field.
- **Index order between fields.** The law now matches the per-field walk: a
  field's `unique` entry, then its `indexed` entry, in declaration order.
- **Required source.** The law now names `options.systemFields` (auth email and
  password) and states that the generated `id`, `seqId`, `created`, and
  `updated` are never required.
- **View collections.** The law is conditional on every field being declared
  with `.view()` and carrying no index flags; a view field without `.view()` or
  with an index flag is stated as a limit.
- **Cursor round trip.** The law is value identity over the decimal value, and
  the driver observes the returned type. `parseCursor("123")` may return the
  number 123 for the string cursor `"123"`.
- **Canonical cursor input.** The law returns the same numeric value, as a
  number for safe integers and as the string above them, not the same string.
- **Null and `like` options.** The option law carves out the uncast null
  placeholders and the `like` pattern that bypasses the encoder.
- **Binding alignment.** Placeholder tokens are counted outside quoted
  identifiers, and the law is scoped to the oracle's own renderers.
- **Row selection.** The law is scoped to SQL executed by SQLite, which is the
  engine the oracle runs.
- **Decided questions.** The boolean default form and the invalid-default
  behavior are cited from the accepted #94 and #97 records instead of being
  reopened.
- **Empty `after=`.** The question now carries the 400 on a non-`seqId` sort as
  evidence, next to the telemetry path that treats an empty filter as absent.
- **Tracked delivery.** The dependency edits, oracle files, configs, lint
  preset, `AGENTS.md` block, `.agents` pointers, and CI job are tracked. The
  earlier untracked-delivery note is superseded.
- **Failure output.** The draft names what a failed law prints and which stage
  disagreed.
- **`contains` example.** The `builder.ts` JSDoc example is listed as a
  committed documentation fix.

## Oracle Findings and Gap Results

- **Bug found and fixed.** The filter compiler accepts `"true"`, `"false"`,
  `"0"`, and `"1"` as boolean filter values, but the row encoder only converted
  real booleans. A filter or write using one of those forms therefore stored
  text or matched nothing on SQLite. The oracle's model predicted the correct
  match and the production path did not, which exposed the gap. The encoder now
  normalizes the four lowercase forms the compiler accepts, plus the uppercase
  forms a write may carry, to `0`/`1` for boolean columns. The filter compiler
  still rejects uppercase, so uppercase is a write form only. The production
  encoder is verified by the decode unit test and the e2e suites, not by the
  collection oracle, because the encoder lives in Mira and is outside the
  oracle's owned code.
- **Open question found by the oracle.** A view field with `unique: true`
  emits an `x-indexes` entry, contradicting `ViewCollection.define`'s "No
  indexes are supported." The oracle strips the flag from view histories and
  records the question instead of pinning either reading.
- **Cursor gap check:** 66 tests, 0 gaps. The check found a missing null
  history, a missing bigint zero, two redundant production guards, and driver
  crashes that were not recorded as observations; all are closed.
- **Serializer gap check:** 66 tests, 0 gaps. B1 now checks the property keys
  and order; the exact shapes are a stated limit covered by the existing
  serializer tests. The 0 includes work-only kills on shape code that B1 no
  longer compares, so the gap result is not evidence for the shape surface; the
  existing serializer tests are. The check found driver crashes not recorded as
  observations, the `x-auth` pass-through, the `seqId` property arm, and an
  always-false `undefined` guard; all are closed.
- **Filter gap check:** 240 collection tests across the five files. The
  row-selection, dialect, cross-type, and rejection laws closed the compiler,
  and 0 mutants remain open. The check found an unreachable bigint branch:
  `isValidBigint` accepted a real bigint, but `isScalar` rejected it first and
  the error message asked for a bigint. A real bigint in the signed 64-bit
  range is now accepted for a `seqId` field, with a test.
- **Reports:** the check writes its report under the OS temp directory; the last
  filter report is
  `oracle-gaps-f95074adefba/out/2026-12-04T05-38-13-812Z-bf074591/summary.md`.

## Council

Final re-score: architect 89, skeptic 90, operator 91; mean 90.0, minimum 89.
The target of 90 is met and the run closed `READY`.

The one stated limit is the serializer shape surface: B1 checks keys and order,
and the existing serializer tests cover the exact shapes. The architect's 89
records that residual and the prose that used to claim independent models where
the provenance says A3, the serializer, and C1 to C4 restate the documented
tables. That prose is corrected here. A future pass can add a shape oracle or
keep the existing tests as the backstop.

--------------------------------------------------------------------------------

<!-- Provenance: Drafted with EGM. -->
