# Scratchpad

**Status:** Trial, built 2026-10-29.

One page of working memory per person, beside every screen and the same on
every device. You jot on it, keep it in view, cross things off, and move a
line somewhere else when you choose. Nothing reads it, sorts it or acts on
it on its own.

## Why it exists

`docs/braindump-ux.md` decided "No scratchpad. The stream IS the working
memory." Use said otherwise:

- **The Stream went quiet.** 39 captures in total. 28 came from the voice
  webhook, which stopped in September, and only about 10 were typed into
  Quick capture in six months.
- **Chat scratchpads are used.** 23 chats held scratchpad text on
  2026-10-29, 20 of them from the previous two weeks, even though the
  scratchpad sits in the panel's More menu. Most of it is the next message
  drafted while an agent works, plus the odd thought that has nothing to do
  with that chat and is buried once the chat is archived.
- **Working memory went outside Ri**: handwritten notes, Apple Reminders,
  the calendar.

The reading: working memory and the Stream are opposite jobs, and asking one
tool to do both made it a poor fit for working memory.

- **Working memory** is what you hold for the stretch of work you're in.
  You keep it in view, glance at it, reorder it, cross things off and throw
  it away. Being visible is the point.
- **The Stream** is a hand-off. You give a thought to the system so you can
  stop holding it, and the system decides where it goes, with patience and
  context. Leaving your sight is the point. Its shape (submit, toast, triage)
  is right for that.
- **Notes and tasks** are what you keep: knowledge and commitments.

So the scratchpad doesn't replace the Stream, and it isn't a second inbox.
It's upstream of everything: lines leave it for a task, a note, the Stream
or a chat when you decide.

## How it works

**Where it is.** On a wide window, a column at the right of every screen:
Home, an agent, a chat, Apps, a skill. It stays open across navigation and
reloads, the way a notepad stays on the desk. Each window keeps its own
choice ([multi-window.md](multi-window.md)). On a phone or tablet it's a sheet over the page. It opens
from the notebook button in the top bar (beside search on a phone), the
command palette ("Scratchpad"), or ⌘⇧J.

The desktop column is a compact quick view with a small writing inset and
no block-control gutter. **Expand** in its header opens the same modal
slideout frame as notes and tasks, with a dimmed backdrop and keyboard
focus inside it. It starts at 960px and its left edge drags to resize
between 420px and 1400px, capped by the window. The browser remembers its
width. The full editing gutter returns and the writing uses the note
editor's text size, with a readable maximum line width.

The column and modal share one mounted editor and saver. Moving its portal
container between them preserves the caret, selection, undo history,
unsent typing and pending line actions. Escape, ✕ or clicking the backdrop
returns to the quick view, and Escape again closes the column. ⌘⇧J also
returns from the modal to the column. Sending a line to Chat closes the
modal and focuses the message box. On phones and tablets, the sheet
already uses the available width.

**⌘⇧J gets you to the caret and back** (`nextScratchpadAction`). Closed, it
opens the pad with the caret in it. Open while you work elsewhere, it puts
the caret in it. Pressed from inside the column, it takes you back to where
you were (the message you were writing, say) and leaves the pad in view.
Escape or ✕ closes the column (in the modal they first return to the column).
On a sheet, pressing it from inside closes the sheet. ⌘⇧K stays the
Stream's Quick capture: the two are separate front
doors because they're separate jobs.

**Writing.** The same editor as a note's body: checklists to cross off,
headings, links, and chips to tasks and notes. It saves as you type.
The empty-line hint, "Write a note…", stays on one line.

**Moving a line out.** The bar along the bottom acts on the selection, or
with nothing selected on the line the caret is on, so a single line never
needs selecting (`pad-target.ts`).

The bar previews the line or selection above four labeled buttons, so the
target and the actions stay readable even in the narrow quick view.

- **Task** or **Note** makes one (the first line is its title, the rest
  its body) and leaves a chip to it in the line's place.
- **Stream** hands the text to the Stream (a `capture` item, triaged like
  any other) and clears it from the pad, since handing it off is the point.
- **Chat** adds the text to the message box of the chat on screen (the one
  ⌘I goes to), and leaves it on the pad.

**Agents read it only when asked.** `get_scratchpad` returns its Markdown
and when it last changed, so "look at my scratchpad and make tasks of the
open items" works from the main chat or an agent's main chat. Nothing
writes it but the person. It lives in its own table, not on `user_state`,
because `get_user_state` and the deck read that row. A chat keeps a pad of
its own as well, shared by every tab in it, and `@scratchpad` in a chat names
that one (below, "A workstream's pad").

