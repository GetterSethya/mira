# Browser OPFS Eviction Marker and Reset (#92)

- **Author:** Getter Sethya
- **Status:** Approved
- **Date:** 2026-12-04
- **Issue:** [#92](https://github.com/GetterSethya/mira/issues/92)
- **Parent:** [#32](https://github.com/GetterSethya/mira/issues/32)
- **Related:** [#88](https://github.com/GetterSethya/mira/issues/88), [#90](https://github.com/GetterSethya/mira/issues/90)
- **Evidence:** the local EGM artifact directory `.egm/browser-92-eviction-2026-12-04/` holds the concepts brief, the design draft, spikes S1 to S5, the Goldfish reports, and the council record. They are not committed; the measurements they produced are summarized here.

> **Superseded for multiple apps per origin (#111).** Lines below that keep one app per origin are replaced by [`docs/designs/browser-multi-app-origin.md`](./browser-multi-app-origin.md), including the Reset guard for a shared OPFS pool.

--------------------------------------------------------------------------------

## Overview

The in-tab browser backend stores its SQLite database and uploaded files in the Origin Private File System (OPFS). A browser may remove that storage under quota pressure or when the user clears site data. Today the app cannot tell a first boot from an evicted database, so an eviction looks like a successful boot with an empty schema.

This design adds a small piece of durable state outside OPFS, a typed boot decision, and a recovery action. After the first successful OPFS boot, the page writes `localStorage["mira:opfs-initialized:<appId>"]` and the same key in sessionStorage when possible. The value is the configured `databaseName`. #108 later versioned that value into a Schema record that also carries the store kind, an optional `serverVersion`, and an optional `instanceId`; a legacy plain `databaseName` is still accepted. On a later boot, the page reads the marker, probes the driver's `opfs/` directory and the app's `files/<appId>/` namespace, and decides one of four cases. A missing marker with no database and no files is a first boot. A marker with no database, or no marker with no database but surviving files, is an eviction. A present database is existing or adoption.

An evicted page opens no database. The request worker starts only to report the preset kind and is terminated before boot; the SQLite worker receives no port. `createBrowserClient` rejects with a typed `BrowserEvictionDetectedError` that carries `reset()`. The page shows a visible warning, disables every data control, and offers Reset. Reset reacquires the Web Lock, re-probes the same state, and deletes only when the current state is still evicted. It removes the driver's database directory, the app's file namespace, and the marker, in that order. The page then boots a fresh schema.

The scope is detection, the warning, and Reset. It does not add usage reporting, automatic reclamation, or a reusable UI component.

## The Problem

The browser runtime owns two kinds of durable state: the SQLite database in the driver's `opfs/` directory and files under `files/<appId>/`. Both share the origin's storage quota. The #32 scope decision already requires an eviction marker, a visible warning, and a Reset flow. #90 shipped OPFS files and recorded the same dependency.

The current behavior is silent data loss:

- `createBrowserClient` acquires the Web Lock, starts the SQLite and request workers, and waits for `ready`.
- `createBrowserApp` runs migrations on the first request.
- No code reads or writes a marker.
- If OPFS was evicted, the migrator creates an empty schema and the page says "Ready (OPFS)".

Spike S2 reproduced this in Chrome: deleting the driver's `opfs/` directory while no worker held a handle, then reloading, produced an empty list with no warning. A hand-written marker survived the deletion, which is the property the marker needs. Spike S5 showed the other side: a quota-limited upload returns 507 while the marker and the database stay intact. Quota exhaustion is a write failure, not an eviction.

## Goals

- Write `localStorage["mira:opfs-initialized:<appId>"]` and the same key in sessionStorage after the first successful OPFS boot. The value is the configured `databaseName`, now encoded as the #108 marker record. Writing both gives redundancy; if one fails, the other still protects. If both fail, continue with a warning.
- Distinguish five observable states from three inputs: marker presence, database presence, and app-file presence.
- On eviction, start no request or SQLite worker. Reject `createBrowserClient` with a typed `BrowserEvictionDetectedError` that carries `reset()`.
- Because no client exists in the evicted state, collection requests, file routes, and telemetry reads and writes have no path to execute through the page client.
- Reset reacquires the Web Lock, re-runs the probe, and proceeds only when the current state is still evicted. It deletes the database, the app files, and the marker, in that order.
- Show a visible eviction warning and a Reset control in the example page. Keep every data control disabled until a post-Reset boot succeeds.
- Offer a Reload control for a probe failure; do not offer Reset for a state that is not evicted.
- If the marker cannot be read and the database is absent, fail closed with `BrowserEvictionCheckError` and a Reload control, because the page cannot tell a first boot from an eviction.
- If the marker cannot be read but the database is present, adopt it, serve, set `storageWarning`, and show a visible warning; try to write the marker after `ready`.
- If the marker cannot be written after a successful boot, continue serving with a visible `storageWarning`; the next boot retries the write.
- Keep memory mode's data behavior unchanged. The page client validates the app id in both modes.
- Put the pure decision, marker key and value rule, and ordered reset plan under a TanStack oracle; keep the app-id and database-name guards under unit tests.
- Put the marker storage and OPFS adapter under Node unit tests with injected ports and under the Chrome eviction smoke.
- Add a dedicated Chrome eviction smoke that proves first boot, adoption, no rewrite, eviction with no database opened, Reset's deletions, file-namespace isolation, marker read failure as a check error with lock release, marker write failure as a visible warning, probe failure with lock release, and no marker after a failed boot.

## Non-Goals

- A storage usage display, `navigator.storage.estimate()` reporting, or a persist-result display.
- Automatic deletion of unreferenced files, boot reconciliation, or a general reclamation policy.
- Multi-tab coordination beyond the existing Web Lock.
- A supported multi-app-per-origin or multi-database-per-app mode.
- A reusable warning component. The library exposes the typed errors and Reset operation; the example owns the page UI.
- Export or import of a browser database.
- In-session eviction detection. Detection runs at boot; a running tab sees only the normal write errors.
- Any change to the Node, Bun, or server behavior.
- Recovering rows that the browser already removed. Reset starts from an empty schema.

## Open Questions and Verification Gates

No design question is open. Two behaviors are acceptance gates, not measured facts until the implementation runs:

- **S5:** a real browser eviction may clear OPFS and both web storages together. The design detects a marker with no database and a database with no marker but surviving files. If the browser clears OPFS, localStorage, and sessionStorage, and the app never wrote files, there is no signal. The docs state this.
- **S6:** a fresh schema after Reset includes the shared telemetry tables. The Chrome eviction smoke reads telemetry after Reset.

## Critical User Journeys

### CUJ 1: First OPFS boot

- **Given** a secure origin with no marker, no `opfs/` directory, and no `files/<appId>/`.
- **When** the page creates the client and the worker finishes migrations.
- **Then** the page writes the marker with the `databaseName`, reports "Ready (OPFS)", and serves normal collection and telemetry requests.

### CUJ 2: Eviction on reload

- **Given** a marker written by an earlier boot and an `opfs/` directory that the browser removed.
- **When** the page calls `createBrowserClient`.
- **Then** the client rejects with `BrowserEvictionDetectedError` before starting either worker. The page shows a visible warning, disables every data control, and explains that collection and telemetry data cannot be read or written until Reset.

### CUJ 3: Reset

- **Given** the evicted state from CUJ 2, with or without surviving files.
- **When** the user clicks Reset.
- **Then** the client reacquires the Web Lock, re-probes, confirms the state is still evicted, removes `opfs/`, removes `files/<appId>/`, clears the marker, and releases the lock. The page reloads, destroys the old client, acquires the lock fresh, writes the marker, creates a fresh schema including the shared telemetry tables, and serves an empty list. A different `files/` namespace survives.

### CUJ 4: Adoption after upgrade

- **Given** an existing `opfs/` database created before this feature and no marker.
- **When** the page boots.
- **Then** the client adopts the database, serves the existing rows, and writes the marker after `ready`.

### CUJ 5: Marker failure

- **Given** a browser context where localStorage fails but OPFS works.
- **When** the marker cannot be read and the database is absent, **then** the client releases the lock and rejects with `BrowserEvictionCheckError`; the page offers Reload and opens no database.
- **When** the marker cannot be read but the database is present, **then** the client adopts the database, serves, and sets `storageWarning`; the page shows the warning.
- **When** the marker can be read but cannot be written after a successful boot, **then** the app continues serving, `BrowserClient.storageWarning` carries the reason, and the page shows a visible warning. The next boot retries the write.

### CUJ 6: Probe failure

- **Given** a page that cannot read the OPFS root.
- **When** the page calls `createBrowserClient`.
- **Then** the client releases the lock and rejects with `BrowserEvictionCheckError`. The page shows the failure and a Reload control. It does not offer Reset, because the state is unknown.

## Technical Plan (Architecture)

### Modules and ownership

- `src/storage/paths.ts` is a DOM-free leaf. It owns the app-id rule, the database-name rule, the marker prefix, the `opfs` and `files` names, `evictionMarkerKey`, `fileNamespace`, and the ordered `resetPlan`.
- `src/storage/eviction-policy.ts` is a DOM-free leaf. It owns the boot decision table, marker presence, the marker-value match, marker read/write over a list of `StorageLike` ports (localStorage first, sessionStorage fallback), and the "write on first-boot or adoption" rule.
- `src/browser/eviction-adapter.ts` is page-side but has no top-level DOM access. It owns the typed eviction errors, the OPFS probe over the existing `FileTree` port, and the Reset executor. It takes `FileTree`, `StorageLike`, and a lock callback.
- `src/browser/client.ts` owns the boot order, the Web Lock, the worker start, the chained `ready`, and the live `storageWarning`.
- The worker entry `src/browser/index.ts` does not export the page-only eviction errors. The page entry `src/browser/client.ts` does.

The two page-only errors and the guard live in `eviction-adapter.ts`, not in `http/bridge.ts`. They never cross the bridge and carry a non-serializable `reset` closure.

### Boot decision

The decision uses three booleans: `markerPresent`, `databasePresent` (the `opfs/` directory has at least one entry), and `filesPresent` (the `files/<appId>/` directory has at least one entry).

| Marker | `opfs/` | `files/<appId>/` | Decision | Action |
|---|---|---|---|---|
| present | entries | any | `existing` | Start workers. Do not rewrite the marker. |
| present | none | any | `evicted` | Release the lock; reject with `BrowserEvictionDetectedError`. |
| absent | entries | any | `adopt` | Start workers, then write the marker. |
| absent | none | entries | `evicted` | Release the lock; reject. Surviving files are evidence of a prior app. |
| absent | none | none | `first-boot` | Start workers, then write the marker. |

A marker value that is not the configured `databaseName` fails closed with `BrowserEvictionCheckError` before the table. This prevents a second logical database from reusing the app's marker. A marker with an empty value is present and fails the match. #108 adds the store `kind` and a PGlite version check; the #92 decision table and reset order are unchanged for SQLite WASM.

The probe never creates a directory. It opens `opfs/` and `files/<appId>/` with `create: false` and stops at the first entry.

### Boot sequence

```text
createBrowserClient(config)
  assertAppId(config.appId)
  databaseName = config.databaseName ?? config.appId
  assertDatabaseName(databaseName)
  detection = config.evictionDetection ?? "on"
  if memory mode:
      start request worker
      ready = workerReady
      return client (databaseName, storageWarning undefined)
  lockName = config.lockName ?? "mira-browser-db"
  release = await acquireDatabaseLock(lockName)
  try:
      if detection is "on":
          marker = readMarker([localStorage, sessionStorage], appId)  // ok:false if no marker found and a read threw
          presence = await probeOpfs(tree, appId)            // typed check error
          if marker is not ok:
              if not presence.databasePresent:
                  throw BrowserEvictionCheckError("marker unreadable and no database")
              decision = "adopt"
              storageWarning = marker.message
          else:
              if marker.value is not null and marker.value != databaseName:
                  throw BrowserEvictionCheckError("one database per app")
              decision = decideOpfsBoot(markerPresent, databasePresent, filesPresent)
              if decision is "evicted":
                  release()
                  throw BrowserEvictionDetectedError(appId, databaseName, reset)
      start SQLite worker and request worker
      post init
  catch:
      release()
      throw
  workerReady = Deferred completed by the worker "ready" message
  ready = Effect that completes when the marker write has been attempted
  return client with a live storageWarning getter
```

`createBrowserClient` returns an Effect that acquires the locks and workers and returns the client. `ready` is an Effect that awaits the worker-ready Deferred and the marker write; callers run it with `Effect.runPromise(client.ready)` before reading `storageWarning`. A marker write failure, or a marker read failure with a present database, sets the warning and does not fail `ready`. A worker failure fails `ready` and never reaches the write.

The lock release is a request, not an observable free. The design says "request release, then throw".

### Reset sequence

`BrowserEvictionDetectedError.reset()` is the only recovery entry point. It is single-flight in the page.

```text
reset()
  release = await acquireDatabaseLock(lockName)
      unavailable -> BrowserStorageResetError(step: "lock")
  try:
      marker = readMarker([localStorage, sessionStorage], appId)
      if marker is not ok:
          throw BrowserStorageResetError(step: "state", "marker unreadable")
      presence = await probeOpfs(tree, appId)
      if marker.value is not null and not markerMatchesDatabase(marker.value, databaseName):
          throw BrowserStorageResetError(step: "state", "reload instead")
      decision = decideOpfsBoot(markerPresent, databasePresent, filesPresent)
      if decision is not "evicted":
          throw BrowserStorageResetError(step: "state", "reload instead")
      for step of resetPlan(appId):
          database: root.remove("opfs", recursive)        // NotFound ignored
          files:    root/files.remove(appId, recursive)   // NotFound ignored
          marker:   remove markerKey from every storage
      on any other failure: throw BrowserStorageResetError(step, cause)
  finally:
      release()
```

The re-probe is the safety property. If a second tab or a later boot created data after the warning, the state is `existing` and Reset refuses. The marker stays when an earlier step fails, so the next boot still reports an eviction and a retry is possible. The marker is removed last. A failure on the marker step after the data is gone tells the user to reload and retry; the data is already removed.

Reset releases the lock, then the page reloads. The reload destroys the old page and acquires the lock fresh, so the releasing tab cannot see its own lock. A waiting tab can win the lock in the gap; the reload then reports the existing `BrowserLockUnavailableError` and asks the user to close the other tab. v1 is single-tab and one app per origin, so this is a benign race, not a data-loss path.

The database step removes an empty or absent `opfs/` on the eviction path. If the directory is absent, `NotFoundError` is ignored. The files step leaves the empty `files/` root. Both are stated post-reset facts.

### Errors and warnings

`src/browser/eviction-adapter.ts` defines:

- `BrowserEvictionDetectedError { appId, databaseName, message, reset }`. The message states the evidence without claiming a cause: no database was found for the app; Reset deletes the database directory, files under `files/<appId>/`, and the marker.
- `BrowserEvictionCheckError { appId, databaseName, message }`. The check could not determine the state, or the marker belongs to a different database. The page offers Reload; the library caller can retry by calling `createBrowserClient` again.
- `BrowserStorageResetError { step, message, cause? }`, where `step` is `"lock" | "probe" | "state" | "database" | "files" | "marker"`.
- `isBrowserEvictionDetectedError(error)` and `isBrowserEvictionCheckError(error)` use the tagged `_tag` and also require the expected fields. They do not use `instanceof`.

`BrowserClient` gains `readonly databaseName: string` and `readonly storageWarning: string | undefined`. The warning is a live getter backed by a mutable field. A `string | undefined` required property avoids the `exactOptionalPropertyTypes` trap. `storageWarning` carries a marker write failure after a successful read and boot, and a marker read failure when the database is present. A read failure with no marker found and no database is a `BrowserEvictionCheckError` and opens no database. If the database is present, the client adopts it, serves, and sets `storageWarning`; the page shows the warning after `ready`, and the next boot retries the write.

Marker values are the `databaseName`, not a timestamp. The marker is a same-origin heuristic. Any same-origin script can forge or clear it. It proves only that a previous boot reached ready; it is not integrity evidence. A forged marker with an empty `opfs/` can show the warning, but the attacker already controls the origin.

### API shape

```ts
import { Effect } from "effect"
import { browserSqliteWasm, createBrowserClient } from "@gettersethya/mira/browser/client"

try {
  const client = await Effect.runPromise(
    createBrowserClient({
      appId,
      databaseName,
      database: browserSqliteWasm({ workerUrl: sqliteWorkerUrl }),
      requestWorkerUrl
    })
  )
  await Effect.runPromise(client.ready)
  if (client.storageWarning !== undefined) showStorageWarning(client.storageWarning)
} catch (error) {
  if (isBrowserEvictionDetectedError(error)) {
    showEviction(error.message, error.reset)
  } else if (isBrowserEvictionCheckError(error)) {
    showReload(error.message)
  } else {
    showBootFailure(error)
  }
}
```

`BrowserClientConfig` gains `readonly databaseName?: string` and `readonly evictionDetection?: "on" | "off"`. `databaseName` defaults to `appId` and is validated by `[a-z0-9._-]{1,64}`. It is not just a label: it binds the marker value and rejects a different logical database for the same app. The client cannot read the SQLite worker's `dbName`, so the caller must pass the same value to both; the example resolves both from `database-name.ts`. The binding catches a second page client with a different name, not a misconfigured worker. `evictionDetection: "off"` is a test-harness escape hatch; the example uses it only in verification mode, where alternate `db` names share the one `opfs/` pool.

### Security and limits

- The page, both workers, the database, and the JWT secret share one origin. The marker adds no trust boundary.
- The marker is a same-origin heuristic. A same-origin script can clear it and turn an initialized origin into `first-boot` or `adopt`. If the app wrote files, the files-evidence row still reports an eviction.
- The eviction gate is in `createBrowserClient`. A caller that builds the request worker directly with `startRequestWorker` bypasses it. The public docs name `createBrowserClient` as the supported path and say the guard is not a boundary.
- The probe is presence-only. A partial eviction or a leftover placeholder can be a false negative. Checking schema integrity requires opening the database and is out of scope.
- A real browser eviction that clears OPFS and both web storages together, for an app that never wrote files, leaves a first boot with no signal. The docs state this.
- Clearing only one marker storage is covered by the other; clearing both is covered by the files-evidence row for apps that wrote files. For an app with no files, it is a first boot.
- A database evicted before this feature first shipped has no marker and cannot be detected retroactively.
- In-session eviction is not detected; the existing write errors surface it.
- The marker write is retried on every boot until it succeeds. If the write failure persists through the boot before an eviction, the next boot has no marker; the files-evidence row covers apps with files, and the warning on the failing boot is the only signal otherwise.

### Memory mode

Memory mode has no OPFS database, no durable file namespace, and no marker. It does not acquire the lock, probe, read or write the marker, or expose `storageWarning`. The page client now validates the app id and the database name in both modes; an invalid value fails earlier than before, but the data behavior is unchanged.

## Alternatives Considered

### Alternative A: Detect inside the request worker

Pass a flag from the page to the worker and let the worker check OPFS.

- **Pros:** Keeps the decision close to `createBrowserApp`.
- **Cons:** The worker cannot read localStorage, so the page must still read the marker and pass it in. The worker starts before the decision, which is the opposite of the guarantee. It adds a bridge message and a second interpretation of "missing".
- **Reason for Rejection:** Rejected by design. The page already owns the marker, the lock, and worker creation. Starting a worker to decide not to start a worker adds a write window.

### Alternative B: An OPFS sentinel instead of localStorage

Write `mira-state/<appId>/initialized` in OPFS.

- **Pros:** No localStorage dependency.
- **Cons:** The sentinel disappears in the same eviction as the data, so it cannot distinguish first boot from eviction.
- **Reason for Rejection:** Rejected by design. localStorage survives OPFS deletion; S2 confirmed it.

### Alternative C: Return a blocked `BrowserClient`

Always return a client with `state: "ready" | "evicted"` and reject every call while blocked.

- **Pros:** One construction path; a stable object for the page.
- **Cons:** Every method needs a gate check; a caller that ignores `state` still holds a usable-looking client; Reset must rebuild the worker graph inside the object.
- **Reason for Rejection:** Rejected by author. A rejected construction with a `reset()` closure makes "no client means no writes" structural.

### Alternative D: Separate preflight helper

Export `checkBrowserEviction()` and `resetBrowserStorage()` and require the page to call them.

- **Pros:** Explicit and independently testable.
- **Cons:** A caller can forget the check; the check and the client can race; the public API grows by two ordered functions.
- **Reason for Rejection:** Rejected by author. Every caller of `createBrowserClient` must get the check.

### Alternative E: Per-`databaseName` marker key

Use `mira:opfs-initialized:<appId>:<databaseName>` and probe the pool.

- **Pros:** A marker per logical database.
- **Cons:** The probe is origin-wide. A different logical database in the same `opfs/` pool still makes the probe see entries, so a per-database marker alone does not detect the missing database.
- **Reason for Rejection:** Rejected by S3 evidence. The design instead binds the marker value to `databaseName`, rejects a mismatch, and supports one logical database per app.

### Alternative F: Reset without re-probing

Delete immediately when the user clicks Reset.

- **Pros:** Simpler.
- **Cons:** A second tab or a later boot can create data after the warning; the old error then deletes it. This is a normal user path, not an edge case.
- **Reason for Rejection:** Rejected by review. Reset reacquires the lock and re-probes.

### Alternative G: Whole-root reset

Remove every top-level OPFS entry.

- **Pros:** One deletion.
- **Cons:** Destroys unrelated root entries and the file namespace of other apps.
- **Reason for Rejection:** Rejected by author. Reset targets `opfs/` and `files/<appId>/`.

### Alternative H: Usage and persist result in the warning

Show `estimate()` and the persist result.

- **Pros:** More context.
- **Cons:** Expands the surface and tests; usage is approximate and does not change the recovery action.
- **Reason for Rejection:** Rejected by author. Usage display is a follow-up.

## Non-Functional Requirements

- **Boot cost:** one OPFS root open, one `opfs/` directory open, one first-entry read, one `files/<appId>/` open, and one marker read over localStorage and sessionStorage before the existing worker start. Reset adds the lock and the same probe.
- **Bundle:** the adapter reuses `makeOpfsFileTree` and imports no SQLite or Node modules. The page bundle keeps its SQLite boundary.
- **Security:** same-origin localStorage; no new boundary. The marker is a heuristic, not integrity evidence.
- **Data loss:** Reset is destructive and the warning names the database and the file namespace. It runs only after a fresh probe under the lock.
- **Compatibility:** an existing database without a marker is adopted and marked. No migration is required.
- **Failure visibility:** a marker read failure with no database, a probe failure, and a marker mismatch are `BrowserEvictionCheckError` boot failures with Reload. A marker read failure with a present database, and a marker write failure, are visible `storageWarning`s while the app serves.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `packages/mira/src/storage/paths.ts` (Create)

- **Type / Scope:** DOM-free policy leaf.
- **Proposed Changes:**
  - `APP_ID_PATTERN` and `assertAppId` move here from `browser/config.ts`; `browser/config.ts` re-exports them.
  - `DATABASE_NAME_PATTERN` (`[a-z0-9._-]{1,64}`) and `assertDatabaseName`.
  - `EVICTION_MARKER_PREFIX`, `OPFS_DATABASE_DIRECTORY`, `FILE_NAMESPACE_ROOT`.
  - `evictionMarkerKey(appId)` returns the key. It assumes a validated app id; the page client and file store call `assertAppId`.
  - `fileNamespace(appId)` returns `files/<appId>` under the same validated-id assumption.
  - `resetPlan(appId)` returns ordered steps: `{ kind: "database", path: "opfs" }`, `{ kind: "files", path: "files/<appId>" }`, `{ kind: "marker", key: evictionMarkerKey(appId) }`.
- **Why:** one source of truth for the app id, database name, marker key, file namespace, and the data-loss-critical reset order. The oracle owns the values and the order over the valid-id domain; the guards are unit-tested.

#### 2. `packages/mira/src/storage/eviction-policy.ts` (Create)

- **Type / Scope:** DOM-free boot policy.
- **Proposed Changes:**
  - `StorageLike` with `getItem`, `setItem`, and `removeItem`.
  - `decideOpfsBoot({ markerPresent, databasePresent, filesPresent })` with the five-row table.
  - `markerMatchesDatabase(value, databaseName)`.
  - `shouldWriteMarker(decision)`.
  - `readEvictionMarker(storages, appId)` over an ordered list (localStorage, then sessionStorage) returning `{ ok: true; value: string | null } | { ok: false; message: string }`; the first non-null value wins, a readable null continues to the next storage, and a read failure with no marker found is `ok: false` (fail closed).
  - `writeEvictionMarker(storages, appId, databaseName)` writes to every storage; `wrote: false` and a warning only when every write throws.
- **Why:** the decision, the value binding, and the warning rules are pure and testable. The OPFS calls stay out.

#### 3. `packages/mira/src/storage/file-store.ts` (Modify)

- **Type / Scope:** File storage policy.
- **Proposed Changes:** replace the local `APP_DIRECTORY` with `FILE_NAMESPACE_ROOT` from `@/storage/paths.js`. Keep the two-step `files/<appId>/` construction; `fileNamespace` is for Reset and the oracle. Import `assertAppId` from `paths.ts`.
- **Why:** one source of truth for the `files` root; no cycle because `paths.ts` imports nothing.

#### 4. `packages/mira/src/browser/config.ts` (Modify)

- **Type / Scope:** Browser config.
- **Proposed Changes:** re-export `APP_ID_PATTERN` and `assertAppId` from `@/storage/paths.js`. Keep the size limits.
- **Why:** existing imports keep working without duplicating the rule.

#### 5. `packages/mira/src/browser/eviction-adapter.ts` (Create)

- **Type / Scope:** Page-side marker and OPFS adapter; no top-level DOM access.
- **Proposed Changes:**
  - Define the three typed errors and the two guards.
  - `probeOpfs(tree, appId)` returns `{ databasePresent, filesPresent }` using `root.directory("opfs", false)`, `root.directory("files", false)` then `.directory(appId, false)`, and `entries()`. A missing directory is `false`; any other failure is `BrowserEvictionCheckError`.
  - `resetBrowserStorage({ appId, databaseName, tree, storages, lock })` acquires the lock, re-probes, refuses a present marker that names a different database, refuses unless the decision is `evicted`, executes `resetPlan` in order, removes the marker key from every storage, ignores `FileTreeMissingError`, stops at the first failure, maps other failures to `BrowserStorageResetError` with the step, and releases the lock in `finally`.
  - The adapter imports `makeOpfsFileTree` only as the default tree for the page; the unit test passes `makeMemoryFileTree`.
  - No `localStorage` or `navigator` reference at module top level.
- **Why:** the page-only recovery logic is isolated, injectable, and Node-testable. The raw OPFS API stays in `opfs-tree.ts`.

#### 6. `packages/mira/src/browser/client.ts` (Modify)

- **Type / Scope:** Page client boot.
- **Proposed Changes:**
  - `BrowserClientConfig` gains `databaseName?: string` and `evictionDetection?: "on" | "off"`.
  - `BrowserClient` gains `databaseName: string` and `storageWarning: string | undefined`.
  - `createBrowserClient` calls `assertAppId` and `assertDatabaseName`, resolves the defaults, and keeps the early return.
  - For OPFS, acquire the lock; when detection is on, read the marker, probe, reject a marker/database mismatch, and run `decideOpfsBoot` before any worker. On eviction, request lock release and throw `BrowserEvictionDetectedError`.
  - Wrap worker creation and init in `try/catch`; request lock release on any throw.
  - `ready` is an Effect that awaits the worker-ready Deferred and runs the marker write for first-boot/adopt. The write skips when disposed. A marker write failure, or a marker read failure with a present database, sets `storageWarning`; it does not fail `ready`. A marker read failure with no database fails with `BrowserEvictionCheckError` before the workers start.
  - `storageWarning` is a live getter over a mutable field; `databaseName` is a plain field.
  - Re-export the three errors and guards from this page entry only.
- **Why:** every caller of the page client gets the check and the marker lifecycle. The worker entry stays free of page-only recovery types.

#### 7. `packages/mira/src/browser/index.ts` (No change)

- **Type / Scope:** Worker and package entry.
- **Proposed Changes:** do not add the page-only errors or guard. The client type already flows through the existing export.
- **Why:** the worker cannot produce these errors; the page entry owns them.

#### 8. `packages/mira/tests/storage/eviction-policy.test.ts` (Create)

- **Type / Scope:** Unit tests for the DOM-free policy.
- **Proposed Changes:**
  - The five-row table and all eight input combinations.
  - Marker presence is `value !== null`; an empty value is present.
  - `markerMatchesDatabase` exact match.
  - `readEvictionMarker` and `writeEvictionMarker` with fake storage lists: missing, localStorage success, localStorage null with sessionStorage marker, localStorage throw with sessionStorage success, localStorage throw with sessionStorage null, localStorage null with sessionStorage throw, localStorage success with sessionStorage write throw, every read throwing, every write throwing.
  - `resetPlan` order and exact paths.
  - `assertAppId` and `assertDatabaseName` valid/invalid cases.
- **Why:** the policy and the warning rules are cheap to test directly.

#### 9. `packages/mira/tests/storage/eviction-adapter.test.ts` (Create)

- **Type / Scope:** Unit tests for the adapter with `makeMemoryFileTree`, a fake `StorageLike`, and a fake lock.
- **Proposed Changes:**
  - Probe: missing `opfs` -> false; empty -> false; one entry -> true; `files/<appId>` -> true; root throw -> `BrowserEvictionCheckError`.
  - Reset: state re-check refuses when `opfs` is present; deletes an empty `opfs/`, the app files, and the marker when evicted; **a no-marker, no-database, files-present state also resets and deletes the files**; a database failure keeps the marker; a files failure keeps the marker; a marker failure reports `step: "marker"`; a lock failure reports `step: "lock"`; NotFound on either target is ignored; an unrelated `files/keep-me` survives.
  - Marker storage: both writes on success; localStorage throw with sessionStorage success -> no warning; localStorage success with sessionStorage throw -> no warning; both throw -> warning. Read: localStorage null + sessionStorage marker -> marker; localStorage throw + sessionStorage null -> check error; localStorage null + sessionStorage throw -> check error; both marker -> localStorage wins; reset removes the key from both.
  - The lock is released on success and on every failure.
- **Why:** the failure branches and the reset order are the data-loss surface. The memory tree reaches them without DOM.

#### 10. `packages/mira/tests/storage/eviction.oracle.ts` (Create)

- **Type / Scope:** TanStack oracle over `src/storage/paths.ts` and `src/storage/eviction-policy.ts`.
- **Proposed Changes:**
  - **E1 decision table:** for every marker/database/files combination, the unique expected decision. Constructed histories include present/no-database, absent/no-database/files-present, and absent/no-database/no-files. Calibration: a model that ignores the marker, or ignores the files evidence, is rejected.
  - **E2 marker binding:** for every valid app id and database name, the key is exact, the value is the database name, a mismatch is false, and distinct app ids never collide. Calibration: a key that omits the app id, or a match that accepts any value, is rejected.
  - **E3 reset plan:** the ordered steps are `opfs`, `files/<appId>`, marker; the marker is last; paths are literal. Calibration: a plan with the marker first, or the file target without the app id, is rejected.
  - `owns`: `paths.ts#evictionMarkerKey`, `paths.ts#fileNamespace`, `paths.ts#resetPlan`, `eviction-policy.ts#decideOpfsBoot`, `eviction-policy.ts#markerMatchesDatabase`, `eviction-policy.ts#shouldWriteMarker`. The identifier guards, marker storage, adapter, DOM calls, and page UI are unit and Chrome e2e limits.
- **Why:** the user-visible promises are the decision, the marker binding, and the reset order. The path helpers assume a validated app id, so the oracle's domain is the valid-id domain; the guards are unit-tested.

#### 11. `package.json` (Modify)

- **Type / Scope:** Root scripts.
- **Proposed Changes:** replace the per-test oracle entries in `lint:oracles` with `packages/mira/tests/**/*.oracle.ts` (quoted glob) and add `packages/mira/src/storage/paths.ts` and `packages/mira/src/storage/eviction-policy.ts` to the source list. Add `"eviction": "node scripts/eviction.ts"` to the example package scripts under `apps/example-browser/package.json`.
- **Why:** new oracles cannot ship unlinted. The eviction smoke gets one command.

#### 12. `packages/mira/tsconfig.browser.json`, `tsconfig.browser.worker.json`, `tsconfig.browser.build.json` (Modify)

- **Type / Scope:** Browser build include lists.
- **Proposed Changes:** add `src/storage/paths.ts` and `src/storage/eviction-policy.ts`. The page project pulls `eviction-adapter.ts` through `client.ts`; the worker project does not include the adapter.
- **Why:** the browser include lists are the ownership map; a future refactor of `file-store.ts` must not silently drop the policy.

#### 13. `AGENTS.md` (Modify)

- **Type / Scope:** Oracle instructions.
- **Proposed Changes:** add the eviction gap-check command:
  `pnpm exec oracle-gaps --package packages/mira --source src/storage/paths.ts,src/storage/eviction-policy.ts --config vitest.oracle.config.ts --test-timeout 150000 --seed 20261204`.
- **Why:** the next agent needs the exact command.

#### 14. `apps/example-browser/src/database-name.ts` (Create)

- **Type / Scope:** Example database-name rule.
- **Proposed Changes:** export `DEMO_DATABASE_NAME = "example-browser.sqlite3"`, `DATABASE_NAME_PATTERN`, and `resolveDatabaseName(raw: string | null): string` using the demo default and `verify-invalid` for a malformed value.
- **Why:** the page and the SQLite worker must agree on the name; the current default lives only in the worker.

#### 15. `apps/example-browser/src/sqlite-worker.ts` (Modify)

- **Type / Scope:** Example SQLite worker.
- **Proposed Changes:** use `resolveDatabaseName` from the shared module.
- **Why:** one source of truth.

#### 16. `apps/example-browser/src/request-worker.ts` (Modify)

- **Type / Scope:** Example worker boot hook.
- **Proposed Changes:** when the worker URL carries `failBoot=1`, throw a tagged `TestBootError` before `createBrowserApp`. Keep the normal schema selection and auth defaults unchanged. The hook is example-only and never sets a marker.
- **Why:** the eviction smoke needs a deterministic failed boot that never reaches worker ready, without running a destructive verification schema against the demo database.

#### 17. `apps/example-browser/index.html` (Modify)

- **Type / Scope:** Example page structure.
- **Proposed Changes:**
  - Add a `#storage-state` section with `#storage-message`, a `#reset-storage` button labelled "Reset", and a `#reload-storage` button labelled "Reload".
  - Add `#storage-warning` for a marker write warning or a marker read failure with a present database. A read failure with no database uses the storage-state section with Reload.
  - Keep the section hidden until a state needs it.
- **Why:** the warning, Reset, and Reload controls must be visible and testable. No inline styles are added.

#### 18. `apps/example-browser/src/page.ts` (Modify)

- **Type / Scope:** Example page behavior.
- **Proposed Changes:**
  - Import the errors/guards, `resolveDatabaseName`, and `DEMO_DATABASE_NAME`.
  - Compute `databaseName = verificationDb ?? DEMO_DATABASE_NAME`; pass `databaseName` and `evictionDetection: verifyMode ? "off" : "on"`.
  - Pass a `failBoot=1` query parameter to the request worker URL for the failed-boot smoke. `evictionDetection` stays on; the worker throws before app creation.
  - At the start of every boot, set `client = undefined`; on success, hide the storage state, show `storageWarning` if present, and enable controls only after `await Effect.runPromise(client.ready)`.
  - On `BrowserEvictionDetectedError`: set `evictionActive`, store `pendingEviction`, show the warning, disable every button/input/textarea/select except Reset and Reload, clear `token`, `accountId`, session text, `lastPostId`, `lastAttachmentKey`, and telemetry text, and return without rethrowing. The module-level boot catch must not overwrite the state.
  - On `BrowserEvictionCheckError`: show the message and Reload, keep everything disabled, and do not offer Reset.
  - `apiFetch`, telemetry reads, retention, and file actions require `!evictionActive` and a live client.
  - Reset handler: single-flight; keep controls disabled; run `pendingEviction.reset()` with `Effect.runPromise`; on success call `location.reload()`. On `BrowserStorageResetError`, show its step and message, keep controls disabled, and re-enable Reset. The reload destroys the old client and acquires the lock fresh.
  - Expose `window.__miraDispose = async () => { if (client !== undefined) await Effect.runPromise(client.dispose()) }` as the smoke teardown hook.
- **Why:** the example is the reference for the warning, the structural write gate, the telemetry gate, Reset, and the recovery from a probe failure.

#### 19. `apps/example-browser/scripts/eviction.ts` (Create)

- **Type / Scope:** Dedicated Chrome eviction smoke.
- **Proposed Changes:**
  - Use one ordered context for first boot, no rewrite, adoption, eviction, and Reset; use a fresh context for each failure case. The one-shot static server and `channel: "chrome"`.
  - **First boot:** assert neither storage has a marker and no `opfs/`; boot OPFS; assert Ready, both storages hold `example-browser.sqlite3`, `opfs/` has entries, and register/login/create a post so later rows exist.
  - **No rewrite:** install a marker-write counter for both storages in the context, reload, assert zero marker writes and the existing post lists.
  - **Adoption:** clear the marker from both storages and assert both reads are null, reload, assert no eviction and the existing post, and assert both storages hold the marker again.
  - **Marker read failure with an existing database:** in this ordered context, init script throws for both `getItem` calls only on `?markerReadFailDb=1`; navigate with the parameter, assert Ready and the storage warning, and list the existing post; navigate without the parameter and assert Ready and no warning. This runs before any Reset, while rows exist.
  - **Eviction:** upload an app file, create `files/keep-me`, await `window.__miraDispose`, navigate to memory, wait Ready (memory), remove the children of `opfs/` but keep the directory, arm `page.on("worker")` before the navigation, clear the collected worker list immediately before navigating, navigate OPFS, and assert the warning, the evicted status, disabled buttons/inputs/file input, the telemetry gate text, the marker in both storages, no database opened, an empty `opfs/`, and no held `mira-browser-db` lock (poll `navigator.locks.query()` with a bounded timeout).
  - **Reset:** click Reset, wait for the reload and Ready, assert the marker in both storages, `opfs/` has entries, `files/example-browser` is absent, `files/keep-me` survives, the list is empty, telemetry reads, and register/login/create succeeds.
  - **Row-4 Reset:** after Reset, upload a file, clear both markers, await `window.__miraDispose`, navigate to memory, wait Ready (memory), remove the `opfs/` children, navigate OPFS, assert the warning (no marker, no database, surviving files), click Reset, wait for the reload, and assert the app files are gone and the fresh boot succeeds.
  - **Marker read failure:** fresh context, init script throws for marker `getItem` in both localStorage and sessionStorage only on a navigation with `?markerReadFail=1`; assert the typed check error, no database opened, no marker in either storage, and no held `mira-browser-db` lock (bounded poll); then navigate without the parameter and assert Ready.
  - **Marker fallback:** fresh context, init script throws only for localStorage marker `setItem`; assert no warning, Ready, the marker in sessionStorage, and no marker in localStorage; await `window.__miraDispose`, navigate to memory, wait Ready (memory), remove the `opfs/` children, navigate OPFS, and assert the eviction warning. This proves the fallback and the mixed read.
  - **Marker write failure:** fresh context, init script throws for marker `setItem` in both storages; assert the warning, Ready, and no marker in either.
  - **Unreadable marker with surviving files:** fresh context, boot OPFS, upload an app file, await `window.__miraDispose`, navigate to memory, wait Ready (memory), remove the `opfs/` children, keep `files/example-browser`, navigate OPFS with both `getItem` calls throwing only on `?markerReadFailFiles=1`; assert the typed check error, no database opened, no held `mira-browser-db` lock, and no Reset control. This proves the no-Reset limit.
  - **Probe failure:** fresh context, init script throws `getDirectory` only on a navigation with `?probeFail=1`; assert the typed failure, no database opened, and no held `mira-browser-db` lock (bounded poll); navigate without the parameter and assert Ready.
  - **Failed boot:** fresh context, boot with `?failBoot=1` (detection on), assert the boot fails and neither storage has the marker. The request worker throws before app creation; the SQLite worker may start, but worker ready never resolves, so the marker chained to ready is not written.
  - Log `PASS: browser OPFS eviction smoke`.
- **Why:** the acceptance claims need a runtime proof that the main feature smoke cannot give without disturbing its data. The ordered context preserves the rows the adoption and no-rewrite checks need; the fresh contexts isolate the failure cases.

#### 20. `apps/example-browser/package.json` (Modify)

- **Type / Scope:** Example scripts.
- **Proposed Changes:** add `"eviction": "node scripts/eviction.ts"`.
- **Why:** one command for CI and local runs.

#### 21. `.github/workflows/browser-smoke.yml` (Modify)

- **Type / Scope:** CI.
- **Proposed Changes:** run `pnpm --filter mira-example-browser eviction` after the existing smoke and quota steps. Raise the job's `timeout-minutes` from 20 to 30 for the fourth Chrome run.
- **Why:** the browser-only acceptance runs in CI.

#### 22. `apps/example-browser/README.md` (Modify)

- **Type / Scope:** Example docs.
- **Proposed Changes:** replace lines 72-75 (the current "missing database is a fresh schema" text) with the marker, the five-row decision, the warning, Reset's file deletion, the read failure with a database warning and without a database check error, the write warning, the one-app/one-database limit, and the `eviction` smoke command. Update the file-budget paragraph that says #92 owns detection.
- **Why:** the README currently describes the silent bug.

#### 23. `apps/landing/src/lib/docs/content/browser.md` (Modify)

- **Type / Scope:** Public browser docs.
- **Proposed Changes:**
  - Rewrite lines 188, 272, 284, and 285. Line 188 keeps usage as a follow-up and says detection/Reset ship in #92. Line 272 describes the marker, the five-row decision, and the typed errors. Line 284 says a probe failure is `BrowserEvictionCheckError` with Reload, not Reset. Line 285 describes the marker value and the one-database rule.
  - Add an "Eviction and Reset" subsection: the marker key, both marker storages, `databaseName`, `evictionDetection`, `BrowserEvictionDetectedError`, `BrowserEvictionCheckError`, `BrowserStorageResetError`, the read failure with a database (warning) and without a database (check error), the write warning, Reset's exact deletions, the same-origin heuristic, and the limits (partial eviction, both stores cleared, pre-upgrade eviction, in-session eviction).
  - Keep the line 310 issue link.
- **Why:** the public page is the source of truth for durability behavior.

#### 24. `apps/landing/src/lib/docs/support-matrix.ts` (Modify)

- **Type / Scope:** Support matrix.
- **Proposed Changes:** update the Browser row notes (line 54), the `notSupported` paragraph (line 246), and the rendered prose inside `renderSupportMatrix` (line 290) so eviction detection, warning, and Reset ship in #92. Keep `Limited` and the no-security-boundary warning. Run `docs:matrix`.
- **Why:** the generated support page is the canonical capability table.

#### 25. `docs/designs/browser-opfs-eviction.md` (Already present; keep in sync)

- **Type / Scope:** Final design record.
- **Proposed Changes:** keep this approved record, the S1 to S5 evidence, the decisions, the accepted limits, and the verification plan in sync with the implementation. Include the #92 link.
- **Why:** the repository keeps the design next to the code.

#### 26. `docs/designs/browser-runtime-scope.md` (Modify)

- **Type / Scope:** #32 scope record.
- **Proposed Changes:** update the eviction bullet (line 153) to point at the #92 design and state that the marker, warning, and Reset ship. Update the known-gaps line (389) and the storage-durability row if needed.
- **Why:** the older scope record must not claim the path is missing.

#### 27. `docs/designs/browser-opfs-files.md` (Modify)

- **Type / Scope:** #90 design record.
- **Proposed Changes:** line 78 and line 95: #92 ships the marker, warning, Reset, and file clearing; usage display moves to a named follow-up. Line 601 and line 984 keep usage/reclamation as future work. Do not mark usage as shipped.
- **Why:** the #90 record must not contradict the new non-goals.

#### 28. `docs/designs/browser-telemetry-opfs.md` (Modify)

- **Type / Scope:** #88 design record.
- **Proposed Changes:** update the Eviction section (lines 406-419) and the future-work line (721) to point at the shipped #92 behavior. Keep telemetry's own quota limits.
- **Why:** the telemetry design still says the warning and Reset are missing.

#### 29. `CHANGELOG.md` (Modify)

- **Type / Scope:** Release notes.
- **Proposed Changes:** under `## [Unreleased]`, add a Browser OPFS eviction entry: marker, `databaseName` binding, five-row decision, typed errors, warning, disabled controls, telemetry gate, safe Reset, file-namespace isolation, probe failure Reload, read failure with a database warning and without a database check error, write warning, and the dedicated eviction smoke. Update the #88 bullet that says eviction marking stays in #92.
- **Why:** the release helper reads this section.

### Verification Plan

- **Build order:** `pnpm --filter @gettersethya/mira-collection build`, `pnpm --filter @gettersethya/mira-client build`, `pnpm --filter @gettersethya/mira build`, then `pnpm --filter mira-example-browser build`.
- **Typecheck:** `pnpm --filter @gettersethya/mira typecheck` (Node, browser DOM, browser worker), `pnpm --filter mira-example-browser typecheck`, and `pnpm -r typecheck`.
- **Unit:** `pnpm --filter @gettersethya/mira test` for the policy, adapter, bridge, and existing suites.
- **Oracle:** `pnpm test:oracles`, `pnpm lint:oracles`, and the eviction gap check with zero gaps.
- **Browser smokes:** `pnpm --filter mira-example-browser smoke` for the existing journeys, and `pnpm --filter mira-example-browser eviction` for the new acceptance. The eviction smoke must prove no database opened on the evicted boot, an empty `opfs/` during that boot, app-file deletion on Reset, `files/keep-me` survival, the read failure with a database warning, the no-database check error, the write warning, probe failure with lock release, and no marker after a failed boot.
- **Docs:** `pnpm --filter @gettersethya/mira-landing docs:matrix` and `pnpm --filter @gettersethya/mira-landing check:docs`. `docs:api` does not generate the browser entry; the browser exports are documented by hand.
- **Lint:** `pnpm lint`. No new warnings and no suppressions.
- **CI:** the `Browser smoke` workflow runs both smokes. No new workflow file.

### Acceptance Mapping

| Acceptance | Evidence |
|---|---|
| First boot writes the marker | Eviction smoke: clear marker, boot, assert the marker value and `opfs/` entries. |
| Deleted database with marker shows the warning and does not write | Eviction smoke: remove `opfs/` children, reload, assert warning, disabled controls, telemetry gate, no database opened, empty `opfs/`. |
| Reset clears the marker and writes a fresh schema | Eviction smoke: Reset, Ready, marker rewritten, empty list, telemetry read, create. |
| Existing database without a marker is adopted | Eviction smoke: clear both marker storages, reload, list existing rows, both storages written. |
| Existing marker is not rewritten | Eviction smoke: both-storage marker-write counter is zero on a normal reload. |
| Telemetry reads and writes follow the gate | No database opens on the evicted boot; the page disables and gates telemetry; Reset reads the fresh telemetry tables. |
| Reset removes the app files and preserves another namespace | Eviction smoke: `files/example-browser` absent, `files/keep-me` present. |
| No-marker files-evidence Reset works | Eviction smoke: clear both markers, remove `opfs/`, keep app files, see the warning, Reset, app files gone. |
| Marker read failure fails closed and releases the lock | Fresh context with both `getItem` calls throwing and no database; typed check error, no database opened, no marker; bounded lock poll; reload succeeds. |
| Marker read failure with a present database adopts and warns | Ordered context with both `getItem` calls throwing; Ready, storage warning, existing rows list. |
| Unreadable marker with surviving files fails closed without Reset | Fresh context with both `getItem` calls throwing, no `opfs/`, surviving app files; typed check error, no database opened, no Reset control. |
| Marker write failure is visible | Fresh context with both `setItem` calls throwing; warning visible, Ready, no marker in either storage. |
| Probe failure fails closed and releases the lock | Fresh context with a throwing `getDirectory`; typed failure, no database opened; bounded lock poll; reload succeeds. |
| A failed boot does not write the marker | Fresh context with `?failBoot=1`; boot fails, no marker in either storage. |

## Spike Evidence

| Spike | Question | Result |
|---|---|---|
| S1 | What does the driver create in the OPFS root? | One `opfs/` directory with internally named access-handle files. `dbName` is not a path component. |
| S2 | Does a missing database with a marker boot silently? | Yes. Deleting `opfs/` left the marker; the next boot migrated a fresh schema and showed an empty list. |
| S3 | Does `dbName` isolate logical databases? | Rows are isolated, but the logical databases share the one `opfs/` directory. A second logical database can mask a missing one. |
| S4 | Where do uploaded files live? | `files/<appId>/<key>`, separate from `opfs/`. Removing the app directory leaves the database alone. |
| S5 | Is quota exhaustion an eviction? | No. A 4 MiB upload under a lowered quota returned 507; the marker and `opfs/` survived. |

The spike scripts and raw JSON are under `.egm/browser-92-eviction-2026-12-04/spikes/`. They ran in Chrome through `playwright-core` against the one-shot static server. No spike required a long-running dev server.

## Accepted Limits

- **The marker is a same-origin heuristic.** Any same-origin script can forge or clear it. It proves only that a previous boot reached ready. It is not integrity evidence and adds no trust boundary.
- **The marker binds to one `databaseName` per app.** A marker for a different database name fails closed with `BrowserEvictionCheckError`. v1 supports one app and one logical database per origin. The example's verification `db` names are a harness exception with detection off. The client cannot read the SQLite worker's `dbName`; the caller must pass the same value to both, and the binding only catches a second page client with a different name.
- **The probe is presence-only.** A partial eviction or a leftover placeholder can read as existing. Checking schema integrity requires opening the database and is out of scope.
- **A real eviction that clears OPFS and both web storages together, for an app that never wrote files, leaves a first boot with no signal.** The docs state this. The files-evidence row covers an app that wrote files.
- **A database evicted before this feature first shipped has no marker and cannot be detected retroactively.**
- **Clearing only one marker storage is covered by the other; clearing both is covered by the files-evidence row for apps that wrote files. For an app with no files, it is a first boot.**
- **In-session eviction is not detected.** Detection runs at boot; a running tab sees the normal write errors.
- **The eviction gate is in `createBrowserClient`.** A caller that builds the worker directly with `startRequestWorker` bypasses it. The public docs name the page client as the supported path.
- **The marker is written to localStorage and sessionStorage when possible.** A sessionStorage-only marker survives a reload in the same tab, not a new tab. If both storages are unavailable or cleared and the app never wrote files, the app cannot detect an eviction.
- **A marker write is best-effort across both storages.** If one write succeeds, detection is available and no warning is shown; the failed storage loses its redundancy copy. Only both failing produces `storageWarning`.
- **An unreadable marker with no database fails closed even when files survive.** The page offers Reload, not Reset, because Reset cannot re-read or clear the marker. The user can fix site storage or clear site data.
- **A marker read failure with no marker found and no database fails closed.** A true first boot in a context where a storage read throws and no other storage has a marker is blocked with `BrowserEvictionCheckError` and Reload. If the database is present, the app adopts it and warns; it does not block a healthy database.
- **A marker write failure is retried on every boot.** If both writes fail through the boot before an eviction, the next boot has no marker; the files-evidence row covers apps with files, and the warning is the only signal otherwise.
- **Reset is eviction recovery.** It re-probes and refuses unless the current state is still evicted. A stored error from a later boot cannot delete a populated database. A second tab that populated the database causes `step: "state"` and no deletion.
- **Reset removes an empty or absent `opfs/` directory.** If the directory is absent, NotFound is ignored. The files step leaves the empty `files/` root. An empty-directory removal is treated as atomic; a browser failure that leaves entries is a storage I/O error, the marker stays, and the next boot may read the partial directory as existing.
- **A failed marker removal after data deletion** leaves the marker and the data gone; the error says to reload and retry.
- **No usage display, no row recovery, no automatic reclamation, no in-session probe.**

## Rollout and Rollback

- The feature is additive. An existing database without a marker is adopted, served, and marked after `ready`. No migration or manual step is required.
- The marker is written after the first successful OPFS boot. A memory-mode app writes nothing.
- The public docs, support matrix, example README, telemetry design record, #90 record, #32 scope record, and changelog ship with the code.
- Rollback removes the marker read/write and the Reset UI. The marker key is ignored by older code and has no schema effect. The `opfs/` and `files/` data are unchanged.

## Additional Resources

- [Issue #92](https://github.com/GetterSethya/mira/issues/92)
- [Issue #32](https://github.com/GetterSethya/mira/issues/32)
- [Issue #88](https://github.com/GetterSethya/mira/issues/88)
- [Issue #90](https://github.com/GetterSethya/mira/issues/90)
- `docs/designs/browser-runtime-scope.md`
- `docs/designs/browser-opfs-files.md`
- `docs/designs/browser-telemetry-opfs.md`
- `apps/landing/src/lib/docs/content/browser.md`
- `apps/example-browser/README.md`
- [StorageManager.getDirectory](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/getDirectory)
- [Window.localStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage)

## Future Improvements

- **Usage and persist result.** Show `navigator.storage.estimate()` and the `persist()` result next to the eviction warning.
- **Boot reconciliation.** With a page-to-worker lock flag, reclaim unreferenced `files/<appId>/` bytes older than a grace window.
- **Per-database physical mapping.** If the SQLite driver exposes a way to address one logical database, Reset can target only that database instead of the `opfs/` directory.
- **Cross-tab reset coordination.** The lock and the state re-check cover the destructive path; a richer multi-tab recovery UI remains future work.
- **In-session eviction probe.** A periodic check or a write-error hook that surfaces an eviction without a reload.
- **Portable reset and export.** Add a copy-out path for files and the database before Reset.

--------------------------------------------------------------------------------

*Drafted with EGM*
