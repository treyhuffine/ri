# Board trial

One Board destination surveys two different kinds of work: immediate conversation activity and durable task outcomes. Their statuses remain separate.

Since 2026-12-29 its agents view is a place to work from (the next section), which is a trial of its own. With it off, the agents view is the one described from [the first trial](#the-first-trial) on. The Tasks view is the same either way.

## The Board you work from

**Status:** trial, on by default, in this browser. **Settings**, **General**, **Board**, **Work from Board** turns it off (`ri.board.work`).

The first Board was a map: each card named a chat, and a click left the Board for it. Answering five chats meant five round trips, finding your place each time. Most answers to finished work are a sentence, so the trip cost more than the answer. This Board brings the answer to the card, and the chat to the Board.

### Columns

By what a chat wants from you, not by whether you've read it (`src/lib/sessions/work-board.ts`):

| Column | What's in it |
| --- | --- |
| **Needs you** | A question or permission an agent is stopped on, or a status line that asks ([chat-status-lines.md](chat-status-lines.md)). Grouped by how much of you each takes: Stopped until you answer, Quick for you, A few minutes, Needs your time. |
| **Finished** | A new reply that asks nothing. |
| **Working** | A turn running. Nothing to do here, so no reply box. |
| **Quiet** | Nothing new and nothing asked. Hidden to start. |

An ask stays in Needs you after you've looked at it, and leaves when it's answered or settled. That's only this board's reading of the ask: read and unread stay what they are everywhere else, which is why this doesn't bring back the "keeps saying Unread" problem that doc describes. Agents say how big each ask is, so the sizes group and never score. There are no limits on how many chats may wait or run.

### The card

Enough to answer from without opening the chat: what it asks or says, in its agent's words, what answering sets going, the start of its last reply, its handoff's pictures, and its next step or options as buttons that send the reply the agent wrote. An ask that names pull requests shows where each stands on GitHub: its checks, or merged or closed. One stopped on a question shows the chat's own question card. Every card that waits has a reply box, since most answers aren't one of the buttons. Words stay in the box until the Home has them, and a card off the screen or behind a reload keeps its draft (this tab's `sessionStorage`).

What isn't in the chat's list row comes from `sessions.boardCardGet`, asked for once per card as it nears the screen, and again when the chat has moved. Every read in it seeks an index: `lastAgentReply` looks at the newest 20 messages of one chat.

### The chat over the board

Clicking a card slides its chat over the board (all of it on a phone). It's the same chat as beside an agent (`AgentBesideChat`), whole. `?boardChat=<id>` names it, so a reload keeps it.

Once you answer, the next one in the column comes up, and after the last the chat closes. A run keeps the order it had when the first card opened (`BoardRun`), since reading a finished chat takes it out of Finished and a list that reshuffled under you would skip some. One answered on its card or somewhere else in the meantime isn't brought up. ⌥J and ⌥K move through the column without answering. A message to a chat in Working or Quiet stays on that chat. Hooks tell the board that something was answered (`useAnswerPlace`), whichever way it was, so nothing inside the chat knows where it's shown.

Esc steps back one level, the chat and then the board, and never takes typed words with it. **Full view** opens the chat's own page. The Board belongs to the address it was open at, so Back brings it up again as it was, and going anywhere new leaves it (`withoutBoard`). Archiving a chat from the Board keeps the Board up even when the page underneath was on that chat (`keepingBoard`).

### Asks that are already done

An ask used to outlive its answer whenever you did the thing somewhere else. Two ways it settles now, both described in [chat-status-lines.md](chat-status-lines.md#asks-that-are-already-done): merging what it asked you to merge, and **Already done** on the card. An ask for a merge and something more stays when the merge is in, since only you know about the rest, and the card says the merge is in beside the button. Its buttons that only say to merge go.

### Judging the trial

Messages sent here carry where they were written (`raw.sentFrom`, `board_card` or `board_chat`). After a week or so of use, compare:

- how many answers were given on a card, in a chat over the board, and in a chat's own page
- whether chats that had waited longest get answered, or still only the newest few

Keep it if people answer from it. If cards are mostly opened to be read, put more on the card or go back.

### Reverting

Turn it off in Settings, or remove `src/components/board/work-*.tsx`, `board-chat.tsx`, `src/lib/sessions/work-board.ts` and the switch. No migration came with it.

## The first trial

Implementation checklist:

- [x] One Board entry across wide rail, collapsed rail and command palette, with visible Agent Activity / Tasks switcher
- [x] Remember last view, initial Agent Activity, explicit Tasks and legacy links remain task focused
- [x] HUD quick popovers expand into the same Board and temporarily reveal and focus the requested bucket
- [x] Activity cards share HUD populations, attention, filtering, ordering and navigation, including agent main chats
- [x] Task lifecycle, drag, optimistic updates, attention and chat links preserved
- [x] Separate persistent Columns menus, unfinished task defaults, recoverable empty selection
- [x] Responsive layout, keyboard access, focus restoration, loading and error handling
- [x] Tests, typecheck, scoped lint, dev browser verification and documentation reconciled against acceptance criteria

## Behavior and preferences

The power rail and command palette open **Board**, initially on **Agent Activity** and subsequently on the last view selected in this browser. The Tasks panel's Board button explicitly opens **Tasks** in that same dialog. Team boards stay task-only and keep their existing four-column default.

Links name the view: `?board=activity` or `?board=tasks`. Legacy `?board=1` links continue to open Tasks. The selected view is reflected in the URL using replacement history, so reload restores it without adding a browser-history entry for each toggle. Closing removes only Board parameters. Navigating to a conversation closes the Board, even if that conversation was already underneath it, and Back brings it up again.

Each view has a **Columns** menu with checkable entries and Show all columns. Tasks initially shows Consider, Todo and In progress. Done and Archived start hidden. Agent Activity initially shows all four existing status buckets. Explicit choices, including no visible columns, survive close/reopen and reload. An all-hidden board offers Show all columns. Visibility does not change any status or the HUD's global counts.

Preferences are local to the browser, following the rail's existing client preference pattern:

| Key | Meaning |
| --- | --- |
| `ri.board.view` | Last selected Board view |
| `ri.board.columns.tasks` | Personal task columns, shared by task-context and rail entry |
| `ri.board.columns.activity` | Agent Activity columns, with the work trial off |
| `ri.board.work` | Whether Agent Activity is the Board you work from |
| `ri.board.columns.work` | Its columns |
| `ri.board.columns.team-tasks` | Separate task-only team presentation |

A status popover's expand button opens Agent Activity with `boardFocus=<bucket>`. It temporarily reveals and focuses that column, even if saved as hidden. Simply expanding, navigating or closing never saves a changed column selection. A deliberate edit in Columns adopts the displayed selection and clears temporary focus.

## Data and navigation

`useActivityBuckets` combines the existing `useSessionBuckets` and `useAgentAttention` results. Both the HUD popovers and activity Board consume this same projection. Existing attention priority, inactive and settled-import exclusion are unchanged. Conversation IDs are deduplicated and each bucket sorts by existing recency signals. Agent main chats appear only when needing attention, matching the HUD. Thinking main chats do not inflate Working.

Execution cards open their existing primary chat. Main-chat cards open their agent. The Board deliberately follows the HUD's current one-row-per-execution population rather than introducing a new rollup for sibling chats. Waiting response retains its established meaning, including quiet active chats. It does not claim every card contains an unanswered question.

Cards use labels, identities, timestamps and existing main-chat previews. A started chat's card says which chat it's from, and two or more from one chat in a column stack into one card that opens in place ([started-chats.md](started-chats.md)). Pending execution questions come from the existing in-memory pending-request snapshot attached to the rail response. No extra transcript queries, background model calls, database policies or migrations are introduced. Activity cards cannot be dragged. Task cards still use the existing semantic lifecycle commands and optimistic hooks.

## Verification

- `src/lib/sessions/work-board.test.ts`: which column a chat lands in, the order of asks, and going through a column
- `src/components/board/work-board.browser.test.tsx`: the Board you work from in a real browser: answering on a card and over the board, the next chat, Undo, Esc, Back, reload, archiving, long names at phone and desktop width, and the first Board with the trial off
- `src/lib/client/task-board.test.ts`: remembered entry, legacy and explicit links, HUD focus URL and cleanup
- `src/hooks/use-board-columns.test.ts`: defaults, corrupt/stale storage, explicit empty selection and temporary reveals
- `src/lib/sessions/activity-buckets.test.ts`: shared population/count parity, classification priority, inactive/import exclusions, ordering, deduplication and navigation
- `src/components/board/board.browser.test.ts`: actual dialog and HUD, persisted independent selections, empty recovery, hidden target focus, both conversation destinations, keyboard task drag, task creation and chat links through real hooks

Validated with 134 passing tests across 13 scoped files, `pnpm ts`, scoped ESLint and browser checks against the fictional dev dataset. Browser qualification covered wide and collapsed rail entry, command palette, explicit Tasks entry, remembered views, focus restoration, desktop/tablet/phone layout, real task creation and keyboard drag, and completion from a task slideout with Done hidden. The move and completion survived reload.

Dev qualification uses an isolated synthetic home at `/tmp/ri-board-trial-deabbb` on port 42251, with production and the normal dev server left running unchanged. Local preview: `http://localhost:42251/?board=activity`. This is a trial server, not a production rollout. It starts with:

```sh
pnpm iso /tmp/ri-board-trial-deabbb --port 42251 -- env RI_LOCAL_APPS=0 pnpm dev --port 42251
```

Pair a new browser using this isolated home's `pnpm auth:pair` link. Optional app runtimes are disabled in the preview to keep qualification focused on Board.
