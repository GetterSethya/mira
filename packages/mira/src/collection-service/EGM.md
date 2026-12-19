# Collection Service

## Overview

The business-logic layer between the HTTP router and schema-agnostic `Repository`. Every operation validates input against Effect Schema codecs generated from the collection's JSON Schema, compiles and binds `x-rules`, manages system fields (`seqId`, `created`, `updated`), encodes/decodes dialect-specific storage representations (SQLite booleans), strips `x-hidden` fields for non-admin callers, paginates by `seqId` cursor (with a sort-value keyset for non-`seqId` sorts), enforces auth-collection credential rules (hashing, `passwordConfirm`, `oldPassword`, `emailVerified`, additive `manage` rule), resolves relation `expand`s with the target's `view` rule, and best-effort deletes replaced/removed files and their thumbnails. It is parameterised per collection set by `makeCollectionServiceLayer(allCollections)`.

## Interface

- `CollectionService` â€” service tag with `list`, `view`, `create`, `createMany`, `update`, `delete`: `[collection-service.ts:CollectionService]`
- `CollectionService.list(collection, cursor, perPage, ctx, filter?, sort?, select?, expand?)` â€” returns `CursorPage` (items + `nextCursor`): `[collection-service.ts:CollectionService]`
- `CollectionService.view(collection, id, ctx, select?, expand?)` â€” returns one `RepoRecord` or `NotFoundError`: `[collection-service.ts:CollectionService]`
- `CollectionService.create(collection, data, ctx)` / `update(collection, id, data, ctx)` / `delete(collection, id, ctx)`: `[collection-service.ts:CollectionService]`
- `CollectionService.createMany(collection, records, ctx)` â€” inserts every record through the `create` path inside one `sql.withTransaction`; returns the created rows in input order: `[collection-service.ts:CollectionService]`
- `CollectionService.updateMany(collection, updates, ctx)` â€” updates `{ id, data }` entries through the `update` path inside one transaction; returns updated rows in input order: `[collection-service.ts:CollectionService]`
- `CollectionService.deleteMany(collection, ids, ctx)` â€” deletes every id through the `delete` path inside one transaction; returns the ids deleted, in input order: `[collection-service.ts:CollectionService]`
- `MAX_BULK_RECORDS` â€” 1 000; the shared maximum batch size for bulk create/update/delete. `MAX_BULK_CREATE_RECORDS` remains as a deprecated alias: `[collection-service.ts:MAX_BULK_RECORDS]`
- `makeCollectionServiceLayer(allCollections)` â€” builds the layer; requires `Repository`, `SqlClient`, `FileStorage`, `Dialect`, `AuthService`: `[collection-service.ts:makeCollectionServiceLayer]`
- `CollectionServiceLive` â€” deprecated empty-collection layer kept for compatibility: `[collection-service.ts:CollectionServiceLive]`
- `RequestCtx` (type) â€” `auth?`, `headers`, `query`, `body?`, `admin?`: `[context.ts:RequestCtx]`
- `Cursor` (type) - opaque `number | string` list cursor: `[context.ts:Cursor]`
- `CursorPage` (type) â€” `items`, `nextCursor`: `[context.ts:CursorPage]`
- `cursorFromSeqId(value)` - normalizes a driver `number`, `bigint`, or canonical decimal string to a JSON-safe cursor; rejects unsafe and out-of-range values: `[cursor.ts:cursorFromSeqId]`
- `parseCursor(raw)` - parses `after`, preserving safe legacy number forms and keeping large canonical strings unrounded: `[cursor.ts:parseCursor]`
- `NotFoundError` â€” tagged 404 error (`collection`, `id`): `[errors.ts:NotFoundError]`
- `ForbiddenError` â€” tagged 403 error (`collection`, `action`): `[errors.ts:ForbiddenError]`
- `ReadOnlyError` â€” tagged 405 error raised by view collections: `[errors.ts:ReadOnlyError]`
- `PayloadTooLargeError` â€” tagged 413 error (`limit`, `detail`): `[errors.ts:PayloadTooLargeError]`
- `CollectionError` (type) â€” union of the above plus `ValidationError` and `SqlError`: `[errors.ts:CollectionError]`
- `ValidationError` â€” re-exported from the client package: `[errors.ts:ValidationError]`
- `makeRowDecoder` / `makeRowEncoder` â€” dialect-gated `0`/`1` â‡„ boolean conversion: `[decode.ts:makeRowDecoder]`
- `makeProjectedListRowMapper(schema, storesBooleanAsInteger, projection)` â€” maps a list row in SELECT order, skips `seqId`, and preserves only projected keys plus `expand`: `[decode.ts:makeProjectedListRowMapper]`
- `RowDecoder`, `RowEncoder` (types) â€” decoder returns an `Effect`, encoder is pure: `[decode.ts:RowDecoder]`
- `stripHiddenFields(schema, record)` â€” allowlist filter dropping `x-hidden` and unknown keys: `[decode.ts:stripHiddenFields]`
- `toPublicRecord(schema, storesBooleanAsInteger, record)` â€” decode + strip for direct-read responses: `[decode.ts:toPublicRecord]`
- `InputSchemas` (type) â€” `create` and `update` Effect Schema codecs: `[input-schema.ts:InputSchemas]`
- `buildInputSchemas(colDef)` - derives create/update codecs from JSON Schema + field error callbacks; the create codec rejects a zero-length auth `password` with `must not be empty`, while the update codec stays permissive: `[input-schema.ts:buildInputSchemas]`
- `collectCreateDefaults(schema)` / `applyCreateDefaults(defaults, record)` - collects the declared defaults a create should write, reports invalid or unsafe field names, and fills the values into a row; generated, `json`, `seqId`, and `password` properties are skipped: `[create-defaults.ts:collectCreateDefaults]`
- `parseErrToValidationError(collection)` â€” formats `Schema.SchemaError` into issue strings: `[input-schema.ts:parseErrToValidationError]`
- `andWhere(a, b)` â€” AND-combines two `WhereClause`s and concatenates params: `[where.ts:andWhere]`
- `idClause(id, quote)` â€” `t.id = ?`: `[where.ts:idClause]`
- `cursorClause(after, quote, direction?)` - `t.seqId > ?` for ASC or `< ?` for DESC: `[where.ts:cursorClause]`
- `keysetClause(sort, value, after, quote)` - `(t."<field>", t.seqId) > (?, ?)` for ASC / `<` for DESC: `[where.ts:keysetClause]`
- `resolveCtxPlaceholders(result, ctx, collection, action, options, bodyPlan?)` â€” binds `@auth_*` / `@request_*` placeholders: `[where.ts:resolveCtxPlaceholders]`
- `extractCtxRefs(sql)` â€” reports exactly which ctx fields a rule references: `[where.ts:extractCtxRefs]`
- `CtxRefs` (type) â€” `authFields`, `queryKeys`, `headerKeys`, `bodyKeys`: `[where.ts:CtxRefs]`
- `resolveFieldRefs(clause, record, options)` â€” replaces `t.<field>` with bound payload values: `[where.ts:resolveFieldRefs]`
- Barrel re-exports (`CollectionService`, `CollectionServiceLive`, `makeCollectionServiceLayer`, `CursorPage`, `RequestCtx`, `CollectionError`, `ForbiddenError`, `NotFoundError`, `ReadOnlyError`, `ValidationError`): `[index.ts:CollectionService]`

