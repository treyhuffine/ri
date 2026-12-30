# Several windows at once

Ri can be open in more than one window: agents in one, the main chat and the deck in another, a few notes in a third. Each window is laid out its own way, and what's written in one shows in the others as it's saved.

Three parts make that safe. They work the same in the desktop app's windows, in browser tabs and on two devices.

1. Every window hears about every change, and a save can never put an older copy over newer text.
2. A window keeps its own layout.
3. The desktop app opens, closes and reopens windows without losing what was typed in any of them.

The Notes & tasks page (below) is what the third window in that picture shows.

## One text in several windows

**Hearing about a change.** `queries.ts` calls `syncEntity` / `syncDeletion` / `syncBatch` (`src/lib/entities/changed.ts`) after every write to a task, note, area or capture, whichever route, action or agent made it. That publishes `entity_updated` on the page's live connection, with the record's kind and ID and nothing else. The deck and both kinds of scratchpad publish the same way. A window reads the record again if it's showing it, and its lists once per burst (`src/lib/query/entity-live.ts`).

A write by another process, chiefly the `ri` CLI at a terminal, can't publish on the server's bus. While any page is listening, `src/lib/realtime/outside-writes.ts` asks SQLite once a second whether another connection has committed (`PRAGMA data_version`, no read of the data). Only when one has, it compares when each record was last written and announces the ones that moved. This server's own writes keep that list current as they happen, so they aren't announced a second time. A team's pages never hear of private records, so a team never looks.

After a dropped connection anything may have changed unheard, so a window reads everything it has open again, the deck included. A window hidden for a few seconds lets its connection go, so this happens on coming back to one too.

**Searches** show their own copy of each record. A row's title and status change with the record at once (`patchSearchHits`, `src/lib/query/optimistic-entity.ts`), and the search is asked again once the writing has stopped for a moment.

**Saving.** `src/lib/client/live-bodies.ts` keeps two facts about each open note and task: the newest stored text and its revision, and the stored text its editor last took in, which is what was typed on. A save sends what was typed merged into the newest stored text and names that revision. If someone wrote in between, the Home refuses with `body_conflict` and the text it has, and the save merges into that and goes again. Nobody is asked to choose.

The merge is the scratchpad's (`src/lib/scratchpad/merge.ts`): changes to different lines both land, on the very next line too. When two windows change the same line in the same moment, both versions are kept, one after the other. Text can be doubled there, never lost: only what both wrote at the start, or a rewrite the other side's includes whole, is there once, since the same line further down may belong under another heading. Where one side also added or removed lines beside the ones it changed, the changed ones are told apart by how alike they are (`src/lib/utils/pair-in-order.ts`), so everything stays in order.

A save can also be stored without its window hearing so, when the connection drops before the answer. What was typed next would then be merged with the window's own text as if someone else had written it, doubling a line or bringing back a deleted one. So a window remembers what it sent without an answer, and takes that text for its own when it comes back: the same text, or, when someone has written since, one that still has every change it made at the same place, with nothing put in front of it (`arrived`). The same words on another line, or under a heading someone else added, are someone else's. Where it can't be sure, it counts the text as someone else's, which can double a line but loses none.

**The deck** is saved whole, so a window has to show all of it before it saves. It loads every active task, since a card whose task it doesn't have can't be drawn and would be dropped. A task added in another window reaches the deck before it reaches this window's task list, and the deck is drawn again the moment the list has it (`awaited`, `deck-container.tsx`). A new order of the cards a filter shows leaves the hidden ones where they are.

**What a reload cut off.** Typing is kept in localStorage until it's saved, each page's under a name of its own, so two windows on one note never keep over each other. Any window can offer what another left. It waits five seconds before offering another's, since that window is probably still saving it. Its own from before a reload it offers at once, because the next thing typed would replace it (`draftSettlesIn`, `src/lib/client/document-saves.ts`). Restoring merges what was typed into today's text, and the kept copy goes once that's stored. Answering in one window takes the question away in the others.

**A message not sent yet** belongs to its chat, so a chat open in two windows shows the same one in both, and sending it clears both (`chat-input-editor.tsx`). A window writes it down only when it changed there, so closing one never takes back what the other has. What the other window typed is taken in around anything only this one has: a file still on its way up, or words being spoken (`draft-merge.ts`). Send it in one while a file is on its way in the other, and the other keeps just the file. Undo takes back only what was typed in this window, and starts over when words arrive from the other, because undoing a paste would remove what was written in the middle of it since (`forgetUndo`). It starts over after a look at earlier messages too, or it would put one of those over the draft. While the box shows an earlier message brought back with the up arrow, a draft from the other window waits behind it and is there once that message is sent. Changing a message you already sent works the same way, and emptying that box to write it again keeps it open in both (`keepEmptyDraft`).

**Showing it.** An editor takes in new text only when nothing typed in it is waiting to be saved, and only the paragraphs and list items that changed (`changed-parts.ts`), so the caret, the scroll and undo stay where they were, even with a change on both sides of the caret or in the same paragraph (`live` on `RichEditor`). A title waits while it's being typed in and shows on leaving it. Before this, an open editor never changed under a person, and the last window to save won.

**Reading isn't editing.** Opening a note or task records that it was seen without moving `updated_at`. The page showing it says so (`notes.viewed`, `tasks.viewed`), because a window reads a record again whenever it changes, and a tab behind isn't being looked at. It used to move, which put a note at the top of "last edited" for being looked at.

## What a window keeps to itself

`src/lib/client/window-state.ts` holds what makes one window different from the next: whether the rail is wide, which list it shows, whether the column beside the page is open and on what, how wide its panels are, and the tabs of Notes & tasks. A choice made in one never moves another. It's also remembered as the last one made, which is what a new window starts from. Nobody is asked anything.

