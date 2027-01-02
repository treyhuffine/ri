---
title: Chats
description: A chat is one piece of work an agent does for you, and it tells you where it stands so you only check the ones that need you.
---

A chat is one piece of work you hand to an [agent](/docs/concepts/agents): fix this bug, research that, draft the launch post. It runs on a harness, like Claude Code or Codex, with the model you pick. You can run as many chats at once as you like, across all your agents, and they keep going when you close the window.

## Start a chat

To continue a saved Codex chat, reopen it and send your next message in the same tab. Ri can resume even a long chat without loading every turn again.

Click **New chat** on an agent, or on its row in the rail. Describe the work, in writing or [with your voice](/docs/guides/voice), attach any files, and click **Start**. [Your first agent and chat](/docs/getting-started/first-agent) walks through it.

In a narrow window, **New chat** slides up from the bottom and fills most of the screen. The **+** inside the message box adds files and references. **Browse** opens a drawer to start from a task, PR, branch, or existing chat, and the microphone beside it lets you say the work instead of typing it. Agent, model, branch, and computer choices also open in a separate drawer with room to scroll. On a touch screen, tap search when you want to filter a list. Close the picker to return to your draft. The model, **Open**, and **Start** share one row above the keyboard. **Open** creates the chat without sending your message yet.

- **Harness and model.** The menu beside the message picks both. Your default comes from **Settings**, under **Models**. You can change the model in a running chat on Claude Code, Codex, and OpenCode. Switching to another harness starts a new chat.
- **Worktree or Live.** In a git repo, **Worktree** gives the chat its own copy of the project on its own branch, so chats never step on each other. **Live** works in the agent's own folder. In a folder that isn't a git repo, chats work in the folder.
- **Run on.** If you run agents on more than one computer, pick where this chat runs. See [Your phone and other devices](/docs/getting-started/devices).

Pick a PR when starting a chat to keep it one click away in the top bar. In **Worktree**, the chat starts from the PR's code. In **Live**, one attached PR links to the chat while it works in the folder as it stands. Attaching several PRs in Live leaves the choice to you. You can link or unlink a PR in the chat's three-dot menu under **Link PR**. Use a PR number or its GitHub URL.

Open [Code review](/docs/guides/code-review) to find GitHub pull requests across agents, read changes beside your chat, and comment on GitHub. Choose **Add to chat** to put the pull request in your draft and ask the current agent privately.

If a chat mentions `#123`, `PR 123`, `pr #123`, or a GitHub PR link, Ri checks whether it names a PR in the agent's repository. The chat's three-dot menu then lists it under **Mentioned in this chat**, with its title and repository. Choose **Link PR** or **Dismiss**. It never changes an existing link. Dismissed suggestions stay hidden for that chat's work on this browser. Suggestions use recent messages, so you do not have to search through old history.

**New chat** keeps what you've written when you close it or pick another agent. Each task and pull request you start from has its own draft, so words for one never end up with another.

If a chat can't start, because your connection dropped or its computer isn't reachable, Ri says why and keeps your message. Click **Open New chat**, or open it the same way as before, and everything is as you left it: your words, files, agent, and what the chat starts from. Starting it again unchanged never makes a second chat, even if the first one went through and only the answer got lost. If the chat started and only the message didn't go, the message is in that chat's box, ready to send again.

## Where worktrees live

A worktree is a full copy of the project, and installing and building in it adds more, so worktrees can take a lot of space. Ri keeps them in its own folder unless you choose another.

- **For every agent:** on the computer that runs your Ri, set **Worktrees folder** in **Settings**, under **This computer**. A fast external drive works well. Each agent gets its own folder inside it.
- **For one agent:** set **Worktree root** in the agent's **Setup**, under **Git**. It comes before the folder in Settings.

Chats that already have a worktree keep it where it is. Your other devices keep their chats' worktrees in Ri's own folder on that device.

If the worktrees folder is on a drive that isn't connected, new chats won't start, and they say why. Connect the drive or choose another folder. Chats already on that drive can't take messages until it's back, then carry on where they were. The same goes for an agent's own Worktree root. If the folder was removed, press **Save** in Settings and Ri makes it again.

An archived chat reopens on its own branch. If its drive isn't connected and you've chosen another folder since, it opens there. A chat you archived while its drive was away waits for that drive, because its work is still on it.

