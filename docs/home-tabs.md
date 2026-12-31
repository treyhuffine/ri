# Home as three tabs

**Status:** trial, off by default. **Settings**, **General**, **Three tabs (trial)** turns it on for one browser (`ri.home.tabs`). Off, Home and the Board are what they were ([board-trial.md](board-trial.md)). A team's Home isn't part of it, and neither is a phone.

## Why

With many agents going, the work left for a person is mostly answering them: say yes, pick one, merge, look at something. Home didn't show that. It opened on the main chat and the deck, chats waiting on you were counts in the top bar and rows in the rail, and each answer meant leaving for a chat's page and finding your place again. Tasks, notes, and the stream had tabs in both panels, where they were always in view and rarely what you came for.

So Home answers three questions, one per tab, and nothing else is on screen while you're on one:

| Tab | Question | What's in it |
| --- | --- | --- |
| **Coordinator** | What should I do, and who should do it? | The main chat, with the deck beside it, where the chats worth answering today are ranked among your tasks ([deck-chats.md](deck-chats.md)) |
| **Board** | What do my agents need from me? | Chats that need you, have finished, or are working |
| **My stuff** | What have I got to do, and what have I written down? | Two panels side by side, each with tabs for Tasks, Notes, Stream, and Areas, or the Notes & tasks page |

The tabs are in a bar across the top of the page (`home-bar.tsx`), with the tab's own choices at its right: **More** on Coordinator (Code review, Terminal, and Browser, which the panels' own strips have without the trial), one agent or all of them on Board, and Lists or Editor on My stuff. So Coordinator's panels have no strips of their own. The tabs were in the middle of the top bar at first. That bar is on every screen and has no room to spare, and the tabs only mean something on Home.

The rail has no Board and no Notes & tasks while the trial is on, since each would be a second way to a tab. The count of chats that need you is in one place at a time: on Board's tab while you're on Home, and everywhere else on the rail's first row, your main agent, which is the way Home. That row goes where it points: to Board for the number, to its chat when the main agent has said something new or from Home itself, else back to the tab you left. The top bar's status pills and the folded rail's Agents badge step aside, and the amber number on each agent's row is Board's count for that agent (`useAgentAsks`), so they add up to the one on the tab. (A new reply counted there too at first, which made two different numbers say "need you".) The rail starts folded on all three tabs, as it does in a chat.

The first tab is the main agent's: **Coordinator** is what it's for, and its chat's header right under that has the name and look you gave it. It was **Today** at first, which is only the deck's half.

A tablet shows the whole Board and the whole Editor, and one thing at a time on the rest, picked in the bar.

A phone is as it was, with the trial on or off (`homeTabs` in `useDashboard()` is false at that width). It had these tabs for a while, in place of its own, which put Agents under **More**, a tap further from every chat. Its Agents tab already has Unread and Working lists ([chat-lenses.md](chat-lenses.md)), which is most of what Board does.

## My stuff

Home's two panels as they've been, without the chat and the deck, which have a tab of their own. Both sides have every list (`MY_LISTS`), so any two can be side by side. Each side keeps its choice for this window (`useMyLists`), apart from what Coordinator's panels show. The split between them is kept apart too.

The third tab was **My work** at first: Tasks, with a switch for what was beside them. That was a new layout to learn for the same lists, and it said "work" over a stream and areas that often aren't. The name is one constant (`MY_TAB_LABEL`), and the code says `mine`.

**Lists | Editor**, at the right of the bar, turns the tab into the Notes & tasks page ([multi-window.md](multi-window.md)): a list at the left, and what you open in tabs. It's the same page at the same address, drawn under Home's bar, so its keys, its tabs, and links to a note work as they do anywhere. ⌘⇧D and **Open Notes & tasks** in ⌘K go there too. The tab opens on the view, and the note, you left (`asLeft`), while anything that asks for a list by name goes to the lists.

Areas were only a sheet before. The list in it is its own component now (`areas-list.tsx`), which the sheet and this tab share.

## The Board

`src/components/board/work-board.tsx`. Columns are what a chat wants from you, not whether you've read it (`src/lib/sessions/work-board.ts`):

| Column | What's in it |
| --- | --- |
| **Needs you** | A question or permission an agent is stopped on, then status lines that ask ([chat-status-lines.md](chat-status-lines.md)), the quickest to answer first |
| **Finished** | A new reply that asks nothing |
| **Working** | A turn running |

The word for a chat an agent is stopped on is **Paused**: it was Stopped, which read as a crash.

An ask stays after you've looked at it and leaves when it's answered or settled, however old it is. A day after it was asked its card says how long it has waited. The other columns' chats, once idle for longer than the **Inactive chats** setting, wait behind **Show older**, a column at a time. (Asks folded away with them at first, which hid the ones most in need of an answer and took them out of the count.) That's only this board's reading: read and unread stay what they are everywhere else.

