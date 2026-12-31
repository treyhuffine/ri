# The rail and the header

The desktop shell has two pieces of chrome, and each has one job:

- **The header (top HUD)** shows what's happening, from every view: work by status (the Needs approval, Unread, Working and Waiting pills, where two or more chats one chat started stack into one row, [started-chats.md](started-chats.md)), the harness usage limits on hover beside them, the way out of an execution or agent (or back into the latest one, ⌘E, shown while ⌘ is held rather than on the button), the next calendar event, and the budget warning. Empty status pills keep their place as a dim icon with no 0. Beside Search, the Scratchpad and Deck buttons share the column beside every screen ([scratchpad.md](scratchpad.md#the-deck-beside)), and the Deck button carries the count of tasks due or overdue ([deck-layout.md](deck-layout.md#deadlines-badge)).
- **The rail (left)** holds the things you start and the places you go: home, New chat, Search chats, Apps, Board, Calendar, Schedules and Triggers, the list of work, and Settings.

The header also shows a sky-blue background-task icon and task count. It is gone at zero: the activity counts beside it keep a dim zero in a stable position, but a zero here read as a working agent going uncounted. It is independent of the Working and attention counts: a finished turn or a chat waiting on you can still have background work. It counts the live tasks above each chat’s message box (`backgroundWork`): the subagents its agent started and the commands it left running, not a subagent's helpers or the foreground command a turn is on. Its popover lists every owning chat, including main chats and sibling chats absent from the rail, with what each has running ("2 subagents, 1 command") and its device. Pick a row to open that exact chat, where each row opens the details. Restarting Ri interrupts background work on this server. The count comes from the runtime snapshot, never historical transcript starts. What a restart waits for is a separate, wider check (`/__ri_activity`). The rail's existing live invalidation and 15-second safety poll keep it current.

Reworked 2026-10-05 from a rail that listed every execution even when collapsed, and a header that mixed status with buttons (Inbox, Board, Settings). Reworked again 2026-10-08 so everything above the list is one kind of row and the list has one header (see "What went away").

The top HUD stays on one line at tablet and desktop widths. Quick capture is available in Create at every width. A CSS container measures the room remaining after native window controls and desktop Back/Forward, so the desktop app compacts sooner than a browser at the same window width. Below 72rem of usable space, gaps tighten, the visible shortcut badges fold away (the shortcuts still work), the work pill reads "32h human work" and budget warnings show a percentage or "Paused". Below 56rem, Close/latest chat and Create keep their icons and the work pill keeps its hours. Folded labels and shortcuts remain available in tooltips. Only the event title truncates, keeping its countdown or start/end time visible, with the complete event name in the tooltip and day peek.

Below the existing 48rem phone breakpoint, the separate mobile experience takes over. Its top bar contains the space selector and Search. The tab bar's + opens the bottom Create sheet, which is the desktop Create menu at touch size plus New chat: New chat (the launcher with no agent picked) and Quick capture first, then Task, Note and Area, then the setup actions below. Everything in it is the same neutral surface. The filled + was the call to action, and amber and green keep meaning "needs you" and "working". Search stays in the top bar, not the sheet. On the Agents tab it searches chats (`docs/chat-lenses.md`).

Desktop Create, the mobile Create sheet, and Search also offer Connect an app, New skill and Add MCP server. They open the catalog search, builder or connection form directly, without navigating Settings first. Inside the Apps settings section, the three creation actions remain above every management tab while scrolling.

Run `pnpm exec tsx scripts/top-hud-browser-smoke.ts` against `pnpm dev` to qualify the layout. It uses disposable browser contexts and synthetic calendar, work and budget responses, checks browser and Mac renderer chrome across 768px to 1440px plus phone widths down to 320px, and verifies the day peek, folded-label tooltip, Close and Create paths. It does not start a native Electron window. Screenshots go to `.work/top-hud/`.

## Wide rail, top to bottom