## Work in parallel

Ask a chat to start another conversation on the same work. They share the folder, branch, and device, and can run at the same time. Your current conversation stays open. Give the new conversation a brief of its own. Its result comes back to the chat that started it.

## Chats started by other chats

Your main chat and your chats can hand work to another agent. Each hand-off starts a new chat there, and its answer comes back to the chat that asked. Ri shows you where each one came from and keeps you from reading the same result twice.

- **The mark.** A chat another chat started has a small corner arrow before its title. Point at it to see which chat started it. In the chat itself, click the arrow to go back. The three-dot menu has the same link, with that chat's name.
- **In Recent and the rail.** Started chats sit under the chat that started them. Click the parent's name to open it. The small chevron beside the count shows or folds its started chats. Each child opens its own chat. An agent's messages button opens this grouped list too. On your phone, expand an agent to see it. Your browser remembers which groups you opened. A group reveals the chat on screen, and you can still fold it with its chevron. A parent outside the current list leaves its children as separate rows with the corner arrow.
- **In the top bar and on the Board.** Each chat stays in the list for its own state. When two or more from the same chat land in one list, they stack under their parent's name. Click the name to open the parent, or the separate chevron to show or fold its children. The phone's Unread and Working lists work the same way. **Needs approval** never stacks, since each one needs your decision.
- **Not unread twice.** Once a started chat's answer goes back, it leaves **Unread** and **Waiting response**, because the chat that asked already has it. It comes back the moment it needs your approval, works again, or you write in it. After you write in one, it reads like any other chat. **Mark as unread** still brings one back.

A chat that started others gets **Started chats** in its Tools, and an agent's main chat gets a **Started chats** tab. It lists every chat it started: the ones waiting on you first, then the ones working, then the rest, each with where it stands. **Archive finished** archives the ones that returned or stopped and that you never wrote in.

Archiving a chat archives its finished started chats with it, the ones you never wrote in. One that's still working, waits on you, or has files it never committed stays open, and the message after archiving names it.

## Beside the chat

Next to the conversation, a panel shows what the chat is working with:

| Tab | What it shows |
| --- | --- |
| **Run** | The project's app process: start, stop, or restart it, and see its output. |
| **Preview** | The app running, in a browser view. |
| **Artifacts** | Files the chat made for you, and files in your messages. When a chat has more than one tab, choose **This chat** or **All chats**. |
| **Changes** | Everything it changed so far, file by file. |
| **Files** | The folder it works in. |

