# Commonly loaded data: cache audit

Inspected December 19, 2026. This is a source review and a baseline from the running Home, not a before/after production benchmark.

## December 21 follow-up

The model policy discussed after this audit is now implemented in the checkout. Display reads load the last successful catalog from the Home's config folder and return it while runtime/provider discovery runs in the background. A visible page checks connected harnesses every five minutes, and the server shares unfinished discovery across tabs. Successful checks and failed-check completion notify open pages through the existing page stream. A failed check preserves the last successful list.

Native credential/configuration file identity scopes saved catalogs, executable metadata triggers a background refresh, and the reported CLI version remains part of the validation cache key. Actual discovery bypasses Agent Ex's independent TTL. Explicit account/setup invalidation clears saved snapshots. Saved display catalogs do not supply launch validation or repair defaults.

The picker has one fixed **Refresh models** action, available during search. It refreshes the provider filter or all listed providers, leaves the menu open and updates both browser projections. Settings retains its individual harness refresh controls. The original recommendations below record what the first audit found. Parsed skill discovery and rail/review work remain separate from this model change.

Follow-up checks: 303 regression tests and 51 browser tests passed, including restart reuse, shared discovery, version/account/configuration changes, failed refreshes, unavailable explicit selections, both model projections, desktop/phone search and refresh, scrolling and pausing polling while hidden. Type checking, lint on changed TypeScript and guide validation passed. The full-app smoke check encountered a full disk and an existing Mermaid dependency-resolution error in the default dev bundler. Generated Next cache was cleared and native modules restored. Four undeclared imports in Mermaid's Langium dependency are now declared through pnpm package extensions using already-locked versions, with no package upgrades. The normal dev page loads successfully. No production update was run.

## What the measurements say

Read with `ri perf --since 24h --top 1000 --json`. The sample covers 1,440 minutes, approximately December 19 at 04:21 through December 20 at 04:20 UTC. Counts below describe all recorded callers together, not one browser tab. Request duration includes time waiting on other server work.

| Read | Calls | Average | Maximum | Database work |
| --- | ---: | ---: | ---: | --- |
| `harness.modelsGet` | 108 | 1,059 ms | 6,640 ms | 860 statements, 130 ms total |
| `harness.harnessesGet` | 48 | 4,151 ms | 7,967 ms | 498 statements, 8 ms total |
| `harness.authPost` | 239 | 1,881 ms | 8,147 ms | 1,270 statements, 10 ms total |
| `sessions.slashCommandsGet` | 75 | 498 ms | 2,403 ms | 1,274 statements, 8 ms total |
| `sessions.needsReviewGet` | 1,150 | 81 ms | 1,206 ms | 759,228 statements, 21.1 seconds total |
| `sessions.railGet` | 534 | 106 ms | 1,207 ms | 600,589 statements, 11.2 seconds total |

Models and harness discovery spend little time in SQLite. The next useful measurement is discovery/probe duration and cache hits, not just query duration. The rail and review reads have a different problem: roughly 1,125 and 660 database statements per request in this sample. Changes to those paths were already present in the working tree at the start of this audit. They were left alone.

There were 52 event-loop stalls totaling 22.4 seconds. The longest, about 2.05 seconds, was attributed to `sessions.fileGet`, reading assistant content across a session. Cache work alone will not resolve that query cost.

## Initial model loading findings and changes

Ri already cached successful provider discovery for 15 minutes, fallback discovery for 30 seconds, and runtime probes for one minute. TanStack Query also reused page data. The gaps were in how those caches were shared and consumed.

1. **Server bundles had independent caches.** `model-discovery.ts` and `runtime.ts` each held a module-level Map. Next's route handlers, startup and the service HTTP host can load separate copies. Both Maps now use `processState`, so they share discoveries and invalidation within one Node process.
2. **Concurrent catalog reads repeated unfinished discovery.** The enabled-model query and full-catalog query use different browser keys and normally arrive together. Model discovery now stores its promise immediately. Both wait on one discovery for the same runtime identity. The freshness window starts when it finishes. A fallback still expires after 30 seconds.
3. **Refresh populated a different entry.** Runtime context included `refresh: true`, which participated in the cache fingerprint. A manual refresh could leave ordinary reads using the older catalog. Refresh is now a read instruction rather than part of catalog identity. An older discovery finishing later cannot overwrite the refreshed entry.
4. **Hidden, disconnected harnesses still loaded models.** Both model-list components started enabled-list and catalog queries before hiding disconnected harnesses. They now load the current harness and connected harnesses. With one connected current harness and five possible harnesses, an uncached menu requests two model projections instead of ten. Authentication checks still run so newly connected harnesses can appear.
5. **Idle menus lost fresh catalogs too soon in browsers.** The catalog was fresh for 15 minutes, but the browser's default inactive-query retention was five minutes. Model queries now remain available for 30 minutes. The picker still rechecks recency after 30 seconds. Retention does not lengthen freshness.
6. **Refresh only updated one browser projection.** Refresh now updates the requested projection and invalidates the other one for that harness. An open picker can observe a Settings refresh without waiting for its freshness window to expire.
7. **The browser kept fallback catalogs fresh for too long.** A bundled fallback had the same 15-minute browser freshness as live discovery, even though the server retried it after 30 seconds. Browser freshness now follows that same distinction, so an unsuccessful discovery can recover when the menu next opens after 30 seconds.

