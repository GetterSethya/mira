Mira is built from five ideas you apply when you declare data, decide who can reach it, and read it back. Start with collections and fields, then add the access, identity, and query ideas your app needs. Each concept below links to the page that owns its detail.

## The five concepts

```text
collection  define fields, indexes, and relations
rule        decide who may reach each row
auth        identify the caller and carry a session
query       filter, sort, project, expand, and page results
file        store a filename on the record and bytes elsewhere
```

[Collections](/docs/core/collections/) are the shape of your data. You declare fields once in TypeScript, and Mira serializes that definition to JSON Schema with `x-` annotations. The serialized schema is the source of truth for the table or view, the validation rules, the generated routes, and the responses. Every `Field.*` builder, the options each kind accepts, and the annotations a field emits are on [Fields](/docs/core/fields/).

[Access rules](/docs/core/rules/) decide which rows each caller can list, view, create, update, or delete. A rule is a per-action expression the server compiles to a SQL `WHERE` fragment and evaluates against the row, the request, and the authenticated user. A missing rule denies ordinary callers, so nothing is open by default.

[Auth](/docs/core/auth/) says who the caller is. An auth collection is a normal collection with email sign-in added, and a successful login returns a signed session token the client sends on later requests. Password checks, token invalidation, and manager-only fields all run on the server at the write path.

[Querying and pagination](/docs/core/querying/) asks a list route for exactly the rows you want. One filter expression, one sort field, a field projection, optional relation expansion, and `seqId` cursor pagination turn into the `{ items, nextCursor }` envelope. Your filter never widens access, because the collection `list` rule is ANDed with it.

[Files](/docs/core/files/) attach bytes to a record without storing them in the row. A file field stores only the filename, uploads ride on create and update requests, and the bytes live in your configured storage backend. Protected files need a short-lived file token and a passing `view` rule before they are served.

## How they connect

At boot Mira serializes each collection definition, stores the schema, and derives the table or SQL view and the REST routes from it. Rules and relation targets are part of that same serialized form, so changing a definition is a schema change, not just a code change. See [Migrations](/docs/database/migrations/) when you change a field that already exists in a database.

On each request the server resolves the session from [Auth](/docs/core/auth/), compiles the action rule from [Access rules](/docs/core/rules/) into a SQL fragment, validates the payload against the collection schema, and strips hidden fields for non-admin callers. A write also stores any file bytes and applies field defaults before inserting or updating the row. A read ANDs your filter from [Querying and pagination](/docs/core/querying/) with the `list` rule, so rows you cannot see are omitted rather than leaked.

That is why the order below works in practice: define the shape first, close the actions you have not opened, add sign-in if records need identity, then query and attach files. The [HTTP API reference](/docs/reference/http-api/) lists the generated routes and status codes behind all five ideas.

## Continue

- [Collections](/docs/core/collections/): define indexes and relations for your first table.
- [Fields](/docs/core/fields/): pick the builders and options each field kind accepts.
- [Access rules](/docs/core/rules/): replace public defaults with per-row checks before you expose writes.
- [Auth](/docs/core/auth/): add sign-in when a collection owns credentials.
- [Querying and pagination](/docs/core/querying/): filter and page the rows your rules allow.
