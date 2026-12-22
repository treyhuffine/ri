# Watching a pull request

A person says "watch this PR, fix failing checks and tell me when it's ready", or "merge it once it's green", and leaves. Ri keeps track of it from there. The agent doesn't poll or schedule itself, and the person doesn't come back to find that nothing happened.

## Rules

1. **A watch ends when its outcome is true, not when a message is delivered.** For "tell me when it's ready" that is the person having been told. For "merge it" that is GitHub saying it's merged. If the agent gets a message and its turn ends with the outcome still not reached, it gets one more, and then the person hears plainly that it's stuck. Before this, a chat could be told once that checks had passed, end its turn, and leave the pull request open with nobody the wiser.
2. **Every message to the agent quotes the person's own message.** The watch stores the id of the chat event where they asked, not what an agent said they asked. The message says that it allows nothing by itself.
3. **The agent runs only when there is work.** Ri tells the person that it's ready, merged, closed or waiting on someone, through the chat and their notifications. No turn is spent on that.

## How it works

One table (`pull_request_watches`), one pure function (`decide.ts`), one timer (`service.ts`) and three actions (`watch_pull_request`, `stop_watching_pull_request`, `list_pull_request_watches`). Everything is in `src/lib/github/watch/`, except the actions.

Every five seconds the timer picks the watches that are due and reads each pull request once, however many chats watch it. `decide` takes the watch, that read and what the chat is doing, and answers with the new state and at most one act: message the agent, tell the person or end. The state and the message are written in one transaction.

**It decides from where the pull request stands, not from what happened.** There is no list of events to replay. A restart, a missed read or things happening in any order all lead to the same place on the next read.

**No message waits.** A message is only made when the chat is free, from the read just made. The delivery asks once more right before it sends (`pullWatchMessageGoes`). If the read is over a minute old or the chat has started something else, the message is taken back and the watch reads GitHub again once the chat is free. So nothing said about an old commit can sit in a busy chat, behind a Hold or across a restart, and there's no separate step to check a delayed message.

**A new push starts over.** What was said and asked was about the commit before it. The number of messages the agent has had is the exception, so pushing can't extend it.

### Where a pull request stands

`readStage` puts each read into one stage.

- Required checks decide if the repository has them. Otherwise every check does.
- Nothing unread or unfinished counts as a pass. A commit with no checks after 15 minutes is something the person hears about, never "ready".
- "Ready" also needs GitHub to say it can merge. Drafts, missing reviews, requested changes and workflows held for approval are reported as waiting on a person.
- A failure waits up to five minutes for the other checks, so the agent gets them together.
- Each time the base branch moves, GitHub works out again whether the pull request merges, and answers `UNKNOWN` meanwhile. What it last said about that commit stands until it has: an open question still waits for its answer, a Stop still counts, and the chat still says it needs a review. The agent isn't messaged about it again until GitHub has answered. `UNKNOWN` never counts as a pass.
- When one check has run for two hours, the person hears once which one. Each run is timed on its own, so a long pipeline that moves from one check to the next is fine. The same goes for GitHub not saying where the pull request stands at all. It may be a check that never finishes, and nothing else would say so. The watch goes on.

### Limits

The agent hears the same thing at most twice and gets at most six messages from one watch. The answer that starts a watch says where the pull request stands, so that's the first time. Asking again with the same message carries the count over. After a turn ends, GitHub gets 30 seconds to show what it did, or 15 minutes if the agent had this one and left a command running, like its tests.

A chat waiting out a usage limit is busy until the limit resets, so a message isn't spent on a turn that can't run.

What the agent has stays with it while a check runs again or starts late on the same commit. Only a new commit or a different result is news.

Ri never calls the agent stuck while its chat is busy, since it may be on it right then.

If the agent asks the person something about it, Ri waits for the answer. The question is the chat's status line, so a later turn that ends without asking again means it isn't waiting any more, as everywhere in Ri. Once they've answered, the agent is held to the job again. A question from before the agent had this one is about something else, so it doesn't hold anything up.

If a person presses Stop, Ri doesn't start the agent on the same thing again, since that may be what they stopped. The turn could also have been about something else while the merge or a fix was still to come, so Ri says once, in the chat, where the pull request stands and that it's with them. A message still on its way is taken back, also one waiting for another computer to pick it up. This covers a check that has already failed while others still run: Ri would only send that once they're done, but an agent in its turn fixes it right away, so it can be what they stopped. A new commit or a new failure starts over. So does asking again: once Ri has left something with the person, a repeated request is a new watch, not the one that has gone quiet.

### When GitHub can't be read

That says nothing about the pull request, so nothing about it changes.

| What happened | What Ri does |
| --- | --- |
| A network error or a rate limit | Waits longer each time, up to 15 minutes. The person hears after an hour. |
| GitHub CLI is signed out | Tells the person after the second try and keeps trying. |
| The pull request can't be found three times | Tells the person and ends the watch. |

### Whose words count

`askingMessage` finds the person's message. It has to be one they wrote in this chat, or in the chat that handed this one its work, and before it was handed over. Messages from other chats, schedules and Ri itself never count. With no such message, the watch doesn't start.

This keeps an agent from putting words in the person's mouth. It doesn't stop an agent that can already merge from merging. The chat's permission mode does that.

## Decisions

- **GitHub's auto-merge is not a substitute.** It merges at once where a repository has no required checks, and it can't fix or tell anyone anything. When someone has turned it on, the watch leaves the merge to it.
- **The watch belongs to a chat.** Archiving the chat ends it.
- **Notes to the person use the chat.** They show as a line from Ri, set the chat's status line and mark it unread. The agent gets the newest one beside the person's next message.
- **The status line is shared with the agent.** One a watch wrote carries its id (`ChatTurnStatus.watchId`). So a watch never mistakes its own line for the agent's question, never writes over a question the agent is waiting on, and takes its line back once it no longer holds. If the pull request comes back to something the person was already told, the line returns without a new note.
- **A turn the watch started doesn't ping when it ends, because the watch says how it turned out.** If the agent merges and then ends the watch itself, the turn pings like any other.
- **A message taken back isn't a failure.** Its run is cancelled (`finishRun`), so it neither pings nor shows as failed.
- **Send now isn't Stop.** On a harness that takes one message at a time, sending a queued message ends the turn first. That says nothing about the pull request, so the watch carries on.
- **Ri reads the first 100 checks of a commit.** With more than that, it only calls the pull request ready if GitHub says every check passed. If one of the others failed, the person only hears after two hours that it's still waiting. Big public projects get there, and reading the other pages is the fix if it ever matters here.
- **Left out on purpose:** review comments, merge queues, news about optional checks, stacked pull requests, a screen for managing watches and hosts other than GitHub.

The rules for required checks, late checks and approval holds come from the pull request watch in T3 Code (MIT). The code is Ri's own.

## Tests

`decide.test.ts` covers the rules one by one and in 400 random orders. `service.test.ts` runs the whole path on a real database and delivery with a pretend GitHub and agent, also in random orders of pushes, results, stops, restarts and busy chats.
