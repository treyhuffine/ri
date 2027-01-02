---
title: See and restore what a turn changed
description: See which files changed while your agent worked on a message, and put them back to how they were before it.
---

An agent can change a lot of files in a few minutes. Ri looks at the chat's folder before and after each turn, so you can see what is different and put it back if you don't like it.

A turn is your message and the work the agent does on it. If you send another message while the agent is still working, both belong to the same turn.

## See what changed

When a turn ends, a line under it says how many files changed. Open it for the list, then open a file to see the lines that were added and removed. If nothing changed, there is no line.

The list comes from the files themselves, not from what the agent said it did. It includes files changed by a command, a script, or a subagent, and files in the chat's linked folders that agents may change.

Ri sees what changed, but not who changed it. If you or another program edit a file in the folder while the agent works, that edit is in the list too. When another chat was working in the same folder, the list says so. A chat in its own [worktree](/docs/concepts/chats#start-a-chat) avoids most of this, because nothing else works there.

**Changes**, in the panel beside the chat, is something else. It shows everything the work changed so far, however many turns it took.

## Restore to before a turn

Choose **Restore to before this turn** in the list. On the closed line it's the arrow beside the files. Nothing happens yet. Ri first shows you:

- **What goes back.** Each file, and whether it's replaced, recreated, or removed. Open one to see the difference. Changes this chat made in later turns go back too.
- **What stays.** Files someone changed after the chat did or between its turns, files another chat may have changed at the same time, and files Ri has no record of. Each says why. You can restore the others and leave these.
- **What has to stop first.** Ri won't restore files in a folder where an agent is still working, or while a command runs there in a terminal. It says which chat that is. Stop it, or wait and choose **Check again**. Only the folders with files to put back have to be quiet.

Choose **Restore** and only those files change. If something in the folder changes between looking and choosing, Ri restores nothing and shows you the new list.

Your other work stays as it is: files the chat didn't touch, new files you added, and edits you made since. Git stays as it is too. Commits, branches, and staged changes don't move, so files restored to before a commit show up as uncommitted changes. If the agent made a new branch, you stay on it. If you've since moved to a branch with different work, Ri restores nothing there until you switch back.

If the agent started a turn by itself, after a background task or on the way to a [goal](/docs/guides/harnesses#work-toward-a-goal), the button says **Restore to before the last message**. It takes back that turn and everything since the message that led to it.

One thing to watch for: if you edited one of the same files while the agent was working, your edit goes back with it. Open the file in the preview to check.

Ri only writes to folders the agent may still change. If you've unlinked a folder since the turn, or made it read only, its files stay as they are.

## Undo a restore

A line in the chat says what was restored, with **Undo** beside it. Undo shows you a preview first, the same as a restore, and leaves alone anything you changed since.

## If a restore doesn't finish

If a file can't be written, Ri puts back the ones it already changed, so you're where you started. The same happens if your computer turns off partway, the next time Ri starts.

If Ri can't put one back, the chat shows **The restore didn't finish** with the state of each file. New messages in that folder wait until you choose **Put the files back as they were** or **Keep them like this**.

## The conversation stays

Restoring changes files, not the conversation. The agent still remembers the turn. With your next message, Ri tells it that files were restored and in which folders, and to read them again.

To take the conversation back too, [change an earlier message or fork the chat](/docs/concepts/chats#go-back-to-an-earlier-message). The agent then only remembers what came before that point, and Ri offers to restore the files to the same point.

## What Ri doesn't record

- Files Git ignores, such as `node_modules` and build output. If you start ignoring a file, Ri stops recording it.
- Files that may hold secrets, such as `.env` and private keys, unless they're in Git. If you take one out of Git, Ri stops recording it.
- Files over 25 MB, and repositories inside the folder.
- Empty folders, and permissions other than whether a file can be run.
- Changes outside the chat's folder and its linked folders, like a package installed for the whole computer or a row in a database.
- What a background task writes after the turn ends.

The list tells you when it left something out. Ri never removes a file unless it knows the file wasn't there before the turn.

A folder that is very large, or your whole home folder, isn't recorded. If Ri can't look at a folder in time, your message goes to the agent anyway and that turn can't be restored. The line then says **Changes not recorded**. Open it to see why. If it says **As the agent reported**, the files named there come from the agent, and Ri didn't see them change.

This works in an agent's chats, with every harness. [Main chats](/docs/concepts/main-chat) and chats on a note or task aren't recorded.

## Where it's kept

The records stay on the computer that ran the chat, for 30 days or until they take 5 GB, whichever comes first. They aren't in your [backups](/docs/guides/backups) and nothing is added to your repository. For a chat on [another computer](/docs/getting-started/devices), that computer has to be on and connected to show a file's lines or restore it. Keep Ri updated there too.
