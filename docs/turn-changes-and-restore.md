# Turn changes and restore

What each turn changed in a chat's folders, from real pictures of the files, and a safe way to put them back. This is the internal design. The guide page for people is `guide/guides/turn-changes.md`.

## The five identities

They are different things and nothing here converts one into another by guessing.

| Identity | What it is | Where it is kept |
| --- | --- | --- |
| Ri turn | One message Ri sent (`turnId`), its run and its chat event | `turns` in the report |
| Turn window | The stretch of time a harness was working. It opens before the first message is handed over and closes when every message and every harness-opened turn in it has ended | `turn_changes.id` |
| Native boundary | The harness's own session id, message id and turn id | `nativeSessionId`, `turns[].nativeMessageId`, `nativeTurnIds` |
| Snapshot | The content of one folder at one moment. Its id is the hash of that content | A Git tree in the device's private store |
| Place | The device, placement generation and canonical folder | `device_id`, `placement_generation`, `roots[].path` |

A **window**, not a message, is the unit, because a message sent while the harness works joins the turn already running (Claude and Codex). Two pictures around that window are honest. A picture "between" two folded messages never existed.

## Words used on screen

The change list is what Ri **saw change in the folder during the turn**. It is never called the agent's edits. In a folder other chats, people or programs also write to, their changes are in it, and the window records the other chats it overlapped.

## Capture

Runs on the device that runs the chat, in `src/lib/turn-snapshots/`, called by the runner. It uses no database, so the home and a worker run the same code.

- **Before.** After every admission check and session start, right before the message is handed to the harness. The send waits for it, up to a budget (`BASELINE_BUDGET_MS`). Past the budget the message goes anyway, the window says `timed_out`, and restore is never offered for it.
- **After.** When the last message and harness-opened turn in the window have ended, whether finished, stopped, failed or closed. The next message to the chat waits for this picture.
- **Turns a harness starts itself** (Claude, when a background task ends). Ri hears about them only once they have begun, so the first picture is taken just after the start and labeled `after_start`. Its changes are shown with that label, and restore to before it is not offered.
- **Background tasks still running at the end** are recorded on the window. What they write later belongs to no window.
- **Crash.** A small file on the device names each open window. At the next start the window is closed with its end `interrupted`. The folder's state at that later time is never used as the end.
- **Duplicates.** The window id is made on the device and every report carries the whole window, so applying one twice changes nothing.

### What is covered

Folders: the chat's working folder and its linked folders that agents may change. Roots are resolved to their real path, and one inside another is captured once. Only execution chats are captured. Main chats and note or task chats run in the app's own folder.

| In a covered folder | Treatment |
| --- | --- |
| Text and binary files, symlinks, the executable bit | Captured as raw bytes, with no line-ending or filter conversion. A symlink is stored as a link and never followed |
| Files Git ignores | Not captured. Their paths are recorded, so a file that stops being ignored is never mistaken for a new one |
| Tracked files that match an ignore rule | Captured |
| Files that look like secrets (`.env`, keys) and are not tracked by Git | Not captured, paths recorded |
| Files over 25 MB | Not captured, paths recorded |
| Nested repositories and submodules | Not captured, paths recorded |
| `node_modules` and other dependency or build folders in a folder without Git | Not captured, paths recorded |
| Empty folders, permissions other than the executable bit, ownership, extended attributes, hard links | Not captured |
| Anything outside the declared folders | Not seen |

A root is refused whole when it is a drive, the home folder or a parent of it, over the file or size limits, missing, or when the disk is nearly full. The window records the reason.

### Storage

`<work dir>/turn-snapshots/` on the owning device, readable by its user only, outside backups.

- One bare Git store per repository (worktrees of one repository share it), or per folder without Git. It is a separate Git directory with its own index per root. The person's `.git` is only read: HEAD, index, branches, stashes, refs, hooks and ignore files are never written, and no repository is created in a folder.
- A snapshot is one tree with three entries: `files`, `uncovered` (every path not captured and why) and `manifest.json`. Its id is the hash of all of it, so an unchanged folder adds nothing and a damaged object cannot pass for a good one.
- It is published by one atomic ref update after everything it names is written: `refs/ri/turns/<window>/<root>/<before|after>`. A crash earlier leaves unreferenced objects, which the next cleanup removes.
- The first capture of a repository copies the objects of its current commit in one pack. On 100,000 files that is about 7 seconds instead of 52. The store never points at the person's object store, because their `git gc` could then empty it.
- **Retention.** 30 days, and a total size limit with the oldest windows removed first. The snapshots of a restore that is unfinished, or that can still be undone, are kept. Removing one makes its window say its details are no longer kept.

