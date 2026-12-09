This section is the lookup layer: the HTTP surface, the compatibility matrix, and the generated symbol index. The guides teach the model and the decisions; these pages hold the exhaustive rows you check once you know what you are building.

## How the docs are checked

```bash
pnpm --filter @gettersethya/mira-landing check:docs
```

Every landing build runs this check before the site is built. It verifies that each nav entry has exactly one content file, that every page opens with a goal paragraph, that task and concept pages follow their template, that every docs link and anchor resolves, that no banned example name leaks into a page, and that the support matrix matches its generator.

The support matrix is rendered in memory and compared byte for byte with the checked-in page, so it cannot drift from the source lists. The check does not execute code examples or judge prose; the review reads each page against the source contracts recorded in the nav.

## What lives where

- [HTTP API and files](/docs/reference/http-api/): the generated route table, the session header, list parameters, the raw filter JSON, upload and file rules, and every status code. Query semantics live in [Querying and pagination](/docs/core/querying/).
- [Support matrix](/docs/reference/support-matrix/): the generated runtime and database compatibility table with version floors and feature support.
- [API reference](/docs/reference/api/): the package map, the starting export list, and the link to the generated TypeDoc site.

Start with the page that matches what you are holding: a URL, a compatibility question, or a symbol name.

## Continue

- [HTTP API and files](/docs/reference/http-api/): find the route and status code behind a request.
- [Getting started](/docs/getting-started/): build the app that answers those routes.