| Part | What it does | Scrolls? |
|---|---|---|
| Home row | The coordinator by name, the way home. Collapse toggle (⌘\) at its right. | Fixed |
| New chat, Search chats | Rows in the same style as the places, first under the home row, the way New chat and Search sit at the top of a chat app's sidebar. New chat opens the launcher with no agent picked. Search chats opens chat search (every transcript). A hairline separates them from the places. The UI says chat for what the code calls an execution (`AGENTS.md`). | Fixed |
| Places | **Apps** comes first, with a chevron: clicking it opens the library, resting on it peeks your apps beside the rail (below). An app whose action waits on you puts an amber count on the row. Next come Board (full screen), Calendar (full screen, `CalendarModal`), and Schedules and Triggers (with the live run count). Pointing at Calendar prefetches the week. | Scroll away with the list |
| The list header | One row: Agents and Recent as a segmented switch at its left, both in one soft track with the open list raised (the kind of switch the Agent and Document toggle on tasks and notes is), so the switch is the list's title rather than a second row of buttons. It's in sentence case because in the rail sentence case is what you click and small caps label a group (Pinned, Needs you). Archive chats sits at its right on both lists and opens its window ([Archiving many chats](#archiving-many-chats)), then New agent on Agents. `rail-list-header.browser.test.ts` checks it reads as a switch in dark and light. | Sticky |
| Agents, Recent | Agents is the agent tree with each agent's executions. Recent is every execution newest first, archived included, with an agent filter, and the ones touched past the inactive threshold folded behind "N inactive hidden", all the way back to the first chat ([Recent's whole history](#recents-whole-history)). A chat another chat started sits under that chat in Recent, folded behind a line counting them ([started-chats.md](started-chats.md)). The default since 2026-10-29 is the agents-only trial: agents with no chats under them, counts of each agent's chats that need you or are working and no Needs you group ([rail-agents-first.md](rail-agents-first.md#agents-only-trial)). | Scrolls |
| The list | Pinned, then the chosen tab's list. Every row carries the same status dot (`chat-status.tsx`: needs input, working, unread, background), unread titles are bold, and no row shows diff stats (they don't help decide where to go, they live in the execution's header). In Recent the dot sits on the agent's avatar, which tells agents apart in a mixed list, and an active execution reads the rail's live record rather than the once-a-minute history feed. On hover a row's end gives way to its actions (below). | Scrolls |
| Footer | Settings, then Connect accounts, which opens Apps, where Discover leads with the services most people use. It says accounts, since signing one in is what you go there to do. An account only you can fix puts an amber count on it (below). | Fixed |

**A row's actions** show on hover, while its menu is open, or when the keyboard reaches the row: the pin, then ⋯ (`session-row-actions.tsx`). The pin is one click either way: an outline pin reads Pin to top, and a pinned chat's pin is filled, the same mark the row shows at rest, and turns into the crossed-out pin under the pointer to say Unpin. ⋯ keeps read state, New chat here, Agent setup and Archive, so it no longer offers Pin. An inactive row, in Recent too, adds Archive left of the pin, which keeps the pin in the same place on every row, and an archived chat in Recent can't be pinned, so it shows ⋯ alone. The actions take the end of the row's own line rather than floating over it: the time gives way and the title truncates before them. Folded, they still end where they end shown, so ⋯ never moves and its menu stays anchored to it as it closes. `session-row-actions.browser.test.ts` checks the real rows of each list.

**Accounts that need you** are the connected accounts only the person can fix (`src/lib/integrations/attention.ts`): one whose sign-in expired or was refused, or a server they turned on that rejected its key. Something turned off is their choice, and a server that's only unreachable may come back on its own, so neither counts, though Connectors and the library still mark both Needs attention. While any wait, the fanned tiles on Connect accounts become an amber count, its tooltip names them ("Reconnect Google (Work) and Todoist"), and a click opens the one page in Apps that fixes them all (a provider's, a managed application's or a custom MCP server's, as `?provider=`, `?application=` or `?mcp=`), or your library, which marks each, when they live on different pages. Each account counts once, even when both its sign-in and its server report the failure. The rail reads them once a minute while the page is shown, and on focus. Leaving an account's page in Apps refreshes them with the rest of `integrations`.

### Archiving many chats

**Archive chats** (the archive icon in the list header) opens a window with every chat that can be archived (`archive-chats-modal.tsx`, its rules in `src/lib/sessions/archive-picks.ts`). Since 2026-12-29 it replaces a mode that put checkboxes on the rail's own rows. The rail is 256px wide, so titles were cut off, and with the hover preview set aside there was no way to tell what a chat held before archiving it. Choosing what to throw away is a reading job, so it gets room to read.

It opens from the list header in every rail style and on both lists, from the collapsed rail's Agents flyout (which closes), from ⌘K under Commands, and from an agent's ⋯ menu on the rail and on the phone's Agents tab, where it starts on that agent's chats. The agent filter widens it to all of them. It never widens by itself: when that agent's last chat goes, the list says so and stays empty, since falling back to everyone's chats would put them all under All.

- **The list.** Each chat's whole title wraps, with its status line under it in full, since that line usually says whether it's done. Then its age, a moon when it's inactive, and in words what makes archiving it matter: Working, Waiting on you, Unread, Pinned, Open now. The longest idle comes first. **By agent** groups them under each agent in the rail's order, and **By age** by how long ago they were active. Archived chats aren't here, and an agent's main chat can't be archived. Positions are fixed when the window opens, so a chat that gets a message doesn't move from under the pointer.
- **Reading one.** Pointing at a chat, or reaching it with the arrows, shows its latest messages beside the list (`ChatPreviewMessages`, which the hover preview shares), after an 80ms rest so passing over rows loads nothing. The pane opens at the start of a long answer, where an answer says what it did. Reading here doesn't mark a chat as read. **Open chat** goes to it.
- **Selecting.** A click, Space or Enter selects one. Shift-click selects from the last one clicked, and Shift with the arrows extends it. A group's check selects the group. **Inactive**, **Nothing needed** (its agent's status line asks for nothing, in every tab that has one) and **All** each select their kind in one press, among the chats the filters show, and let them go on the next press. Each carries its count.
- **What a click that takes many leaves out** (`isEasyPick`, one rule for the quick picks, a group's check and Shift ranges, both ends included): a chat that's working or waiting on an answer, a pinned one, and the one on screen. One click shouldn't stop live work or take what you chose to keep. Select those one at a time.
- **Checking before it goes.** The footer counts the selection and says how many are still working, unread, or hidden by the filters. The count is a button that shows exactly what Archive will take, where a chat you let go keeps its row so you can take it back. The filters are set aside while it's on and come back after, so they can't hide part of the selection.
- **Closing.** Esc and Close let the selection go, so nobody comes back later and archives chats they forgot. Open chat keeps it, since that's a look before coming back, and drops any that have started working by then. A click beside the window does nothing while chats are selected.
- **Archiving** (`useArchiveMany`). The window closes and the rows go on the click, and so does the chat on screen when it's among them (it's left for its agent, never when the requests return). Chats with files that aren't committed come back in one dialog that names them, and Archive anyway archives only those. One toast says how many went, with any finished chats they started, and another names what failed. There's no Undo: reopening a chat brings it back, and undoing twenty would set up twenty worktrees.
- **Keys.** ↑ and ↓ move, ⌘A selects all, `/` filters, ⌘↩ archives, and Esc clears the filter before it closes. The window's keys stand aside while the agent filter's own search box has focus.
- **Phone.** The window fills the screen and shows one side at a time: a tap selects, and the arrow beside a chat opens its messages, with Select and Open chat there. The messages are drawn only while they're being read, because a hidden list has no height to find its newest message by.

