# First run: the setup card

A new home has no setup wizard and no scripted conversation. It opens straight on the dashboard,
and its main chat shows one card with everything there is to set up: what Ri needs is already
filled in from the computer, what's optional is one click away, and **Start** works right away.

Built 2026-12-29, replacing the question-by-question conversation of 2026-10-01. Code:
`src/components/chat/onboarding/` (the card in `setup-card.tsx`, one file per line, what happens
after Start in `setup-done.tsx`, what's going on in `setup-store.ts`), the shared identity editor
in `src/components/coordinator/`, and the choice of AI tool in `src/components/onboarding/`.

## Why a card

The conversation asked up to nine things one at a time, each after a typing beat, with no sign of
how many were left. It felt slow, and most of its questions had an answer on the computer already.
A card shows the whole of it at once, so a person sees that there's little to do and can do any of
it in any order. Nothing waits for anything else, and nothing is asked that can be looked up.

It stays in the chat because the chat is what they'll use. The card is the main chat's empty state,
the message box is under it, and once Start is pressed the same chat asks for the first task.

## The lines

| Line | Filled in with | Opens to | Saves |
|---|---|---|---|
| Runs on | The AI tool that's signed in on a plan and answered a real request | The same editor as Settings' Default model. With nothing ready: which plan they have, then that tool's own setup | The home's default tool, model and effort |
| Projects | Every active project on this computer, from the chats Claude Code, Codex and OpenCode kept | The list, with the rest of the folders | On Start: one agent per project, with all its chats |
| You | Their first name, from git or the computer's account | It's a field | `user_state.name` |
| Phone | Whether one is paired | The code to scan, after an address for this computer if it has none. Once it's in, the home screen | The address, and a device once the phone signs in |
| Voice | Whether there's a model | English or 25 languages | The model, downloaded in the background |
| Apps | What's connected | Popular apps and a search over all of them | Connections, through Settings |
| Personalize | Ri's name and face | The shared identity editor | `coordinatorName` and the look |

The last four sit under "Optional, now or any time". There are seven and there shouldn't be more: a
new thing to set up goes in Settings, and earns a line here only by replacing one.

Only **Runs on** is needed. One line opens at a time. Every line is a setting, saved as it's chosen,
so there's nothing to submit. Areas, what you're working on and a first agent aren't asked any more:
Ri learns them from use, and projects bring their agents.

### Runs on

`use-harness-check.ts` starts as the card opens: every tool's sign-in at once, then one short real
request to each tool Ri can set up without asking, in order, until one answers (`autoHarness`: Codex
on a subscription, then Claude Code on a subscription or Bedrock). One that's signed in but doesn't
answer never holds up the next. An unknown status or a local credential file can't prove a
subscription. The server checks again before it runs the request, and the last report has to qualify
too. The result is cached for the page's life. A home that already has a default keeps it.

When none is ready the line opens by itself, Start is off and **Look around first** puts the card
away for this visit. `harness-sign-in.tsx` then shows only the step the tool is at: install it, sign
in, agree to pay per use when an API key is the only way in, and the test request. It looks again
every few seconds, so an install or a sign-in done in a terminal is noticed, and a tool with a
default model is used the moment it answers. Cursor, OpenCode and Antigravity need a model picked
first. Nothing billed to a key is ever sent before the person ticks that they agree. OpenCode on the providers
connected in it asks the same, since it can't say which of them bill per use (`setup-auth.ts`). Claude Code on Bedrock
is the exception: someone who pointed it at their AWS account chose how it's billed, so it counts as signed in.

A chat's tool, model and effort are fixed when it's made, and a new home's first chat is made before
any tool is known. So saving the tool starts the empty chat over on it (`useApplyHarness`). The card is
redrawn from nothing in the new chat, which is why its state lives in `setup-store.ts` and not in the
components. What was typed in the message box goes along, and so does the cursor in the name field.

The home has the last word on whether that chat is empty (`ifEmpty` on `startNewMainChat`), because someone may have
written in it from another window. Then it stays as it is. If the chat can't be moved for any other reason, the line
says so and Start stays off, even though the tool is saved: the first message would go to a tool that may not work.

Two faults in the test request kept a working Codex out, both fixed with the card: `codex exec` refuses
a folder that isn't a git repository (`ONE_SHOT_ARGS` in `src/lib/harness/one-shot-args.ts`), and agentex
took a sign-in line logged by one of the person's MCP servers for Codex's own (`patches/README.md`).

### Projects

`setupProjects` (`project-selection.ts`) ticks a folder used in the last 30 days with 3 or more chats.
There's no limit on how many, since a cap would be a guess about which of someone's projects matter.
Git isn't needed. The rest are in the list, unticked, with Select all, Select none and Add a folder.

Two things keep the list to real projects (`src/lib/import/project-folder.ts`):

- **A worktree counts as its repository.** Its chats go to the repository's agent, and each chat stays in
  the folder it ran in. On a computer where agents work in worktrees this is the difference between
  12 agents and 86. A worktree that already has an agent keeps it. That includes worktrees another Ri made of a
  repository here: they're work on that repository, wherever they're kept. Archiving a chat never removes a worktree
  it was brought in from (`removesWorktreeOnArchive` in `src/lib/sessions/dispatch.ts`).
- **Folders that aren't projects are never offered:** the home folder and what's above it, Downloads,
  temporary folders, and any Ri home with everything in it. Settings, Imports still lists them.

Start hands the ticked folders to `import-runner.ts` and moves on. The newest chat of each project comes
in first, so every agent is there within seconds with its latest work. The home counts
(`src/lib/import/progress.ts`, `imports.progress`), so a page that's reloaded picks the count up again. One
reloaded while the projects are still being looked for looks again (`useResumeImport`). An import that lost some says
how many chats couldn't come in, with **Try again**, which skips what's already in.

Start is what brings the ticked ones in, so once it's pressed the line has no list to tick. It says what came in, and
**Add more** opens Settings, Imports.

### Phone

With an https address the code comes up at once. Without one, one button signs this computer in to Beamd,
opens an address and keeps it on, and the code follows by itself. **Only on this Wi-Fi** pairs over the
local address, and says that the microphone and notifications won't work there. **Use my own address** opens
the address in Settings, Devices.

The code is a pairing link (docs/homes-build.md, "Pairing links work once"). It works once, for 30 minutes, and the
phone is a device here only after it signs in, so a code nobody opened leaves nothing to clean up. It's kept while
the page is open, so closing the line or pressing Start doesn't spoil one about to be scanned, and never stored.
`usePairingLink` says what became of it, for this card and for Settings: used, and the code comes down for good and the
home screen steps take its place, or run out, and one click makes a new one. **Make another link** is for the app on an iPhone's home
screen, which keeps its own sign-in. It adds a key to the phone that's already here.

On a phone the line is about the home screen instead.

### Voice

The same models and rules as the card behind the microphone (`voice-models.ts`, docs/voice.md). Looking
costs nothing. A download starts only when they click it, and carries on after Start.

## After Start

Start saves the name, starts the import and records that the home is set up. If it's
pressed while the AI tool is still being checked, it waits for that and goes on by itself.

The card folds to one line that says what's still going on ("12 projects, 140 of 397 chats in, voice ready"),
with **Change** to open it again and **Try again** when some of it didn't come in. Under it is one question, "What's one thing you need to get done?", and the
starters. What a person came for is their own work, so that's where first run ends. The starters depend on
one thing, whether this Ri has a task yet (`useAppMainChatIntro` in `src/components/chat/main-chat-intro.tsx`):

- **No tasks yet:** Capture your first task is the primary starter. It puts "Add my first task: " in the
  message box for the person to finish (`FIRST_TASK_PROMPT`, `src/lib/coordinator/first-task.ts`). The
  coordinator's brief names that prompt, so the reply is one task made with `create_task` from their words
  and its `[[task:UUID]]` chip, which opens it.
- **Otherwise:** the usual starters, which read the plate, the agents and the stream.

The Deck beside the chat says "Your day goes here" until there's a task, and the first few tasks start today's
deck without a model planning it (`src/lib/deck/first-deck.ts`).

## When it shows

`MainChatOnboarding` is every empty main chat's empty state. It shows, from fresh user state (another window may
have finished setup since it was cached):