**Private planning.** Only a personal Home has one. A team's Home shows no
pad, and its procedures and action refuse there.

## The deck beside

**Status:** Trial, built 2026-11-16.

The same column can show the deck instead of the pad, so the deck stays in
view from a chat, an agent, Apps or a skill without going Home. Going Home
to look meant leaving the work on screen, and the way back wasn't reliable:
⌘E from Home opens the last chat, not the agent page you left.

- **Two buttons, one column.** The top bar has a Deck button (the stack
  icon the phone's Deck tab uses) after the scratchpad's, at the group's
  end because it carries the deadlines badge ([deck-layout.md](deck-layout.md#deadlines-badge)). Each shows its
  view in the column, switching from the other or opening it, and closes
  the column when it's already showing (`nextDeckBesideAction`). The one
  showing is pressed. ⌘K has "Show deck beside".
- **The pad stays the pad.** ⌘⇧J from the deck switches the column to the
  pad with the caret in it. The column remembers which one it showed
  along with whether it's open, in each window.
- **Both stay mounted while the column is open**, so switching keeps the
  pad's caret, undo and unsent lines, and the deck's scroll, filters and
  half-typed add. Showing the deck folds a pad slideout back into the column.
- **The deck is the whole deck** (`DeckContainer`), the same one Home shows,
  at the column's 340px. Escape doesn't close it, since the add bar uses
  Escape. ✕ or the Deck button does.
- **Expand works like the pad's.** It opens the same deck in the modal
  slideout frame, 960px to start, its left edge dragging between 420px and
  1400px (`ri.deck-slideout.width`), for a triage pass without leaving the
  screen. The deck moves there rather than remounting, so filters and a
  half-typed add carry over. Escape, ✕ or the backdrop return it to the
  column, with focus back on Expand. Escape in the add bar clears typed text
  first (`data-cancel-on-escape` while it has text). ⌘⇧J folds it and goes
  to the pad.
- **The column is for wide windows only.** A phone or tablet has the deck
  as a tab, so the ⌘K command goes to that tab. A phone has no Deck button
  (the tab carries the badge). A tablet keeps the button so the deadlines
  badge stays in view, and it opens Home on the deck instead of a column.
- **The same everywhere, Home included.** With the deck already in one of
  Home's panels, the column shows a second copy. Trey judged that fine
  (2026-11-16).

What the trial should tell us: do you keep the deck open beside chats, or
open it for a glance and close it? If it's a glance, a peek would cost less
width. If it stays open, does 340px read well, or does Expand get most of
the use? Does the chat's tools panel need room? Would Tasks or Notes earn a
place in the column too?

## Every device

The pad is one Markdown text (`scratchpad` table, one row). The client
(`ScratchpadSaver`) keeps unsent typing in localStorage the moment it
happens, sends it after a short pause one save at a time, and retries a
save the network lost. Leaving the page waits on it like a note's body
(`documentSaves`).

Each save says which text it started from. When another device saved in
between, the server merges the two in the same transaction
(`mergeScratchpad`), a three-way merge by line. Each side's changes are
worked out on their own and all of them are made, so an edit on the phone
and an edit on the desk both land where they were made, on the very next
line too, and a line one side removed stays removed. Where both changed the
same lines, the stored version comes first, then what this device wrote,
without the lines both start with. The same line further down stays in
both, since it may belong under another heading. Nothing typed is lost.
Blank lines count, since the editor writes an empty paragraph as one, so a new empty
line you're about to type on survives the merge.

The editor then shows the merged text by replacing only the part that
differs (`replaceChanged`), so the caret stays in the line you're typing,
and the change stays out of this editor's undo history. The open pad
refetches every 30 seconds and whenever the window comes back into focus,
and takes the stored text whenever nothing is unsent, so a phone's lines
are usually already on the desk before you type.

Checked end to end on 2026-10-29 in a browser against an isolated home:
the column and shortcut, Task, Stream and Chat, reload, Escape, the phone
sheet, two pages editing at once, and another device's save arriving on
window focus.

## A workstream's pad

**Decided 2026-12-14.** Besides the personal pad, every chat (an execution,
with its worktree and its tabs) has one scratchpad, in the tools panel's More
menu, and every tab in it shows the same one (`execution_scratchpads`).

Before, the pad was stored on each tab (`chat_sessions.scratch_pad`). Nobody
chose that. It was built on 2026-05-21 as "Scratchpad for execution", six days
before the `executions` table existed, when one chat was the whole
workstream. The execution layer then lifted the worktree, branch and PR off
the chat and left the pad behind, and tabs (several chats in one execution)
came in July. Use showed the cost:

- **What people write is about the work, not one conversation in it.** Of
  34 chat pads in a real Home on 2026-12-14, nearly all were the next ask
  drafted while an agent worked, an agenda for the work (the shape of "three
  PRs: get them reviewed, merged, and tell the other agent") or a question
  about it.
- **Per tab lost notes.** In one long-running workstream the same question
  was written on two tabs, two weeks apart, because the first pad wasn't in
  view after switching. 19 of the 34 pads sat on closed tabs, where nothing
  shows them.
- **It was the panel's odd one out.** Run, Preview, Changes, Files and the
  terminal belong to the workstream. The pad was the one view that changed
  with the tab, so the panel had to name the tab above it.

Drafting the next message doesn't need a pad per tab either: the message box
keeps its own draft per tab, and the pad's To chat button puts a line in the
message box of the tab on screen, so you can write first and pick the tab
later.

The pad didn't fold into the personal one, which the trial below asked about.
Chat pads kept being written after the personal pad shipped (11 chats got one
between 2026-10-29 and 2026-12-14), and the personal pad holds a different
kind of thing (errands, priorities across projects). A workstream's
notes there would pile up and wouldn't come back with the work.

Three rules, so the pad stays safe to think in without settings or
confirmations:

- **Working notes belong to the chat**, shared by every tab in it.
- **Unsent message drafts belong to the tab and the person**: the message
  box keeps its own draft per tab, and unsent pad typing kept in a browser
  is kept per Home and, on a team's Home, per member.
- **Sharing with an agent is something the person does**: sending or queuing
  a message that mentions `@scratchpad` shares the pad as it is then, and
  nothing else ever does.

**Its own table.** The pad lives in `execution_scratchpads` (one row per
execution, once something was written), not on `executions`, for the reason
the personal pad has its own table: everything that reads workstreams or
chats (the rail, history, and agent actions such as `list_task_executions`,
`list_workspace_sessions` and `list_executions`) returns whole rows, so a
column there would hand the person's working memory to any agent that lists
its work. A test asks each of those actions for a workstream with a pad and
checks the text never comes back.

**Saving.** The pane (`scratchpad-pane.tsx`) is keyed by execution, so
switching tabs keeps the same editor with its caret, undo and unsent typing,
and To chat still goes to the tab on screen. It uses the personal pad's saver
(`ScratchpadSaver`, through `useWorkstreamScratchpad`): the editor appears
only once the stored text has arrived, typing is kept in the browser
(`ri:scratchpad-draft:v1:execution:<id>`, scoped to the Home and member on
a team's Home, `homeStorageIdentity`) until a save lands, a failed save
says so in the pane and retries, and each save names the text it started
from, so the server merges (`saveExecutionScratchpad`, `mergeScratchpad`)
when another tab, device or team member wrote in between. The open pad
shows what's written elsewhere as it's saved ([multi-window.md](multi-window.md)). Before this, a
failed save looked saved, closing the page lost it, typing before the load
saved over the stored text, and two team members overwrote each other.

**`@scratchpad`.** The pad a message shares works like an attachment: taken
when the person presses Send or Queue, and kept with the message from then on.

- **Taken on the press,** before anything waits (`useScratchpadCopy`,
  `padCopyForSend`), from what this window has: the open pad as the screen
  shows it, typing not yet saved included; or typing kept in the browser from
  a pad closed before it saved (a closed pad stays the source until its last
  save lands); or the pad as the window last loaded it. Only the person's app
  knows which version they mean, so the Home never fills in the pad itself.
  The message box loads the chat's pad wherever it is shown, a chat beside
  its agent included, where no pad panel would (`useWorkstreamScratchpadText`
  in the composer). If a press still finds it unloaded, the message stays in
  the box ("The scratchpad is still loading") and the load starts
  (`takePadCopy`), so pressing Send a moment later works. A chat with no
  workstream has no pad, and its message shares none.
- **Checked when it might be stale.** A copy from the last load carries that
  load's version (the stored `updatedAt`, `scratchpadVersion`). If the pad has
  been saved since (on another screen, by another member), the Home refuses
  the send or queue before saving anything (`checkScratchpadCopy`,
  `ScratchpadChangedError`, a 409), the pad reloads, and the person checks it
  and sends again. A copy from the open pad, or from kept typing, is what the
  person saw, and isn't checked.
- **Kept with the message** (`message_scratchpads`, keyed by its id, written
  once in the same step as the message or the queued message). A Retry sends
  the copy taken at the first press (`sentCopyFor`), or, when there was none
  or the Home refused it, one taken as Retry is pressed. A resend of an earlier
  message shares that message's copy (`resendOf`, team chats too). A queued
  or scheduled message goes out with the copy taken when it was queued, and
  its delivery makes none. Taking a message out of the queue to edit drops
  its copy, and queuing it again takes a new one.
- **Delivered only as kept.** The agent gets that copy, never the live pad. A
  message with no copy shares nothing and reads as
  `<scratchpad status="not shared" />`: one an agent wrote (`message_agent`,
  `delegate_work`), one queued before copies were kept, or one a schedule
  sends. A repeating message can't share the pad, since no one presses Send
  for each repeat: the message box says so and keeps the message.
- **Shown as kept.** The transcript's scratchpad chip reads that message's
  copy (`sharedScratchpadGet`): a hover shows its start, a click shows all of
  it, says when the agent got only the first 20,000 characters, and opens the
  live pad. "Not shared" is asked again each time it shows, so a message
  still being saved never stays marked as sharing nothing.

A team chat's agent gets what the member shared, kept with the message as
the Home accepts it (`sendToTeamAi`), and a refused send keeps nothing (a team
resolves task and note links its own way). The picker offers `@scratchpad`
only in a chat that has a workstream (`mentionScratchpad`), and a chat without
one shows a line pointing to the personal pad instead. In a team's Home the
pad is shared with everyone in the team, as before.

**Long pads.** What a person writes stays within 200,000 characters, and so
does what's stored: a save that, merged with what another tab, device or
member wrote meanwhile, would pass the limit is refused
(`ScratchpadTooLongError`, a 409), the editor keeps its typing and says to
shorten it. A save may start from a stored text of any real size
(`SCRATCHPAD_BASE_MAX_LENGTH`, a sanity bound far above any pad), so a pad
stored past the limit before (old chat pads joined at the update, or the
personal pad's older merges) can still be cut down. The personal pad follows the same rules.

**Moving the old pads.** Migration 0051 only creates the table, so the update
skips the link check that touching existing rows costs: rehearsed on a copy
of a 31 GB Home, copying the pads and dropping the old column in one
migration kept Ri offline for 4 minutes, almost all of it that check.
Instead, every server start runs `moveChatPadsToWorkstreams`
(`src/lib/scratchpad/workstream-pads.ts`), which moves whatever is left on a
chat into its workstream's pad and clears the chat's. Several tabs' pads join
in the tab strip's order (`byTabOrder`: dragged tabs by their key, then the
rest by start), each under its tab's name in bold. A pad leaves its chat only
when its workstream is there to take it, so a chat with no workstream, or one
pointing at a workstream that's gone, keeps its pad, unread rather than lost.
On the same copy the migration took 0.01 seconds and the move 4 seconds once
(35 pads into 30 workstreams, none lost), then nothing on later starts, since
`chat_sessions` is a couple of megabytes. The retired column, and this step,
go at the next baseline squash.

## What the trial should tell us

- Do you reach for it instead of paper? Count what lands on it in a week.
- Does it get pruned, or does it pile up into a junk drawer? Nothing tends
  it, by design.
- Which way do lines leave: tasks, notes, Stream, chat, or deletion?
- Do chat scratchpads go quiet now that this one is beside every chat? If
  so, they may fold into this. **Answered 2026-12-14: they didn't, and they
  became one pad per workstream instead (above).**
- What do you still use Apple Reminders and the calendar for? That's
  memory with a time attached ("nudge me at 3"), which a pad doesn't do.

Turning it off: close the column. Removing it is this file's code and one
table.

## Not built yet

Named so they're decided on evidence from the trial, not now:

- **The desktop app's system-wide shortcut opening the pad**, for jotting
  while Ri isn't in front.
- **`@scratchpad` for this pad** in any chat composer. Today `@scratchpad`
  means the chat's own.
- **Agents writing to it** ("Rye, put this on my pad").
- **Time-based nudges** for the Reminders use.
- **The Stream reading lines left alone for a while** and offering to sort
  them, if the pad turns out to be where capture really happens.