`archive-chats.browser.test.ts` checks the window, `archive-picks.test.ts` its rules, and `rail-agents-only.browser.test.ts` and `mobile-agents-lenses.browser.test.ts` the ways in.

### Recent's whole history

Show in Recent means all of it. Until 2026-12-29 the feed stopped at the newest 200 chats and nothing said so. With heavy use that was under two weeks, so Show ended at "1 week ago" and the oldest open chats, the ones most worth archiving, weren't there.

- **Pages.** `/sessions/history` returns 200 chats and a `nextCursor`, the last one's activity time and id. The end of the list asks for the next page as it nears the screen (`OlderChats` in `history-view.tsx`). Nothing older loads while the fold is shut. On a team Home, chats a member can't read are dropped before the page is cut, so a page is never empty with older chats behind it and the cursor never names one of them. Everywhere else a page is one read.
- **Counts say what's known.** While there are older chats, the fold and the last date group carry a plus ("95+ inactive hidden").
- **Agent pills** are applied by the server, so an agent's whole history is there without loading everyone else's first. An agent gets a pill once one of its chats is loaded. Until its own history arrives, the ones already loaded show with a loading row under them, or with "Couldn't load these chats." and Try again if it failed.
- **Only the rows near the screen are drawn** (`NearScreen`), 20 at a time, with the rest holding their height. Drawing 1,700 rows froze the page for a second at each new page, and every live update redrew them all.
- **Hide stays at the bottom of the rail** while the fold is open, so a long scroll is never the way back.
- **Archiving from here.** An inactive chat that's still open has Archive on its row, like in the agent tree. It stays where it was and reads as archived.
- **Refreshing** reads every loaded page again, in order, so a chat that moved can't fall between two. A page costs the server about 30ms, most of it building the rows. Where each chat runs (`executionLocation`) is one statement per row for that reason.

