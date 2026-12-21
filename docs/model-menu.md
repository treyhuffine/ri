# Combined model menu

Model menus immediately serve the last successful catalog saved under the Home's
config folder. Runtime probes and provider discovery run behind that list.
Connected harnesses refresh every five minutes while a page is visible. The
server shares unfinished work across tabs, and completion travels over the
existing page stream to invalidate both model projections. Failed checks keep
the last successful catalog and use a 30-second retry cooldown. Native credential
and configuration file identities isolate accounts. Executable changes trigger
a background refresh, and reported harness versions still participate in the
validation cache key. Every actual discovery bypasses Agent Ex's separate TTL.

Enabled choices and full catalogs keep separate browser projections because
recency changes faster than model metadata. Queries remain in the browser cache
for 30 minutes, with 30-second freshness for choices and fallback catalogs and
five-minute freshness for live catalogs. Menus load connected harnesses and the
current harness. A fixed Refresh models action stays available during search,
refreshes the current provider filter, and updates other windows without closing the menu. Saved display catalogs
never supply launch validation or repair defaults. See [the cache audit](cache-audit.md)
for the original measured baseline.

## Browsing and favorites

The chat composer, new-chat launcher and scheduled-run pickers share one model menu. All shows the connected catalogs, grouped by harness, with Favorites first and no duplicate rows. Each model names its harness. Named provider filters are optional shortcuts. Search crosses filters and Favorites so an unfamiliar or newly released model remains discoverable.

Favorites are explicit personal preferences keyed by harness and model ID. They do not change model defaults, effort, visibility settings or recency. A nullable JSON column on user_state stores the personal Home collection. Team viewers use their own member_preferences row. The favorites operation admits ordinary team readers without allowing them to alter shared model settings. An explicit add/remove is idempotent and merges inside a transaction. Browser updates are optimistic. Disconnected or removed catalog entries remain removable favorites with an unavailable reason.

Migration 0054 adds only the two nullable preference columns. It scans no transcript data and adds no indexes or policy defaults.

## Layout and selection

On a computer the list stays visible beside the selected model's effort and settings. On a phone the same sections stack with comfortable rows. Picking a model focuses its effort screen on a phone while retaining the list, filter, search and scroll for Back. A computer keeps the list alongside that screen. Search and actions stay fixed while model choices scroll. The phone keeps Speed above the action bar.

A model pick is pending until an effort is chosen or Use accepts the remembered effort. Back, the visible close button, Escape and outside dismissal cancel an unfinished pick. Selecting an effort applies model and effort together and closes. A model without effort applies directly. Changing a favorite never selects its row. A touch-first device keeps the keyboard down until search is tapped.

The remembered effort is checked against the chosen model's capabilities. The same harness keeps the current chat's effort where supported, and another harness restores its remembered effort. Existing variant and speed validation remains in effect. An incompatible faster tier resets using the existing policy and is explained on the selection screen.

A provider change, a model or effort change unsupported in a started chat, or a model change during a running turn still requires Start new chat. The screen explains why and preserves the old chat. An empty chat needs no confirmation. A pending confirmation never starts a chat on dismissal.

Add provider opens the supported harness choices and names the Home's computer. Each choice links to its exact existing install and sign-in controls in Settings. Provider setup continues to use the existing connection and billing-consent flow. Manage models remains available for defaults, model visibility and exact model IDs. Team members without configuration permission do not get setup actions.

## Speed

Agentex 0.0.48 supplies the selected model's native service tiers. Normal sends
`default`, Fast sends `priority` on Codex or `fast` on Claude, and Ultrafast is
shown only when that model advertises it. Future catalog tier IDs retain their
provider labels. Missing speed metadata offers no speed control. An unavailable
tier is disabled with the provider's reason. Unknown account entitlement stays
unknown and does not disable an advertised choice.

New chats explicitly select Normal when the model offers it. A paid catalog
default never enables a faster tier automatically. Existing chats with a NULL
selection retain the native setting and show Provider default until the person
makes a choice. Saved schedules use the same Provider default label for NULL,
while new drafts and server-created schedules initialize Normal explicitly.
The `create_trigger` action resolves omitted or NULL speed for a new schedule,
including API and agent callers. It never selects an advertised paid default.
An omitted schedule model follows the first runnable live catalog model on
each fire. Dispatch resolves model, effort and saved speed together, then
carries that catalog snapshot through first-execution and later-chat creation.
It does not substitute a bundled model when creating the execution. If catalog
changes make the saved speed unavailable for the selected model, the fire is
recorded as failed before creating a chat or starting inference. It never
switches models to obtain a faster tier. Explicit model selections stay explicit.
Unrelated updates and dispatch preserve existing NULL schedules. Changing speed saves it with the
chat, closes its cached harness session on its owning device and resumes the
same native conversation on the next message. A remote recycle is a durable
barrier: earlier queued turns and background work finish before the handle
closes, and later sends wait for it. Permission answers, interruption and stop
controls remain usable during that wait. An explicit close cancels earlier
sends still waiting behind the barrier rather than restarting the chat.
Controls for a sibling chat with an existing live session in the same execution also pass
the barrier. Its follow-up messages keep their queue position, and controls
for a chat that has not started remain behind its initial send.
The worker journals its acquired native identity, so queued specs that still
name NULL resume the same conversation, including after restart and journal
compaction. Each remote send also checks its selection against the live
handle, protecting against an older prepared send arriving after a recycle.
Worker recovery queues prior commands before admitting new ones but keeps
reading the stream for controls. Worker shutdown leaves unsent work journaled
for recovery and never releases it into a new process during teardown. Changes
are refused during an active turn. A model switch keeps a compatible speed or
resets to Normal, without selecting a different paid tier. Trigger and heartbeat
model changes apply the same rule, including direct API and agent actions.

