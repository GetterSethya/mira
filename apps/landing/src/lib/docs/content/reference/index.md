This section is the lookup layer: the HTTP surface and the generated symbol index. The guides teach the model and the decisions. These pages hold the exhaustive rows you check once you know what you are building.

## How the docs are checked

```bash
pnpm --filter @gettersethya/mira-landing check:docs
```

Every landing build runs this check before the site is built. The check verifies:

- each nav entry has exactly one content file
- every page opens with a goal paragraph
- task and concept pages follow their template
- every docs link and anchor resolves
- no banned example name leaks into a page
- each support block matches its generator

Each runtime and database preset page carries a `::: support <id>` directive. The block renders from `support-matrix.ts` at build time. The check also verifies every directive, listed package, preset source file, and version string against the manifest or CI workflow.

Run this command after editing the data:

```bash
pnpm --filter @gettersethya/mira-landing docs:matrix
```

The check does not execute code examples or judge prose. The review reads each page against the source contracts recorded in the nav.

## What lives where

- [HTTP API and files](/docs/reference/http-api/): the generated route table, the session header, list parameters, the raw filter JSON, upload and file rules, and every status code. Query semantics live in [Querying and pagination](/docs/core/querying/).
- [API reference](/docs/reference/api/): the package map, the starting export list, and the link to the generated TypeDoc site.

Compatibility lives on each [runtime](/docs/runtime/) and [database](/docs/database/) preset page, in its `## Support` table.

Start with the page that matches what you are holding: a URL or a symbol name.

## Continue

- [HTTP API and files](/docs/reference/http-api/): find the route and status code behind a request.
- [Getting started](/docs/getting-started/): build the app that answers those routes.