The desktop app names each window (`riDesktop.windowId`, `main` for the first) and reopens it under the same name, so there a window's layout is kept in localStorage under its name. A browser tab keeps its own in sessionStorage.

Everything that's a preference rather than a layout (theme, the model picker, visible fields) is still one choice for the whole Ri.

## Notes & tasks

One page for writing: the list on the left, what's open as tabs across the top, the note itself with room around it. It's on the rail, in ⌘K and on ⌘⇧D.

- **The address says what's open.** `/note/<id>` and `/task/<id>` are the page on that one, and `/notes` is the page with nothing open. They're the addresses links have always used, so old links, search and the desktop's Back and Forward work with nothing translated. Full-page notes and tasks are this page now, and the separate full pages are gone.
- **Tabs** (`src/lib/client/document-tabs.ts`) belong to the window, in the order they show. Opening something adds its tab at the end, or goes to the one it has. Closing the tab on screen shows the one after it. They come back after a restart.
- **The keys** are every tabbed app's: ⌘W closes a tab, ⌃⇥ and ⌃⇧⇥ move between them. Escape leaves a title and stays on the page. The full pages went back on a second Escape, which here would close what you were reading. ⌘W with no tab open closes the window. A browser takes these keys for its own tabs before a page sees them.
- **From elsewhere** a note still opens in the slide-over, on top of what you were doing. ⌘↩ or **Open in Notes & tasks** moves it to its tab.
- **Narrow windows.** Under 760px the list lays over the text and hides once something is picked. A phone keeps the full-screen note it had, without tabs.
- **A team's** notes and tasks stay a pane of the team's page. Teams don't have this page.

## The desktop app's windows

`desktop/main.ts` owns the main window, and `desktop/ri-windows.ts` the others. They share a session, so another window is already signed in, and it loads the same pages.

**Opening one.** Window > New Window (⌘N) and the Dock's menu open your Home. ⌘-click, or right-click and **Open in new window**, opens an agent, chat, note, task or link. A row says what it opens with `opensInWindow` (`src/lib/client/open-window.ts`), and `WindowLinks`, mounted once, does the rest for every row. A button or link inside a row keeps its own ⌘-click, and one that opens the row says so with `opensInWindow` too. Right-click anywhere on a row but a link or a text field is the row's. Only Ri's own pages open this way, so ⌘-click on a file opens it as a click does. The page asks through `riDesktop.openWindow`, and an app from before New Window doesn't have it, so there the menu isn't offered.

A new window opens a little down and right of the one it came from, at the same size.

**What stays with the main window.** Some jobs there can only be one of, and they'd do harm twice: Quick Capture and its system-wide shortcut, what a click on a notification opens, updates, setup and recovery, and the person's own browser, whose pages are native views attached to one window. The preload leaves those off the other windows' bridge, and the main process refuses them from any page but the main one's (`fromMain`). Browser in another window shows the same pictures of the Home's browser that a phone does. Voice, find in page, zoom, Back and Forward, and Settings work in all of them.

**Closing one** asks its page to save, then closes only that window. If something can't be saved, Ri says what and asks: Keep open, or Close anyway. The main window still hides on a Mac when it's closed, since the menu bar keeps Ri running, and the others stay. On Windows, closing the main window quits Ri, as before.

**Quitting, updating, changing connection** go nowhere until every window has saved. All of them are asked at once (`prepareWindows`), and the question about one that can't save opens on that window. Choosing Keep open leaves all of them as they were, and so does an update that fails after they saved. `closeHandshake` (`desktop/close-guard.ts`) matches each answer to the page that was asked, so one window can't answer for another. A main window whose page crashed has nothing left to ask, and the others still are.

A team's window is a page of its own with no bridge to the app (`desktop/team-window.ts`), so a quit, a restart or an update asks each one last whether it holds something, the way a browser asks a page before closing it. That gives it a moment to save, and only what it couldn't save, or a page that doesn't answer, is asked about. Nothing closes while asking, so after Stay, or an update that then fails, every team is still open.

**Coming back.** The open windows are kept in `windows.json` in the app's profile: the name, address, place and size of each, written as they change, for the Home they belong to. They reopen behind the main window, once it shows. After a login the app can wait in the menu bar for hours first, and until they're back nothing writes over the file. A new window asked for from the Dock before then brings them back too. The main window comes back to its page as well, from `window.json`, where its place already was. The address is kept without its fragment, which can carry the pairing token, and without Settings, which opens over a page. A window closed before quitting doesn't come back. On another Home, none of them do.

## Checks

- `src/lib/scratchpad/merge.test.ts` and `src/components/editor/changed-parts.test.ts`: every pair of small edits, and thousands of made-up documents.
- `src/components/chat/editor/draft-windows.browser.test.ts`: one chat's unsent message in two windows, with a file on its way up, words being spoken, a send and undo.
- `src/components/multi-window/two-windows.browser.test.ts`: two pages of the real Home on one note. Before this, four of its cases lost text.
- `src/components/documents/documents-page.browser.test.ts`: tabs, keys, a restart, a window with tabs of its own, a deleted note, searches, and what counts as viewed.
- `desktop/multi-window-smoke.ts`: the real app. Opening from the page, the menu and a link, the same note in two windows, closing with text just typed, a window that can't save, quitting with text just typed in three windows, all of them coming back, and quitting after the main window's page crashed. Run it from source after `pnpm desktop:build`, or on a package with `RI_DESKTOP_PACKAGE`. The desktop workflow runs it on every platform.