### One agent at a time

**All agents**, at the right of the bar, shows one agent's chats instead (`board-agent-filter.tsx`), for clearing one project at a time. Its menu has the agents with a card on the board, the ones waiting on you most first, so it also says where the answers are needed. It's hidden when there's only one agent to pick.

The count on the tab stays everyone's, the button carries the agent's name while it's on, and it's never saved: it lasts through a chat's full view and back, and a reload starts with everyone. So nothing waits on you behind a filter you forgot. Going through a column stays with the agent you picked.

That's the board's only filter. The columns are already the status, the quick asks are already first, and search is on ⌘K.

### One thing open at a time

The first version put the answer on every card at once: a reply box, buttons, pictures, pull requests and the last reply, under headings by size. Each part earned its place alone, and twenty cards of it was unreadable. The rule since: **at rest a card is only something to read, and one thing on the board is open at a time.**

- **At rest:** whose chat it is and how big the ask is (Paused, Quick, Few min, Long) with its age after a day, what it asks or says, and one line of why: what answering unblocks, or else the start of the agent's last reply. Finished and Working cards show their age instead of a size.
- **Pointed at, or tabbed into:** Reply, Done, and Archive take the place of the size. Nothing else moves. Archive says so at once, and has Undo when it's done (clearing a chat's folder away can take a while). So does the open chat's own Archive, beside a merged pull request (`useArchiveWithUndo`). Undo brings the chat back as opening it from History does, all its tabs with it, and puts its pin back. Each takes its card away and the next slides under the pointer, so the second click of a double-click does nothing (`onceClicked`).
- **Replying:** that card opens to the agent's own options or next step as buttons, the pull requests the ask names with their checks, and a box. One stopped on a question shows the chat's own question. Opening another closes it. What you typed stays until it's sent: a reply through a reload (this tab's `sessionStorage`), a question's answer while the page is open. The answer goes to the chat you opened it for, even if another of that chat's tabs comes to be the one behind the card meanwhile. An agent stopped on several questions gets them one after another.
- **A click:** the chat slides over the board, whole. It's the same chat as beside an agent (`AgentBesideChat`), with what the tab on screen asks above it (`lineOf`, since the card may be about another of its tabs), because a chat's title is often about something it did last week. A chat that belongs to a task leaves out its review bar here: Accept and Dismiss beside Done and a reply were two sets of verdicts, and neither cleared the other's. The full view has it.
- **By keyboard:** Tab reaches what a card says before what you can do to it. When a card goes, or the box a reply was sent from, focus goes to the card or the one now in its place (`useKeptFocus`). It doesn't scroll the column, and a click anywhere in the meantime ends it.

A touch screen has no pointing, so there a card opens its chat.

What isn't in the chat's list row comes from `sessions.boardCardGet`, asked for once per card as it nears the screen, and again when the chat has moved. Every read in it seeks an index: `lastAgentReply` looks at the newest 20 messages of one chat.

### Going through a column

Once you answer the open chat, the next one in its column comes up, and after the last the chat closes. A run keeps the order it had when the first one opened (`BoardRun`), since reading a finished chat takes it out of Finished and a list that reshuffled under you would skip some. ⌥J and ⌥K move without answering. A message to a chat in Working stays on that chat, and an answer that lands after you've gone somewhere else leaves you there. A link in the open chat shows another chat in its place: Done and Archive are then that chat's, and archiving it comes back to the one with the link. Hooks tell the board that something was answered (`useAnswerPlace`), whichever way it was, so nothing inside the chat knows where it's shown.

Esc puts away the chat, or the reply, and never takes typed words with it. **Full view** opens the chat's own page, and Back returns to the board with the chat still open, each column where it was, and older chats still showing if they were (`leftAt`).

### Cards that move

A card that changes column travels there, and the cards around it close the gap and make room (`board-motion.tsx`). Where a chat went is the answer to "did that work?", so it's shown instead of left to find. The same goes for an agent that finishes by itself. A card new to the board fades in where it is, and one that leaves the board fades out.

- **An answered card waits for its agent.** Between your answer and its agent starting, a chat is neither asking nor working, so its card would leave and come back somewhere else a moment later. It stays where you answered it, saying it was sent, until it's somewhere to go to (`holdAnswered`), for up to eight seconds.
- **Only what you can follow.** Nothing travels while the board loads, or when more than four cards change at once, as they do after time away. A card headed for a part of its column that's out of sight fades at the edge. With the system's reduced motion on, nothing moves at all.
- **What travels is a copy.** Each column scrolls, which would clip the real card at its edge. The card itself is already where it's going, so nothing about the board waits on the motion.
- **One change, one move.** The chats and which of them are running come in one reply but were drawn a frame apart, which put an answered chat in a third column on its way. `useRailContextHydrate` is a layout effect for that reason, and the motion plays once per frame, from the last one drawn.