- `normalizeSeqId(record)` - converts a top-level or nested-`expand` `bigint` `seqId` to a canonical decimal string and returns the original record when no change is needed: `[decode.ts:normalizeSeqId]`
- `decodeViewRow(record, colSchema)` - normalizes `seqId`, then maps declared view fields to `integer`, `number`, `boolean`, `text`, or JSON string shapes: `[decode.ts:decodeViewRow]`
- The decode factories (`makeRowDecoder`, `makeRowDecoderSync`, `makeListRowMapper`, `makeProjectedListRowMapper`) take an optional `normalizesBigintSeqId` flag; `CollectionService` sets it from `dialect.normalizesBigintSeqId === true`: `[decode.ts:makeRowDecoder]` `[collection-service.ts:makeCollectionServiceLayer]`

## Invariants

- View collections are read-only: `create`, `createMany`, `update`, `updateMany`, `delete`, and `deleteMany` fail with `ReadOnlyError`: `[collection-service.ts:create]`
- `createMany` runs each record through the same `createOne` pipeline (validation, rule pre-check, credential enforcement, password hashing, id/timestamp generation, hidden-field stripping) inside one transaction, so any failure rolls the whole batch back: `[collection-service.ts:CollectionService]`
- `updateMany` and `deleteMany` wrap `updateOne`/`deleteOne` in one transaction with concurrency 1; a missing id, rule denial or validation failure rolls back every earlier write in the batch, and `deleteMany` only returns ids after the commit: `[collection-service.ts:CollectionService]`
- Fields annotated `x-generated` may never be supplied by a caller: `[collection-service.ts:rejectSystemFields]`
- Non-admin calls with no rule for `list`/`view`/`create`/`update`/`delete` fail with `ForbiddenError`; `update`/`delete` check this before loading the row so absence is not leaked: `[collection-service.ts:compileRule]`
- `create` evaluates the rule against the validated payload (with `body` set) before inserting: `[collection-service.ts:create]`
- `create` writes declared literal defaults for omitted fields after validation, rule checks, and credential checks, so the response echoes the row Mira wrote without a re-read; explicit values including `null` and `""` win, an explicit `undefined` is treated as absent, and generated, `json`, `seqId`, and `password` properties are excluded: `[collection-service.ts:prepareCreate]`, `[create-defaults.ts:collectCreateDefaults]`
- The layer logs the field names of declared defaults that cannot be materialized, so a malformed stored schema is visible at startup: `[collection-service.ts:makeCollectionServiceLayer]`
- A hidden field's default is written and then stripped for non-admin callers; a trigger or external writer that changes the row after insert is visible only on a later view: `[collection-service.ts:stripHidden]`
- `update` evaluates the rule against `{ ...stored, ...patch }` and requires the row to pass the rule by id; `delete` requires the stored row to pass by id: `[collection-service.ts:update]`
- `admin: true` bypasses rule compilation entirely (validation still applies): `[collection-service.ts:create]`
- Input is validated by `Schema.decodeUnknownEffect` using the per-collection create/update codecs; failures become `ValidationError`: `[collection-service.ts:create]`
- Required keys are non-nullable; optional keys accept `null` only when DDL-nullable (non-required, non-`x-system`): `[input-schema.ts:buildInputSchemas]`
- `select` is an allowlist checked with `Object.hasOwn` against the collection's properties; `id`, `created`, `updated` are always included; hidden fields are excluded unless admin: `[collection-service.ts:resolveFields]`
- A non-admin sort on an `x-hidden` field fails with `ValidationError`; unknown sort fields fall back to default ordering: `[collection-service.ts:validateSort]`
- `list` fetches `perPage + 1` rows, returns at most `perPage`, derives `nextCursor` only when another row exists, and removes `seqId` from returned items. An exact-`perPage` final page returns `nextCursor: null`. A page with more rows and an unusable last-returned `seqId` logs and fails with a defect (500) instead of returning null: `[collection-service.ts:CollectionService]`
- For a non-`seqId` sort with `after`, `list` resolves the cursor row's sort value with a raw `seqId` lookup and uses the row-value `keysetClause`; `seqId` is the tie-breaker in both `ORDER BY` and the predicate. Nullable sort fields and missing cursor rows fail with `ValidationError` (422) instead of silently skipping rows: `[collection-service.ts:CollectionService]`, `[repository.ts:orderFrag]`
- Default visible fields are cached per schema identity and frozen; `seqId` is appended once through a second array cache. The no-select/no-expand list path reuses both arrays: `[collection-service.ts:resolveFields]`
- The default list uses `makeProjectedListRowMapper`, iterating the exact `fieldsForQuery` projection so response key set/order match the SELECT and non-projected keys are omitted; `select`/`expand` keep `makeListRowMapper`. A custom `Repository` that returns extra columns has them dropped on the default path: `[collection-service.ts:list]`
- `expand` only joins fields whose `x-kind` is `relation`; duplicates collapse; the target collection's `view` rule is applied unless admin; a target with no view rule or an auth-needing rule under an anonymous caller is silently not expanded: `[collection-service.ts:resolveExpand]`
- Hidden fields are stripped from `create`/`update` responses for non-admin callers (same contract as list/view): `[collection-service.ts:stripHidden]`
- Auth passwords are hashed at this single write chokepoint; create rejects an empty password in the input schema before hashing, and on update an empty password is dropped so a blank edit form preserves the stored hash: `[collection-service.ts:hashAuthPassword]`
- Create credentials: the input schema rejects an empty password before this check; a non-empty password requires `passwordConfirm` to match; non-managers cannot set `emailVerified: true`: `[collection-service.ts:enforceCreateCredentials]`
- Update credentials: password changes require `passwordConfirm`; non-managers changing password or email must pass `oldPassword`; non-managers cannot change `emailVerified`: `[collection-service.ts:enforceUpdateCredentials]`
- `manage` is additive: it only grants manager privileges when the base rule already allows the action, and the create-time check evaluates the payload with `emailVerified` forced to `false`: `[collection-service.ts:canManagePayload]`
- Booleans are encoded/decoded only when the active dialect reports `storesBooleanAsInteger`; otherwise both helpers are no-ops: `[decode.ts:makeRowDecoder]`
- `stripHiddenFields` drops keys with no schema property, so computed/joined columns never leak: `[decode.ts:stripHiddenFields]`
- Placeholder resolution fails closed: auth-referencing rules without an authenticated actor, and unknown request sources, produce `ForbiddenError`; field values are bound in one left-to-right pass to preserve param order: `[where.ts:resolveCtxPlaceholders]`
- On `update`/`delete`, replaced or removed file keys and their `_thumbs/<key>/` children are deleted best-effort; failures are swallowed: `[collection-service.ts:CollectionService]`
- `@request_body_*` in a `list`/`view`/`delete` rule can never match (bodiless actions); a one-time warning is logged per collection/action at layer build: `[collection-service.ts:makeCollectionServiceLayer]`