The initial changes reused existing caches and query keys. The December 21 follow-up adds a versioned display snapshot on disk without adding a database table.

## Model work identified in the first pass

`modelDiscoveryContext` runs before checking the model cache. It resolves runtime credentials and the installed binary. OpenCode also lists upstream provider connections on every call, deliberately making external connection changes affect availability. Cursor opens its stored key when building context. The process-wide runtime cache reduces repeated probes, but the context work still happens.

The full and enabled projections also repeat the response assembly and transport. The enabled response includes recency, which changes much faster than the catalog. Increasing its freshness to 15 minutes would make recent choices wrong.

Model work proposed in the first pass:

- Give model metadata its own query, independent of recent choices and saved visibility/default preferences. Reuse one catalog across the picker and Settings, and fetch recency separately on its existing short window.
- Save the last successful model metadata snapshot under the Home's config folder, using the existing path helpers and atomic replacement pattern. Display that snapshot immediately after a server restart and refresh it in the background.
- Scope snapshots to the device, harness, directory and runtime/account identity. Reuse the existing one-way identity approach and include native credential/config file identity before reusing persisted data. Never store credential contents in the snapshot.
- Record observation time and whether data is saved or live. A saved display snapshot must not count as fresh evidence that a model is unavailable, repair a default, or supply current account entitlement. Keep selection validation's current live/fallback rules.
- Explicit refresh, credential changes, upstream connect/disconnect and CLI changes must invalidate both memory and saved snapshots. A failed refresh keeps the last display snapshot and records the failed check separately.

That gives restart persistence a clear job: make menus usable immediately. The server should still verify what a launch can use. It does not require a persistent copy of every TanStack query.

## Other commonly loaded data

| Area | Existing reuse | Next action |
| --- | --- | --- |
| Harness authentication | Process-wide per-Home state, shared unfinished checks, revisions, one-minute reuse and explicit recovery | Preserve its recovery semantics. Attribute `authPost` calls to their callers before reducing checks. It is a mutation used for explicit fresh checks, so the log does not establish accidental polling. |
| Usage limits | Shared in-process state, a disk snapshot, chat-event updates and a two-minute read cooldown | Keep this pattern. It already serves the last observation across restarts. |
| Connector runtime and tools | Shared runtime build, generation invalidation, reusable persisted capability metadata and shared unfinished builds | Keep this pattern. Avoid a second generic cache around it. |
| Connector prompts | Per-connection prompt cache invalidated by list-change notices or reconnect | Keep this pattern. It already avoids repeated listing. |
| Skill slash commands | Browser keeps each chat's result for 30 seconds. `chatSkillCommands` calls Agent Ex's file discovery on every server read. Agent Ex reads each skill file. | Cache parsed file discovery by directory and harness, shared across chats. Reconcile the chat's runtime inventory and usage ranking after that cache. Invalidate on skill changes through `manage.ts`, and detect outside edits with file identity or a bounded recheck. Keep live skill-builder file reads separate. |
| Rail and review summaries | Browser freshness windows and live invalidation, with changes already in progress | Measure the pending implementation before adding a cache. Prefer bounded summary queries or updated summary rows over keeping a costly full scan behind a TTL. |
| Home/device inspection | About 15,987 Home reads and 15,982 device reads in this day, about 11.1 each per minute | Trace callers first. Desktop connection setup verifies Home identity and active-device credentials. Counts alone do not justify caching away those checks. |

## Working rule

Put stable provider metadata in a shared cache. Keep preferences in the database. Keep live chat state on the existing event stream. Save a useful last observation where it improves startup or unavailable-provider behavior. Every cache needs a named owner, an identity, a freshness rule and an invalidation path.

Do not add a generic cache table or persist all browser queries for this work. The current evidence points to a few specific boundaries. Start with the model metadata split and saved display snapshot, then shared parsed skill discovery. Keep performance measurements separate for server latency, browser requests and database statements.

## First-pass validation

Regression coverage exercises overlapping discovery, refresh reuse, project isolation, sharing and invalidation across module copies, fallback freshness, inactive browser retention and skipping disconnected model reads. The user guide describes reuse and manual model refresh.

Checks: 232 tests passed across 21 files, including the harness suite, browser-query tests, model-list Home tests, process-state checks and guide validation. `pnpm ts` passed. ESLint on changed TypeScript files passed with one pre-existing unused-function warning in model discovery. The dev server started on port 42241 and its local and tunnel health endpoints returned OK. The browser received the page, but slow development JavaScript transfers through the tunnel prevented completing the interactive menu check. No production build was run.

Production was not restarted or changed. No after-deployment latency claim is made. Compare the same perf scopes after the owner updates Ri, and measure a cold menu, repeated open, six-minute return, Settings refresh and server restart separately.
