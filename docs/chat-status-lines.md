# Status lines

**Status:** trial, added 2026-11-03, on by default. Settings → General → Agents → Status lines turns it off.

Coming back to Ri, the question is which chats need you and what for. "Unread" only says new text arrived since you looked. On a real home, of 23 unread chats about 5 asked for a decision, 3 waited on a deploy only the person could do, 1 had stalled, and about 14 were reports that asked nothing. The asks were the oldest, so newest-first buried them.

A status line answers that. Before the final reply, a chat's agent writes one line saying where the chat stands. It says what the agent did or what it needs from you, how long your part takes and what it unblocks. Ri shows the line under the chat's title.

## Who writes it

The agent itself, as part of its turn. It knows what it did and what it needs, so no second model reads the turn and nothing is classified after the fact. The rule rides each message Ri sends an execution's chats, with the handoff rule (`turnStatusInstructions` in `src/lib/sessions/turn-status-instructions.ts`, joined in `withWorkResultSessionInstructions`). The agent calls `set_chat_status`, a coordination tool on the chat's MCP and `ri agent set_chat_status` on the signed CLI (`src/lib/coordination/actions.ts`). It acts only on the calling chat.

| Field | Meaning |
|---|---|
| `line` | One line, under 100 characters is best. When it needs you, what to do, verb first ("Pick A or B for the pricing table"). Otherwise what it did or where things stand ("Merged the login fix, nothing needed"). |
| `needs_you` | The agent waits on the person. The line reads stronger and can carry its size. It doesn't change whether the chat is read. |
| `effort` | Their part, when it needs them: `quick` (a click or a short reply), `minutes` (a few minutes to read or try something), `block` (a real decision or a long test). Shown as Quick for you, Few min for you, Needs your time. |
| `unblocks` | What answering unblocks, briefly. |

The rule also asks the agent to make the person's part small before it stops: recommend an option, and prepare any test (a link, a short checklist, the one command).

The final reply comes after the status call and any other tools. Claude Code has sometimes recorded text before a tool call as a thinking summary, leaving Ri without the full reply to display.

Only execution chats get the rule. Agents' main chats already show their last message on their rail row, and reviewers and team chats are left out.

## Where it shows

- **Recent:** the line takes the second line's place (the agent's name and branch), since the avatar already names the agent.
- **The header's lists (Needs approval, Unread, Working, Waiting), Pinned, an agent's chats and its Chats tab:** under the title, above the agent and time. Board's cards show it as their context line when the chat isn't waiting on a prompt.
- An ask reads stronger than a report. Its size is a small gray chip at the end of the metadata line in the header's lists, on Board's cards, in an agent's chats and its Chats tab ("5m · Website, [Few min for you]"), apart from the ask so the ask keeps the whole line. It names the person because "Few min" alone, beside a row's "5m", read as how long ago, and it's a chip because as plain text it read as one more piece of metadata. It's gray because amber marks what wants you, once per row, and the row's dot already says that: the size is only how big the ask is. Recent leaves the size out: it's the list of what happened, and Unread is where you choose what to do. It's the agent's own estimate: nothing measures or checks it.

A chat with several tabs shows the line of the tab its row opens (`rollUpChat` in `src/lib/sessions/chat-rollup.ts`), never the newest tab's over another one's question. Among unread tabs, one that needs you opens before a newer one that only reports.

Recency stays the order in every list. Only Home's Board tab puts the quickest asks first ([home-tabs.md](home-tabs.md)), newest first within each size. The size of your part and what it unblocks are on the row, so you weigh value yourself: agents can't know what matters most to you, and a score would guess.

## How long it lasts

Stored on the chat as `chat_sessions.turn_status` (JSON, null until set, migration 0029).

- **A new message to the chat clears it** (`insertChatEvent`, a `user` or `cron` event): a new turn starts, so the last line no longer says where things stand. A live turn the harness starts on its own also clears the previous line at the start of the turn.
- **Reading a chat leaves its line.** A chat goes read the same way with or without a status ([chat-sessions.md](chat-sessions.md#ux-rules)), and the line stays on the row until a new message clears it.
- **Turning status lines off** clears every status and drops the rule, so the app is as it was. Agents that call the tool anyway are refused.

## Asks that are already done

A reply was the only thing that ended an ask, so one you had dealt with somewhere else (merged the pull request on GitHub, restarted the server) kept saying it needed you. Two more things settle one:

- **The pull requests it asked you to merge are merged**, from Ri or anywhere else. Home's Board tab finds that out as it reads the ones the line names (`sessions.askPullsGet`), so nothing settles by itself without the trial. Only for a line that reads, from start to end, as a merge and nothing else (`asksOnlyToMerge`), and only when every one it names is merged. "Merge #41, then restart" and "Merge #41, notify QA" stay, since a missed ask costs more than one that lingers, and their card offers **Done** instead.
- **Done**, on Home's Board tab. When every pull request the ask names is merged or closed, the card says so and shows the button. Nothing is sent to the agent, and Undo takes it back.

Most asks name pull requests by number, often several, and often in other repositories than the chat's own branch. `askedPulls` matches those numbers (`#41`, `site#12`) to the ones the chat made or handed off (`pull_request_chats`), and one it can't place leaves the ask as it is. A line that names a repository only ever means that one, so `site#12` is never `app#12`. A board's cards share one request to GitHub (`pullStates`), an answer stands for 20 seconds (merging one from Ri asks again at once, `forgetPull`), and a merge for good. Without GitHub the card shows the ask alone.

A settled ask keeps its line, with `needsYou` off and `settledAt` set, so every list reads it as no longer waiting on you. It isn't read or unread because of it. `at` names the ask that was on screen, so one the agent wrote since is never settled by mistake.

## Tried and removed

From 2026-11-03 to 2026-11-05, a status that waited on you kept the chat in Unread after you looked at it, until you answered or marked it read, so a glance couldn't drop a question out of Unread. In use it read as marking read being broken: a chat you had just opened still said Unread, nothing in the chat said why, and an ask you finish outside the chat (restarting prod) cleared only through Mark as read. So a status no longer has any say in read or unread.

## Reverting

Turn it off in Settings, or remove the code: the rule, the action, the column's readers and the rows' line. The `turn_status` and `chat_status_lines` columns stay, empty, since migrations can't be taken back once they've run.

## Not done yet

- A "Quick ones" filter, and turning a block-sized ask into a Deck task in one click, wait on seeing real lines.
- Chats on other harnesses follow the rule as well as they follow instructions. A chat that skips it shows what it showed before.