## Mutation batching

- Opt-in via `.batchMutation({ create, update, delete })`; each operation is present/enabled independently and the shared FIFO queue is created when at least one is enabled: `[mutation-batcher.ts:resolveBatchMutationConfig]`
- Create prepares validation/rules/hashing in the request fiber and queues only the insert. Update/delete prepare schema validation, then read the stored row, check the update/delete rule, `manage` rule and credentials inside the batch transaction: `[collection-service.ts:prepareUpdate]` `[collection-service.ts:executeUpdate]` `[collection-service.ts:executeDelete]`
- Update uses `Repository.viewWithAccess` when the update rule is fast-path-safe, returning the stored row plus the rule (and `manage`) result in one SELECT. A `@request_body_*` key present in the patch binds the patch value; an absent key that is a real non-generated field binds `t."<key>"` so the rule reads the stored row. Body-only keys, generated/system fields, subquery body rules, unknown request sources, and anonymous auth-requiring rules fall back to `view` + `viewFilter` + `canManageRecord`, preserving 404-before-403 and merged-body semantics `[collection-service.ts:executeUpdate]`
- Delete uses `Repository.viewWithAccess` when the rule has no body placeholder and no anonymous auth dependency, then `Repository.deleteExisting`; body-placeholder and anonymous-auth rules fall back to `view` + `viewFilter` + `delete` so 404-before-403 and body semantics stay exact. The delete result shape is selected by `Dialect.deleteResult` `[collection-service.ts:executeDelete]`
- One flusher runs entries in FIFO order, uses a savepoint per entry (single-entry fast path preserved), commits once, resolves deferreds after `COMMIT`, and hands post-commit file/challenge cleanup to a bounded worker: `[mutation-batcher.ts:makeMutationBatcherLayer]`
- The batcher layer now requires `Dialect` alongside `SqlClient.SqlClient` and reads the probe strategy once at layer build; the public collection service layer signatures are unchanged: `[mutation-batcher.ts:makeMutationBatcherLayer]`
- After a failed entry the batcher first classifies the entry's own error through the required `DialectType.transactionProbe`. The `error-classified` object calls its `isTransactionFatal` predicate on `probeFailureOf(originalCause)` before the savepoint guard and before any probe SQL; a fatal verdict records `verdict: "classified-fatal"` and aborts without a statement, and a throwing predicate records `verdict: "classifier-failed"` and also aborts. Fail-first extraction matters: a deadlock cause carries the original `1213` as a failure and the savepoint `1305` as a defect: `[mutation-batcher.ts:classifyTransactionFailure]` `[mutation-batcher.ts:probeFailureOf]`
- A non-fatal verdict, and every string strategy, falls through to `probeTransactionAlive`: SQLite and libSQL use `nested-begin`, where `BEGIN` fails while the outer transaction is alive, PostgreSQL uses `select-only`, and the non-fatal object path stops at `SELECT 1`. The object branch is checked before any string comparison so it cannot fall through to `BEGIN`: `[mutation-batcher.ts:probeTransactionAlive]` `[dialect.ts:TransactionProbeStrategy]`
- `TransactionProbeResult.verdict` is `alive`, `probe-failed`, `nested-begin-committed`, `classified-fatal`, or `classifier-failed`. `batch.probeStrategy` stays a string via `probeStrategyName`, and `batch.probeVerdict` carries the verdict string: `[mutation-batcher.ts:probeStrategyName]`
- Before probing, a wrapper-failure guard compares the guarded exit's cause with the entry's own captured cause with `Equal.equals`; when they differ the batch aborts as transaction-fatal without probing, so a failed savepoint rollback can never commit partial writes. After the classifier moved ahead of it, the guard is the backstop for uncoded wrapper failures: `[mutation-batcher.ts:runBatchBody]`
- A classified fatal abort is an engine conflict, not a batcher defect. `runBatchBody` records the classification in a layer-scoped `Ref`; the flusher loop reads it instead of re-running the predicate, so three consecutive deadlocks do not increment `consecutiveDefects` or close the batcher. A `classifier-failed` record (the predicate threw) still falls through to `degraded`, so a broken predicate counts toward the close. Constraint aborts keep their exemption; all other failures keep the three-strike behavior: `[mutation-batcher.ts:loop]`
- The failure policy keeps per-entry isolation for statement-level failures (404/403/422 and constraint violations) and a batch abort for transaction-fatal failures; a constraint failure at `COMMIT` maps to `BatchMutationConflictError` (409 `batch_conflict`) and is not a batcher defect: `[mutation-batcher.ts:collectionErrorOf]`
- On the single-entry PostgreSQL fast path a failed statement aborts the transaction, so the probe reports not-usable and the batch aborts with the entry's cause; a statement-level violation settles as a raw `SqlError`, while `BatchMutationConflictError` (409) stays reserved for constraint defects detected at `COMMIT`: `[mutation-batcher.ts:runBatchBody]`
- Two accepted guard deltas: a failed savepoint release after a successful entry now aborts the whole batch where previously only that entry failed while its row committed, and a fast-path failure after a successful write commits that row on PostgreSQL, a hazard SQLite already had: `[mutation-batcher.ts:runBatchBody]`
- The PostgreSQL transaction contract is covered by the environment-gated `tests/collection-service/postgres-batch.test.ts`, which self-skips unless `MIRA_TEST_POSTGRES_URL` is set. The PostgreSQL preset ships in this change.
- The MySQL/MariaDB contract is covered by the environment-gated `tests/databases/mysql-batch.e2e.test.ts`: multi-entry deadlock, single-entry deadlock, duplicate key, and killed connection on MySQL 8.4 and MariaDB 11.4. It uses `it.live` and a recording classifier so the test proves the classifier ran, not just that the batch failed.
- `submitInline` bypasses every queue guard for a non-enabled operation and for `ctx.internal` auth flows: `[mutation-batcher.ts:MutationBatcher]`
- `updateMany`/`deleteMany` keep their all-or-nothing contract and bypass the queue; they call the same `updateOne`/`deleteOne` helpers with `deferCleanup: false`: `[collection-service.ts:updateMany]`

