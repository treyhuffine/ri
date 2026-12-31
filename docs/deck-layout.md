# Deck — Layout

Status: **shipped** · the only deck layout since 2026-10-08. Adding tasks: `docs/deck-quick-add.md`. Heartbeat chip: `docs/heartbeat-spec.md` §7.2.

## Why it looks this way

The Deck grew into a command center that surveyed everything at once: the day strip, an Add task pill, a triage prompt, a change brief, deadlines, a full In progress list (often 6 to 9 cards), the ranked stack, then More options. Every piece was defensible, but together they pushed "what do I do now" several scrolls down, and the surface read as a console to survey rather than a place to work.

The Deck answers four questions (orient, monitor, decide, focus), and a command center is the opposite of a focused work surface by nature. So the layout keeps the command center and the flat ranked stack, but strips the console around it. It was built as a reversible "focused" trial behind Settings > General > Deck layout, refined against live renders, and then made the only layout. The trial switch and the classic layout are gone.

## Principles

1. **Due and overdue deadlines never fold.** The always-on `DeadlineBand` shows every overdue and due-today task above today's work, in every phase, even when generation fails, with no row cap. Future deadlines in its seven-day window start collapsed under Upcoming and can be expanded or collapsed, even when there are no urgent tasks. Outside the deck, their count rides on the Deck door everywhere (see Deadlines badge below), using the same live query. Team and phone panel tab lists do not fetch it.
2. **No hero, nothing collapsed.** Work is parallel in the agent world, so the stack is flat and whole. No task gets special UI for being first. (A single "hero" task was tried and dropped.)
3. **Fold status, not tasks.** In progress, triage, done today, and the heartbeat are chips one tap away, never full sections competing with the stack.
4. **One section grammar.** Every block uses the DEADLINES pattern: an uppercase label, quiet inline meta, a rule. Nothing floats loose between sections.
5. **One voice for AI commentary.** The deck's framing, each card's rationale, and any "last session" note are one-line muted glimpses that expand on click. Never always-on italic prose.
6. **Silence is the healthy state.** A chip appears only when it has something to say: no empty bars, no status for things that are fine.

## Top to bottom

**Fixed header** (never scrolls):

- **Conductor** (`DeckConductor`): Light / Deep, area filter, Due today, the morning auto-refresh toggle, Generate New Deck.
- **Day strip** (`DeckDayBar` → `DayShapeStrip`): the day's shape and the "good window for…" pairing line. A habits row appears under it only once habits are backed by real tracking.
- **Add bar** (`DeckAddBar`): one field to create a task or pull an existing one onto today's deck. Always in the same place. See `docs/deck-quick-add.md`.

**Scrolling body:**

- **DEADLINES** (`DeadlineBand`): urgent hard deadlines, deterministic, self-hides when there are none.
- A stale-deck note, only when the plan on screen isn't today's, and a priority interrupt banner, only when the router escalated one.
- **TODAY** (`DeckToday`):
  - Header: `TODAY` with the change log as quiet meta ("7 carried over · 1 new", via `summarizeDeckChanges`) and a small **Versions** toggle that opens the revert list (`DeckVersionList`).
  - The deck's framing as a one-line glimpse.
  - **Status row** of chips, each shown only when it applies: `N in progress · M to review` (expands `CurrentWorkSection`), `N to triage` (opens Stream) or, when nothing awaits a decision, `Triaged while you were away` (an unseen triage digest), `N done` (what you finished from the deck today), and the heartbeat chip when it needs you (`heartbeatDeckSignal`).
  - The ranked stack (`DeckStack`), flat, drag to reorder. With Home's three tabs on, the chats that need you are ranked among the tasks (`DeckWithChats`, [deck-chats.md](deck-chats.md)).

**Pinned footer:** More options (alternatives, bumped, radar, view all tasks).

Without a deck on screen (intake, generating, or generation unavailable), `CurrentWorkSection` renders standalone under the deadlines, so what is actually underway stays visible.

**Before the first deck.** A new Ri with no tasks shows `DeckEmpty`: "Your day goes here" and a field to add one. The first few tasks (up to 3) start today's deck as they are, with no model planning them (`src/lib/deck/first-deck.ts`): planning one task takes a minute and says nothing its owner doesn't know. From the next day, or on Generate New Deck, it's planned like any other.

## Code map

- `src/components/deck/deck-container.tsx` — state, handlers, the fixed header, and the body.
- `src/components/deck/deck-today.tsx` — the Today section: header, framing, status row, stack.
- `src/components/deck/deck-empty.tsx`: the Deck of a Ri with no tasks yet.
- `src/components/deck/deck-add-bar.tsx` — the create-or-pull field.
- `src/components/deck/deck-versions.tsx` — the revert list behind "Versions".
- `src/components/deck/deck-day-bar.tsx` — day strip plus habits row.
- `src/components/heartbeat/heartbeat-chip.tsx` — the exception-only heartbeat chip and its settings sheet.
- `src/lib/deck/change-summary.ts` — the change-log summary (tested).
- `src/lib/heartbeat/status.ts` — `heartbeatDeckSignal`, when the deck mentions the heartbeat (tested).
- `src/components/deck/deck-stack.tsx` — the cards and their one-line reasoning glimpse.
- `src/components/deck/deck-with-chats.tsx`: the stack with the chats that need you among the tasks.
- `src/lib/deck/rest.ts`: what's been on three decks in a row with nothing done rests a week ([deck-chats.md](deck-chats.md)).

## Still open

- Item #1 still gets two small special treatments in `DeckStack`: the "Hide items below" divider is always visible after the first card (hover-only after the others), and subtasks start expanded on the first card only.
- A keyboard shortcut for the add bar (see `docs/deck-quick-add.md`).

## Deadlines badge

The count of tasks overdue or due today lives on the doors to the deck rather than in a chip of its own: the corner of the top bar's Deck button (last in its group, with separate click targets for the icon and the count), the phone's Deck tab, and Home's Deck tab while another tab is selected. It replaced `DeadlinesPill` (#166), a word chip in the top bar and a full-width row on the phone, to give the top bar room back. Red while anything is overdue, amber for due today only. The rules are in `src/lib/deck/deadline-badge.ts`, and every badge reads `useDeadlineBadge`:

- **Snoozed tasks aren't counted.** A task whose Snooze until is a later day stays in `DeadlineBand`, last and dimmed with the day it comes back, but leaves the count. Snoozing is a decision about the task. Its deadline is unchanged.
- **Hide Deck badge** opens from the count in the top bar or beside Deadlines on any device. The count is a separate button next to Deck. On hover or keyboard focus, the number gives way to a crossed-out eye in the same space. Selecting it opens the shared time picker and leaves the deck open or closed as it was. Hiding returns focus to Deck when the count disappears.
- **Hiding affects this device** (`localStorage`, `ri.deck.deadlineBadgeHide`) and covers only the tasks counted then. Another task coming due brings the count back at once. It changes no task. While hidden, the control beside Deadlines shows the return time and offers Show now.
- **Timing stays local.** The picker offers 30 min, 1 hour and Until tomorrow (local midnight). A custom duration counts minutes, hours or 24-hour days from confirmation. The separate Type a time option uses `parseTypedMoment` for shorthand durations and clock times. Both show the end time before confirmation.
- **Handled in place.** Each band row's date opens the task date picker to move the deadline, and its timer (on hover, always on touch) sets Snooze until. `useUpdateDeadlineTask` patches the deadlines query at once, since it isn't an entity list, and the task update's settle refetches it. Date pickers offer typed text and one-click picks for Tomorrow and Next week.
