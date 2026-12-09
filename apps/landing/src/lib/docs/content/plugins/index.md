A plugin is one tagged object that adds hooks, routes, collections, and scheduled jobs to a built app. Every hook is optional, so a plugin can start as one log line and grow into a full admin surface.

## Define a plugin

```ts
import { Effect } from "effect"
import { MiraPlugin } from "@gettersethya/mira"

const AuditPlugin = MiraPlugin.define({
  onBootstrap: () => Effect.log("[audit] ready")
})

Mira.builder()
  // platform, database, storage, collections, rules...
  .build()
  .extend(AuditPlugin)
  .serve()
```

`MiraPlugin.define` returns a `MiraPlugin` tagged with `_tag: "MiraPlugin"`. Every hook property is optional. `MiraPlugin.fromLayer(layer)` wraps a plain requirement-free `Layer<never, never, never>` when you only need a service contribution, and `MiraPlugin.isMiraPlugin(value)` checks the tag.

Attach a plugin with `.extend(plugin)` after `build()`, and Mira runs its hooks around every matching collection operation. `extend()` returns the same app and does not call the guard, so pass a `MiraPlugin` rather than an arbitrary object.

## Contribution points

A plugin can declare any of these contributions:

| Point | What it adds |
|---|---|
| `layer` | A layer merged after the app's mid layer, so it can use `AppConfig`, `Repository`, and platform services. |
| `routes` | Routes merged after the built-in collection routes. |
| `collections` | Collection definitions added to the served set. |
| `adminCollections` | Auth collections whose tokens get `admin: true`. See [Dashboard](/docs/plugins/dashboard/). |
| `crons` | Cron definitions registered beside the app. See [Cron](/docs/cron/). |
| hook properties | Record, list, view, cron, email, and lifecycle handlers. See [Hooks](/docs/hooks/). |

`adminCollections` takes only auth collection definitions. Their names become the router's admin allowlist, so a token for one gets `admin: true` across collection and protected-file routes, skipping rules and hidden-field stripping. An app with no admin plugin has an empty allowlist and no bypass. Only declare a collection you intend to be all-powerful. See [Dashboard](/docs/plugins/dashboard/) for the canonical example.

## Extend and compose

`.extend(plugin)` returns the same app, so calls chain. Contributions from every attached plugin merge into one app: layers stack, routes merge after the built-in routes, and collections join the served set.

Blocking hooks run serially in plugin declaration order, and each handler returns the context the next plugin receives. A later plugin sees an earlier rewrite, so place a plugin that validates data before one that enriches it. Keep slow I/O out of blocking stages.

## Worked example

This plugin derives a slug on create for `posts` and logs the stored result.

```ts
import { Effect } from "effect"
import { MiraPlugin } from "@gettersethya/mira"

const slugify = (value: string) =>
  value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

export const SlugPlugin = MiraPlugin.define({
  onRecordCreate: {
    collections: ["posts"],
    handler: (ctx) =>
      Effect.succeed({
        ...ctx,
        data: { ...ctx.data, slug: slugify(String(ctx.data["title"] ?? "")) }
      })
  },
  onRecordCreateSuccess: {
    collections: ["posts"],
    handler: (ctx) =>
      Effect.log(`[slug] created ${String(ctx.result["id"])} as ${String(ctx.result["slug"])}`)
  }
})
```

Attach it with `.extend(SlugPlugin)`. The pre hook rewrites `data`, and the success hook observes the stored record.

## Continue

- [Hooks](/docs/hooks/): the full stage list, context shapes, and forwarding rules.
- [Cron](/docs/cron/): schedule jobs and persist their last-run state.
- [Dashboard](/docs/plugins/dashboard/): add an admin UI and a token-gated first boot.
