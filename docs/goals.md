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
chat already shows that. A goal the chat still has from another model is taken
away first. Codex would go back to work on it when the thread reopens, beside
the new one.

The level is for that work only. Ri notes the chat's own level first
(`chat_sessions.effort_before_goal`), says in the line under the command which
one it goes back to, and puts it back when the turn finishes, the person stops
it (`revertFromGoalLevel` in `executor/apply.ts`), or it never got to start
(`recordSendRefused`). A turn that failed, or ended to ask the person something,
keeps Persistent, since the work isn't done. A level the person picks meanwhile
is theirs to keep. The agent that's open has the old level until its next
message, which opens it again (`openedAtAnotherLevel`), so what it left running
stays up until then.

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
  The line that Persistent is on is the exception (`goalNoteSettles`): it goes
  in just before the message leaves, so a crash in between still sends it.
- **What Ri does itself doesn't wait.** `/goal clear`, `/goal pause` and
  `/goal` go at once from the message box, by the key or the button, past a turn
  or a usage limit (`doneByRi`). Only Queue in the button's menu has them wait.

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
  straight back to work on it. By the time Ri can say so it often has, so that
  turn is stopped too.

**Paused and cleared mean the harness said so.** Each is a request the harness
answers, and one that isn't answered may leave it working toward a goal no
screen shows. agentex says whether it was confirmed, and when it wasn't, Ri
closes the session, which is the one sure stop. Claude Code confirms nothing, so
there it means Claude was told:

| Not confirmed | What Ri does |
| --- | --- |
| Stop | The goal reads paused and the session closes, even when the turn wouldn't stop either |
| Clear | The goal leaves the screen, the turn under way finishes, and the session closes with anything it left running (`unclearedGoals`). The row stays `cleared` |
| Either, on reopening | The session closes, and the message isn't sent, with a line saying to send it again. The same when the harness never says whether it has a goal |
| A new goal in place of the last | Refused. The chat keeps the goal it has |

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
one is the person's own doing, so it's silent, whoever started the turn that
stops, and clearing one between two turns drops the net with it
(`noteGoalCleared` in `turn-pings.ts`).

**The checklist** in Progress stays open until the goal is met or cleared.
Paused or stuck, it's still the work to come back to (`plan-close.ts`).
Clearing one the agent was stuck on closes it, since its turn had finished with
nothing else left to do. After a Stop or a usage limit it stays, as it does with
no goal, until the next turn that finishes the work.

**Messages.** The chat may work for hours, so it's treated as Persistent is
(`worksForHours`): Enter sends into the turn, a message sent for later goes in
at its time, and so does what another chat was asked for. The plain queue waits
for the end, and holds if the goal is paused or stops short, whoever's turn it
stopped in. What was queued earlier isn't the answer to what the agent asks now,
so only the person moves it on: by sending a message, or with Send now. A turn
from a schedule, from another chat or sent at its time doesn't (`sentByPersonNow`
in `executor/apply.ts`).

## Stopping and going on

**Stop means stop.** It pauses the goal and then ends the turn. Ending only
the turn would have Codex start the next one. Pause on the strip is the same
button.

**Resume** sends the agent a message to continue, with the goal set again. It
also picks up a goal whose agent went away and that Ri didn't take up itself.

**When the agent needs something**, Codex blocks the goal and stops. The
person's answer is an ordinary message, and it takes the goal up again. Codex
wouldn't by itself. Only something written after it asked is an answer
(`writtenAt`): a message sent later or from the queue goes in as a message, and
the question stands.

**A usage limit** blocks it too, often in a turn Codex started, which has no
run to fail. The home starts the chat's usual wait (`docs/send-later.md`), and
Ri's Continue carries the goal. Claude Code doesn't call that blocked: the turn
fails and the goal stays on, so the strip reads the chat's wait to say so.
Clearing or pausing the goal takes that Continue away on both, and leaves the
person's own messages as they are (`dropLimitContinue`).

**Met** stays above the message box until it's dismissed or the next message
is sent.

## Updates and restarts

An update or `ri restart` waits for the goal, as it does for a chat in
Persistent (`docs/persistent-mode.md`). The gap between two of Codex's turns
counts as running too (`goalGaps`), so neither can slip in there and end the
work.

A crash, `ri update --now` or a computer that restarts ends the turn under
way, and Ri takes the work up again when it's back
(`src/lib/goals/after-restart.ts`). Someone who set a goal went away counting on
it, so finding it stopped the next morning is the failure that matters. The
startup sweep already knows which chats a restart cut off (`cutOffAt`). One
with an active goal is sent `/goal resume`, and one `/goal` put in Persistent
is sent Continue. It goes in as an ordinary message, with a line saying Ri sent
it, so nothing about the chat is hidden. A chat that Update now ended is picked
up the same way with or without a goal, and that one isn't held to once an hour
(`docs/always-on-spec.md` 6.3).

It leaves the chat for the person, marked unread, when:

- **The goal is paused, met or blocked.** There's nothing to take up.
- **The last thing in the chat is the person's own message.** It may not have
  reached the agent, and sending something else would talk over it. A message
  from another chat that the agent took is no reason to stop.
- **A usage limit is being waited out.** That wait has its own Continue. Once
  the agent has worked since the limit, it isn't.
- **Ri already did this in the last hour**, unless Update now is what ended it.
  The work itself may be what brings the computer down.

A restart while the agent waited for an answer to a question takes the work up
too, and the agent asks again.

Two gaps. A chat that runs on a connected device isn't picked up, since its
agent may still be working there. And Codex cut off by a crash in the second or
two between two turns looks finished, so that goal waits for Resume.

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
| Taking the work up after a restart | `src/lib/goals/after-restart.ts` |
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
