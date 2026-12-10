This section is the lookup layer: the HTTP surface and the generated symbol index. The guides teach the model and the decisions; these pages hold the exhaustive rows you check once you know what you are building.

## How the docs are checked

```bash
pnpm --filter @gettersethya/mira-landing check:docs
```

Every landing build runs this check before the site is built. It verifies that each nav entry has exactly one content file, that every page opens with a goal paragraph, that task and concept pages follow their template, that every docs link and anchor resolves, that no banned example name leaks into a page, and that each support block matches its generator.

Support blocks on the runtime and database preset pages are rendered from `support-matrix.ts` and compared byte for byte with the checked-in markdown, so they cannot drift from the source lists. The generator also checks every listed package against the manifest, every preset source file, and every version string against the manifest or CI workflow. Run `pnpm --filter @gettersethya/mira-landing docs:matrix` after editing the data. The check does not execute code examples or judge prose; the review reads each page against the source contracts recorded in the nav.

## What lives where

- [HTTP API and files](/docs/reference/http-api/): the generated route table, the session header, list parameters, the raw filter JSON, upload and file rules, and every status code. Query semantics live in [Querying and pagination](/docs/core/querying/).
- [API reference](/docs/reference/api/): the package map, the starting export list, and the link to the generated TypeDoc site.

Compatibility lives on each [runtime](/docs/runtime/) and [database](/docs/database/) preset page, in its `## Support` table.

Start with the page that matches what you are holding: a URL or a symbol name.

## Continue

- [HTTP API and files](/docs/reference/http-api/): find the route and status code behind a request.
- [Getting started](/docs/getting-started/): build the app that answers those routes.