`recent-history.browser.test.ts` checks it with 1,700 chats.

The places are visited now and then, so they give their room back once you scroll into the list. The list header is the list's own control, so it stays with it.

Neither verb takes the brand color: the chat composer is the main input on every screen. New chat keeps its priority by position and its plus, not by a filled button.

**Your apps** peek beside the rail from the Apps row, the same flyout the collapsed strip's Agents button uses (`RailFlyout`, `rail-flyout.tsx`), on hover only: rest on the row for 150ms and it shows, move off the row and the flyout and it hides, and a click on the row opens the library instead of holding it. It runs the rail's full height beside it, as the Agents flyout does, and has the same shape: a header (APPS, with New app at its right as the Agents header has New agent), then Open your library, a verb with an arrow set apart by a rule so it reads as a link rather than a heading over the apps, and every app with a screen you can open on its own, by name (`src/components/local-apps/app-places.ts`, `apps-rail-list.tsx`):

- Apps installed in Ri, built here or included, with their purpose icon or lettered tile. A draft stays in the library until it's installed.
- Connections whose MCP server declares a standalone screen, a global entrypoint (`docs/connected-mcp-apps.md`), with the provider's logo, or a server glyph for an MCP server you added. Choosing one opens that screen full screen, as ChatGPT's sidebar does, not the page about it. A provider's accounts share one row, named for the provider, which opens the first account that can open. Its page switches between them, and the row stays lit on any of them.

A service whose interface only comes back as a tool result, such as Todoist's task list, isn't listed: chat is where it's used. Mention it with `@`, or find it in the Apps library, where its page has Try in chat and its recent results.

One rule hides a row: what can't open waits in the library with its state. A result-only service has nothing to open on its own, so it waits there too. That's a disabled or archived app, or a connection that is off or signed out. An installed app whose action waits on you has an amber dot, and only those count on the Apps row. A connected app's approvals belong to the view that asked and end when it closes. Reaching the Apps row warms the connections, so the peek opens with them. The rail stays the same height at any number of apps, and nothing persists that could leave it stuck in an apps state. ⌘K has Open apps and one Open <app> per app the flyout lists, which opens it the same way.