## Showing it

The home keeps one row per window (`turn_changes`) with counts and a short file list. Line-by-line differences are computed on request, by the owning device, for one file at a time, with limits on files, lines and bytes. A device that is away says so.

The row is drawn at the end of its turn in the transcript, in place of the list built from tool calls. That older list still shows for turns with no window. The Changes view (the branch against its base) and pull request review are separate and unchanged.

## Restore

**Restore to before this turn** puts back the files this chat's turns changed, from that turn on.

### Plan

The plan compares three pictures for each path: before the turn, after the chat's last turn, and now.

1. Follow the path through every window of the chat from the chosen turn on, and through every earlier restore. `origin` is its content before the first of those that changed it. `expected` is its content after the last.
2. Now equals `origin`: nothing to do. Now equals `expected`: restore it. Anything else: somebody changed it since, which is a **conflict**.
3. A path the chat did not change is never in the plan, so other people's edits, other chats' files and untracked files stay. The preview counts them.
4. A file is only ever deleted when the picture before the turn proves it was absent. One that was ignored, too large or otherwise not captured then is a conflict.

A plan also stops on a folder in the way of a file, a symlink in the path, a name that differs only by case, a missing root, an unfinished merge or rebase, a branch switched during or since the turn, and history rewritten since.

**Commits, branches and staging are never changed.** A commit made in the turn stays, and the restored files show as uncommitted changes. Staged content stays staged, and the preview says when an affected file has some.

With conflicts the whole-folder restore is refused. The person can read each conflict and choose to restore only the other files, which is a separate, named choice.

### Who else might be writing

All of these must be quiet on every overlapping real path before a restore starts, or it is refused by name: chats working or waiting on an answer, background tasks, commands running in terminals, and Ri's own file, Git and move operations. The folders are then reserved on their device. While reserved, a message waits, and terminals and file edits are refused.

Ri cannot stop another editor or program. Each file is therefore read and compared again immediately before it is replaced, and the picture is taken again after the preview. If anything in the plan is different, nothing is written and the person gets the new preview.

### Apply

1. Reserve the folders.
2. Take a **recovery snapshot** of the folders as they are, and build the plan again from it. A different plan is refused as stale.
3. Write the journal to disk: every path, what it holds now and what it should hold.
4. Remove files, then write files. Each is written beside its target and renamed over it. No parent may be a symlink.
5. Take a closing snapshot and check every path.

Any failure puts back what was already changed. If the process dies, the next start does the same from the journal. If a file cannot be put back, or somebody changed it meanwhile, the restore becomes **needs attention**: each file's state is listed, new work in those folders waits, and the person can retry or keep the files as they are.

A finished restore can be undone the same way, with the same checks, from the recovery snapshot. The request id makes a repeated request return the first one's result.

## The conversation

Files and conversation are two operations, shown and recorded separately. Ri asks the live session what it supports through agentex (`src/lib/harness/conversation-rewind.ts`) and never goes by the harness's name. It never edits a harness's files and never sends a message to imitate a rewind.

The agentex release Ri uses has no conversation rewind for any harness, so today every restore is **files only** and says the conversation stays. The agent is told with the person's next message which files were put back. When agentex ships rewind, the seam reads the capability from the running session and the combined choice appears where it is real. Order then: files first, then the conversation, then the harness's own history is read back. A failure in the second step leaves the files restored and says so.

## Support

| | Turn changes | Restore files | Rewind conversation |
| --- | --- | --- | --- |
| Claude, Codex, Cursor, OpenCode, Antigravity | Yes | Yes | No, not in the current agentex |
| Chat on this computer | Yes | Yes | |
| Chat on a connected device | With Ri that has `turn-snapshots.v1`, while connected | Same | |

## Switching it off

`RI_TURN_SNAPSHOTS=0` in the environment of the process that runs the chats stops capture. Turns then have no window, and the transcript shows the older list.