**Code review** is available in your personal Home. **[Browser](/docs/guides/browser)** shows the page the chat's agent is on, and you can take over. **Results**, **Notes & tasks**, and **Scratchpad** are in the panel's More menu, with **Started chats** once the chat has started one. The [scratchpad](/docs/concepts/scratchpad) is the same in every tab of the chat. Results lists the work this chat has [handed off to you](/docs/concepts/chats#when-a-chat-finishes-work), so you can read it without leaving the chat. **Terminal** (Ctrl and backtick) opens a shell in the chat's folder, and **Tools** (Ctrl and period) shows or hides the panel.

## On your phone

Phones have less room, so a chat keeps the conversation in focus with one top bar, one row of status pills, and a compact message box:

- **Switch chats from the title.** Tap the chat's title at the top to switch between open tabs, reopen earlier chats, or start a new chat in the same folder. With several tabs open, the line under the title names the one you're in.
- **Tools and results.** Tap **Tools** to open Run, Preview, Artifacts, Changes, Files, **Browser**, Notes & tasks, Scratchpad, and **Results** in a sheet.
- **One row for status.** Git changes, **Up next**, active collaboration with other chats, and linked tasks all sit in one scrollable row of pills above the message box. Tap any pill to see details or act on it. Questions, permission prompts, and send approvals still open right above the box so you never miss one.
- **More room while typing.** While the keyboard is up, Progress, the status pills, and the bottom bar step aside so you can read the conversation you're answering. When you close the keyboard, Progress returns as you left it, expanded or folded. The microphone sets itself up the first time you tap it. If voice can't work here, the crossed-out microphone tells you why. See [Voice](/docs/guides/voice).

## Knowing where it stands

A chat can have several tabs, each its own conversation in the same folder. On a computer, each tab shows what it's doing: an amber pulse while it waits on your answer, a green pulse while it works, and a blue ring while something it started keeps running. The bar at the top speaks for the whole chat, so it only speaks up when something is true for every tab, like the chat still setting up or its computer going offline. On a phone there are no tabs, so the line under the title says what the chat is doing. Once a turn is done, the time under its last message tells you how long ago that was.

While a chat works, it writes you short notes as it goes: what it found and what it will do next. The notes stay in the conversation after the turn ends, and the steps between them fold into one line you can open. Click a file the chat read to look at it, beside the chat or large. Click a file it changed to see the change in **Files**.

Under each turn, a line lists the files that changed while the agent worked. Open it to read the changes or to [put the files back](/docs/guides/turn-changes) to how they were before that turn.

When a chat ends a turn, it writes one line under its title: what it did and what, if anything, it needs from you. A chip says how much of your time that takes: **Quick for you**, **Few min for you**, or **Needs your time**. Sending it a new message clears the line. Status lines are a trial and on by default. Turn them off in **Settings**, under **General**.

The top bar sorts your chats so you can see at a glance what needs you: **Needs approval**, **Unread**, **Waiting response**, and **Working**. **Board**, under **Agent Activity**, shows the same lists larger. In both, a chat shows the line its agent left when it stopped and how much of your time it needs. A chat counts as read once you engage with it or leave it.

### Answer your agents from Home

When several agents have come back to you, going to each chat and back takes longer than the answers do. Home can show them all on one board instead. This is a trial for computers and tablets, and it starts off. To try it, open **Settings**, then **General**, and turn on **Three tabs**. The choice belongs to the browser or app you set it in, and turning it off puts Home back as it was.

Home then has three tabs at the top of the page, and Ri opens on the one you used last:

- **Coordinator:** your main chat, with the [deck](/docs/concepts/deck#chats-that-need-you) beside it. The chats worth answering today are on it, in one order with your tasks.
- **Board:** what your agents need from you. It's here instead of in the rail. The number on the tab is how many are waiting. In a chat, the number is beside your main agent at the top of the rail, and a click there takes you to Board. Each agent in the rail shows its own part of that number.
- **My stuff:** two panels side by side, each with tabs for your tasks, notes, stream, and [areas](/docs/concepts/tasks-and-notes#areas). To write, choose **Editor** at the right, which opens [Notes & tasks](/docs/concepts/tasks-and-notes) right there, with a tab for each one you open. It's here instead of in the rail. **Lists** brings the panels back.

**Board** has three columns. **Needs you** holds questions an agent is stopped on and anything a chat asked for when it finished, with the quick ones first. **Finished** holds new replies that ask nothing. **Working** shows who's in the middle of something. Each card says what the chat needs, how much of your time it takes, and what your answer unblocks. **Paused** means the agent can't go on until you answer. Anything under **Needs you** stays until you answer it or mark it done, and after a day its card says how long it has waited.

To clear one project at a time, choose its agent from **All agents** at the right of the tabs. The list says how many of each agent's chats need you. The number on the tab still counts everyone's, so you can see when others are waiting.

Click a card and its chat slides over the board. Once you answer, the next one comes up, and after the last you're back at the board. The arrows at the top move through the column without answering. **Full view** opens the chat by itself, and Back returns you to the board where you were. Back again closes the chat.

Cards move as your chats do. Answer one and it goes over to **Working** once its agent starts. When an agent finishes, its card comes back to **Finished** or **Needs you**.

With a mouse, point at a card for a shorter way:

- **Reply** answers right there. If the agent gave you choices, they're buttons.
- **Done** takes it off **Needs you** without sending a message, for something you already did. When the pull requests a chat asked about are merged, its card says so and shows the button.
- **Archive** puts the chat away, with **Undo** for a few seconds.

In the rail, the top bar, and Board, each chat counts once, however many tabs it has. Its dot shows what it most needs from you: a question in any tab first, then a new reply, then work going on. A new reply while another tab works is an amber dot with a green ring. Open the chat from any list and you land on the tab that needs you. The line on its row is what that tab's agent said. When several tabs have new replies, one that asks for something comes before one that only reports. Reading one tab leaves the others unread, and the tabs show which ones are left. **Mark as read** on a chat's row clears all its tabs.

Older chats step aside after **1 week without activity** by default, including unread chats and chats waiting for your response. They stay saved. A chat stays put while any of its tabs is working or has recent activity. In a top bar popover or **Board**, under **Agent Activity**, **Show older** brings them back into the list. The button shows how many are hidden, and the line beside it says why. **Hide older** returns to recent chats. Even a top bar list with no recent chats opens when it has older ones. Expanding a popover into Board keeps older chats visible if you showed them there, and reloading that Board keeps the choice.

Change the time in **Settings**, under **General**, **Inactive chats**, or choose **Never** to keep every chat in its list. Showing older chats does not change that setting. Opening a chat does not reset its activity timer. Sending it a message or new activity brings it back, and running work never goes inactive. You can also expand the **inactive** row in an agent's chat list.

**Recent** in the rail folds the same way. Choose **Show** at its foot to go back through all your chats, archived ones too, as far as the first. Older chats load as you scroll. Pick an agent at the top to see only its history.

A chat is **Working** while its agent is in a turn, and also while subagents it started are still going and it hasn't said it needs you. Its agent picks up when they report back, and you hear from it then. A chat that asked you something shows it needs you, even with work still going, so a question never hides behind Working.

A chat is unread when it has something new for you: a reply, or a subagent it left running reporting back. The chats your [schedules](/docs/concepts/schedules-and-heartbeat) start are the exception. They never count as unread, and their results wait under each schedule's **Recent runs**. Write in one and it's a chat like any other, so its next reply is unread. Commands it leaves running, like a test run or a dev server, don't mark it unread or keep it Working, and neither does anything its subagents start. Its reply once that work is done does. [Notifications](/docs/guides/notifications) says when a chat pings you.

Open an unread chat and a **New** line marks where you left off, so in a long chat you can start reading there. Your own last message sits above it. The line stays put while you're in the chat, even after you reply, and it's gone the next time you open the chat.

To change a chat's read state, keep it in the rail, or rename it, open the three-dot menu at the top of the chat. **Mark as read** or **Mark as unread** comes first, then **Pin to rail** or **Unpin from rail**, then **Rename**.

You don't have to name a chat. Your first message shows in gray where the title goes, cut short with "..." when it's long, so you can tell new chats apart right away. A moment later Ri replaces it with a real title. You can't rename the chat while that title is on its way. After that, choose **Rename** in the menu, or click the title on a computer.

## Work still going

When the agent shares a checklist, **Progress** opens with the steps expanded at the end of the conversation. It scrolls away as you read earlier messages. Select the down arrow to return to the latest activity.

A check marks a finished step, a dot marks the current step, and an empty circle marks one still to come. Select **Progress** to hide the steps or show them again.

The checklist lasts as long as the work does. It stays while the agent works, while it waits for your answer or approval, while subagents it started are running, and while a goal is paused or stuck. Answering, approving, or sending directions keeps the same checklist, folded if you folded it. When the agent finishes and needs nothing from you, the checklist clears. Your next request then shows only its own steps.

The dot can stay on the same step during a long wait. Check the chat’s status to see if it needs you. For a check-in scheduled in Ri, look in [Up next](/docs/concepts/chats#up-next) for the time and the message.

Subagents and commands the agent left running have their own rows. Those stay visible when you collapse Progress. Select one to see its details beside the chat. In Claude Code chats you can also stop a running command with **Stop**.

The blue cubes in the top bar count the subagents and background commands running across your chats. Select them to see which chats. The cubes disappear when the last one finishes.

Each subagent's steps also stay under the row that started it. A command the agent left running shows **in background**, **finished**, **failed**, or **stopped** on its row.

A handoff stays right under the message it goes with. If the agent then carries on by itself, such as when a subagent reports back, that work shows below it, and you can still answer the handoff.

## When a chat finishes work

A chat that finishes something you'll check, use, or decide on hands it off to you. The chat's last message tells you everything that matters: what it did or found, what that means, and what it needs from you. The handoff under it adds ways to open the work, check it, and act on it in a minute, without reading back through the chat. If that last message only points at the handoff, the handoff shows its own summary too:

- **Open it.** Buttons for the work itself. A link to an app on your Home's computer opens in [Browser](/docs/guides/browser) when you're on another device. The pull request shows its live checks, and a published package or document has its own button.
- **Open preview** starts the app when you open it, even after the chat has finished or Ri has stopped an idle preview. It opens in the chat's **Preview** tab, on the page the agent wants you to see, and shows the app as it is now in the chat's folder. From Results, it takes you to the chat. To open it on another device, set up remote previews first.
- **Open** on an HTML file shows the copy saved with the handoff, at full height beside the chat, so you can read it and keep talking. Choose **Large** at the top for more room. On a phone it opens large. A self-contained demo works without a running app or a public link. The download button saves the original file.
- Open **Agent checks** at the top to see what the agent checked, what it couldn't test, and details like the branch and commits. On a narrow screen, look for the check count. If the agent listed no checks, the button says **Details**.
- **Screenshots** you can open and page through with the arrow keys, and any files the chat made.
- **What the agent chose** lists decisions the agent made without asking and what they mean for you. Press **Change this** to start a reply about one.
- **For you to check** lists only the checks the agent can't make for you, like how something feels or a device it can't reach. Each says what you should see. If it doesn't match, press **Didn't work** to start a reply.
- **Your decision** shows a question and the options. The agent can mark one **Recommended**. Press an option to send that reply, or type your own in the message box. When there's just one next step, it gets a button at the bottom, like **Merge PR #81**.

Findings and research come the same way: the verdict first, then the calls behind it and how to confirm what matters. When the work changes, the chat hands it off again and the earlier handoff shrinks to one line.

To have another agent check the work, ask for it in the chat, like "have another agent review this". A separate agent reads the work against your request. It only looks. It never changes, merges, or ships anything. When it's done, its findings come back to the chat where you asked. That chat's agent checks them, then tells you what matters and what it would do about it. Say "and fix what it finds" when you ask, and it does that too.

The chat shows as working while the review runs, and as unread when there's something for you to read. If the review couldn't finish, the chat says why. If the reviewer needs permission for something, the chat waits on you like any other.

You can read the whole review yourself. Press **Read findings** where it came back, or on the handoff. Both say which agent, model, and effort Ri started the review with. To stop a review, press **Cancel** on the handoff. Archiving the chat or closing its tab stops it too.

To have every handoff from an agent reviewed, turn on **Review before handoff** in that agent's settings. Those findings wait on the handoff until you press **Ask to address it**, which starts a reply to the chat's agent. It's off by default, since each review takes time and uses your plan.

If a chat finishes work without a handoff, ask it for one in the chat. To find an earlier one, open **Results** in the chat's Tools. **Saved results** in search (⌘K or Ctrl+K) lists them from every chat. A handoff never merges, ships, or completes anything by itself.

Handoffs and reviews by another agent are on by default. Turn them off in **Settings**, under **General**.

## Questions and permissions

New chats start in **Auto**, the preferred mode unless you ask for another. Chats an agent starts inherit its mode, and agents are instructed to choose a different mode only when you request it. A read-only request belongs in the chat's instructions and does not require Ask mode. The mode control beside the message box lets you choose Auto, Ask, or another mode your harness supports. Ask, Edits, and Plan keep their labels visible on narrow screens.

A permission card comes from the chat's harness, such as Claude Code or Codex. Ri shows which harness is asking and the chat's current mode. Choose **Allow once** for that tool call, **Deny** to decline, or **Turn on Auto** to allow it and future tool calls in this chat. Auto takes effect while the chat continues, and stays on for its next turns. Assigned AI reviewers keep their inspection permissions.

A chat may also stop to ask you a question. Answer on its card. Until a question or permission is answered, that chat waits, and it shows under **Needs approval** and in your notifications. Your main chat can answer a question for you when your intent is clear, but only you can approve a permission or turn on Auto.

## Talking to a running chat

You can write to a chat while it's working, so you never have to hold the next step in your head. What you send waits in a queue above the message box. When the current turn finishes, the chat gets the first queued message as its next one, then the next, one turn at a time. The queue lives on your Home, so it keeps going after you close the window, and your phone shows the same queue.

Each queued message has three controls:

- **Send now** gives it to the chat straight away. On Claude Code and Codex the agent reads it at its next step, without stopping. On other harnesses the current turn stops first.
- **Edit** moves it back into the message box.
- **Delete** removes it.

To send a message now instead of queuing it, press ⌘Enter. The arrow beside the send button shows both choices and their keys.

A chat [working toward a goal](/docs/guides/harnesses) or in Persistent can go on for hours, so there Enter sends straight away. The arrow still has **Queue** when a message should wait.

If you stop a turn, a turn fails, or the agent can't go on with its goal without you, the queue waits for you rather than carrying on. Send one of its messages now, and the rest follow.

## Go back to an earlier message

Sometimes a chat takes a wrong turn, or you want to try a second idea without losing the first. You can go on from any earlier point in a new tab. The original chat stays exactly as it was.

- **Fork from here** is under each of the agent's replies. The new tab has the conversation up to that reply, and the agent remembers all of it. Write your next message and it goes on from there.
- **Edit** is under your own messages when you point at one. The message opens for changes right where it is, files included. **Send in new tab** sends your new version in a tab that has everything before that message. **Cancel** or Escape leaves it as it was.

Your files don't change unless you ask. If any changed after that point, Ri says so and offers to put them back: **Restore files first** under a message you're editing, or **Restore files to this point** in a new fork. Ri shows you what would go back first, and you can [undo it](/docs/guides/turn-changes#undo-a-restore). Both tabs share the same folder, so restored files are restored for the original chat too.

A line in the new tab links back to where it came from. You can fork a fork, and nothing uses your plan until you send a message.

Forking works in Claude Code, Codex, and OpenCode chats. The buttons don't show in Cursor and Antigravity chats, because those can't go back to an earlier point. You can't fork from:

- The turn the agent is still working on. Wait for it to finish, or stop it.
- A message you sent with **Send now** while Codex was working. Pick the reply before or after it.
- A part of the chat that ran on another computer. Move the work back there first, or pick a later message.
- A conversation the harness no longer has. Claude Code deletes ones you haven't used for 30 days.

## Send a message later

Sometimes a message is ready before it should go: check CI in an hour, write the weekly update on Monday morning. Write it now and pick the time, and your Home sends it then, as your own message, with any files you attached. Nothing needs to stay open.

Open the arrow beside the send button and choose **Send later**. On a phone, press and hold the send button instead, or open **+** and choose **Send later**. If you haven't written the message yet, the time waits for it: a strip on top of the message box says when it will go, and Enter sends it then. **Send later** in the **+** menu works the same way.

Pick a time from the list, or type one, like "4pm", "tomorrow 8am", or "in 2 hours". The message waits above the message box with its time. Click the time to move it, or use **Send now**, **Edit**, or **Delete** as with any queued message.

When its time comes, it goes as soon as the chat is free. It doesn't cut into a turn that's under way, unless the chat works toward a goal or in Persistent, and it doesn't wait on a stopped turn, since you chose its time. If your computer was asleep, it goes when the computer wakes, and says it was late.

### Repeat a message

To send the same message on a schedule, choose **Repeat** at the bottom of Send later. Pick **Every hour**, **Weekday mornings**, or **Every Monday**, or open **Custom** to choose how often, between which hours and on which days. You can type a repeat too, like "every 2 hours" or "weekdays at 9". It's how a chat checks back on its own work: "Check on progress and keep going. When the work is done, pause this schedule."

Each time it goes, the message arrives marked with the schedule that sent it. For anything Repeat doesn't cover, like a fresh chat on every run, choose **More options in Schedules**. A repeating message can't carry files yet.

### Up next

Everything a chat is going to receive shows above the message box, in the order it goes. That's queued messages, messages you sent later, the Continue after a usage limit, and schedules that send into this chat, including the ones your agents set up to check back. The next two show, and the rest fold into one line that says how many more there are and when the next one goes. On a phone, **Up next** collapses into a single pill above the message box and opens the full list in a sheet.

On a repeat's row you can change how often it goes, pause it, open it in Schedules, or delete it. A paused repeat leaves Up next, since it won't send anything. Resume it in Schedules.

### History

To see what already went by time, choose **History** at the bottom of Send later. It lists messages sent later, after a usage limit, or by a schedule, newest first. Pick one to jump to it in the chat.

## Have a chat watch a pull request

Checks take a while, and the last step is easy to forget. Tell the chat what you want and leave:

- "Watch this PR and tell me when it's ready."
- "Watch this PR, fix failing checks, and tell me when it's ready."
- "Merge it once it's green."

Ri checks GitHub from then on, through new commits and restarts. It tells you when the pull request is ready, when it's merged or closed, and when it's waiting on a person, like for a review. If a check is still running after two hours, it tells you which one, since something may be stuck. The agent only starts again when there's something to do that you asked for. If it doesn't get there after two tries, Ri tells you so instead of going quiet. If you press Stop, Ri doesn't start the agent on the same thing again. It says where the pull request stands, and you reply when you want the agent to carry on.

Ready means GitHub says it can merge. Checks that haven't run or finished never count as passed. If the repository marks some checks as required, those decide. Otherwise all of them do.

You stay in charge of what happens to the code. Ri shows the agent your own words each time, and watching alone never lets it change or merge anything.

While a chat is watching, an eye shows beside its pull request in the top bar, with **Watching** next to it when there's room. Click it to see where the pull request stands or choose **Stop watching**. On a phone, tap the pill with the eye above the message box, then **Watching**. You can also just tell the chat to stop. Archiving the chat stops it too.

This works with pull requests on GitHub, using the account signed in on your Home computer. [Code review](/docs/guides/code-review) says how to sign in.

## When a usage limit stops a chat

Your engine's plan has limits, like Claude's 5-hour and weekly limits. When one stops a chat, the chat says which limit and when it resets, and by default it carries on by itself: Ri queues "Continue where you left off." for a minute after the reset. You see it waiting in the queue with its time.

- **Continue when it resets** turns that off or back on for this chat, say when you're done with it. To stop every chat from carrying on by itself, turn off **Continue chats after usage limits** in Settings, under Models.
- Until the reset, the chat waits like a working chat. Enter queues your message for the reset, in place of the Continue. ⌘Enter tries now, which may hit the limit again.
- If it does hit the limit again, Ri moves the Continue to the new reset. After its third try meets the limit, Ri stops and leaves it to you. Your own tries don't count toward the three.
- If the engine didn't say when it resets, choose **Pick a time**.
- When the wait is long, the chat offers to switch to another engine you're signed in to. That starts a new chat in the same folder, with a first message that points it at this chat.

Messages from your main chat or another agent arrive labeled with who sent them.

## Files and mentions

File links in replies have an underlined label and a file icon. Click one to open its preview. Point at the link or focus it with the keyboard to see its path.

Drop or paste any file into a message, up to 50 MiB. Put it between your words when its place matters, like "these too?" right after a second screenshot. Once you send, its name stays where you put it, and pictures and PDFs show as thumbnails along the bottom of the message, so a screenshot never breaks up a sentence. Click either one to open it. The agent opens the file with its own tools.

Text files, including long text you paste, stay in a compact chip with their name and size. Click the chip to read the file.

Type `@` to mention a task, note, agent, app, or file, so the chat gets the real thing instead of your description of it. Pull requests from this chat appear when you type `@`. Type `@#` to see other GitHub pull requests and issues. You can also send a note or task to a chat [from its own menu](/docs/concepts/tasks-and-notes#send-a-note-or-task-to-a-chat).

## Finishing a chat

When the work is done, archive the chat: **Archive chat** in its menu, or **Archive** on its row.

To clear many at once, choose **Archive chats** in the rail, next to **Agents** and **Recent**. It lists every chat with its full title and what its agent last said. Point at a chat to read its latest messages beside the list, so you know what's in it before it goes.

- Click a chat to select it. Shift-click selects a range, and the box beside an agent's name selects all of its chats.
- **Inactive** selects chats you haven't touched in a while. **Nothing needed** selects chats whose agent said it needs nothing from you.
- Selecting many at once skips chats that are working or waiting on you, pinned chats, and the one you have open. Click one of those to include it.
- Click the count at the bottom to see only what you selected.

To clear old chats as you come across them, open **Recent**, choose **Show**, and point at one that's still open. **Archive** shows on its row.

To archive just one agent's chats, choose **Archive chats** in that agent's menu. That's also how you get there on your phone.

Archiving a chat in a git repo removes its worktree. Work that's committed stays on its branch, pushed or not. If there are files it never committed, Ri asks first, with **Review changes** or **Archive anyway**. If the agent's setup script is still running, archiving stops it.

Archived chats stay searchable with **Search chats** in the rail. Open one again and it picks up where it left off, with its worktree back on its branch where possible.

To have a chat check back on its own work later, use [Repeat](/docs/concepts/chats#repeat-a-message) in Send later. See [Schedules and heartbeat](/docs/concepts/schedules-and-heartbeat).
