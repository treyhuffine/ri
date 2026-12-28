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

Enabled choices and full catalogs keep separate browser projections. Queries
remain in the browser cache for 30 minutes, with 30-second freshness for choices
and fallback catalogs and five-minute freshness for live catalogs. Menus load
connected harnesses and the current harness. Check for new models refreshes the
provider being looked at, or all of them, and updates other windows without
closing the menu. Saved display catalogs never supply launch validation or
repair defaults. See [the cache audit](cache-audit.md)
for the original measured baseline.

## Picking checks, sending doesn't

A model, effort or speed is checked against the harness's own list when someone
picks it: in a menu, a default, a new chat or an action. After that a chat sends
on what it saved (`savedHarnessSelection`), and the agent refuses what it can't
run. Each one says so in the chat within seconds: a model it doesn't have, or
Fast on a model without it.

Sending used to check the list again. The list comes from running the harness's
CLI (about eight `claude` processes for Claude), kept for five minutes per
folder, so a message after a break waited on it. When the CLI hung, the message
waited 45 seconds, then was refused with "Opus does not offer Normal speed": the
stand-in list Ri falls back to has no speeds in it. A second check can only
refuse a message the agent would have taken.

A lookup that fails doesn't say no:

- **Speed:** a model with no speeds listed is one nothing is known about, so it
  keeps the speed asked for (`service-tiers.ts`), like Ultracode. Once their
  list loads, Claude and Codex list at least Normal for each of their models,
  and a pinned id is known to offer none.
- **A new chat** on a Claude or Codex model the stand-in list lacks starts on
  that model. It isn't refused or swapped for another.
- **A schedule** still reads the list, to settle a model it leaves open and the
  effort that model takes. A model it names that isn't listed runs as saved.
- **Moving a chat to another model** still needs that model in the list, so it's
  refused until the next read works.
- The server log has why a lookup failed (`[agent-models]`).

agentex checks one thing before a run: Fast on a model without it. Claude Code
and Codex don't refuse that. They run at Normal and say nothing.

Old chats are repaired rather than checked. One with no saved model, or an
Antigravity one whose model id carries its effort, reads the list once and saves
what it resolves. An effort saved on an Antigravity model that takes none
(Orchestrator) is cleared when the list loads.

## What it lists

The chat composer, new-chat launcher, schedules, heartbeat and Send to chat share one menu. A real Home has well over a hundred runnable models and uses a handful, so the menu opens on that handful and keeps the rest one step away.

| View | What it lists |
| --- | --- |
| Favorites and recent | Favorites in the order they were starred, then every other model used in the last 30 days, newest first. The current model is always there |
| All | Each provider's Visible models from Settings, plus the current one and favorites, then how many more that provider has |
| One provider | Its Visible models, then everything else it can run. OpenCode's are grouped by the company behind each model |
| Search | Every model that can run, on every provider. Yours come first when two match equally well |

Each list hides by its one rule and nothing else. There is no count that cuts a list short. With nothing starred and nothing used yet, the menu opens on All. A model that can't run is left out unless it's the current one or a favorite, which stay and say why. The rules live in `picker-sections.ts`.

Search needs every word typed to appear in the name, provider, company or id, ignoring spaces and punctuation, so `gpt5` finds GPT-5.5 and stray letters find nothing.

Recent comes from `harness.recentModelsGet`, one query over small chat metadata (`listRecentModels`). Scheduled runs, AI reviews and drafts that never ran don't count as use. The list keeps the order it opened with, so it never moves under the pointer.

Favorites are explicit personal preferences keyed by harness and model ID. They do not change model defaults, effort, visibility settings or recency. A nullable JSON column on user_state stores the personal Home collection. Team viewers use their own member_preferences row. The favorites operation admits ordinary team readers without allowing them to alter shared model settings. An explicit add/remove is idempotent and merges inside a transaction. Browser updates are optimistic and save one at a time, so two quick taps on a star end where the second left it. Disconnected or removed catalog entries remain removable favorites with an unavailable reason.

