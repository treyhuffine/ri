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

- **Before.** After every admission check and session start, right before the message is handed to the harness. The send waits for it, up to a budget (`BASELINE_BUDGET_MS`, 10 seconds, with a further short wait for the previous turn's closing picture). Past the budget the message goes anyway, the window says `timed_out`, and restore is never offered for it. The capture carries on, so the next one is quick.
- **After.** When the last message and harness-opened turn in the window have ended, whether finished, stopped, failed or closed. The next message to the chat waits for this picture.
- **Turns a harness starts itself** (Claude, when a background task ends). Ri hears about them only once they have begun, so the first picture is taken just after the start and labeled `after_start`. Its changes are shown with that label, and there is no restoring to before it. Its button goes back to before the latest earlier turn that has a picture from before instead (`restorePoint`), which is normally the message that led to it and may have changed nothing itself. When the last turn is still being closed as this one starts, this one goes on from that closing picture, so nothing falls between the two (`goOn` in `windows.ts`).
- **A goal on Codex** (`docs/goals.md`) is several turns, each started by Codex after the first. Each has its own window and its own line, so a restart in the middle loses one turn's end and not the whole goal's. Restoring to before the message that set the goal goes back past all of them. On Claude Code, and on Codex in Persistent mode, a goal is one turn and one window.
- **Background tasks still running at the end** are recorded on the window. What they write later belongs to no window.
- **Crash.** A small file on the device names each open window. At the next start the window is closed with its end `interrupted`. The folder's state at that later time is never used as the end.
- **Duplicates.** The window id is made on the device and every report carries the whole window, so applying one twice changes nothing.

### What is covered

Folders: the chat's working folder and its linked folders that agents may change. Roots are resolved to their real path, and one inside another is captured once. Only execution chats are captured. Main chats and note or task chats run in the app's own folder.

| In a covered folder | Treatment |
| --- | --- |
| Text and binary files, symlinks, the executable bit | Captured as raw bytes, with no line-ending or filter conversion. A symlink is stored as a link and never followed |
| Files Git ignores | Not captured. Their paths are recorded, so a file that stops being ignored is never mistaken for a new one. One that starts being ignored is let go of at the next picture, and that isn't shown as a change |
| Tracked files that match an ignore rule | Captured |
| Files that look like secrets (`.env`, keys) and are not tracked by Git | Not captured, paths recorded. One that was tracked and no longer is stops being captured at the next picture |
| Files over 25 MB | Not captured, paths recorded |
| Nested repositories and submodules | Not captured, paths recorded |
| `node_modules` and other dependency or build folders in a folder without Git | Not captured, paths recorded |
| A file being written the whole time a picture is taken | Not captured, recorded as `changing` |
| A folder or file Ri isn't allowed to read | Not captured, recorded as `unreadable`. A folder it can't open is never taken for an empty one |
| Empty folders, permissions other than the executable bit, ownership, extended attributes, hard links | Not captured |
| Anything outside the declared folders | Not seen |

Names follow the disk, not the repository's `core.ignorecase`. On a disk that ignores case, a file whose name only changed its capitals is one file, shows no change, and a restore leaves its name as it is. A plan follows such names as one file, too.

A root is refused whole when it is a drive, the home folder or a parent of it, over the file or size limits, missing, or when the disk is nearly full. The window records the reason. A computer without Git records `no_git`.

### Storage

`<work dir>/turn-snapshots/` on the owning device, readable by its user only, outside backups.

- One bare Git store per repository (worktrees of one repository share it), or per folder without Git. It is a separate Git directory with its own index per root. The person's `.git` is only read: HEAD, index, branches, stashes, refs, hooks and ignore files are never written, and no repository is created in a folder.
- A snapshot is one tree with three entries: `files`, `uncovered` (every path not captured and why) and `manifest.json`. Its id is the hash of all of it, so an unchanged folder adds nothing and a damaged object cannot pass for a good one.
- It is published by one atomic ref update after everything it names is written: `refs/ri/turns/<window>/<root>/<before|after>`. A crash earlier leaves unreferenced objects, which the next cleanup removes.
- The first capture of a repository copies the objects of its current commit in one pack. On 100,000 files that is about 8 seconds instead of 52. The copy keeps to the same size and free-disk limits as everything else. One that would pass them is cut off, cleaned up and not tried again for that store, and the files are read one by one instead. The store never points at the person's object store, because their `git gc` could then empty it.
- An index is only a head start. One that a stop left damaged, or naming content a cleanup removed, is deleted and made again from the folder.
- A preview's own picture of the folder is dropped as soon as the plan is made, and a recovery picture is dropped when the restore wrote nothing.
- **Retention.** 30 days, and 5 GB in total with the oldest windows removed first. It runs every six hours, under the store's exclusive lock, and reads the refs again inside it so a store a turn just began using is kept. A store it can't read is left alone. The snapshots of a restore that is unfinished, or that can still be undone, are kept. Removing one makes its window say its details are no longer kept.

### Cost

Measured with the source on an external SSD, typical of a few runs:

| | 100,000 files, 1 GB | 5,700 files |
| --- | --- | --- |
| First picture of a repository | 8 s, or 20 s when the files aren't in memory yet | 1.8 s |
| Nothing changed | 0.7 to 1.0 s | 0.2 s |
| One file changed | 1.0 to 1.4 s | 0.25 s |
| Working out what changed | 50 ms | |
| Kept on disk | 236 MB, the same after 25 more pictures | 25 MB |

Git runs in processes of its own. The longest pause on the server's thread was 140 ms, during the first picture.

A restore, on a busy computer: 2 s for 100 files, 8 s for 1,000 and 39 s for 5,000. Most of that is the three pictures, and reading and comparing each file before and after it is written.

## Showing it

The home keeps one row per window (`turn_changes`) with counts and a short file list. Line-by-line differences are computed on request, by the owning device, for one file at a time, with limits on files, lines and bytes. A device that is away says so.

The row is drawn at the end of its turn in the transcript, in place of the list built from tool calls. That older list still shows for turns with no window. The Changes view (the branch against its base) and pull request review are separate and unchanged.

## Restore

**Restore to before this turn** puts back the files this chat's turns changed, from that turn on.

### Plan

The plan compares three pictures for each path: before the turn, after the chat's last turn, and now.

1. Follow the path through every window of the chat from the chosen turn on, and through every earlier restore. `origin` is its content before the first of those that changed it. `expected` is its content after the last.
2. Now equals `origin`: nothing to do. Now equals `expected`: restore it. Anything else: somebody changed it since, which is a **conflict**. So is a file somebody changed between two of the chat's turns (`changed_between`), because going back past both would lose that edit. So is a file another chat may have changed (`other_chat`): one that differs between that chat's own two pictures, between the two first pictures when its picture was taken first, or between the two last ones when its picture was taken last. The order comes from when the pictures were finished, not from when the messages were sent. Together those also catch what it changed and changed back, like a stash it popped during this turn. When its window has no usable pictures, every file is. Only folders the two chats share are held back this way.
3. A path the chat did not change is never in the plan, so other people's edits, other chats' files and untracked files stay. The preview counts them.
4. A file is only ever deleted when the picture before the turn proves it was absent. One that was ignored, too large or otherwise not captured then is a conflict.
5. An earlier restore counts for exactly the files its journal lists. Undoing it, or restoring past it, never reaches a file that changed at the same time for another reason.
6. Files that were left out of the pictures and are gone now (`.env`, an ignored database) are listed as lost, because a restore can't bring them back and a person should know before they rely on it.
7. A partial restore never takes the last copy of something it can't put back (`only_copy`). Two kinds of content are held: what a file had when that file can't go back, in a folder that can't be written to as well, and what a file has held since it may have been somebody else's work too, like notes a person added between two turns. A file about to be removed or replaced stays when it has such content and no file that stays has it, or when Git takes it for that file moved by one of the turns, edited on the way or not. The moves are only looked up when something is held, so an ordinary restore doesn't pay for it.
8. The plan carries every file, up to 5,000 (`MAX_RESTORE_FILES`), and every one can be opened in the preview. Past that the restore is refused.
9. Only folders the restore would write to matter. A linked folder the chat changed nothing in is left out of the plan. One that is no longer linked, or that agents may no longer change, is not written to (`not_linked`).

A plan also stops on a folder in the way of a file, a symlink in the path, a missing root, an unfinished merge or rebase, and a history that isn't the turn's own any more: the commit from then has to be the current one or behind it. A new branch, made by the turn or by the person, continues that history and is fine. Its name isn't looked at. A branch with different work, or a rewritten history, is not.

**Commits, branches and staging are never changed.** A commit made in the turn stays, and the restored files show as uncommitted changes. Staged content stays staged, and the preview says when an affected file has some.

With conflicts the whole-folder restore is refused. The person can read each conflict and choose to restore only the other files, which is a separate, named choice.

### Who else might be writing

All of these must be quiet on every folder the restore would write to, before it starts, or it is refused by name: chats working or waiting on an answer, this chat's background tasks, commands running in terminals (named with the chat or agent they belong to), setup scripts, and Ri's own file, Git and move operations. Folders the plan doesn't write to don't count, so a busy linked folder never stops a restore somewhere else. The folders written to are then reserved on their device. While reserved, a message waits (up to a minute, then it says why), and Ri's file edits and Git operations are refused.

Not blockers, on purpose: a preview server the person started, a terminal waiting at its prompt, and typing into one during the restore. They are treated like any other program on the computer, and so is a second Ri using the same folder.

Ri cannot stop another editor or program. Each file is therefore read and compared again immediately before it is replaced, and the picture is taken again after the preview. If anything in the plan is different, nothing is written and the person gets the new preview.

### Apply

1. Plan, to learn which folders would be written. Check that nothing else is writing in them and reserve them, in one step with nothing in between.
2. Take a **recovery snapshot** of those folders as they are, and build the plan again from it. A different plan is refused as stale.
3. Write the journal to disk: every path, what it holds now and what it should hold.
4. Remove files, then the folders that leaves empty (never one the earlier picture has a file in), then write files. An empty folder standing where a file belongs is removed first. Each is written beside its target and renamed over it, keeping the permissions the file had apart from the executable bit. No parent may be a symlink.
5. Take a closing snapshot and check every path.

Any failure puts back what was already changed, and only that: a file the restore hadn't reached yet is left alone, whatever it holds by then. If the process dies, the next start does the same from the journal. If a file cannot be put back, or somebody changed it meanwhile, the restore becomes **needs attention**: each file's state is listed, new work in those folders waits, and the person can retry or keep the files as they are.

A connected device's answer can be lost, when its Ri restarts above all, so the home also asks it every ten seconds how the restore is going. A last state that couldn't be written to the journal is kept in memory, and no other restore starts until it is on disk.

A finished restore can be undone the same way, with the same checks, from the recovery snapshot. The request id makes a repeated request return the first one's result.

## The conversation

A restore is **files only**, and every preview says that the conversation stays. The harness is told with the person's next message how many files were put back and in which folders, and to read files again before relying on what it remembers. A message sent while a restore is running waits for it, so it carries that note too. A message that sets a goal on Claude Code reaches it as the goal's words alone, so the note goes with the next one.

Taking the conversation back as well isn't built. agentex can do it on Codex and OpenCode 2 since 0.0.63 (`sessionControls(session).revert`), not on Claude Code, Cursor or Antigravity. It needs the turn's `TurnResult.conversationTurnId`, which Ri doesn't keep yet, and its own checks that nothing was said since the preview. It would be a second step after the files, with an outcome of its own, confirmed by reading the harness's history back, and never a message that imitates it.

## Support

| Harness | Turn changes | Restore files | How it was checked |
| --- | --- | --- | --- |
| Claude Code 2.1 | Yes | Yes | The real program in the real app, against a scripted model |
| Codex 0.177 | Yes | Yes | The same |
| OpenCode 2.4 | Yes | Yes | The same |
| Cursor, Antigravity | Yes | Yes | The shared turn path only. Not run against the real programs |

Pictures are taken around the turn by Ri's runner, which is the same code for every harness.

| Where the chat runs | Support |
| --- | --- |
| The Home's own computer (macOS, Linux) | Yes |
| A connected computer | Yes, when its Ri has `turn-snapshots.v1` and is connected. An older one records nothing, so its chats show the older list |
| Windows | The code runs there, and nothing has been checked on a real Windows computer |
| Main chats, and chats on a note or task | Not recorded |

## Switching it off

`RI_TURN_SNAPSHOTS=0` in the environment of the process that runs the chats stops capture. Turns then have no window, and the transcript shows the older list.
