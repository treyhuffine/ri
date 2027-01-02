# Forking chats and changing a message

Go back to an earlier point of a chat and go on from there. This is the internal design. The guide section for people is "Go back to an earlier message" in `guide/concepts/chats.md`.

Two actions, one mechanism underneath:

| Action | On | What happens |
| --- | --- | --- |
| **Edit** | The person's own message | The same chat goes on from the message as they changed it. What came after the old one leaves the chat |
| **Fork from here** | The agent's last reply before each message | A new tab has everything up to that reply. The original stays as it is |

They answer different wishes. Someone who edits a message wants it to have said something else, and expects the chat to carry on as if it had. Someone who forks wants a second chat.

The first version of Edit sent the changed message in a new tab, so that nothing was ever taken out of a chat. It was safe and it was wrong: people expect the message to change where it is, and instead had two tabs with the same beginning and had to work out which one to go on in. The safety is still there. It's just kept out of the way (below).

The files are a separate choice either way. The chat goes on with the folder as it is now. If files changed after that point, the message being edited or the new tab says so (`FilesOffer`) and offers the same restore as everywhere else (`docs/turn-changes-and-restore.md`), with its preview and its Undo. Nothing changes a file without the person choosing it.

## Changing a message

**Edit** turns the message into an editor in place (`EditableMessage`), with its files and references and the message box's own `@` menu (`useMentionSources`). Nothing else happens until **Send**, so a click on Edit is free to take back. The words are kept like any draft, under `edit:<event id>`, until the Home has saved them, so looking at another chat or a refused change doesn't lose them.

**Send** posts the message like any other, with `replaces` naming the one it takes the place of. `src/lib/forks/edit.ts` does the rest:

1. **Check** (`planEdit`): it's the person's own message, and the harness can go back to just before it (the same `forkPoint` a fork uses). A refusal says why, and nothing has stopped or moved.
2. **Stop the agent** (`changeMessage`), its process and its background tasks included, since the next message starts a process in another conversation. Nothing else can start the agent in between (`closeChatAdmission`).
3. **Swap** (`replaceMessage`), in one transaction: the old message and everything after it move to the earlier version, and the new message is saved in their place. Both happen or neither does.
4. **Carry on.** The new message goes to the harness like any other. `chat_sessions.rewound_to` has the point its conversation goes back to, and the harness makes a copy that ends there, the way it does for a fork.

### The chat stays the same chat

It keeps its ID, so its tab, title, link, schedules, queue, draft, and whoever is waiting on it all still point at it. That's why what was replaced moves out, and not the chat.

### The earlier version

What was replaced goes to a chat of its own, closed, in the same execution, with the harness conversation it was having. `forked_from.replaced` marks it. The new message says **Edited** under it (`raw.edited.version`, `EditedMark`), which opens that version to read, and **Open in a tab** to go on from it. While it's closed it's left out of History, All chats, and the chat count, which would all say there's a second chat. Opened, it's a chat like any other.

Rows are moved, not copied, so an event's ID still means one thing. Links, handoffs, results, and search all find it where it is now, and a fork that started with one of the messages that moved reads it there (`keepVersion`). What the chat did to the files (`turn_changes`, restores) stays with the chat, because those are about its folders, whatever the conversation says.

The move costs about 65 microseconds an event, most of it the search index: 3 ms for 50 events, a third of a second for 5,000, 2.7 seconds for 45,000.

### What goes with it

- A goal ends, and the checklist and the usage limit from after that point are cleared. They were about the work that left.
- Messages right before the changed one that the agent never answered are still in the chat and not in the copy, so they go along with the new one (`raw.edited.unanswered`).
- Changing the chat's first message leaves nothing to copy, so it starts a fresh conversation.
- Changing one of the messages a fork starts with moves the fork's own starting point back. The chat it was forked from isn't touched.
- In a team, a member changes only their own message, and only until someone else writes after it, since what the other person wrote would go too. Not while the agent is still answering an earlier message either.

### On the screen

