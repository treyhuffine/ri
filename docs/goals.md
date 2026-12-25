# Goals

Status: built (2026-12-25). Needs agentex 0.0.63.

A goal is something the agent keeps working toward until it's done, instead of
stopping when a turn ends. Claude Code and Codex both have one, set with
`/goal`, and both do the work and the judging themselves. Ri's part is to set
the goal properly, show how it stands on every screen, and count the work as
one piece: one ping at the end, one checklist, a Stop that stops all of it.

Before this, `/goal` in Ri was a message like any other. Claude Code took it,
with nothing on screen to say a goal was on. Codex's `/goal` belongs to its
own terminal, so a Codex agent got the text and did one turn.

## How each harness does it

`goals` in `src/lib/harness/registry.ts` says which way a harness works, or
null where Ri doesn't offer `/goal`. Measured on Codex 0.177.3 and Claude Code
2.1.354 through agentex 0.0.63.

| | Claude Code (`one_turn`) | Codex (`more_turns`) | Codex on a model with Persistent |
| --- | --- | --- | --- |
| The work | One turn stays open. Each time the agent would stop, a second model reads the chat and says whether the goal is met | The turn ends, and Codex starts the next one by itself a second or two later | One turn stays open for up to a day (`docs/persistent-mode.md`) |
| Who says it's met | The second model | The agent, with a tool | The agent, by ending its turn |
| Paused | Held by the open session only | Saved with the thread | Stop ends the turn |
| Opened again with the goal on | The goal comes back, and goes on with the next message | Codex starts working at once | Nothing to come back to |

On a model with Persistent, Codex's own `/goal` turns Persistent on, and so
does Ri's. There is no goal to show there: the agent has one long turn, and the
chat already shows that.

Cursor, OpenCode and Antigravity have no goals of their own. agentex can
imitate one by judging each turn with a model of its own, which adds turns
nobody asked for and spends on a second model unseen, so Ri doesn't offer it.
There, and in a team's shared chats, `/goal` is text like any other.

## The command

`parseGoalCommand` (`src/lib/goals/goal.ts`) reads a message that starts with
`/goal`, typed or picked from the `/` menu.

| Message | What happens |
| --- | --- |
| `/goal <words>` | Sets the goal, in place of any other, and starts on it |
| `/goal pause`, `/goal resume`, `/goal clear` | What they say. Claude Code's other words for clear (`stop`, `off`, `reset`, `none`, `cancel`) work on both |
| `/goal` | Says how the goal stands |

Setting and resuming go to the agent as a message that carries the goal
(`DispatchOptions.goal`). The rest Ri does itself, and says so in one small
line under the command, so clearing a goal never starts an agent. That line is
a `system` row, `goal_note`, with its words in `raw.text`.

- **Only a person's message sets one.** Another chat's words that happen to
  start with `/goal` are a message.
- **Files and references come along.** The goal is the message as the agent
  gets it, written out. What the person typed is kept beside it (`typed`), to
  show and to edit.
