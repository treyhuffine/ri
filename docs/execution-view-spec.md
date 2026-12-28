# Execution View Refactor: Implementation Spec

> **Current layout: the workbench (2026-09-24).** The four-zone layout
> this spec first built (chat / tree / viewer / terminal, always open) was
> replaced by the workbench described in "Workbench layout" below. The
> original layout section is kept further down as history. Everything
> else here (data flow, git state machine, tree refresh, merge conflicts,
> multi-chat) still describes the current code.

Self-contained plan for rebuilding the agent execution surface around a
four-zone layout — rail / chat / file tree / file viewer + terminal —
so the user can actually review what the agent built without leaving
the page. Builds on `docs/executor-wiring-spec.md` (which landed the
agent runtime) and `docs/workspaces-spec.md` (which landed the
data model). The current `ExecutionView` (`src/components/executions/execution-view.tsx`)
collapses tree → changed-files-list and tucks terminal in a drawer; this
spec replaces it with a review-grade surface.

## Goal

When the user opens an execution, in one screen they can:

1. See the chat and the agent's work output simultaneously — never alt-tab.
2. Navigate the **full** project tree (not just changed files).
3. Filter to **just** the changed files with one click.
4. View any file's contents (CodeMirror 6).
5. View any changed file's diff side-by-side (CodeMirror 6 merge view).
6. Run terminal commands inline.
7. Trigger review-and-ship actions (commit, push, open PR, merge) from
   a state-driven action bar above the chat.

Non-goals (v1): multiple chats per worktree, editable diffs, live
preview of a running webapp, user-configurable sort orders.

## Workbench layout

The chat owns the space. Tools open only when asked for, in one panel on
the right, and the terminal is a drawer across the bottom. Code:
`src/components/executions/execution-view.tsx` and
`src/components/executions/workbench/`. The chat column itself
(transcript, input region, composer) is `execution-chat-column.tsx`,
shared with a chat opened beside an agent's main chat
(docs/agents-view-spec.md §9), and the header's status line is
`chat-status.tsx`.

```
┌──┬──────────────────────────────────────────────────────────────────────┐
│ R│ demo-app › Login page  ○ Finished 5m ago  ⋯   ▭ Terminal  ◧ Tools │ git chip │
│ a├──────────────────────────────────┬───────────────────────────────────┤
│ i│ ≡ 3 │ Chat A │ Chat B │ +        │ Run · Preview · Changes · Files · More ▾ ⤢ ✕ │
│ l│                                  │                                   │
│  │ transcript            ┌────────┐ │   (panel, when open)              │
│  │                       │ tools  │ │                                   │
│  │                       │ box    │ │                                   │
│  │ composer              └────────┘ │                                   │
│  ├──────────────────────────────────┴───────────────────────────────────┤
│  │ Terminal (drawer, full width, when open)                             │
└──┴──────────────────────────────────────────────────────────────────────┘
```

**Header.** It holds three things: which chat this is, Terminal and Tools,
and where the code stands. Anything new goes to one of the other homes
first, because a bar everything can join is how the title ended up with no
room (2026-12-10: 98 of the 312 px it needed at a 1256 px pane, and none at
all in a Live chat with a PR):

- **A tool** goes in the Tools list. Results lives there, and opens in the
  panel like the rest.
- **A setting or a suggestion** goes in the ⋯ menu: the PRs a chat mentions,
  above Link PR, and the chat that started it.
- **When it finished** is under its last message ("4m ago", the exact time
  on hover), where you're reading anyway.

Left to right: agent › title, the ⋯ menu right after it, the status while
something is happening, the labeled **Terminal** and **Tools** toggles, then
the code: Live, the device, the PR and the git chip. Live sits with the git
chip because it says where a commit lands. A chat another chat started has
the corner arrow before its title, a button that goes there.

Rules: the header reads, the chip acts, the toggles only change what you
look at. The labels are deliberate: the two panel glyphs are nearly
identical, and a redundant word costs less than a wrong click.

When it's tight, by width of the pane: the toggle shortcut badges go below
1200px, the PR's review badge and "behind" note below 1120px, the agent's
name below 1000px, the toggle labels below 860px, and Live's word (it keeps
its icon), the breadcrumb mark and the corner arrow below 760px. Between
those, the status folds to its dot, then the title shortens. The ⋯ menu
and the git chip never give way, and nothing overlaps
(`execution-header.browser.test.ts` checks every width).
Terminal and Tools show their hotkeys in `kbd` badges beside the labels.
The header, Close chat, tools list and tooltip shortcuts use the shared
`Kbd` component, with the same compact monospace text and corner radius.
Both controls keep accessible names and their tooltip
shortcuts at every width. The toggles are `WorkbenchToggles`
(`workbench/workbench-toggles.tsx`), shared with the agent view's header,
which folds them at its own widths (docs/agents-view-spec.md §10).