The launcher remembers explicit choices per harness. Chat creation, provider
switches, the main and focused chats, scheduled runs and the heartbeat carry the
selection through the same model controls. Make default and Settings save speed
with the deliberate global or harness default. Changing one chat never changes
those defaults. Background one-shot model policies remain independent.

The `delegate_work` action accepts `service_tier`, saves it with the durable
assignment and forwards it to execution creation. A retry keeps the original
speed and rejects changed intent, like the other launch options.

A missing heartbeat seed initializes Normal from the scheduled model catalog,
using the same resolver as new schedules. Reading or enabling an existing
heartbeat preserves its saved NULL. Manual and automatic AI reviews save the
resolved speed in their immutable reviewer assignment and copy it into the
review chat. Matching global or harness defaults may supply an explicitly
chosen faster tier. A different model initializes its own Normal, and missing
speed metadata stays NULL. Retrying a saved review keeps its assigned speed
even if defaults change. Legacy assignments without a speed retain their
native behavior. Completed review evidence can be reused across speed choices
because reuse performs no new inference.

Creation paths were checked across main chats, focused document and skill
chats, execution launches, sibling chats, scheduled runs, heartbeat and AI
reviews. Imported history retains its recorded native settings. Team discussion
chats do not run a personal harness and do not initialize a speed.

The server validates explicit speeds against the model catalog before saving
or dispatching. Session specs carry `serviceTier` to both local and connected
runners. Connected devices must explicitly report speed support, so an older
worker cannot ignore it. Agentex repeats native runtime, model, config and
routing validation before inference. The menu displays the configured choice,
which is not a promise of account access, effective processing speed or billing.
Native speed telemetry is excluded from transcript content.

Four nullable columns store these preferences in migration 0020. The migration
only adds columns, with no policy defaults or table rebuilds. Existing chat and
trigger rows retain their native behavior.

The gallery's Model, effort and speed example uses the same presentation
components. It has fictional capability sets for three speeds, Normal/Fast,
no speed support and pending support. Its visibility controls and selections
stay local to the example.

## Implementation and verification

Shared presentation lives in `src/components/chat-ui/model-menu/`. The composer,
new-chat launcher and scheduled-run controls supply their existing selection
operations. `ModelMenuRows` groups All and Favorites. `use-model-favorites` owns
optimistic personal preferences and the page stream invalidates them on a
change or reconnect. The catalog stays cached independently.

The gallery imports the same rows, settings and provider cards with fictional
models and local state. Its selections connect no accounts and start no chats.

Browser verification:

```sh
RI_MODEL_MENU_BROWSER_TEST=1 pnpm test src/components/chat-ui/model-menu/model-menu.browser.test.ts
```

The suite covers desktop and phone layouts, dark mode, short viewports,
keyboard search, named filters, complete catalogs, favorite controls without
selection, unavailable favorites, Back and explicit cancellation, remembered
and explicit effort, provider-switch confirmation, running-chat guards, native
speed IDs, unavailable speed choices, model-enable failures and read-only team
settings. It also exercises the actual launcher. Set `RI_REVIEW_CHROMIUM` to
choose Chromium and `RI_MODEL_MENU_SCREENSHOTS` to save review images and a
standalone interactive example.

Persistence and optimistic state:

```sh
pnpm test src/lib/db/model-favorites.test.ts src/hooks/use-model-favorites.test.tsx src/lib/server/operations/harness/models/favorites.test.ts src/hooks/use-global-session-stream.test.tsx
```

These checks reopen the database, repeat adds and removals, preserve unrelated
picks after a failed save, isolate team members, refuse session callers,
reuse unchanged browser data and recover after a missed update notice.

The harness, migration, guide and process-state suites check the surrounding
contracts. Existing speed and dispatch tests remain under
`src/lib/harness/service-tiers.test.ts`, `src/lib/executor/speed.test.ts`,
`src/lib/executor/trigger-selection.test.ts` and
`src/lib/executor/devices.speed.test.ts`. Provider setup keeps its existing
sign-in and billing-consent controls.