### Asks that are already done

**Done** takes a chat off Needs you without sending anything, with Undo. It's for the tab that asked, so news in another of the chat's tabs stays unread. When everything an ask names is merged or closed, its why line says so and Done shows without pointing. Nothing leaves by itself ([chat-status-lines.md](chat-status-lines.md#asks-that-are-already-done)).

## Addresses and state

`?home=board` and `?home=mine` name the tabs, and Coordinator is Home with neither. The Editor is `/notes`, or the address of the note or task open in it, which is why `homeTabOf` counts that page as My stuff. `&chat=<id>` is the chat open over Board. They're part of `ActiveView` (`src/lib/client/active-view.ts`), so Back, Forward and reload work as they do for any screen. Moving between tabs adds a history entry. A chat over Board is one entry of its own (`boardStep`): opening it adds it, moving between chats stays in it, and closing the chat goes back over it, so Back closes the chat and nothing is left behind it. Going back takes the browser a moment, so a chat opened meanwhile gets its address after it. The task board and the calendar, which write the address over an open chat, keep that mark. Closing a chat's page returns to the tab this window was last on (`lastHomeTab`), after a reload too. Ri opens on that tab as well, and a new window on the last one used in any. An address that names a place wins.

`useDashboard()` has `homeTab` (null outside Home, and always null with the trial off or on a phone), `openHomeTab` and `showBoardChat`. Code that asks for a panel by name keeps working: `showPanelTab('tasks')` goes to My stuff, and `showPanelTab('deck')` to Coordinator.

⌘⇧A goes to the Board tab. ⌘⇧B still opens the task board, which has only tasks in it while the trial is on and is called **Task board** everywhere then, so there's one Board.

## Judging it

The question is whether more gets answered with less of your time, not whether Board gets clicked. A board that's opened all day and leaves the same asks waiting has failed. Read a week without it first, then two weeks with it on, and compare:

| What | Where it is | Better is |
| --- | --- | --- |
| How long asks wait, from the agent's line to your answer | The agent's `set_chat_status` call in the chat, to your next message there or its `settledAt` | Shorter, the old ones above all |
| How many are still open a week later | `chat_sessions.turn_status` with `needsYou` on open chats, by `at` | Fewer |
| How many you get through in a sitting | Your messages, by the minute | More |
| Asks an agent had to make twice, and ones taken off with Done and put back | The next `set_chat_status` call in the same chat | No more than before |

Messages sent from the Board carry where they were written (`raw.sentFrom`, `board_card` or `board_chat`), which says which answers came through it. One sent from the deck says `deck_card`. Then decide what stays:

- Do the oldest asks get answered, or only the newest few? If they sink, keep a place near the top for the oldest one. The order is newest first within a size for now.
- Are cards answered in place? Then keep Reply. If they're mostly opened, a click can be the only way in.
- Does My stuff get opened, and on Lists or on Editor? If it's always one, drop the switch. If it's neither, drop the tab.

Fewer asks reaching you at all would do more than any of this, and that's the agents' instructions, not this page.

## Removing it

Turn it off in Settings. To take it out: `src/components/dashboard/home-tabs.tsx` and `home-bar.tsx`, `src/components/board/work-*.tsx`, `board-agent-filter.tsx`, `board-chat.tsx`, `board-motion.tsx`, `src/lib/sessions/work-board.ts`, `src/lib/client/home-tabs.ts` and what reads `homeTabs`. `areas-list.tsx` stays, since the Areas sheet uses it. No migration came with it.

## Tests

- `src/components/board/work-board.browser.test.tsx`: the tabs and the Board in a real browser: what a card shows, answering on a card and over the board, the next chat, Undo, Esc, Back as Close, your place in a column, the keyboard's place, reload, archiving and its Undo, a double-click, older chats, cards that travel, wait and stay put, one agent at a time, long names at tablet and desktop width, and Home as it was on a phone and with the trial off
- `src/components/dashboard/home-tabs.browser.test.tsx`: My stuff and the rail in a real browser: every list on both sides, what's remembered, asking for a list by name, Lists and Editor, no Board in the rail, the count on the way Home and where that goes, More without Areas, one list at a time on a tablet, and all of it as it was with the trial off
- `src/lib/sessions/work-board.test.ts`: which column a chat lands in, the order of asks, one agent's chats, going through a column, and a card just answered
- `src/lib/client/active-view.test.ts`: the tabs' addresses