## Side Effects

- SQL reads/writes through `Repository` (`list`, `view`, `viewFilter`, `create`, `update`, `delete`): `[collection-service.ts:CollectionService]`
- SQL transaction around the whole `createMany`/`updateMany`/`deleteMany` batch (`BEGIN`/`COMMIT`, rolled back on any failure): `[collection-service.ts:CollectionService]`
- SQL rule pre-check `SELECT 1 AS ok WHERE <payload-bound rule>` before insert: `[collection-service.ts:create]`
- SQL rule check `SELECT 1 AS ok WHERE <ctx-bound manage rule>` for `canManagePayload`: `[collection-service.ts:canManagePayload]`
- Filesystem: file deletion and thumbnail-directory listing/deletion via `FileStorage`: `[collection-service.ts:CollectionService]`
- Logging: `Effect.logWarning` for body-referencing bodiless rules, and `Effect.logError` before the full-page cursor defect: `[collection-service.ts:makeCollectionServiceLayer]` `[collection-service.ts:CollectionService]`
- Tracing: `collection.list` / `collection.view` / `collection.create` / `collection.update` / `collection.delete` spans with a `collection` attribute, created through `withSpanWhenEnabled` so tracing-off requests skip no-op spans: `[collection-service.ts:CollectionService]`
- CPU: password hashing/verification via `AuthService`: `[collection-service.ts:hashAuthPassword]`