**Status is precise and scoped.** The header sits beside the execution's own
title, so it speaks for the whole execution: setting up, setup failed, its
device away or asleep (`describeChatStatus` in `execution-header-status.ts`).
What one tab is doing (Working, Needs input, "Background task running" when
child work outlives the turn, subagents) is `tabOnly`: where the tab strip
shows, that tab carries it (`tab-activity.tsx`), the current tab included, and
the header leaves it out. A phone has no strip, so its header keeps it under
the title. Everything outside the execution sums its tabs up instead
(`src/lib/sessions/chat-rollup.ts`). A chat at rest says nothing there. Where its status is asked for (the ⋯ menu's details, a
chat beside its agent's) it reads "Finished 5m ago", never "Ready", since a
finished turn is not finished work.
The Run row describes the app process. Changes counts describe the whole
worktree, from every chat, and say so.

**Working versus background (everywhere, not just this view).** "Working"
means an agent is running a turn right now: green, pulsing, and the only
thing in the rail's Working bucket and counts. A chat whose turn is over
but that left something running (a dev server, a long test) is
"background": a sky ring that never pulses, and the chat is sorted by its
real state (unread, or waiting on you). Unread plus background is the
amber dot inside a sky ring. The rule lives in `streamingSessionIds`
(foreground only) versus `backgroundSessionIds` in the dashboard context,
and the look in `components/workspaces/activity-style.ts`, used by the
rail rows, chat tabs, the Agents view, the header status and the
background-task strip. Pulse means the agent. Sky means something running
on its own.

**Git chip.** Today's `ExecutionActionBar` narrative, unchanged in
behavior: colored by state, status on the left, the one next step on the
right (Commit & push, Push, Open PR, Pull, Merge #N, Resolve conflicts,
Archive, or Try again when setup failed). Push and Pull are mirrored
arrows. It is always one step, never two: unpushed commits offer Push,
and a pushed branch with no PR offers Open PR.

What the counts mean changes at the first push. `git status` counts
ahead/behind against the branch's upstream, which is the base
(`origin/main`) until the first push and the branch's own remote copy
(`origin/feat`) after it. So the status read carries `sync`
(`readBranchSync` in `lib/workspaces/branch-sync.ts`): which upstream it
is, and a separate count of commits behind the base, measured against the
agent's configured base branch on its remote. Each read also refreshes the
base and the remote copy in the background (at most every 90s), and the
chip re-reads status every minute while it's on screen. From that:

- **Behind the base never blocks.** GitHub merges a branch that's behind,
  so the chip shows it as a muted "· 12 behind main" beside Push, Open PR
  or Merge. Only when GitHub itself requires the update (`mergeStateStatus:
  BEHIND`, a base that requires up-to-date branches) does it become the
  step: "12 behind main" with Pull. Before any commits of its own, a branch
  behind the base offers Pull too, in gray: there's nothing of its own at
  stake, so it's worth knowing, not a warning.
- **New on the remote copy** (GitHub's "Update branch", a committed review
  suggestion, another clone) reads "1 new on origin" with Pull, which
  fetches the branch's remote copy and merges it
  (`POST /sessions/:id/pull-upstream`). A push refused for the same reason
  ("Diverged from origin") offers the same Pull. Only a conflict goes to
  the agent.
- **A pushed branch with no PR** reads the Changes view's diff against the
  base, since its upstream counts are 0 (`branchNoPr`, "7 files changed").

A connected device on an older version sends no `sync`, and its counts
are read the old way. The PR sits just outside on its left as a reference, not a
button: a small squared `#402 ↗` that opens it on GitHub, so the step is
the only thing that reads as clickable. It never goes in the box or the
panel. On the phone it gets its own row under the header.

**Tools box (panel closed).** A borderless floating card on the chat's
right (`tools-box.tsx`): the branch, a **Run** row (status, a labeled
Start / Stop / Restart, opens Run), a **Preview** row (opens the
interface, or offers an explicit "Start & preview" when stopped), then
Artifacts, Changes (N files, +/-), Files (⌘P), Terminal (⌃`) and Results, then Notes & tasks and
Scratchpad. Status is text, rows navigate (chevron), labeled buttons run
something. Its shell, rows and strip icons (`FloatingToolsBox`, `ToolsRow`,
`ToolsMini`, `TOOLS_BOX_CLEARANCE`) are shared with the agent view's box
(docs/agents-view-spec.md §9). The chat pads for the box where it would cover text, and the
box folds to an icon strip when the chat column is narrow.

**Panel (open).** The same tools as tabs: Run · Preview · Artifacts · Changes · Files,
plus More ▾ holding Results, Notes & tasks and Scratchpad (More takes the name of
whichever is open). Expand (⤢ or double-click a tab) gives the panel the
width and folds the chat to a strip. Views stay mounted once visited, so
switching keeps the preview loaded, the open file, and scroll positions.
A PDF, image or HTML card in the chat opens its file here as one more tab
after More, named for the file with × to close it (the `file` view,
docs/chat-sessions.md "Files beside the chat"), unless files are set to
open large.

- **Artifacts** (`workbench/artifacts-view.tsx`): files shared in replies and
  message attachments from every chat on the execution, including archived
  chats. Repeated paths collapse into one entry. Opening a file uses the
  common viewer, and closing it returns to the collection. The filename,
  path and chat filter applies to loaded entries, with older messages
  available on demand. See [Execution artifacts](execution-artifacts.md).

- **Run** (`preview/run-view.tsx`): the process. Status, Start / Stop /
  Restart, full-height output, the start command, setup-script recovery,
  and setup when no command exists.
- **Preview** (`preview/preview-view.tsx`): the interface only. Iframe,
  URL, reload, open in a tab, open on another device, remote providers.
  Never starts the server on its own, never stops it when closed.
- **Changes** (`workbench/changes-view.tsx`): every file that differs
  from the base, sorted by path, each expandable to its diff inline, with
  "open in Files".
- **Files** (`workbench/files-view.tsx`): tree and file side by side. A
  thin bar across the whole view holds its controls (show or hide the
  tree, New file or folder, recent files, open the worktree in an app), so
  the tree column keeps only search (⌘P) and a small Changes only switch.
  Off shows all files, on shows changed files, including an empty view
  when there are none. Its separate count badge has horizontal padding,
  reserves room for 99+, and shows the exact count in a tooltip above 99.
  Below 176px of filter width, the visible label shortens to Changes while
  its accessible name stays Changes only. Beside search, one button collapses
  every folder while any shows open and expands them all once none does.
  Expand all opens folders that appear later too. During a search it acts
  on the results only, and the tree returns to its own folders when search
  clears. With nothing open: files changed in this worktree and recently
  opened files.
- **Notes & tasks** (`references-pane.tsx`): every task and note the chat
  can pull in, one list in three sections: In this chat (mentioned or
  pinned, any status), In this agent (open tasks first), then All. It pages
  as the end scrolls into reach, a section's count is its whole size, and
  search runs on the server over every title in the home, never just the
  loaded pages (`listSessionReferences`, a keyset cursor so an edit while
  scrolling can't skip a row). Within a section, a title that is or starts
  with the search comes first.
- **Scratchpad**: the workstream's, stored per execution
  (`execution_scratchpads`) and shared by every chat tab like the rest of the
  panel, so switching tabs keeps it
  (docs/scratchpad.md, "A workstream's pad"). Both were slide-overs before
  the panel.

**Terminal.** A drawer across the whole bottom (under the chat and the
panel), resizable and expandable. Mounted only while open. Hiding it never
kills a shell: PTYs live on the server and reattach with their output. The
drawer and the chat and panel split are `TerminalSplit` and `PanelSplit`
(`workbench/workbench-layout.tsx`), shared with the agent view, whose
drawer runs in the agent's own folder (docs/agents-view-spec.md §10).

**Navigation rules** (`workbench/workbench-state.ts`, tested):
1. A tab, box row or More item is a peer switch and builds no history.
2. A jump (a file chip in the chat, Changes → open in Files, a task chip)
   remembers where you were and shows a "‹ Changes" pill to go back.
3. The Tools toggle reopens the panel exactly as left. A restore never
   starts anything.
4. Escape restores an expanded panel first, then closes it. It never
   touches the terminal, text fields, menus or dialogs.
5. The panel view and terminal persist per execution. Panel width and
   terminal height are global, and the terminal height is one preference
   with the agent view's drawer.
6. Chat tabs hold conversations only, never files. Switching chats keeps
   the workbench, the preview, the files and the terminal.
7. A file opened from the chat is a jump to the `file` view. Closing it
   (its ×, or Escape inside it) goes back to the tool it came forward over,
   or closes the panel when the panel was closed then, also after the panel
   was hidden and restored. Its tab stays while the file is open, and
   picking it again brings it forward over the tool showing. With the file
   gone after a reload, the panel opens on the tool it covered.

**Input region.** No rule above the composer. Pending questions sit above
it, and running background work is a borderless strip attached to the top
of the composer card, inset like a tab, so it reads as part of the input.

**The `@` picker** (`chat/editor/mention-menu/`). One trigger for the
scratchpad, tasks, notes, agents, reference folders and files. Tasks and notes are
a server search over the whole home per query (the `picker` operation over
`listSessionReferences`), in the Notes & tasks order: this chat's, then the
agent's (open tasks first), then everything else, with a title that is or
starts with the search ahead of one that only contains it. Agents come from
the rail's own list (`useMentionAgents`), ranked on name or slug, and follow
the tasks and notes. Team chats, which have no coordination, offer none. The plain list
shows a few of each, and each kind ends with "All N tasks" (or notes, or
agents), which narrows to it. A path-like query (`src/`, `.tsx`) puts files first.
A filter after the `@` searches one kind: `task:`, `note:` and `agent:` (spaces
allowed, since titles and names have them, up to 50 with a "Showing 50 of N"
caption), `app:` (every app and connector the chat can use) and `connector:`
(connected accounts only), both with spaces too, `file:`, and `#` for GitHub
issues and pull requests. The plain list ends with a line naming them all.

`#` lists issues and pull requests together, newest activity first, the way
GitHub's own `#` does: the two share one number space in a repository, so
`@#412` finds whichever it is. A number matches exactly, then by prefix, then
anywhere in it. Words match the title, then a PR's branch. Up to 50 show, with
the same "Showing 50 of N" caption. The chat composer reads them through
`sessions.prsGet` and `sessions.issuesGet` (open and closed, an empty list when
gh is missing or signed out, the folder isn't on GitHub, or the repository has
issues turned off). The new chat composer reuses the open ones its browse
panel already loads. A pick becomes a chip (`chat/editor/github-refs/`) that
sends one line with the number, title, state and link, plus a PR's branches,
so the agent needs no lookup to know what was meant.

Kind chips sit above the list from the first `@`: All, Tasks, Notes, Agents,
Apps, Connectors, Files, Issues & PRs, the current one pressed. A chip only writes its
prefix into the query (`@task:`, keeping the search), so the editor text stays
the one record of the filter and the chips, the text and the results can't
disagree. All removes the prefix. While nothing is searched yet, ← and →
(`HOTKEYS.mentionKindPrevious` / `mentionKindNext`) move between the chips and
Enter or Tab applies one. Up and down go back to the results. Once a search is
typed the arrows move the caret again, so a typo can still be fixed. A path
(`@src/`, `@backend/`) shows no chips, since it is about files.

Typing the start of a kind's name, two letters or more (`ta`, `no`, `ag`,
`ap`, `co`, `fi`, and `is` or `pr` for issues and PRs), puts that kind on top ("Search tasks", `task:`).
Tab or Enter completes the query to its prefix without choosing anything,
and the search continues inside that kind. The results stay listed below,
one ↓ away, and the row goes as soon as the typing leaves the kind's name, so
"Take out trash" is the top result again at `@tak`. One letter never offers a
kind, since it starts too many titles. Kinds, prefixes and labels come from
one list, `MENTION_KINDS` in `mention-menu/ranking.ts`.

While a search is in flight the last list stays up
(`asyncItems` in `suggestion/renderer.ts`) instead of flashing empty. The
popup has its own React root, outside the app's providers, so its rows take
resolved data (an agent's picture through `resolveAgentPicture`) and call
no hooks.

An agent mention sends as `[[agent:<workspace id>]]`. The chat's agent
receives the mentioned agent's name, purpose and coordination address
(`<agent id name address>purpose</agent>`, `entity-refs/expand-markers.ts`),
never its folder, and reaches it through `message_agent` or `delegate_work`
under the usual permission and Hold (docs/agent-coordination.md). In the
transcript the chip shows the agent's icon, its purpose on hover, and opens
the agent.

**Chat tabs.** "≡ N" (all chats) leads the strip and never scrolls, then
the open tabs, then +. Only the tabs scroll. + follows the last tab and
pins to the edge on overflow, with a fade on whichever edge hides tabs.
"New chat · same worktree" is also the first row of the all-chats list.

**Phone.** The chat, with a **Tools** button in the header that opens the
same list as a bottom sheet (no terminal: the phone is a thin client).
A tool opens full width with "‹ Chat" and a Run · Preview · Artifacts · Changes ·
Files selector (⋯ for the rest). If the chat needs an answer meanwhile, a
"Needs input · Answer" bar stays on screen and returns to the approval.

**Hotkeys** (`src/constants/commands.ts`): ⌃` toggles the terminal
(captured so a focused terminal can't swallow it), ⌃. shows or hides the
tools panel the way the Tools toggle does. The agent view has the same
keys, through the same hook (`workbench/use-workbench-hotkeys.ts`,
docs/agents-view-spec.md §10). Both toggles use the literal Ctrl key on macOS, Windows and
Linux, declared with `ctrl: true` rather than the shared Cmd/Ctrl modifier.
⌘P opens Files and focuses the tree search, Esc as above.

**Mounting.** The dashboard renders its desktop, tablet and phone layouts
at once and hides two with CSS, and each `ExecutionView` has a desktop and
a phone subtree. The heavy parts (panel, terminal, phone destinations,
the tools box) mount only in the subtree whose measured width is non-zero,
so hidden copies never spawn terminals or poll.

## Layout (original, superseded by "Workbench layout")

```
┌──┬───────────────┬─────────────┬───────────────────────────┐
│ R│ Chat          │ File tree   │ File viewer               │
│ a│ ───────────── │             │                           │
│ i│ Action bar    │ [Chgd][All] │                           │
│ l│ ───────────── │  src/       │                           │
│  │ transcript    │  ▾ comp…    │                           │
│  │               │   foo.tsx   │                           │
│  │               │   bar.tsx M │                           │
│  │               │             ├───────────────────────────┤
│  │               │             │ Terminal                  │
│  │ ┌───────────┐ │             │ $                         │
│  │ │ composer  │ │             │                           │
│  │ └───────────┘ │             │                           │
└──┴───────────────┴─────────────┴───────────────────────────┘
 56px  flex (resizable)            resizable (vertical split)
```

- **Rail** (`PowerRail`, existing): collapsed to 56px icon strip when in
  execution view. Tasks, notes, sessions remain reachable. Hover or
  hotkey expands.
- **Chat column** (resizable, min 360px, default ~40%): header (existing
  `ExecutionHeader`) → new `ExecutionActionBar` → transcript → composer.
- **File tree column** (resizable, min 200px, default ~18%): segmented
  control `[Changed (N)] [All]` at the top, file list below.
  Alphabetical, stable, never reshuffles. Changed files get M/A/D badge
  and a subtle relative-time chip ("2m", "1h") on the right edge.
- **File viewer + Terminal** (resizable, min 400px, default ~42%):
  vertical split. Viewer on top, terminal below. Vertical handle between.
  Terminal collapses to a thin strip when its panel is dragged shut.

Layout sizes persist per-session in localStorage. Min widths prevent
columns from collapsing into uselessness.

## Decisions log

| Topic                              | Decision                                                              |
|------------------------------------|-----------------------------------------------------------------------|
| Layout orientation                 | Chat-left (Bolt/Lovable), not chat-right (Cursor)                     |
| Editor + diff library              | CodeMirror 6 + `@codemirror/merge`                                    |
| Resizable panels                   | `react-resizable-panels` via shadcn `<Resizable*>`                    |
| File tree                          | Hand-rolled Tailwind component (no library)                           |
| Tree views                         | Changes only switch with a padded count badge, capped at 99+         |
| Tree sort                          | Alphabetical by path. Stable. No user-configurable sort in v1.        |
| Recency signal                     | Subtle relative-time text on changed files, like the rail (`5m`/`2h`) |
| Initial file focus                 | Most recently changed file (by git mtime + executor events)           |
| Auto-snap on new turn              | **No.** Surface "↻ N new edits" pill instead. User clicks to navigate.|
| Action bar location                | Inside chat column, below header, above transcript                    |
| Action bar visibility              | State-driven (worktree status determines which actions appear)        |
| Action intelligence (PR title etc) | Prompt-injected into chat session; agent drafts, library executes     |
| Header details                     | Workspace, branch, base, status inline (existing). Path → `ⓘ` popover.|
| Right-side context pane            | **Removed.** Files → tree. Actions → action bar. Details → header popover. |
| Diff slideout                      | **Removed.** Diff renders inline in file viewer.                      |
| Terminal location                  | Stacked below file viewer in right column (not full-width)            |
| Preview tab                        | Skipped. Add later as viewer mode if a real need surfaces.            |
| Multi-chat per worktree            | Deferred. Revisit after one week of dogfooding the new layout.        |
| PR creation                        | Agent shells out via `gh pr create` (existing Bash tool). No MCP tool.|
| PR intelligence prompt             | Always includes the diff summary so it works without prior conversation.|
| Diff view selection                | Auto-scroll to first hunk (matches GitHub).                           |
| Tree refresh                       | `tool_use` event invalidation (instant) + 30s slow poll. No `fs.watch`.|

## Architecture

### Data flow

```
ExecutionView
├── PowerRail                 (existing, collapsed variant when activeView !== 'command')
├── ResizablePanelGroup horizontal
│   ├── Panel: Chat
│   │   ├── ExecutionHeader   (existing — adds ⓘ popover for path/base)
│   │   ├── ExecutionActionBar (NEW — state machine)
│   │   ├── ExecutionTranscript (existing)
│   │   └── ExecutionComposer (existing)
│   ├── Panel: FileTree (NEW)
│   │   ├── ViewToggle [Changed][All]
│   │   ├── ChangesPill "↻ N new edits"
│   │   └── TreeList
│   └── Panel: ViewerAndTerminal
│       └── ResizablePanelGroup vertical
│           ├── Panel: FileViewer (NEW — wraps CM6)
│           │   ├── if changed → DiffView (CM6 merge)
│           │   └── if unchanged → FileView (CM6 read-only)
│           └── Panel: ExecutionTerminalPanel (existing — repositioned)
```

### New hooks

```
useSessionTree(sessionId)         GET /api/sessions/[id]/tree
useSessionFile(sessionId, path)   GET /api/sessions/[id]/file?path=
useRecentEdits(sessionId)         derives from useSessionEvents — last N tool_use rows with file paths
useExecutionActions(sessionId)    composes useCommit/usePush/usePullBase + new openPr/mergePr
```

### New API routes

```
GET  /api/sessions/[id]/tree              → { entries: TreeEntry[] }
GET  /api/sessions/[id]/file?path=<rel>   → { content, encoding, mime, size, sha, isBinary } (or an absolute path the agent named)
GET  /api/sessions/[id]/reply-image?path= → image bytes, for a local image path in an agent reply
POST /api/sessions/[id]/pr                → ask agent to draft + open PR (prompt injection)
POST /api/sessions/[id]/merge             → merge PR (uses @agentex/github)
```

**Images in replies.** An agent's reply that shows a screenshot by local path
(`![shot](/tmp/shot.png)`, `![](screenshots/home.png)`, `file://…`, `~/…`)
loads it through `reply-image`: the transcript rewrites the path
(`src/lib/sessions/reply-image-urls.ts`, never inside code), and the route
serves images only, from the chat's own folder, or from anywhere on the home
when the agent wrote that exact path in one of its replies
(`src/lib/sessions/reply-images.ts`). Before this, the browser asked the app's
address for `/tmp/shot.png` and every such image failed, in the repo or not. A
chat on another device keeps its files there, and the route says so.
`[[file:<name>]]` in a reply shows the file from the home's attachments folder,
like one in a user's message.

**Files outside the folder.** A file chip in the transcript (a Read, Write,
Edit or apply_patch row, or a turn's "files changed" footer) can name a file
outside the worktree, like a screenshot the agent took in `/tmp` and then read.
Clicking it opens the file in Files by its absolute path. `file?path=` reads
an absolute path under the folder as the folder file it is, and any other
absolute path only when a file tool call in this chat, or in another chat on
its execution, named that exact path (`src/lib/sessions/named-files.ts`,
`fileToolCallNamed`). Anything else answers 403 `not_named`. Such a file
opens read only, with its full path in the header and no relative-path
actions. A chat on another device answers 409 with where the file is, as
images in replies do. Before this, the chip asked for the absolute path and
the reader refused it as `invalid_path`.

Existing routes reused unchanged:
- `GET /api/sessions/[id]/diff[?file=]` — diff hunks (already structured)
- `GET /api/sessions/[id]/status` — worktree status (ahead/behind/dirty, plus `sync`)
- `POST /api/sessions/[id]/commit` — commit
- `POST /api/sessions/[id]/push` — push
- `POST /api/sessions/[id]/pull-base` — pull base
- `POST /api/sessions/[id]/pull-upstream` — pull the branch's own remote copy

### Tree shape

```ts
interface TreeEntry {
  path: string;          // relative to worktree root
  name: string;          // basename
  kind: 'file' | 'dir';
  size?: number;         // bytes, files only
  status?: 'added' | 'modified' | 'deleted' | 'staged' | 'untracked'; // git status
  mtime?: string;        // ISO, used for relative-time chip on changed files
}
```

The server returns a **flat** list of all tracked + untracked files
(respecting `.gitignore`). Source: `git ls-files --cached --others
--exclude-standard` plus a small index of modified-but-tracked from
`ws.git.status()`. Client builds the tree shape for rendering. For very
large repos (>10k files), the server can later switch to lazy directory
loading — not needed for v1.

### File contents

```ts
interface FileResponse {
  path: string;
  content: string | null;      // null when isBinary
  encoding: 'utf8' | 'base64';
  mime: string;
  size: number;
  sha?: string;                // content hash for cache key
  isBinary: boolean;
}
```

Size cap: 1 MiB. Larger files return `{ isBinary: false, content: null, tooLarge: true }`
with a "File too large to preview" affordance in the viewer. The cap is the
editor's (CodeMirror holds the whole file). HTML Preview doesn't go through
it: the iframe loads the file as its own document from
`/api/sessions/:id/html` or `/api/workspaces/:id/html`, streamed up to 256 MiB
(see "Interactive HTML in replies" in `docs/chat-sessions.md`). A PDF shows in
place of its source, through `/api/sessions/:id/pdf` or `/api/workspaces/:id/pdf`
(see "PDFs in replies and attachments").

### Action state machine

`useExecutionActions` exposes state derived from worktree status:

```ts
type ActionState =
  | { kind: 'clean_no_branch' }       // not a git workspace or fresh worktree
  | { kind: 'dirty' }                 // uncommitted changes
  | { kind: 'ahead_no_pr', ahead: number }
  | { kind: 'pr_open_in_sync' }       // PR exists, head == PR head
  | { kind: 'pr_open_ahead' }         // local has commits not in PR
  | { kind: 'pr_open_behind_base' }   // base branch moved
  | { kind: 'pr_mergeable' }          // PR exists, green, in sync
  | { kind: 'archived' };
```

Each state maps to a set of `actionButtons[]` with their handler.
Visibility-only — never disable; missing actions just don't render.
Exception: `Merge` shows greyed when PR exists but not mergeable, with
a tooltip explaining why.

### Action intelligence: hybrid model

Mechanical actions go direct to the library:
- `commit` → `POST /api/sessions/[id]/commit` (existing, uses `ws.git.commit`)
- `push` → `POST /api/sessions/[id]/push` (existing)
- `pull-base` → `POST /api/sessions/[id]/pull-base` (existing)
- `merge` → new route, uses `@agentex/github`

Intelligence actions inject a prompt into the current chat session.
The agent doesn't get any new tools — it shells out to the existing
git/gh CLI via its `Bash` tool, same as it would for any other git
operation.

- `Open PR` → injects a user-role message: "Open a PR for this work.
  Generate a title (≤72 chars, imperative mood) and a body describing
  what changed and why, then run `gh pr create --title ... --body ...`."
  The prompt **always includes a compact diff summary** (files changed
  + shortstat from `useSessionStatus` / `useDiffStats`) so the agent
  has context even when the user clicks Open PR cold without a prior
  assistant turn.
- `Commit (no message)` → similar pattern: "Draft a commit message for
  the currently staged changes, then run `git commit -m '...'`."

The action bar's job is just to seed the prompt and dispatch the
message; the agent's existing Bash tool handles execution. No new
MCP tools, no new executor wiring.

### Tree refresh strategy

Two tiers. No file system watcher.

1. **Tier 1 — `tool_use` event invalidation (instant).**
   `useSessionStream` already pushes new `chat_events` rows into the
   query cache as the executor emits them. Extend that stream consumer
   to recognize file-mutating tool calls and invalidate the
   `useSessionTree` query immediately. Tool names + Bash patterns that
   trigger invalidation:
   - `Edit`, `Write`, `MultiEdit`, `NotebookEdit` (Claude Code natives)
   - MCP filesystem write tools (`mcp__*__write_file`, etc.)
   - `Bash` whose command matches mutating shape: `rm`, `mv`, `mkdir`,
     `touch`, `cp` (to a worktree path), `git checkout` (state-changing),
     redirected stdout (`>` / `>>`).
   - Use a small allowlist function `isMutatingToolUse(event)`. False
     positives are cheap — at worst we refetch the tree.
   - Lag from agent edit → tree update: bounded by the SSE stream
     latency, typically <500ms.

2. **Tier 2 — 30s slow poll (catches external edits).**
   The user can edit files in VS Code (via `OpenWorktreeButton`) without
   the agent's involvement. The slow poll catches those. `git ls-files`
   is fast even on large worktrees — the poll cost is negligible.

`fs.watch` / chokidar are explicitly out of scope for v1. Cross-platform
brittleness (macOS FSEvents dropped-event bugs, Linux inotify watch
limits, FD leaks across hot reloads) isn't worth the marginal speedup
over Tier 1+2 for a local app. If 30s external-edit lag is later felt
as a real pain point, add Node's built-in `fs.watch` then — one hook,
no new dependency.

### Recency signal

Two layers, both subtle:

1. **Per-file timestamp chip.** Changed files in either tree view show
   `formatCompactRelative(mtime)` on the right edge (`5m`, `2h`). Uses
   the existing helper at `src/lib/utils/relative-time.ts:5`. Updates
   every 60s via a `useTick` (already used by the rail).

2. **New-edits pill** at the top of the tree view: `↻ 3 new edits` when
   files have been modified since the user's last interaction (last
   `last_viewed_at` ping). Clicking the pill: in `Changed` mode, scrolls
   the most-recent changed file into view and selects it. In `All` mode,
   flips to `Changed` and selects it. Dismisses on click. Does **not**
   auto-snap the viewer otherwise.

## Merge conflicts

The "Changes" view (formerly labelled "Diff") splits changed files into
two groups when any conflicts exist: **Conflicts** first, then **Clean**.
With no conflicts there are no section headers, so the common case reads
as a plain flat list. Conflicted files carry a `!` badge in a distinct
conflict color and a new `TreeEntryStatus` value, `'conflict'`.

### Detection (`src/lib/workspaces/list-tree.ts`)

Detection is **git-index driven**, matching editor convention: a file is a
conflict iff git reports it unmerged — `git diff --name-only
--diff-filter=U` lists every path with stage>0 entries
(mid-merge/rebase/pull/stash). This is exactly how VS Code's "Merge
Changes" group and JetBrains' conflict list decide — they read git's index,
never file contents. `status: 'conflict'` wins over the M/A/D status the
file also carries vs. base.

Content-level marker detection lives **only in the resolver**, per-file and
lazy (see below), mirroring VS Code's inline merge-conflict decorations —
those scan the text of the document you open, not the whole tree. So a file
that merely *contains* markers with a clean index renders as a normal
change, not a conflict (an earlier build also scanned changed-file contents
at the tree level; dropped to avoid false positives + per-poll reads and to
match expectations).

### Resolution (`src/components/executions/viewer/conflict-view.tsx`)

Opening a conflicted file lands on the **Conflicts** resolver (a new
`'conflict'` viewer mode) instead of the plain diff. It parses the markers
(`src/lib/conflicts/parse.ts`, pure + unit-tested) into context/conflict
segments and offers the three standard per-block choices — **Accept
current change**, **Accept incoming change**, **Accept both** — plus
"All current / All incoming" shortcuts. "Current" is ours/HEAD; "Incoming"
is theirs. Choices are held locally; nothing writes per click.

Once every block is resolved, **Resolve file** serializes the resolution
and calls `POST /api/sessions/[id]/file/resolve-conflict`
(`resolveWorkspaceConflict`: write the resolved content **then**
`git add`). The `git add` is what turns "unmerged" into "resolved" — a
plain Save must not silently mark a merge done — so both detection signals
stop firing and the file drops into the **Clean** section. Files that are
unmerged with no parseable markers (delete/modify, binary) get a
"Mark resolved" fallback that stages the current contents as-is.

## Removed surfaces

These files get deleted (or gutted) once the new layout lands:

- `src/components/executions/execution-context-pane.tsx` — split into
  FileTree (files), ActionBar (actions), and Header popover (details).
- `src/components/executions/diff-slideout.tsx` — replaced by inline
  CM6 merge view in FileViewer. The structured-diff API stays; the
  slideout component goes.

## Build phases

Each phase is independently shippable. Don't merge a phase until the
prior one is stable.

### Phase 1 — Resizable shell

Layout skeleton. No new functionality. Existing components render in
new slots.

### Phase 2 — File tree

Tree API + component. Reads from worktree, shows tracked+untracked,
clicking selects a file in a stubbed viewer.

### Phase 3 — File viewer + diff (CodeMirror 6)

Real viewer. Switches to CM6 merge view for changed files. Initial
focus rules. "↻ N new edits" pill.

### Phase 4 — Action bar

State machine, mechanical wiring (commit/push/pull-base existing), new
PR + merge routes, prompt-injection for intelligence ops.

### Phase 5 — Terminal repositioning

Move terminal from full-width-bottom to vertical-stack in right column.

### Phase 6 — Rail collapse + header popover

Rail icon-strip variant for execution view. Header gains `ⓘ` popover
for full path/base/started. Remove `ExecutionContextPane` and
`DiffSlideout`.

### Phase 7 — Polish

End-to-end states (no PR, dirty, ahead, behind, merged, archived,
non-git). Mobile fallback (single-pane). Empty states.

## Implementation checklist

Each item is one PR (or one commit). Order matters — earlier items
unblock later ones.

### Phase 1 — Resizable shell

- [x] `pnpm dlx shadcn@latest add resizable` — adds `react-resizable-panels`
      dep and `src/components/ui/resizable.tsx`.
- [x] Add `useExecutionLayoutSizes(sessionId)` hook
      (`src/hooks/use-execution-layout-sizes.ts`) — reads/writes per-session
      panel sizes to localStorage under key `ri.execution.layout.<id>`.
      Returns `{ sizes, setSizes }` with a debounce on writes.
- [x] Rewrite `src/components/executions/execution-view.tsx` top-level
      structure to three horizontal `<ResizablePanel>`s (Chat, FileTree,
      ViewerAndTerminal). Keep all existing components, just place them
      in the new slots (FileTree slot = stub, ViewerAndTerminal slot =
      moved terminal panel). Min widths: 360/200/400.
- [x] Convert `ViewerAndTerminal` slot to vertical `<ResizablePanelGroup>`
      with a stub `<FileViewer>` panel on top and existing
      `<ExecutionTerminalPanel>` on bottom. Default split 70/30.
- [x] Delete the full-width bottom terminal render from `ExecutionView`
      (`execution-view.tsx:259-269`).
- [x] Verify mobile (under `lg`) layout still uses single-pane chat-only
      view (existing `.lg:contents` guard).

### Phase 2 — File tree

- [x] Add server util `src/lib/workspaces/list-tree.ts` that runs
      `git ls-files --cached --others --exclude-standard` in the worktree
      and merges with `ws.git.status()` to attach status flags. Returns
      flat `TreeEntry[]`.
- [x] Add route `src/app/api/sessions/[id]/tree/route.ts` — GET, returns
      `{ entries: TreeEntry[] }`. Uses `openWorktreeHandle` like
      `diff/route.ts`. Falls back to `fs.readdir` walk for non-git
      workspaces.
- [x] Add API client `src/lib/api/sessions.ts` — `sessionsApi.tree(id)`
      typed against `TreeEntry`.
- [x] Add hook `src/hooks/use-execution.ts` — `useSessionTree(id)`,
      polled every 30s (slow tier; instant updates come from tool_use
      stream below), invalidated on running→idle transition (same hook
      the existing diff/status invalidation uses).
- [x] Add `isMutatingToolUse(event)` helper
      (`src/lib/executor/mutation-detect.ts`) — returns true for
      `Edit`/`Write`/`MultiEdit`/`NotebookEdit`/MCP filesystem writes,
      and for `Bash` whose command matches a mutating pattern (`rm`,
      `mv`, `mkdir`, `touch`, `cp`, `git checkout`, redirected stdout).
- [x] Extend `useSessionStream` to invalidate the
      `['session', id, 'tree']` query whenever
      `isMutatingToolUse(event)` returns true. Same place the stream
      already inserts events into the cache.
- [x] Build `src/components/executions/file-tree/file-tree.tsx` — top
      level. Owns selected-path state, view mode state (`'changed' | 'all'`),
      and renders the tree list. Persists view mode per-session in
      localStorage (`ri.execution.tree-view.<id>`).
- [x] Build `src/components/executions/file-tree/tree-view-toggle.tsx` —
      Changes only switch with a padded count badge. The count comes from
      `entries.filter(e => e.status).length`.
- [x] Build `src/components/executions/file-tree/tree-list.tsx` —
      virtualized list (`@tanstack/react-virtual`, already in deps).
      In `Changed` mode, flat list of changed entries. In `All` mode,
      collapsible folders with M/A/D badges on changed files. Sort:
      alphabetical by path within each folder; folders before files.
- [x] Build `src/components/executions/file-tree/tree-entry-row.tsx` —
      single row. File icon (lucide), name, status badge if changed,
      `formatCompactRelative(mtime)` chip on right edge if changed.
      Click → `onSelect(path)`.
- [x] Build `src/components/executions/file-tree/changes-pill.tsx` —
      `↻ N new edits` chip. Visible when `entries` has files modified
      after `session.last_viewed_at`. Click → scroll latest into view
      and select it. Dismiss on click.
- [x] Wire tree into `ExecutionView` — replace stub slot. Pass selected
      path down to `FileViewer` stub.

### Phase 3 — File viewer + diff (CM6)

- [x] `pnpm add codemirror @codemirror/view @codemirror/state @codemirror/language @codemirror/merge`
- [x] `pnpm add @codemirror/lang-javascript @codemirror/lang-typescript @codemirror/lang-python @codemirror/lang-json @codemirror/lang-markdown @codemirror/lang-html @codemirror/lang-css`
      *(TypeScript support comes through `lang-javascript` with the `typescript` flag — no separate `lang-typescript` package installed.)*
- [x] `pnpm add @uiw/react-codemirror` — React wrapper (~50 KB). Pin
      version to current major.
- [x] Add server util `src/lib/workspaces/read-file.ts` — reads a file
      from worktree, returns `{ content, encoding, mime, size, isBinary }`.
      Detects binary by null-byte scan in first 8 KiB. Caps at 1 MiB.
- [x] Add route `src/app/api/sessions/[id]/file/route.ts` — GET with
      `?path=<rel>` query. Path must be inside worktree (reject `..`).
- [x] Add API client `src/lib/api/sessions.ts` — `sessionsApi.file(id, path)`.
- [x] Add hook `useSessionFile(id, path)` — keyed cache, no polling
      (file content doesn't move during a single view).
- [x] Build `src/components/executions/viewer/language-for.ts` — maps
      file extension → CM6 language extension. Defaults to plaintext.
- [x] Build `src/components/executions/viewer/cm-theme.ts` — light +
      dark CM6 theme matching app's Tailwind tokens. Uses
      `EditorView.theme` + a syntax highlight `HighlightStyle`.
- [x] Build `src/components/executions/viewer/file-view.tsx` — read-only
      CM6 wrapping `@uiw/react-codemirror`. Loads content via
      `useSessionFile`. Empty state for binary, too-large, deleted.
- [x] Build `src/components/executions/viewer/diff-view.tsx` — CM6
      merge view (`@codemirror/merge`'s `MergeView`). Side-by-side, read-only
      both sides. Old content comes from a dedicated `useSessionBaseFile`
      hook (uses `?base=1` on the file route → `ws.git.show base:path`),
      new content from `useSessionFile`. Auto-scrolls to first hunk on mount
      and file change.
- [x] Build `src/components/executions/viewer/file-viewer.tsx` — top
      level. Routes between `<DiffView>` and `<FileView>` based on whether
      selected file is in `tree.entries` with a `status`. Header strip
      shows path, "Diff | Current" toggle (only when changed), and a
      "Reveal in Finder" affordance.
- [x] Wire viewer into `ExecutionView` — replace stub. Selected path
      flows from FileTree → FileViewer.
- [x] ~~Add `useInitialSelectedFile(session, tree, events)` hook~~ —
      **Reverted.** Auto-focusing a file on open cost a content + diff
      fetch for a view the user usually did not want, and it fought the
      Preview tab. Executions now open with nothing selected and the
      viewer shows a "No file open" CTA pointing at the file tree.
- [x] Hook up `ChangesPill` to FileViewer: clicking the pill selects
      the latest-edited file and switches to Diff view.

### Phase 4 — Action bar

- [x] Add hook `src/hooks/use-execution-actions.ts` — derives `ActionState`
      from `useSessionStatus` + `useSessionPr` (new — see below).
- [x] Add `useSessionPr(id)` hook — calls new `GET /api/sessions/[id]/pr`
      that uses `@agentex/github` to look up the PR for the session's
      branch. Cached, invalidated on push.
- [x] Add route `src/app/api/sessions/[id]/pr/route.ts` — GET returns
      `{ pr: PrInfo | null, ghStatus? }`. POST drafts the prompt and
      dispatches into the chat session as a user-role message.
- [x] Add route `src/app/api/sessions/[id]/merge/route.ts` — POST merges
      the PR via `@agentex/github`. Body chooses method (default squash).
- [x] Add prompt template `src/lib/executor/prompts/open-pr.ts` — exports
      `buildOpenPrPrompt(sessionContext)` that returns the user-role
      message body, always including a compact diff summary.
- [x] Build `src/components/executions/action-bar/execution-action-bar.tsx` —
      horizontal strip. Renders the buttons returned by `useExecutionActions`.
      Order tailored per `ActionState`: dirty → Commit; ahead_no_pr →
      Push + Open PR; pr_open_in_sync → Merge; pr_open_ahead → Push +
      (disabled Merge); pr_open_behind_base → Pull base + (disabled Merge);
      pr_merged → "✔ Merged" chip.
- [x] Build `src/components/executions/action-bar/commit-button.tsx` —
      reuses existing `CommitModal`.
- [x] Build `src/components/executions/action-bar/open-pr-button.tsx` —
      on click, POST to `/api/sessions/[id]/pr` (which injects the prompt).
      Disabled while agent is running (let the current turn finish first).
- [x] Build `src/components/executions/action-bar/merge-button.tsx` —
      on click, confirm dialog, then POST to `/api/sessions/[id]/merge`.
      Shows greyed with tooltip when PR is not mergeable (state explains why).
- [x] Insert `<ExecutionActionBar>` in `ExecutionView` between
      `<ExecutionHeader>` and `<ExecutionTranscript>`. Only renders for
      `workspace.is_git === true`.
- [x] Wire `useSessionPr` invalidation on push success.

### Phase 5 — Terminal repositioning

- [x] Update `ExecutionTerminalPanel` to render correctly when placed in
      a vertical resizable panel (currently designed for full-width dock).
      Remove the `open`/`onToggle` props — panel visibility is now
      controlled by the resizable handle (drag to collapse).
- [x] Auto-create the first terminal when the panel first becomes
      non-zero-height (existing logic, just trigger source changes).
- [x] Persist the vertical split per-session. *(Already landed in Phase 1
      via `useExecutionLayoutSizes`.)*

### Phase 6 — Rail collapse + header popover

- [x] Add a `compact` prop to `PowerRail` — forces the existing
      skinny-icon variant when set. Reuses the rail's existing
      `SkinnyView`. Hover-to-expand-overlay deferred (⌘\ toggle still
      works in execution view). *(Superseded 2026-10-05: the collapsed
      rail no longer lists executions. Its Agents button opens the list
      as a flyout over the page, `docs/rail.md`.)*
- [x] Update `Dashboard` to pass `compact` when `isExecutionView`.
- [x] Add `<DetailsPopover>` to `ExecutionHeader` desktop variant —
      `ⓘ` icon button between status pill and menu. Popover content
      mirrors mobile's existing popover (workspace, branch, base, status,
      worktree path, started_at). Lifts the mobile pattern to desktop.
- [x] Delete `src/components/executions/execution-context-pane.tsx`.
- [x] Delete `src/components/executions/diff-slideout.tsx`.
- [x] Remove `ExecutionContextPane` import and `diffFile` state from
      `ExecutionView`. *(Already done in Phase 1 rewrite.)*

### Phase 7 — Polish

- [x] Empty state for FileTree when worktree has no files yet — TreeList
      renders "No files" when entries is empty.
- [x] Empty state for FileViewer when no file selected — "Select a file
      to preview" hint with pointer to the tree.
- [x] Empty state when not a git workspace — FileTree drops the Changed
      segmented toggle (renders a plain "Files (N)" header), ActionBar
      hides, FileViewer routes through FileView only (DiffView never
      triggers since `entry.status` is undefined for bare workspaces).
- [x] Verify behavior across `ActionState` values: dirty, ahead_no_pr,
      pr_open_in_sync, pr_open_ahead, pr_open_behind_base, pr_mergeable,
      archived. Each branches the `Buttons` switch in `execution-action-bar`.
      *(Manual verification by states pending live testing; storybook
      not part of the project.)*
- [x] Verify on a 100+ file worktree (perf check) — TreeList uses
      `@tanstack/react-virtual` with 26px row height + 12-row overscan,
      so worktrees with 10k files still render in constant time.
- [x] Verify CM6 themes work in both light and dark mode — `cmTheme`
      reads `theme` from `useDashboard` and picks light/dark highlight
      style.
- [x] Mobile fallback: single-column chat-only view (existing) stays
      intact. The `lg:hidden` chat column path renders `chatColumn`
      alone; tree / viewer / terminal only mount under the `hidden
      lg:flex` branch.
- [x] Update `docs/chat-sessions.md` if any user-visible flow changed.
      Reviewed — the doc covers session semantics, not UI layout. No
      update required.

## Multi-chat per worktree

### Shipped: chat tab strip (parallel chats)

What actually shipped diverged from the sketch below (kept for the
`role: ask` analysis, which is still future scope). The shipped model:

- **Parallel chats are the normal mode.** "New chat"
  (`POST /:id/new-chat`) creates a sibling and leaves the current chat
  open — it never archives anything. Multiple agents can be working the
  same worktree at once (the executor's per-chat session map already
  supports this). Closing a conversation is always an explicit user X.
  One cleanup exception: if the chat you opened the new one FROM never
  received a single event, it was almost certainly an accidental blank,
  so it's hard-deleted (`deleteChatSessionIfEmpty` — FK-safe, no-op the
  instant there's any transcript). No empty tab left behind.
- **Tab strip** (`src/components/executions/execution-chat-tabs.tsx`)
  is THE chat-management surface — always visible for execution chats,
  at the top of the chat column in both the mobile and desktop
  subtrees. One tab per open chat plus the chat being viewed. Click
  switches (`setActiveView`), double-click renames the chat label
  (never the execution title), X closes, and tabs **drag to reorder**
  (`@dnd-kit` horizontal sortable + `MouseSensor` 5px activation so
  click/double-click still pass through). Per tab: primary dot +
  semibold = unread, amber pulse = waiting on your answer (the live
  pending set), emerald pulse = agent actively working (executor
  `running` state, enriched onto the history rows), sky ring = a
  background task. The current tab shows its own state too, since the
  header above speaks only for the whole execution. The old header
  `ExecutionChatControls` (New chat button + history dropdown) was
  deleted — one surface, not two.
- **Manual order** persists on `chat_sessions.tab_sort_key` — a
  fractional index (same scheme as `tasks.sort_key`), so a tab drops
  between two neighbors without renumbering the rest. Unset tabs fall
  back to `startedAt` (creation) order; the first drag backfills keys
  for the visible set (`backfillSortKeys` + `generateKeyBetween`), fires
  one PATCH per changed tab, and optimistically re-sorts the shared
  execution chat-list cache. Reorder is allowed mid-turn (pure ordering,
  no executor recycle).
- **Closing a tab** posts `POST /api/sessions/:id/close-chat`: the row
  is archived FIRST (fast, and the source of truth the strip refetches),
  then the harness process is torn down in the BACKGROUND — awaiting it
  blocked the response for seconds and made the X look dead. The close
  is also optimistic client-side (`useCloseExecutionChat` flips the chat
  to archived in cache on click, rolls back on error), so the tab
  vanishes instantly. Execution, worktree, and siblings untouched. The
  route 409s on the last open chat, and the strip hides the X on a lone
  tab to match. Closing the current tab switches to the most recent open
  sibling first.
- **History chip = complete jump-list.** The trailing chip (history
  icon + total count + unread rollup dot) opens a popover listing EVERY
  chat on the execution — open tabs included — in hotness order. The
  current chat is marked "Current" with a check; open non-current chats
  show their last activity; archived ones are tagged "Archived · <when>".
  Navigating from the list never removes an entry (the earlier version
  listed only archived chats, so opening one made it vanish). Shown
  whenever the execution has more than one chat. Opening an archived
  entry reactivates it via `continueExecutionSession`'s sibling-resume
  path: execution active + worktree on disk means only that one chat row
  flips back to active (`unarchiveChatSession`). The reprovision path and
  the execution-wide `unarchiveExecution` cascade are reserved for
  genuinely archived executions — running either against a live worktree
  would respectively abandon it or resurrect every archived sibling at
  once.
- **Freshness + stable switching**: the chat list is keyed by
  EXECUTION, not the viewed chat (`useExecutionChats` →
  `['execution', <id>, 'chats']`). One cache entry per execution shared
  across all its chats, so switching reuses it (no blank refetch, no
  per-chat duplicate queries) and `isCurrent` is recomputed client-side.
  The global session stream invalidates the list on any session change,
  with a 30s poll as belt-and-suspenders for the in-memory `running` flag.
- **Switching never reloads the execution.** Navigating between chats
  (tab click OR history-menu pick, active OR archived) must swap only the
  transcript — the header, file tree, viewer, and terminal are
  execution-scoped and stay put. Two things had to hold for that:
  1. The strip prefetches EVERY sibling chat's full `['session', id]` row
     on mount (archived included). A cold row makes ExecutionView drop to
     its full-view skeleton and makes the worktree panels blank to their
     "no scope yet" state (`useWorktreeScope` returns null until the row
     resolves the execution id) — which reads as the whole session
     reloading. Prefetching on mount gives dropdown picks the same lead
     time tab clicks already had.
  2. The auto-resume of an archived chat (`useContinueSession`) only
     invalidates the worktree-scoped caches on a genuine re-provision
     (`worktreePath: null` in the response). A sibling-chat resume keeps
     the live worktree, so tree/diff/files/terminal are left untouched.

### Future scope: ask threads

Use case: user wants to ask a side question ("how does this util work?")
without polluting the main execution thread.

**Schema permits it today.** `chat_sessions` (`src/lib/db/schema.ts:258`)
has no UNIQUE on `worktree_path` — multiple rows can already point to
the same path. Strictly zero schema changes are required to associate N
sessions with one worktree.

**What's missing:** a role flag to distinguish primary from side
threads. One column addition:

```ts
role: text('role', { enum: ['primary', 'ask'] }).notNull().default('primary'),
```

- `primary` — owns the executor, full tool surface, can write.
- `ask` — read-only against the worktree, restricted tool allowlist.

**Runtime work, not schema work.** The executor's
`Map<chat_session_id, AgentSession>` already keys by session, so N
sessions running concurrently against one worktree is mechanically fine.
The hard part is preventing two writing agents from racing on the same
files. Solution: when `role === 'ask'`, configure `@agentex/agent` with
a tool allowlist that drops `Edit`, `Write`, `MultiEdit`, mutating
`Bash` patterns, and write-capable MCP tools. Reads (`Read`, `Grep`,
`Glob`, `Bash` with read-only commands) stay enabled.

**UI sketch** (when it ships): an icon at the top of the chat column
opens a small popover with `[+ New ask thread]` and a list of ask
threads on this worktree. Switching threads swaps the chat content but
keeps the file tree + viewer + terminal stable (they're worktree-scoped,
not session-scoped). Primary thread is always the bottom-most entry,
visually distinguished.

**Cleaner long-term model** (not required): extract a `worktrees`
table that owns `path`, `branch_name`, `base_sha`. `chat_sessions`
keeps a `worktree_id` FK. Reduces the duplicated state today where
every session row carries the worktree fields. Defer until the spec
above gets cramped.

## Reference paths

- Existing view: `src/components/executions/execution-view.tsx`
- Existing header: `src/components/executions/execution-header.tsx`
- Chat tab strip: `src/components/executions/execution-chat-tabs.tsx`
- Chat close route: `src/app/api/sessions/[id]/close-chat/route.ts`
- Existing terminal panel: `src/components/executions/execution-terminal-panel.tsx`
- Existing composer: `src/components/executions/execution-composer.tsx`
- Existing transcript: `src/components/executions/execution-transcript.tsx`
- Existing rail: `src/components/dashboard/power-rail.tsx`
- Existing execution hooks: `src/hooks/use-execution.ts`
- Existing diff slideout (to delete): `src/components/executions/diff-slideout.tsx`
- Existing context pane (to delete): `src/components/executions/execution-context-pane.tsx`
- Existing API root: `src/app/api/sessions/[id]/`
- Existing time helper: `src/lib/utils/relative-time.ts:5`
- Drawing reference: `examples/IMG_8651 Medium.jpeg`
- Prior design conversation: `examples/execution-view.md`
