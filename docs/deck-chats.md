# Chats on the deck, and what rests

**Status:** two parts. Resting is on for everyone. Chats on the deck show only with Home's three tabs on ([home-tabs.md](home-tabs.md)), a trial that's off by default.

## Why

The deck is meant to be the one place that says what to do next. Two things kept it from being that.

- **It opened on the same things every morning.** The planner puts anything overdue first and carries what wasn't done, so a task its owner had no intention of doing this week led the deck every day, above Deadlines already saying the same thing. A list that never changes stops being read.
- **It left out most of the work.** With many agents going, what only you can do is mostly answering them. The deck knew about tasks alone, so there were two lists to go through (the deck, then Board or Unread), and deciding which came first was left to you.

So the deck lets go of what you keep passing over, and ranks chats that need you among your tasks, in one order.

## What rests

`src/lib/deck/rest.ts`. Something you've seen on three decks in a row (`REST_AFTER_DECKS`) with nothing done to it rests for a week (`REST_DAYS`) from the last of them. It isn't gone: a task stays in your lists and, if it's late, in Deadlines, and a chat stays on Board. After a week it can come back, and gets three more decks.

**Seen is what counts.** The morning refresh makes a deck every day, whether anyone is there or not, so counting decks alone took everything off someone who was away for a weekend. Each deck keeps what the person has had in front of them (`decks.shown`). The page notes a card once it's drawn, in sight, and somebody moves, types, or scrolls (`useShown`), so a deck on a screen left on all night isn't seen. A day whose deck nobody saw doesn't count either way, unless it no longer had the item, which ends the run. It also follows that **Not today** is passing something over: it was seen, and the note outlives its place on the deck. Reading only what was left on each deck, it did the opposite, and what you put off every morning came back every morning. Every version of a day's deck is one deck.

Decks from before this have nothing in `shown`, so the count starts at the update.

It stays on when:

- it's due today or in the next seven days (late ones do rest: they're in Deadlines above)
- it repeats on its own schedule
- it, or one of its subtasks, has been worked on (`updated_at`), which starts its count again: only decks made after that count
- you added it to the deck yourself, on any of those days or today. Moving it by hand doesn't count, so far
- fewer than seven tasks would be left to choose from. A short list has nothing better to show, so the ones that have rested longest come back early, as many as it takes

The day a task starts its rest, More options lists it with the reason, "On the deck 3 days in a row without a start, so it rests until Jan 6.", once. A chat rests the same way, by what it asked: a new ask from the same chat is something new.

The alternative was telling the planner to stop repeating itself. Its rules already say not to push what's been put off often. They also say overdue goes on top and that being old is no reason to drop something, and those won every morning. Three decks and a week is a rule you can predict and a test can hold.

## Chats among the tasks

### On the server

- **What's asked.** `openAsks()` (`asks.ts`) is Board's Needs you by the same rule (`askingTab`), without the ones whose pull requests are all merged or closed, which may have nothing left to answer. An agent stopped mid-turn on a question isn't one: it has no line to rank yet, and Board has those first.
- **Ranking.** The planner gets them in a section of their own and answers with one list. A chat's ID starts with `chat:` there. The question for each thing, chat or task, is what stays stuck if it waits until tomorrow. Up to seven chats come on top of the three to seven tasks and never replace one. The planner names a chat nowhere else: it leaves the deck when it's answered, and the framing stays.
- **Saved as** `{ chatId, rationale, askedAt, source }` in `decks.items`, beside `{ taskId, ... }`. `isDeckChat` tells them apart and `deckTasks` leaves them out (`entries.ts`). `items` is JSON, so only `shown` needed a migration, one new column. A deck can be made without the chats, if reading them fails.
- **Everything else that rewrites a deck keeps them:** adding a task by hand, a calendar that filled up (which never moves a chat off, since an answer needs no room), and an outside agent's change, which only ever sees the tasks (`withChatsKept`).

### On screen

`src/components/deck/deck-with-chats.tsx`, only when `homeTabs` is on.

- **A row like the tasks around it:** the words, who asks and how big it is ("Fieldnote iOS asks", Quick, Few min, Long), and why it's there. It's Board's own card (`WorkCard` with `deck`), so Reply, the agent's options, and Done are the same ones, and what you typed on one is there on the other. It had Board's layout at first, with the agent above the words, which made two kinds of list out of one.
- **Drawn from the chat as it is now.** A chat that's answered, here or anywhere, leaves. One answered here says "Sent. It's on it." for a moment first. If it asks something new, the card shows the new ask without the old reason.
- **A click opens the chat's page**, and Back returns to the deck. Point at it for Reply, Done, Not today, and Archive. Not today takes it off the deck and leaves it on Board. Drag it like a task.
- **"3 more chats need you"** under the stack goes to Board. The deck shows what's worth answering today, and says so when that isn't all.
- **Filters:** area is the agent's area, an ask that takes a real decision counts as Deep and the rest as Light, and **Due today** leaves chats out, since they have no date.

With the trial off, and on a phone, the deck draws its tasks alone and saves keep the chats in their places.

### Your main chat

It reads and orders the same list. `get_deck` has the chats still asking among the tasks, `list_executions` says which chats need you and what for (`needsYou`), and `update_deck` takes both, in one order. A chat it adds has to be waiting on you. So "put the pricing question first" and "I only have an hour" work on everything you have to do.

## Judging it

| What | Where it is | Better is |
| --- | --- | --- |
| Days something on the deck got done | Tasks completed the day they were on it, and messages with `raw.sentFrom` of `deck_card` | More |
| How often the same thing leads | The first three items of each day's deck, over two weeks | Less |
| How long asks wait | As for Board ([home-tabs.md](home-tabs.md#judging-it)) | Shorter |
| Things that rested and were missed | Tasks done, or asks answered, during their week off | Few. Many means a week is too long |

The order is made once, in the morning or when you ask for a new deck. A question asked later only adds to the count under the stack and on Board's tab. If those turn out to be the urgent ones, rank them in as they come.

If chats are always answered on Board and never from here, take them off the deck and let the row under the stack say how many are waiting.

## Removing it

- **Resting:** `rest.ts`, its use in `generate-deck.ts`, `listPastDecks`, and what fills `shown` (`use-shown.ts`, `deck/[id]/shown.ts`). The column can stay.
- **Chats:** `deck-with-chats.tsx`, `asks.ts`, the `asks` part of `deck-generation.ts` and `generate-deck.ts`, and `deck` on `WorkCard`. Keep `entries.ts` for as long as saved decks have chats in them.

## Tests

- `src/lib/deck/rest.test.ts`: when something rests, what doesn't, and when it comes back
- `src/lib/server/operations/deck/[id]/shown.test.ts`: what's kept of what was seen
- `src/lib/ai/generate-deck.chats.test.ts`: what the planner is told, what it may put on the deck, resting tasks and asks, and a deck made without the chats
- `src/lib/deck/quick-add.test.ts`, `reconcile-external.test.ts`, `src/lib/actions/registry.oversight.test.ts`: the chats stay put when something else changes the deck, and what outside agents see
- `src/components/deck/deck-with-chats.browser.test.tsx`: the deck in a real browser: one order, answering, a new ask while you answer the last, what counts as shown, Not today, filters, the way to Board, and tasks alone with the trial off