Migration 0054 adds only the two nullable preference columns. It scans no transcript data and adds no indexes or policy defaults.

## Layout and selection

On a computer the menu centers on the row that holds its button (`rowRef` on `ComposerProviderMenu` and `ModelControl`), not on the button. The menu is wider than many of the places it opens from, so lining it up with one edge of the button sends it over whatever is next door: the sidebar in a chat with a side panel open, the page behind the New chat window. In a chat the row is the composer's controls. In New chat it is the footer, which puts the menu directly under the window.

On a computer the providers, the list and the picked model's effort sit side by side, with Ultracode under the effort on a Claude model that has it and speed below. ⌘1 to ⌘9 pick from the list and close. On a phone there is one list, and a pick swaps it for that model's effort with the current level marked. Back returns to the list as it was. The current model's effort (with "Ultracode" beside it while that's on) and speed stay at the bottom of the phone's list. A touch-first device keeps the keyboard down until search is tapped.

A pick stays however the menu closes: Done, ×, Escape, a click outside or a number. Choosing an effort sets it and closes, and a model with no effort levels closes at once. The Ultracode switch leaves the menu open, since it goes with whichever effort is picked next. The close button is × until something changed and Done after that, so it never reads as cancel. To undo a pick, pick the old model again. Speed and Ultracode leave the menu open, so one set by hand holds while other models are tried, wherever they can take it, and picking a model never turns back on what was just turned off.

Picks collect in `useModelDraft` and go out once, when the menu closes, so a chat never sits between two settings. The composer sends the model, effort, Ultracode, variant and speed that changed in a single update. A model outside Visible models applies like any other and joins them behind the pick, since the Home runs any model its provider offers. If that save fails, a message says so and the chat keeps the model.

The click that closes the menu can also be the one on Send or Start. A launcher has the pick by then, because applying it never waits. In a chat, Send holds the message until the Home has the new model. If the Home refuses it, the words stay in the box. When a pick starts a new chat, the draft moves to its box and nothing is sent, in work chats, main chats and the chats beside a schedule, skill, app, task or note alike (`src/hooks/use-replacement-chat.ts`).

Another model on the same harness keeps the chat's effort and speed where it supports them, and another harness brings back the ones last used there. An incompatible faster speed resets to Normal, which the speed control shows. Choosing an effort other than the one offered is remembered for that harness. Ultracode stays on between Claude models that have it, turns off on one that doesn't, and is never remembered.

A provider change, a model, effort or variant change unsupported in a started chat, or a model change during a running turn requires Start new chat. The menu explains why, marks those models in the list, and preserves the old chat. Leaving that question any other way starts nothing and keeps an earlier pick this chat could take. An empty chat is replaced without asking. While a turn runs, the current model's effort, Ultracode and speed are held and the menu says so.

Add provider opens the supported harness choices and names the Home's computer. Each choice links to its exact existing install and sign-in controls in Settings. Choose which models show opens Visible models. Team members without configuration permission see neither, and only the models the owner enabled.

## Ultracode

Ultracode is Claude Code's switch for planning and running workflows of subagents by itself. Until Claude Code 2.1.284 it was the top of the effort list (`ultra`), which always ran as Extra high with Ultracode on. Since then it's a setting that goes with any effort, so Ri keeps it beside effort as a true or false of its own. Codex's `ultra` is a real effort level and hasn't changed. The rules live in `src/lib/harness/ultracode.ts`.