## Verification

- Run: `pnpm --filter @gettersethya/mira test`
- Typecheck: `pnpm --filter @gettersethya/mira typecheck`

## Dialect boundary (issue #45)

- idClause(id, quote), cursorClause(after, quote, direction), seqIdEqualsClause(seqId, quote), keysetClause(sort, value, after, quote), and fieldEqualsClause(field, value, quote) quote every identifier with the active dialect. The cursor may be a number or a canonical decimal string; the same type flows through the service, parser, hooks, and cache [where.ts:idClause] [where.ts:seqIdEqualsClause] [where.ts:fieldEqualsClause].
- esolveCtxPlaceholders requires ResolveOptions with encodeParam, quoteIdentifier, and castValue. Body-column bindings use the dialect quoter [where.ts:ResolveOptions] [where.ts:resolveCtxPlaceholders].
- esolveFieldRefs replaces typed @field_<type>_<base64url>@ markers with cast ? params. It never parses quoted identifiers [where.ts:resolveFieldRefs].
- Create and canManagePayload compile with payloadEnforcerForAction and execute enderRuleCheck through sql.unsafe, so no raw ? reaches PostgreSQL [collection-service.ts:prepareCreate] [collection-service.ts:canManagePayload] [repository/sql.ts:renderRuleCheck].
- Sorted-cursor lookup uses seqIdEqualsClause, not a raw 	.seqId = ? string [collection-service.ts:list].

