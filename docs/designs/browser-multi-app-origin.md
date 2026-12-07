# Browser Multiple Apps or Databases per Origin (#111)

- **Author:** Getter Sethya
- **Status:** Implemented
- **Date:** 2026-12-07
- **Issue:** [#111](https://github.com/GetterSethya/mira/issues/111)
- **Parent:** [#39](https://github.com/GetterSethya/mira/issues/39)
- **Related:** [#32](https://github.com/GetterSethya/mira/issues/32), [#90](https://github.com/GetterSethya/mira/issues/90), [#92](https://github.com/GetterSethya/mira/issues/92), [#108](https://github.com/GetterSethya/mira/issues/108), [#112](https://github.com/GetterSethya/mira/issues/112)
- **Evidence:** `.egm/multi-app-111-2026-12-07/` (local-only) holds the draft and the spike scripts and output.

--------------------------------------------------------------------------------

## Decision

- **PGlite: several apps and databases per origin.** Each logical database has its
  own IndexedDB store (`idb://<name>`) and its own Web Lock
  (`mira-browser-db-<name>`). Different databases boot side by side; two tabs of
  one database still exclude each other.
- **SQLite OPFS: one open database per origin.** The driver's access-handle pool
  is shared and exclusive, and its lock stays origin-wide (`mira-browser-db`). A
  second tab fails immediately with `BrowserLockUnavailableError` ("already open
  in another tab") and starts no workers.
- **One app id names one logical database, and one logical database belongs to
  one app id.** The marker stays per app (`mira:opfs-initialized:<appId>`), and
  files stay under `files/<appId>/`. Two app ids sharing a `databaseName` share
  the store and collide on its lock; their migrations would also collide.
- **One tab per app id.** Every client also holds `mira-browser-app-<appId>` for
  its lifetime, so a second tab of the same app id is refused
  (`The app "<appId>" is already open in another tab`) even under a different
  database name. This serializes the marker check and write, which a
  per-database lock alone cannot.
- **Reset refuses across apps.** A SQLite Reset refuses while the shared OPFS
  pool is present and another app's marker exists; a PGlite Reset refuses while
  another app's marker names the same database. Both name the other app in a
  `state` `BrowserStorageResetError`. With no store present, Reset proceeds:
  deleting an absent store destroys nothing, and refusing would deadlock two
  apps evicted together.
- **One durable store family per origin stays the policy.** The existing
  foreign-store refusal still separates SQLite and PGlite.

## Spike evidence (Chrome 158)

- Two SQLite OPFS apps in two tabs: the second failed to boot
  (`BrowserBootError: The request worker did not become ready within 20000 ms`).
  The spike used explicit per-database verification locks, which bypassed the
  origin-wide lock and exposed the shared OPFS pool limit directly; a normal
  boot is refused earlier by that lock. The OPFS pool directory holds opaque
  pooled filenames, not database names, so a SQLite database cannot be probed
  or deleted individually.
- Two PGlite apps with distinct app ids and database names both reached
  `Ready (PGlite, IndexedDB)` with two IndexedDB stores.

## Laws

- For every descriptor, kind, explicit lock, and valid database name, the plan
  lock is the explicit lock, `mira-browser-db-<name>` for `pglite-idb`, and
  `mira-browser-db` otherwise.
- For every marker key list, the first valid marker key for a different app is
  that app's id; own, unrelated, and malformed keys are not foreign.
- For every Reset authorization, a blocking foreign app (another app's marker
  on a present SQLite pool, or a marker naming the same PGlite database)
  refuses as `foreign-app`; with no store present, Reset is not blocked.

## Limits

- SQLite eviction detection stays origin-wide: while one SQLite app exists, a
  second SQLite app's database presence cannot be its own signal.
- Cross-family exclusion is checked by the boot probes, not by a shared lock:
  simultaneous first boots of a SQLite and a PGlite app in two tabs can race,
  and the window lasts until the first family's store exists. Both may then
  boot, and the next boot of either is refused as `foreign-store` with no Reset
  offered, so recovery is clearing site data and losing both apps' data. Open
  one family first.
- Recovery from a refused Reset (either family) while the store is present is
  clearing site data: the other app is refused the same way, so neither Reset
  is reachable. A boot refused because another app's marker names this
  database (including a stale marker from a removed app) likewise offers no
  Reset; recovery is clearing site data.
- Cross-family coexistence (SQLite plus PGlite on one origin) is not supported.
- The marker-read call tree (decode, schema, merge) stays unowned by the gap
  check, as before #111; E5 and the adapter unit tests judge the foreign scans.
- The Chrome proof is Chromium-only, as the browser slice is.
