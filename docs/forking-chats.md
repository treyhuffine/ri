# Forking chats

Go on from an earlier point of a chat in a new tab, while the original stays as it is. This is the internal design. The guide section for people is "Go back to an earlier message" in `guide/concepts/chats.md`.

Two actions, one mechanism:

| Action | On | The new tab has |
| --- | --- | --- |
| **Fork from here** | The agent's last reply before each message | Everything up to that reply |
| **Edit** | The person's own message | Everything before that message, then the message as they changed it, sent |

## Why a new tab, and never a change in place

Taking messages out of a chat would lose what came after them, and whoever or whatever refers to them (handoffs, turn changes, links, search) would point at nothing. A tab costs nothing, shows both versions side by side and can be closed. So the original is never written to, and there is nothing to undo.

The files are a separate choice. A fork starts with the folder as it is now. If files changed after that point, the message being edited or the new tab says so (`FilesOffer`) and offers the same restore as everywhere else (`docs/turn-changes-and-restore.md`), with its preview and its Undo. Nothing changes a file without the person choosing it.

## Editing happens where the message is

**Edit** turns the message into an editor in place (`EditableMessage`), with its files and references and the message box's own `@` menu (`useMentionSources`). Nothing else happens until **Send in new tab**: no tab, no change to the chat or its files. The first version opened the new tab at once with the words in its box, and people didn't know what they had done. A click on Edit has to be free to take back, and the button that does something says what.

The words are kept like any draft, under `edit:<event id>`, so looking at another chat doesn't lose them, and the message is still open on the way back. Send makes the fork, then sends in it (`useForkChat`). If the fork is refused, the editor stays with the reason shown. If the fork is made and the send fails, the message is in the new tab's box.

## Nothing is copied

`chat_sessions.forked_from` (JSON, `src/lib/forks/types.ts`) says where the chat came from and never changes:

- `history`: the chat whose messages it starts with, and the last one of them. That chat may be a fork too, so the messages above a fork are read by walking back through the chats that have them (`forkHistory`), a page at a time. Each page is bounded by the chat's own index.
- `native`: the harness conversation to copy, the device that has it, and the last thing to keep in it, by the harness's own ids.
- `beforeEventId`: the first message left out. It's where the link in the tab goes and the point the files can go back to.

The inherited messages are kept apart from the chat's own (`useForkHistory`), so nothing that reads a chat's events (its status, its results, what a turn did) takes them for its work. Search finds a message once, in the chat it was said in. In a team, each chat they come from is checked for the person asking, and a chat they can't see hides itself and everything before it.

## The harness makes the copy, on the first message

A fork nobody writes in costs nothing. The first message starts its harness with the copy, and from then on the chat has a conversation of its own and is like any other. `pendingFork` is the one test for "hasn't copied yet": it has a `native` and has never had a conversation.

| Harness | How (`src/lib/runner/fork.ts`) | Where it can stop |
| --- | --- | --- |
| Claude Code | `--resume <id> --fork-session --resume-session-at <record>` | After any record, so also in the middle of a turn |
| Codex | agentex `providerConversations().fork`, after a turn | Between turns |
| OpenCode | The same. Its messages name the turn | Between turns |
| Cursor, Antigravity | They have no way to do it | The actions aren't shown (`maximumCapabilities.fork`) |

With the first message goes a note (`FORK_NOTE`) that work done after this point may be in the files and not in the conversation.

Ri never starts a fork without its conversation. It refuses with the reason when the harness has deleted it (Claude Code does after 30 days without use), when it's on another computer, or when that computer's Ri is too old to fork. The alternative, an agent that has forgotten everything the person sees above their message, is worse than an error.

## Points that can't be forked

- **The turn under way.** It has no end yet, and its agent may still be writing files.
- **A message that joined a turn Codex was already working on** ("Send now"). Codex copies whole turns. The reply before that turn and the ones after it can be forked.
- **A part of the chat that ran on another computer.** That computer has the conversation.
- **Replies from before Ri kept the harness's ids.**
- **Imported history nobody has continued here.** It has no conversation of Ri's to copy.

Editing the chat's first message leaves nothing to copy, so it starts a fresh conversation.

## Names

Claude Code copies the original's title with the conversation. Ri ignores a title from the harness until the fork has a name of its own, so two tabs never share one.

## Tests

`src/lib/forks/service.test.ts` runs forks through the executor against a stand-in harness, and pins every query plan. `src/lib/runner/fork.test.ts` covers what each harness is told, and `src/components/chat-ui/forks/forks.browser.test.ts` the tab itself. The **Forking a chat** example in the interface gallery shows each state.