- **4,000 characters is the most either harness takes**, counted when the
  message is typed (`goalRefusal`, before it's saved) and again once its files
  and references are written out.
- **Persistent needs a new turn.** A turn keeps the level it started with, so
  setting a goal on Astra mid-turn at another level is refused with what to do.
- **Recovery sends the same thing.** A fresh send and one sent again after a
  crash both go through `messageForAgent`
  (`src/lib/sessions/message-for-agent.ts`), so a goal is never sent again as
  plain words. A `goal_note` settles its message, so a clear isn't done twice.

## Keeping it

`chat_sessions.goal` holds the goal, where it stands, why, and how long it has
been worked on. The harness knows the truth and Ri keeps what it last said, so
the goal shows with no agent open and survives a restart. Time with no agent
open doesn't count as work (`goalPickedUp`).

The runner reports each change as a `goal` signal, and `goalAfterReport` folds
it in. Two rules there are worth knowing:

- Only a goal being worked on can appear or replace another. News of a goal the
  chat no longer has is late news, such as one cleared while its turn was
  finishing.
- Clearing marks the goal `cleared` at once and the row goes when the harness
  agrees. With no session open, that happens the next time one opens, before
  the agent gets its message (`matchReopenedGoal`). The same for one paused
  while the session was closed. Otherwise Codex would open the thread and go
  straight back to work on it.

`session_changed` on the realtime bus tells open screens to read the chat
again.

## What counts as one piece of work

**Working.** Codex leaves a second or two between turns. The runner keeps the
chat working through it (`holdForNextGoalTurn`, 15 seconds), so the rail
doesn't blink and nothing takes the gap for the end.

**Pings.** A turn that ends with the goal still on says nothing, the same way
as one with a subagent still running, and arms the same net: if no turn
follows, the person hears that the work stopped. Met pings Done with the reply.
Blocked pings Needs you, and leads with why. A goal can settle a moment after
its turn does, and then the ping goes out at that moment. Pausing or clearing
one is the person's own doing, so it's silent (`turn-pings.ts`).

**The checklist** in Progress stays open while the goal is on (`plan-close.ts`).

**Messages.** The chat may work for hours, so it's treated as Persistent is
(`worksForHours`): Enter sends into the turn, a message sent for later goes in
at its time, and so does what another chat was asked for. The plain queue waits
for the end, and holds if the goal is paused or stops at a usage limit.

## Stopping and going on

**Stop means stop.** It pauses the goal and then ends the turn. Ending only
the turn would have Codex start the next one. Pause on the strip is the same
button.

**Resume** sends the agent a message to continue, with the goal set again. It
also picks up a goal whose agent went away, after a crash or a restart.

**When the agent needs something**, Codex blocks the goal and stops. The
person's answer is an ordinary message, and it takes the goal up again. Codex
wouldn't by itself.

**A usage limit** blocks it too, often in a turn Codex started, which has no
run to fail. The home starts the chat's usual wait (`docs/send-later.md`), and
Ri's Continue carries the goal.

**Met** stays above the message box until it's dismissed or the next message
is sent.

## Updates and restarts

An update or `ri restart` waits for the goal, as it does for a chat in
Persistent (`docs/persistent-mode.md`). The gap between two of Codex's turns
counts as running too (`goalGaps`), so neither can slip in there and end the
work.

`ri update --now` ends the turn under way. The goal stays on the chat, which
says the agent stopped before it was met. Resume, or any message, takes it up
again. Nothing starts it by itself.

## Connected devices

The goal goes to the device with the message, along with where the home has the
goal, for the session it opens. A device says it can with the `goals.v1`
capability. An older one refuses a goal with "Update Ri" before anything is
queued, and gets ordinary messages as before. Clearing is a worker command of
its own, `clear_goal`, safe to repeat.

## Where it lives

| Piece | File |
| --- | --- |
| The command, the rules and the words | `src/lib/goals/goal.ts` (pure, used by screens too) |
| What the home does with a command | `src/lib/goals/goal-command.ts` |
| Set, pause, clear, and the gap between turns | "Goals" in `src/lib/runner/local-runner.ts` |
| Folding in what the runner says | `case 'goal'` in `src/lib/executor/apply.ts` |
| Strip and phone pill | `src/components/chat-ui/goal/goal-strip.tsx` |
| The line under a command | `src/components/chat-ui/goal/goal-note.tsx` |
| `/goal` in the `/` menu | `builtInCommands` in `src/lib/skills/commands.ts` |
| End to end, both harness kinds | `src/lib/goals/goals.integration.test.ts` |

## Left out

- **Token budgets.** Codex takes one with a goal. Nobody has asked for it, and
  Ri has a monthly budget already.
- **Goals set by agents or schedules.** A goal is open-ended work on the
  person's plan, so a person starts it.