- **The card**, for a home with neither `coordinator_introduced_at` nor `onboarded_at`.
- **The folded line and the question**, in the chat Start was pressed in, until that chat is used.
- **The usual intro**, in every other empty chat.

Writing in the chat instead of pressing Start is fine. It leaves setup open, and the next empty main chat offers the
card again with everything already chosen still filled in.

Ri's skills go into every tool's skill folder as a new home opens, before one is picked (docs/skills.md).

## What's kept, and where

- **On the home:** only that it's set up. `onboarding.finish` fills in `coordinator_introduced_at` and
  `onboarded_at` if they're empty. Every choice is the setting it is. `onboarded_at` is what `describeHomeUse`
  reads, so `ri connect` can still set aside a home someone started by mistake.
- **For the visit:** which line is open, the ticked folders, a name being typed and the chat Start was pressed in,
  in session storage, so coming back from a sign-in page or a reload changes nothing. So is that an import was asked
  for, until it's over.
- **Nowhere:** the phone's code.

`user_state.onboarding` held the old conversation's steps. Nothing reads or writes it. The column stays: it costs
nothing, and dropping it would only take away something an older version still reads.

## Decisions

- **Filled in beats asked.** Each line starts from what the computer knows and can be changed. Asking comes last.
- **Every active project, not a few.** The conversation ticked the latest three of eight. Any number would have been
  a guess, so the rule is what "working on" means and the list shows all of it.
- **Optional things are visible, not deferred.** Phone and voice are why some people stay, and one came last while
  the other was only in Settings. They're one click here, and none of them holds up Start.
- **Not stored as messages.** The card is drawn, not saved as chat events, so the harness's conversation starts clean.
- **One editor everywhere.** The identity editor, the model editor, the voice models and the pairing calls are the ones
  Settings uses.

Settings has a Get started checklist for what's left after this: `use-setup-checklist.ts`. It was removed on
2026-11-18, after a tester without the background spent a first evening trusting certificates to connect an agent Ri
already ran on, and came back on 2026-12-07 without that item. The main chat also offers each extra once, when what
the person says calls for it (`EXTRAS_SECTION` in `src/lib/coordinator/harness-surface.ts`), the heartbeat among
them (docs/heartbeat-spec.md §17).

## Tests

- `setup-card.browser.test.ts` runs the whole card in a real browser at 320, 390 and 1000 px against a made-up home.
- `harness-sign-in.browser.test.ts` covers getting a tool ready, and that nothing billed is sent before consent
  (`setup-auth.test.ts` has the rule).
- `project-selection`, `import-runner`, `setup-store` and `setup-done` have unit tests, as do
  `src/lib/import/project-folder` and `progress`. `external-agents.worktrees.test.ts` imports from real worktrees.
- `src/lib/harness/codex-signed-in.test.ts` guards the Codex fix.