- **Where it shows.** Claude Code reports support per model from 2.1.284, and Agentex 0.0.62 passes it on as `supportsUltracode`. The switch shows on a model that has it. An older Claude Code reports nothing, so the switch stays hidden, except where Ultracode is already on, so it can be turned off. The model button says Ultracode while it's on, or shows the `Workflow` icon in place of its arrow on a phone, where the button has no room to spare.
- **What a start gets.** What it names wins, then the default that supplied the rest (docs/default-selection.md). A new chat that replaces one keeps it on the same harness and starts with it off on another. It uses much more of a plan, so nothing remembers it for next time: no per-harness memory, no carrying from one chat to an unrelated one. A new schedule starts with it off whatever the default says, in the form and from `create_trigger`, since it would spend it on every fire. AI reviews take it from the same default as their speed.
- **What's refused.** Asking for it on a model or harness that can't run it is an error that says why, from the API, an action or the CLI. A default's or a schedule's Ultracode is dropped instead when the model changes to one that can't use it. A model Claude said nothing about keeps the choice. An exact id added by hand offers the switch when the listed models do, the way it offers every effort. Opus 4.6 and older ignore it.
- **How it runs.** Session specs carry `ultracode` to this computer and to connected devices, which must report the `ultracode` capability, so an older worker can't ignore it silently. A chat with it on, where Claude Code is older than 2.1.284, fails before inference and says to update or turn it off. Changing it closes the cached session and resumes the same conversation on the next message, like speed. Ri sends `false` as well as `true`, so a chat's switch wins over the person's own Claude settings. A chat from before the column existed (NULL) counts as off.
- **Background calls** always send `false`. A chat title never starts a workflow.
- **What was saved as `ultra`.** At boot `moveUltraToSwitch` turns every Claude chat, schedule and default saved that way into Extra high with Ultracode on, which is how they already ran. Callers that still send `ultra` for Claude (an older app window, a script, an agent) are read the same way by `splitLegacyUltracode`.

Migration 0057 adds four nullable columns with no defaults: `ultracode` on chats and schedules, `default_ultracode` on harness settings and the person's state.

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

The server checks a faster speed against the model catalog when it's picked.
Normal is what every model runs at, so it's never refused. See
[Picking checks, sending doesn't](#picking-checks-sending-doesnt). Session specs carry `serviceTier` to both local and connected
runners. Connected devices must explicitly report speed support, so an older
worker cannot ignore it. Agentex repeats native runtime, model, config and
routing validation before inference. The menu displays the configured choice,
which is not a promise of account access, effective processing speed or billing.
Native speed telemetry is excluded from transcript content.

Four nullable columns store these preferences in migration 0020. The migration
only adds columns, with no policy defaults or table rebuilds. Existing chat and
trigger rows retain their native behavior.

The gallery's Models, favorites and effort example uses the same presentation
components on fictional models. Its choices stay local to the example.

## Implementation and verification

Everything lives in `src/components/chat-ui/model-picker/`:

- `model-picker.tsx` draws the menu from props, and the gallery uses it as is.
- `picker-sections.ts` decides what each view and search lists.
- `use-model-draft.ts` holds what's picked until the menu closes.
- `harness-model-picker.tsx` joins them to this Home's providers, favorites and history through `use-picker-rows`.

`ComposerProviderMenu` and `ModelControl` supply what a pick changes and which
picks need a new chat. `use-model-favorites` owns the optimistic personal
preferences, and the page stream invalidates them on a change or reconnect. The
catalog stays cached independently.

Browser verification:

```sh
RI_MODEL_PICKER_BROWSER_TEST=1 pnpm test src/components/chat-ui/model-picker/model-picker.browser.test.ts
```

It runs the real composer menu, launcher and schedule picker against made-up
server answers, with catalogs as long as real ones. It covers what each view
opens on, every way of closing, one update per visit, the phone's effort step,
search, adding a hidden model, new-chat questions, running and fixed-model
chats, favorites, defaults, Ultracode, provider setup, team members, short
windows and dark mode. Set `RI_REVIEW_CHROMIUM` to choose Chromium and
`RI_MODEL_PICKER_SCREENSHOTS` to save review images.

What's listed and used:

```sh
pnpm test src/components/chat-ui/model-picker/picker-sections.test.ts src/hooks/use-picker-rows.test.tsx src/lib/db/queries.recent-models.test.ts src/lib/executor/recent-models.test.ts
```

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
`src/lib/executor/devices.speed.test.ts`. Ultracode's are
`src/lib/harness/ultracode.test.ts`, `src/lib/executor/ultracode.test.ts` and
`src/lib/db/ultracode-switch.test.ts`. Provider setup keeps its existing
sign-in and billing-consent controls.