**Collapsed agent chats** peek beside the rail when you rest on an agent's header for 150ms, in the Agents first and Classic row styles. The agents-only rail opens it only from the chats button among an agent's hover actions, on a click, with chat previews on ([rail-agents-first.md](rail-agents-first.md#agents-only-trial)). Its Unread row peeks the waiting chats in the same full-height flyout. Where previews are on: a chat's preview opens beside the flyout (`[data-rail-flyout]` is the edge it anchors to), and moving onto the preview holds the flyout, as pressing inside it does. The chooser runs the rail's full height, just like Apps, with its header at the top and a scrolling chat list underneath. It lists chats in the same order and with the same status as the expanded list, and keeps inactive chats behind the same Show toggle. Choosing a chat opens it without unfolding the agent. The header has New chat. Leaving both the header and the chooser closes the peek after 200ms, and navigation, Esc or a click outside dismisses it. A chat's menu is a nested layer. Chat previews stay off inside the hover chooser. Empty agents and dragging do not open it. The chooser also works inside the collapsed strip's Agents flyout, anchored beside that flyout's edge and matching its full height. Right arrow on an agent's name opens the chooser with focus inside, and Esc returns focus to the name. Clicking the name keeps its existing behavior. All rail flyouts share this full-height layout. The older row-sized, rounded variant has been removed.

## Collapsed rail

44px of icons in the same order as the wide rail: home, expand, New chat, Search chats, Apps (an amber dot while an app waits on you), Board, Calendar, Schedules (a dot while runs are active), then **one Agents button**, and Settings at the foot. Connect accounts needs its words, so the collapsed rail leaves it to Settings, except while an account needs you: then a plug with an amber dot sits above Settings, named for the accounts, and opens where they're fixed.

Apps and Agents both open a flyout (`RailFlyout`). Agents peeks on hover and holds on click. Apps peeks on hover, and a click opens the library.

Unread and each agent's chat list use a 320px flyout, giving chat titles and status lines more room. Apps and the collapsed strip's Agents list use 256px.

Executions aren't listed in the strip. The Agents button carries an amber count of what needs you (approvals and unread, agents included, the same rows the header's pills count) and opens the wide rail's list as a **flyout** that floats over the page from the rail's edge, top to bottom, so it never takes width or pushes the page:

- **Peek:** rest the pointer on Agents for 150ms. It closes 200ms after the pointer leaves the button and the flyout.
- **Hold:** click Agents, or press anything inside a peek (a row's menu, a drag, New agent). It stays until Esc, a click outside, a second click on Agents, or navigating anywhere.
- Keyboard: Enter or Space on Agents opens it with focus inside, and Esc returns focus to the button.
- Rows show names and status only. The chat preview the wide rail shows on hover is off in the flyout (`SessionHoverProvider disabled`).
- The agent you're in is marked as in the wide rail, and a list too long for the flyout opens scrolled to it ([Which agent you're in](rail-agents-first.md#which-agent-youre-in)).

The rules are a pure function, `nextFlyoutState` in `src/lib/client/rail-flyout.ts`, with tests. The flyout is a Radix Popover anchored to the rail, so a menu or dialog opened from inside it is a nested layer: Esc and clicks there close that first and leave the flyout open.

The execution view starts with the rail collapsed (`executionRailOpen`, separate from the global `railCollapsed`), so the flyout is how you switch executions while working.

## Tablet

768 to 1024px uses the same collapsed rail with no expand toggle (`PowerRail fixed`): the window can't spare 256px. Tap Agents for the flyout. Board and Calendar open full screen, as on a desktop.

## What went away

- **Inbox.** A "coming soon" sheet. A button that leads nowhere teaches people the header has dead ends, and the status pills already do its job for agent attention. Removed from the phone's top bar too.
- **The Status tab.** The same four buckets, with the same counts, as the header's pills, which show from every view. `bucketChats` (`src/lib/sessions/chat-rollup.ts`) is now the one reading of them, shared by the pills and the Agents badge. Each chat sits in one bucket, summed over its open tabs: a question in any tab, then a new reply, then a running turn. A stored `status` tab reads as Agents.
- **History** is now **Recent**: the word people know for "everything, newest first". Code keeps `history` (`HistoryView`, the `ri.rail.tab` value). Which list shows, and whether the rail is wide, are each window's own ([multi-window.md](multi-window.md)).
- **The pencil on the home row** and its dialog. The name and look are edited in Settings, Profile.
- **Board and Settings in the header** moved to the rail. Board has Agent Activity and Tasks views, and ⌘K has "Open Board" and "Settings". The rail remembers the last view, initially Agent Activity. See [Board trial](board-trial.md).

## Apps, and the mode switch that went away

- **The Create | Search button row and the AGENTS | RECENT tab row** (2026-10-08). Two rows of twin pills, one filled and bordered, one text, read as a 2 by 2 grid of the same control done two ways, and "Agents" appeared three times in a row (tab, group label, the rows). The verbs became rows at the top and the tabs became the list's header. Underline tabs were tried on the way and dropped.
- **Agents and Recent as group labels** (2026-10-27). The header's tabs were small caps, the one in force bright and the other faint, the same lettering as Pinned and Needs you under them, so they read as one more heading and people missed that Recent was a second list. They became a segmented switch in sentence case. With Create and Search now rows, there's no twin control beside it.
- **Three ways of putting apps in the rail** (2026-10-08). The first local-apps build put an **Agents | Apps** switch under Create and Search, with its own list in place of the agents list: a third switcher, and a mode you could leave the rail stuck in. Then every installed app as an always-visible place row: a directory at twenty apps. Then an accordion where opening Apps replaced everything below it: not a pattern anyone knows. The Apps row's flyout is what stayed.

## Open question

New chat and Search chats each exist twice. The rail's are the agent side (a new execution, chat search). The header's are the human side (CREATE for quick capture, task, note and area, and ⌘K for tasks, notes and commands). Merging each pair into one is deferred until the agent and human split is thought through.

## Files

- `src/components/dashboard/power-rail.tsx`: the aside, its width, and which collapse state drives it.
- `src/components/workspaces/rail.tsx`: the rail, wide or collapsed, and the wide layout.
- `src/components/workspaces/rail-nav.tsx`: verbs and places, as rows and as icons. `src/components/apps/use-app-places.tsx` adds Apps, from the pure `app-places.ts`.
- `src/components/workspaces/rail-list.tsx`: the list header (the switch, the actions, the selection toolbar) and the list, shared by the wide rail and the flyout.
- `src/components/workspaces/rail-flyout.tsx`: the flyout both rails use. `agent-chats-flyout.tsx`: the collapsed agent's chat chooser. `rail-strip.tsx`: the collapsed strip and its Agents flyout.
- `src/components/workspaces/rail-home.tsx`, `rail-footer.tsx`: top and bottom. `rail-count.tsx`: the count beside a label and the dot on an icon, in both tones. `src/components/integrations/accounts-needing-you.ts`: Connect accounts' count, label and destination.
- `src/components/dashboard/top-hud.tsx`, `rail-status-pills.tsx`: the header.
- `src/components/dashboard/rate-limits-pill.tsx`: the Usage icon shows each harness account’s allowances and their reset times. Claude Code, Codex and Antigravity use the same rate-limit cache and foreground refresh. See [Subscription usage](subscription-usage.md) for the top bar controls and data sources.
- `src/lib/client/rail-tab.ts`, `rail-flyout.ts`: the tab choice and the flyout rules.

## Board views

Board opens a spacious dialog with visible Agent Activity and Tasks buttons. Agent Activity and the HUD use the same live status buckets, including agent main chats needing attention. Each HUD status popover can expand into its bucket in Board. Both views have a Columns menu and separate saved visibility choices. Tasks starts with unfinished columns, with Done and Archived available in Columns. See [Board trial](board-trial.md) for links, preferences and verification.