The change shows the moment Send is pressed. Until the Home has saved it, it's only drawn over the chat (`PendingEdit`, `src/lib/query/chat-edits.ts`): what's cached stays as the Home has it, so a refusal has nothing to put back. The Home then announces `messages_replaced`, and every open window takes out what was replaced. One that wasn't listening drops it with the next page it reads (`mergeNewest`).

### On another computer

The chat's computer stops the agent with the `quiesce` command (`rewinds: true`), which finishes once everything the chat did there has reached the Home. From then on it gives the chat's next message a new conversation and not the one it remembers (`nativeSessionFor`). A computer whose Ri doesn't know this yet (`message-edits.v1`) or isn't connected is asked for by name, before anything changes.

## Forking: nothing is copied

`chat_sessions.forked_from` (JSON, `src/lib/forks/types.ts`) says where the chat came from. It only changes when a message the chat starts with is changed or moves:

- `history`: the chat whose messages it starts with, and the last one of them. That chat may be a fork too, so the messages above a fork are read by walking back through the chats that have them (`forkHistory`), a page at a time. Each page is bounded by the chat's own index.
- `native`: the harness conversation to copy, the device that has it, and the last thing to keep in it, by the harness's own ids.
- `beforeEventId`: the first message left out. It's where the link in the tab goes and the point the files can go back to.

The inherited messages are kept apart from the chat's own (`useForkHistory`), so nothing that reads a chat's events (its status, its results, what a turn did) takes them for its work. Search finds a message once, in the chat it was said in. In a team, each chat they come from is checked for the person asking, and a chat they can't see hides itself and everything before it.

## The harness makes the copy, on the next message

A fork nobody writes in costs nothing. The first message starts its harness with the copy, and from then on the chat has a conversation of its own and is like any other. A chat with a changed message is the same, and its message is already on its way. `pendingFork` is the one test for "hasn't copied yet": there's a conversation to copy (`rewound_to`, or else `forked_from`) and the chat has none now.

| Harness | How (`src/lib/runner/fork.ts`) | Where it can stop |
| --- | --- | --- |
| Claude Code | `--resume <id> --fork-session --resume-session-at <record>` | After any record, so also in the middle of a turn |
| Codex | agentex `providerConversations().fork`, after a turn | Between turns |
| OpenCode | The same. Its messages name the turn | Between turns |
| Cursor, Antigravity | They have no way to do it | The actions aren't shown (`maximumCapabilities.fork`) |

With that message goes a note (`FORK_NOTE`) that work done after this point may be in the files and not in the conversation.

Ri never goes on without the conversation. It refuses with the reason when the harness has deleted it (Claude Code does after 30 days without use), when it's on another computer, or when that computer's Ri is too old to fork. The alternative, an agent that has forgotten everything the person sees above their message, is worse than an error.

## Points nothing can go back to

- **A reply in the turn under way.** It has no end yet, and its agent may still be writing files. The message that started the turn can be changed, which stops it.
- **A message that joined a turn Codex was already working on** ("Send now"). Codex copies whole turns. The message that started the turn and the replies before and after it still work.
- **A part of the chat that ran on another computer.** That computer has the conversation.
- **Replies from before Ri kept the harness's ids.**
- **Imported history nobody has continued here.** It has no conversation of Ri's to copy.

## Names

Claude Code copies the original's title with the conversation. Ri ignores a title from the harness until the fork has a name of its own, so two tabs never share one.

## Tests

`src/lib/forks/service.test.ts` runs forks and `src/lib/forks/edit.test.ts` changed messages through the executor against a stand-in harness, and both pin their query plans. `src/lib/runner/fork.test.ts` covers what each harness is told, `src/lib/workers/remote-execution.test.ts` a chat on another computer, `src/lib/sessions/team-conversations.test.ts` a team's, and `src/lib/query/chat-edits.test.ts` what a window keeps and drops. `src/components/chat-ui/forks/forks.browser.test.ts` presses the buttons. The **Changing a message** and **Forking a chat** examples in the interface gallery show each state.

Real Claude Code, Codex, and OpenCode can be checked with no model behind them: a small local server that answers with the messages it was sent shows exactly which conversation the agent is in.
