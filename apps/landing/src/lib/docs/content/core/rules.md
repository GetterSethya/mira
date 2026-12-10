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

A detached `defineRule` result does nothing until it is passed to `.rules([...])`. The bindings merge into the collection schemas as `x-rules`. The builder rejects a second binding for the same collection and throws when a binding names a collection that is not in `.collections([...])`. Any action you omit stays closed. The definition side is on [Collections](/docs/core/collections/) and [Fields](/docs/core/fields/).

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

It is additive: it never grants create or update on its own. The base rule still decides whether the request is allowed, and `manage` has no effect on list, view, or delete. On create it is evaluated against the payload with `emailVerified` forced to `false`, so the field it guards cannot satisfy the rule. On update it is evaluated against the stored row. What a matching manager may then write is on [Auth and sessions](/docs/core/auth/).

## Operands

`R` is a `RuleBuilder` narrowed to the collection: `R.field()` accepts only declared field names and types each comparison to the field. Base collections expose `id`, `seqId`, `created`, and `updated`; auth collections add `email`, `emailVerified`, and `selfId()`.

- `R.field("status")`: a record column, chainable with `.eq`, `.neq`, `.gt`, `.gte`, `.lt`, `.lte`, `.in`, `.startsWith`, `.contains`. Comparisons take an operand, so wrap raw values in `R.literal`. `startsWith` and `contains` compile to `LIKE` with a concatenated `%` pattern.
- `R.literal(value)`: a bound value. Every literal becomes a SQL parameter and is never interpolated into SQL.
- `R.subquery(Comments, "post").where((Q) => Q.field("author").eq(R.authId(Users)))`: an `IN (SELECT ...)` operand. The callback is scoped to the target collection's fields. Assume a `Comments` collection exists.
- `R.authId(Users)`: the authenticated user's `id`. `R.auth(Users, "emailVerified")`: a field from the authenticated user's record. `R.authCollection()`: the collection name of the authenticated user. `R.selfId()`: `authId` for the collection the rule belongs to, available only inside auth-collection rules.
- `R.request("header" | "query" | "body", key)`: a request value. `body` is meaningful only for create and update; in list, view, and delete rules it resolves to `null` and never matches.
- `R.now()`, `R.dateAdd(operand, -30, "day")`, `R.dateDiff(left, right, "day")`: timestamp operands.
- `R.public()`: always true, compiled to `1 = 1`. `R.and(...)`, `R.or(...)`, `R.not(...)`: boolean combinators whose sub-expressions are parenthesised.

The collection argument on `R.authId` and `R.auth` is a type and field reference, not a check that the session came from that collection. Pair it with `R.authCollection()` when the app has more than one auth collection.

## Evaluation order

A rule is looked up by action, compiled, and then bound in this order:

1. `list` compiles to a `WHERE` clause ANDed with your filter and cursor. The sort is applied to the rows that survive. A missing rule is `403`, and a rule that evaluates false omits the row rather than rejecting the page.
2. `view` ANDs the rule with `t.id = ?`. A missing rule is `403`, and a false rule returns `404`, so an invisible record is indistinguishable from a missing one.
3. `create` evaluates the rule against the validated payload with `SELECT 1 WHERE ...` before inserting.
4. `update` checks the stored row by id before writing. `R.request("body", ...)` sees the merged patch, not the stored row.
5. `delete` checks the stored row by id.
6. `manage` is evaluated together with `create` and `update` on auth collections. It never replaces the base action rule.

The missing-rule check for update and delete runs before any row is loaded, so a closed action cannot leak existence. A rule that references the authenticated user fails closed with `403` when the request has no session. A body reference in a list, view, or delete rule can never match, and the server logs one warning per collection and action at startup.

The `view` rule above compiles to roughly:

```sql
WHERE (t.author = ?) AND (t.id = ?)
```

### Admin bypass

Admin bypass is a plugin concern. `ctx.admin` skips rule compilation entirely, though validation still applies. It is granted only when the presented token belongs to a collection a plugin declared as an admin collection. The dashboard's `_superadmin` is the built-in example. An app with no such plugin has an empty admin set and no bypass at all. Adding ordinary app collections to that list would disable their rules, so do not. Deployment risk is on [Security and deployment](/docs/operations/security/).

## Common mistakes

- A `404` on a record you expected to be `403`: a `view` rule that evaluates false returns `404`, so an unreadable record is reported as missing. Only a missing `view` rule is `403`.
- A rule on a boolean column does not behave like the record value: the typed `.eq()` does not accept a numeric literal, and rule parameters are bound directly rather than through the collection's boolean encoder. Use a text or numeric field in rule comparisons.
- A caller from a second auth collection satisfies a rule written for the first: `R.authId(Users)` and `R.auth(Users, ...)` name a field, not the issuing collection. Pair them with `R.authCollection()`.

## Continue

- [Auth and sessions](/docs/core/auth/): the credential side of the session your rules read.
- [Querying and pagination](/docs/core/querying/): filter and page through the rows your list rule allows.
