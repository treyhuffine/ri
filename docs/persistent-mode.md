# Persistent mode

Status: built (2026-12-24).

Codex has a reasoning level called Persistent, listed today for GPT-6.3 Astra
only. It isn't more thinking. It changes how a turn ends: the agent keeps one
turn open for up to a day, looks at its work, sleeps, looks again, and tells
the person things as it goes. Everything in Ri that waits for "the turn
finished" has to be read again for a turn that may not finish until tomorrow.

## What Codex does

Measured on Codex 0.177.3:

- The level is `effort: "persistent"` on `turn/start`. A model says whether it
  has it (`supportedReasoningEfforts`), so Ri keeps no list of models.
- The turn sleeps with `clock.sleep {duration_ms}`, a `sleep` item in the
  stream.
- It talks to the person mid-turn with an `agentMessage` whose `delivery` is
  `async`, and asks questions the same way, with `questions` on the item. It
  doesn't wait for the answer: an answer is the person's next message.
- A message sent during the turn (`turn/start` while one is active) joins it
  and wakes a sleep at once.
- Codex's own TUI turns Persistent on with `/goal` on Astra. So does Ri, which
  puts the chat's own level back when that work ends (`docs/goals.md`).

## One chat's choice, never a default

Persistent only makes sense for work someone has just described to a chat. As
a default it would make every new chat, schedule and check-in run for a day.
So it's chosen in a chat (the model menu, or the new-chat window) and nowhere
else:

- `EffortLevel` has it. `DefaultEffortLevel`, the type of every saved default,
  schedule, check-in, review and delegated start, doesn't, so the compiler
  refuses it there. The request schemas refuse it too
  (`DEFAULT_EFFORT_LEVELS`).
- The model menu shows it only with `offerPersistent`
  (`HarnessModelPicker`, `ModelControl`).
- "Make default" on a Persistent chat saves the model without an effort
  (`lastingEffort`), and the level isn't remembered for the next time the
  harness is picked (`provider-effort.ts`).
- A new chat beside a Persistent one starts at the model's usual level. Send to
  chat does the same.
- A model that doesn't have it falls back to its own default, never the other
  way: Persistent is only ever what someone asked for (`effortForModel`).

## While it works

**Enter sends.** The queue holds a message until the turn finishes
(`docs/message-queue.md`), which here could be tomorrow. So the send key and
the button put it in the turn, as Send now does. The menu still has Queue, for
a message that should wait. `composerSendRoute` has the rule.

**It says when it's waiting.** A sleep of a minute or more shows as "Waiting
until 3:40 PM" in place of the working dots, which only count up and read as
stuck. `waitingUntil` (`src/lib/executions/waiting.ts`) reads it off the last
event: a `sleep` with no result yet. Each wait is a "Wait 30m" row among the
turn's other steps.

**It pings as it goes.** A message sent mid-turn pings when it lands
(`queueMidTurnMessage`), because the end-of-turn ping may be hours away. A
question pings as "Needs you", on the same switch as other questions. Anything
else goes out as a message from an agent, a switch of its own. The message is
an answer like any other, so it also marks the chat unread. Codex marks both
on its own item, which every row keeps in `raw` (`midTurnMessage`).

**What waits for a quiet chat comes in.** Messages from other chats already
join a Codex turn. Two things that wait for a turn to end don't in Persistent:

- A message sent later goes into the turn at its time (`drainMessageQueue`).
- What another chat sends back to a request this one made
  (`activateChat`). The agent asked for it and may be sleeping until it comes.

Two others still wait: a repeating message skips a chat that's working, since the
agent already checks on its own work, and a watched pull request's wake waits
for the turn to end.

## Stopping

Stop interrupts the turn, as for any chat. The level and model can't change
while a turn runs, so to take a chat out of Persistent, stop it first.

## Updates and restarts

An update switches once no chat is running, and so does `ri restart`. A chat in
Persistent is running even while it sleeps, so it can hold either one for as
long as a day. That's on purpose: work someone gave a day shouldn't end for an
update that can wait. The rail, Settings and `ri status` say what the update is
waiting for, and Settings and `ri status` say when it has waited over a day.

To update sooner, stop the chat, or run `ri update --now`, which ends its turn.
The conversation is kept, and the next message opens a new turn at the same
level. When `/goal` started the turn, Ri sends that message itself (Updates and
restarts in `docs/goals.md`). A level someone picked in the menu says nothing
about when the work is done, so there it's theirs to send.
