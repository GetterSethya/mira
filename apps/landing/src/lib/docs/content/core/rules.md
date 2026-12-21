Rules decide which rows each caller may list, view, create, update, or delete. Every action is closed until you attach a rule, and the server compiles each rule into a SQL fragment that runs on every request against the caller and the row.

## Attach rules

```ts
import { AuthCollection, BaseCollection, Field, defineRule, Mira } from "@gettersethya/mira"

const Users = AuthCollection.define("users", { name: Field.text({ required: true }) })
const Posts = BaseCollection.define("posts", {
  title: Field.text({ required: true }),
  author: Field.relation(Users, { required: true })
})

const postsRules = defineRule(Posts, (R) => ({
  list: R.public(),
  view: R.field("author").eq(R.authId(Users)),
  create: R.field("author").eq(R.authId(Users)),
  update: R.field("author").eq(R.authId(Users)),
  delete: R.field("author").eq(R.authId(Users))
}))

Mira.builder()
  .collections([Users, Posts])
  .rules([postsRules])
```

Rules are server-only. `defineRule(Collection, (R) => ({ ... }))` returns a binding that holds the per-action expressions, and `.rules([...])` attaches the bindings to the builder. The builder also needs `.platform()`, `.database()`, `.storage()`, and `.build()` before `.serve()`; those calls are omitted above to keep the rule wiring visible.

A detached `defineRule` result does nothing until it is passed to `.rules([...])`. The bindings merge into the collection schemas as `x-rules`.

The builder rejects a second binding for the same collection and throws when a binding names a collection that is not in `.collections([...])`. Any action you omit stays closed. The definition side is on [Collections](/docs/core/collections/) and [Fields](/docs/core/fields/).

## Actions and manage

Each key in the rule map is one action, and each action evaluates the rule against a different value.

| Action | Rule evaluated against | Result when the rule fails |
|---|---|---|
| `list` | every row being read | a missing rule is `403`; a false rule omits the row |
| `view` | the row with the requested id | a missing rule is `403`; a false rule is `404` |
| `create` | the validated payload | `403` |
| `update` | the stored row, while body operands see the merged patch | `403` |
| `delete` | the stored row | `403` |
| `manage` | the payload or stored row, auth collections only | no manager privileges |

`manage` is auth-only. Base collections type it as `never` and view collections expose only `list` and `view`, so declaring it anywhere else is a compile error.

`manage` is additive. It never grants create or update on its own. The base rule still decides whether the request is allowed. `manage` has no effect on list, view, or delete.

On create and update, `manage` evaluates separately:

- On create, against the payload with `emailVerified` forced to `false`, so the field it guards cannot satisfy the rule.
- On update, against the stored row.

What a matching manager may then write is on [Auth and sessions](/docs/core/auth/).

## Operands

`R` is a `RuleBuilder` narrowed to the collection: `R.field()` accepts only declared field names and types each comparison to the field. Base collections expose `id`, `seqId`, `created`, and `updated`; auth collections add `email`, `emailVerified`, and `selfId()`.

| Operand | Returns | Notes |
|---|---|---|
| `R.field("status")` | record column | Chain `.eq`, `.neq`, `.gt`, `.gte`, `.lt`, `.lte`, `.in`, `.startsWith`, `.contains`. Wrap raw values in `R.literal`. `startsWith` and `contains` compile to `LIKE` with `%`. |
| `R.literal(value)` | bound value | Every literal becomes a SQL parameter and is never interpolated. |
| `R.subquery(Comments, "post").where(...)` | `IN (SELECT ...)` | The callback is scoped to the target collection's fields. |
| `R.authId(Users)` | authenticated user's `id` | A type and field reference, not a session check. |
| `R.auth(Users, "emailVerified")` | auth record field | Pair with `R.authCollection()` when the app has more than one auth collection. |
| `R.authCollection()` | auth collection name | |
| `R.selfId()` | `authId` for the rule's collection | Auth-collection rules only. |
| `R.request("header" \| "query" \| "body", key)` | request value | `body` is meaningful only for create and update; it resolves to `null` in list, view, and delete. |
| `R.now()`, `R.dateAdd(...)`, `R.dateDiff(...)` | timestamp operands | |
| `R.public()` | always true | Compiles to `1 = 1`. |
| `R.and(...)`, `R.or(...)`, `R.not(...)` | boolean combinator | Sub-expressions are parenthesised. |

The collection argument on `R.authId` and `R.auth` is a type and field reference, not a check that the session came from that collection. Pair it with `R.authCollection()` when the app has more than one auth collection.

## Evaluation order

A rule is looked up by action, compiled, and then bound in this order:

1. `list` compiles to a `WHERE` clause ANDed with your filter and cursor. The sort is applied to the rows that survive.
2. `view` ANDs the rule with `t.id = ?`. A false rule makes an invisible record indistinguishable from a missing one.
3. `create` evaluates the rule against the validated payload with `SELECT 1 WHERE ...` before inserting.
4. `update` checks the stored row by id before writing. `R.request("body", ...)` sees the merged patch, not the stored row.
5. `delete` checks the stored row by id.
6. `manage` is evaluated together with `create` and `update` on auth collections.

The missing-rule check for update and delete runs before any row is loaded, so a closed action cannot leak existence.

- A rule that references the authenticated user returns `403` when the request has no session.
- A body reference in a list, view, or delete rule can never match, and the server logs one warning per collection and action at startup.

The `view` rule above compiles to roughly:

```sql
WHERE (t.author = ?) AND (t.id = ?)
```

### Admin bypass

Admin bypass is a plugin concern. `ctx.admin` skips rule compilation, though validation still applies. It is granted only to a token from a plugin-declared admin collection; the dashboard's `_superadmin` is the built-in example, and an app with no such plugin has no bypass.

Adding ordinary collections to that list disables their rules, so do not. Do not grant an auth admin collection a public `create` rule: the generic create routes would let anonymous or non-admin callers create admin records. Mira core keeps explicit public create rules working for compatibility but logs one startup warning per effective auth admin collection with that rule. The warning covers plugin-author remediation (remove the rule and create records from a plugin route calling `CollectionService` with an admin context) and operator remediation (shadow the collection through app config collections with a safe definition or disable the plugin). Non-auth entries in `adminCollections` do not receive this warning, and public update, delete, list, view, and manage rules are not covered. [Security and deployment](/docs/operations/security/) owns the risk.

## Common mistakes

- A `404` on a record you expected to be `403`: a `view` rule that evaluates false returns `404`, so an unreadable record is reported as missing. Only a missing `view` rule is `403`.
- A rule on a boolean column does not behave like the record value: the typed `.eq()` does not accept a numeric literal, and rule parameters are bound directly rather than through the collection's boolean encoder. Use a text or numeric field in rule comparisons.
- A caller from a second auth collection satisfies a rule written for the first: `R.authId(Users)` and `R.auth(Users, ...)` name a field, not the issuing collection. Pair them with `R.authCollection()`.

## Continue

- [Auth and sessions](/docs/core/auth/): the credential side of the session your rules read.
- [Querying and pagination](/docs/core/querying/): filter and page through the rows your list rule allows.