## PostgreSQL parity (issue #29)

- The decoder normalizes a driver `bigint` `seqId` to a canonical decimal string only when `dialect.normalizesBigintSeqId` is true. SQLite and libSQL keep the identity fast path. The normalizer checks the `seqId` key and a nested `expand` object and returns the original record when nothing changed [decode.ts:normalizeSeqId].
- `decodeViewRow` gives a view collection deterministic field types across engines. It normalizes `seqId` first, then converts declared `integer` and `number` fields from `bigint` or numeric strings, `boolean` fields from booleans or `0`/`1`, and `x-kind: "json"` values to JSON strings. Base and auth collections keep the boolean-only path [decode.ts:decodeViewRow].
- The filter compiler receives `castValue: dialect.castValue` and a per-collection `encodeValue`. Booleans bind as `0`/`1` on SQLite when the dialect stores booleans as integers, and as native booleans on PostgreSQL. String values for integer, number, boolean, and bigint fields are validated before execution and return 422 with the field-specific message instead of a database 500 [collection-service.ts:filterNodeToWhereClause].
- Rule-bearing reads and `renderRuleCheck` payload checks catch `SqlError` values with SQLSTATE `22P02` (invalid text representation) or `22003` (numeric value out of range) and return `ValidationError` (422). `42883` remains a 500 because it indicates a compiler or schema defect [collection-service.ts:CollectionService].
- `create` returns a constructed record without `seqId`; `view`, `update`, `list`, `viewFilter`, and `viewWithAccess` responses pass through the normalizer. Admin view/update/expand responses expose `seqId` as a string on PostgreSQL and a number on SQLite/libSQL; public list items still strip `seqId` [collection-service.ts:CollectionService].
- The view branch of the decoder runs for every collection whose `x-collection-kind` is `view`; the list mappers normalize the top-level record and leave expanded records to the `normalizeSeqId` path [decode.ts:decodeViewRow].
