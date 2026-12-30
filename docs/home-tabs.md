# Home as three tabs

**Status:** trial, off by default. **Settings**, **General**, **Three tabs (trial)** turns it on for one browser (`ri.home.tabs`). Off, Home and the Board are what they were ([board-trial.md](board-trial.md)). A team's Home isn't part of it.

## Why

With many agents going, the work left for a person is mostly answering them: say yes, pick one, merge, look at something. Home didn't show that. It opened on the main chat and the deck, chats waiting on you were counts in the top bar and rows in the rail, and each answer meant leaving for a chat's page and finding your place again. Tasks, notes, and the stream had tabs in both panels, where they were always in view and rarely what you came for.

So Home answers three questions, one per tab, and nothing else is on screen while you're on one:

| Tab | Question | What's in it |
| --- | --- | --- |
| **Today** | What should I do? | The main chat, with the deck beside it |
| **Board** | What do my agents need from me? | Chats that need you, have finished, or are working |
| **My work** | What am I doing myself? | Tasks, with notes or the stream beside them |

The tabs sit in the middle of the top bar on every screen, so Home is one click from any chat. Board's tab has the count of chats that need you, and it's the only place that count shows: the top bar's status pills, the rail's Board row, and the folded rail's badge step aside. The rail starts folded on all three, as it does in a chat.

A phone has the same three in its tab bar. Agents moves under **More**. Today is the chat or the deck, My work is one list, and Board is one column at a time. A tablet shows the whole Board, and one thing at a time on the other two.

## The Board

`src/components/board/work-board.tsx`. Columns are what a chat wants from you, not whether you've read it (`src/lib/sessions/work-board.ts`):

| Column | What's in it |
| --- | --- |
| **Needs you** | A question or permission an agent is stopped on, then status lines that ask ([chat-status-lines.md](chat-status-lines.md)), the quickest to answer first |
| **Finished** | A new reply that asks nothing |
| **Working** | A turn running |

Chats idle for longer than the **Inactive chats** setting wait behind **Show older**, a column at a time. An ask stays after you've looked at it and leaves when it's answered or settled. That's only this board's reading: read and unread stay what they are everywhere else.

### One thing open at a time

The first version put the answer on every card at once: a reply box, buttons, pictures, pull requests and the last reply, under headings by size. Each part earned its place alone, and twenty cards of it was unreadable. The rule since: **at rest a card is only something to read, and one thing on the board is open at a time.**

- **At rest:** whose chat it is and how big the ask is (Stopped, Quick, Few min, Long), what it asks or says, and one line of why. Finished and Working cards show their age instead of a size.
- **Pointed at, or tabbed into:** Reply, Done, and Archive take the place of the size. Nothing else moves.
- **Replying:** that card opens to the agent's own options or next step as buttons, the pull requests the ask names with their checks, and a box. One stopped on a question shows the chat's own question. Opening another closes it. What you typed stays (this tab's `sessionStorage`).
- **A click:** the chat slides over the board, whole. On a phone it covers it. It's the same chat as beside an agent (`AgentBesideChat`).

A touch screen has no pointing, so there a card opens its chat.

What isn't in the chat's list row comes from `sessions.boardCardGet`, asked for once per card as it nears the screen, and again when the chat has moved. Every read in it seeks an index: `lastAgentReply` looks at the newest 20 messages of one chat.

### Going through a column

Once you answer the open chat, the next one in its column comes up, and after the last the chat closes. A run keeps the order it had when the first one opened (`BoardRun`), since reading a finished chat takes it out of Finished and a list that reshuffled under you would skip some. ⌥J and ⌥K move without answering. A message to a chat in Working stays on that chat. Hooks tell the board that something was answered (`useAnswerPlace`), whichever way it was, so nothing inside the chat knows where it's shown.

Esc puts away the chat, or the reply, and never takes typed words with it. **Full view** opens the chat's own page, and Back returns to the board with the chat still open.

### Asks that are already done

**Done** takes a chat off Needs you without sending anything, with Undo. When everything an ask names is merged or closed, its why line says so and Done shows without pointing. An ask that only wanted a merge leaves by itself ([chat-status-lines.md](chat-status-lines.md#asks-that-are-already-done)).

## Addresses and state

`?home=board` and `?home=work` name the tabs, and Today is Home with neither. `&chat=<id>` is the chat open over Board. They're part of `ActiveView` (`src/lib/client/active-view.ts`), so Back, Forward and reload work as they do for any screen. Moving between chats on the board replaces the history entry, and moving between tabs adds one. Closing a chat's page returns to the tab you were last on.

`useDashboard()` has `homeTab` (null outside Home, and always null with the trial off), `openHomeTab` and `showBoardChat`. Code that asks for a panel by name keeps working: `showPanelTab('tasks')` goes to My work, and `showPanelTab('deck')` to Today.

⌘⇧A goes to the Board tab. ⌘⇧B still opens the task board, which has only tasks in it while the trial is on.

## Judging it

Messages sent from the Board carry where they were written (`raw.sentFrom`, `board_card` or `board_chat`). After a week or so of use:

- Is Board where you go to answer, or do you still go through the rail?
- Do chats that waited longest get answered, or still only the newest few?
- Is Today open for the deck, or does the day start on Board? Then Board is the tab Home should open on.

If cards are answered in place, keep Reply. If they're mostly opened, drop it and let a click be the only way in.

## Removing it

Turn it off in Settings. To take it out: `src/components/dashboard/home-tabs*.tsx`, `src/components/board/work-*.tsx`, `board-chat.tsx`, `src/lib/sessions/work-board.ts`, `src/lib/client/home-tabs.ts` and what reads `homeTabs`. No migration came with it.

## Tests

- `src/components/board/work-board.browser.test.tsx`: the tabs and the Board in a real browser: what a card shows, answering on a card and over the board, the next chat, Undo, Esc, Back, reload, archiving, older chats, long names at phone and desktop width, a phone, and Home with the trial off
- `src/lib/sessions/work-board.test.ts`: which column a chat lands in, the order of asks, and going through a column
- `src/lib/client/active-view.test.ts`: the tabs' addresses
