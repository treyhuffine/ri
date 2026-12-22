# One Ri across your computers and phone

Product and engineering specification for personal Ri, revised 21 December 2026. It continues [One Ri](homes-spec.md#1-the-experience). Checkboxes stay open until there is evidence for them.

| When | What people get |
| --- | --- |
| **Release 1, now** | [Computer status that tells the truth](#1-computer-status-tells-the-truth), [one entry per computer](#2-one-entry-per-computer), [set a computer up once](#3-set-a-computer-up-once), [a default computer for new chats](#4-a-default-computer-for-new-chats) and [proof that a message never runs twice](#5-a-message-never-runs-twice) |
| **Later, decided after release 1 is used** | [Offline sending with a native phone app, guided moves and easier connecting, and a server without AI](#later) |

## The experience

Start on a laptop. Add a phone. Later, run Ri on a computer that stays on and let the laptop keep doing project work. Add a cloud machine when a job needs it. The same tasks, agents, chats, schedules and links are there at every step. Nobody reorganizes their work or picks a computer on every send.

Release 1 makes the second computer real. Today a person can connect a laptop and see it online, then find that none of their agents can run there, that a laptop asleep for an hour still shows green, and that the same laptop can appear twice with its folders on the wrong entry. After release 1, connecting a computer ends with its agents ready, new chats go to the computer the person chose without asking, and every screen says truthfully whether each computer can take work.

## What is already true

| Area | Built | Gap release 1 closes |
| --- | --- | --- |
| Data | One personal database, attachments, paired devices, backups, a stopped move with the same identity | Nothing in release 1 |
| Execution | Connected computers, per-agent folders and defaults, optional Run on, remote preparation, durable queued commands, explicit Git moves | Honest availability, recovering a split computer, setting agents up together, one default across agents |
| Delivery | Client message IDs, one worker command per message, journals, uncertain-delivery reconciliation | Tests that pin those guarantees to the paths a person uses |
| Phone | Installable web app, capture recovery, chat drafts, web push, queued messages once Ri has them | Later |
| AI | Server storage works without a local harness, and a connected computer can run a project chat | Later |

## Decisions that apply to every release

- **One place holds personal data.** The computer running Ri owns tasks, notes, chats, attachments, agents, schedules, run history and devices. A team's shared records stay with that team.
- **One or more computers run work.** Each keeps its own projects, files, tools, AI sign-ins and native sessions. The computer holding the data normally runs agents too. A phone or browser steers work without running it.
- **A chat has one owner at a time.** Opening it elsewhere, reconnecting, changing a default or adding a computer never moves it. Silence proves nothing about whether a command ran. No automatic failover.
- **One scheduler keeps time, on the computer holding the data.** New scheduled work, the heartbeat and personal background AI run there. A schedule addressing an existing chat follows that chat's owner. The new-chat default never moves the scheduler.
- **Run on is optional.** Starting a chat asks nothing about computers. Run on is the escape hatch.
- **Local ownership.** Direct use and pairing need no Ri cloud account. Storing personal data with Ri as a service, peer-to-peer database sync and load balancing are out of scope.
- **Naming stays open.** Home, worker, placement and harness are code words. UI text here is provisional. No naming migration is part of this spec.

## The promises release 1 keeps

Every item below serves one of these, and acceptance is judged against them:

1. **Status never lies.** A computer shown as able to take work answered recently. Anything else says when it was last heard from.
2. **A message never runs twice.** A retry, a reconnect, a reconciliation or a recovery never produces a second turn for one message.
3. **Nothing typed is lost.** A message Ri accepted is kept until it is delivered, withdrawn or marked undeliverable with the reason.
4. **A chat has one owner.** Every command for a chat goes to the computer that owns it, or waits for it.

## Release 1

### 1. Computer status tells the truth

**Today.** The server keeps every open worker stream in an in-memory list and treats any listed stream as proof the computer is online. Nothing expires an entry. The stream's 15 second ping writes into a socket that can be half-open after the laptop sleeps or drops off the network, and the HTTPS gateway disables idle timeouts for open requests, so the write never fails. Heartbeats arrive every 20 seconds over plain HTTP, but the heartbeat route never tells the connection list. A real laptop stayed "connected and awake" 49 minutes after its last heartbeat, and requests to it waited out their full timeout. The worker side already detects a dead stream (a 45 second watchdog) and reconnects, so the stale entry is a server-side problem.

**Rule.** A computer can take work when it has a registered stream and was heard from within the liveness window: three missed heartbeats, 60 seconds. One check in the connection hub decides this, and every caller goes through it: device lists, Run on, delivery state, worker requests, terminals, folder checks and moves.

- **Heard from** means a heartbeat received, or a stream opened. The hub records the time per computer when the heartbeat route accepts a report.
- **Expiry.** When a computer's last contact is older than the window, its streams are closed through the same cleanup as a real disconnect: unregister, announce open sends as waiting, publish the device change, and end its terminals once no stream remains. Each stream's existing ping timer performs the check, so detection takes at most the window plus one ping interval.
- **Replacement.** A computer runs one worker. When a new stream registers for a computer, any older stream for it is closed. A close or cleanup from an old stream can never remove a newer one (entries are removed by connection ID).
- **Requests fail fast.** A request to a computer that isn't live fails at once as unavailable, instead of waiting 15 to 120 seconds for an answer that can't come.
- **A healthy long turn is unaffected.** Heartbeats run on their own timer, independent of the turn. If a computer's process is starved long enough to miss three heartbeats, closing its stream is safe: the worker reconnects, and journals replay what was in flight.
- **Recovery.** A heartbeat or a new stream after expiry makes the computer live again and publishes the change.

What people see: the green dot and "Online" only while live. Otherwise "Offline, last seen 2m ago" (or "Asleep" when the computer said so, which nothing reports yet). Messages to a chat on that computer show as waiting, not sending.

- [ ] Tests with a controlled clock: a silent stream expires within the window and publishes the change, a heartbeat keeps a computer live, a newer stream replaces an older one, an old stream's cleanup leaves the newer one registered, a request to an expired computer fails at once, queued sends report waiting.
- [ ] The device list, an open Run on, an agent's folders and a chat's delivery state all lose the false green without a refresh.

### 2. One entry per computer

**Today.** Two flaws produce duplicate or stranded entries.

- When a sign-in key moves to a computer's remembered entry (connecting again, `ri connect`, `ri setup`, the desktop, or an associate grant), the entry it left is revoked if it has no keys left (`retireIfEmpty`). That entry can still own agent folders, chats and defaults, which are then stranded on a revoked entry.
- Importing a computer's earlier Ri creates its entry by name. A computer that later connects with a new pairing link gets a second entry with nothing on it, while its agents and chats sit on the imported one.

**Prevention.** Never revoke an entry that owns work. An entry owns work when it has an agent folder, an open chat placement, or is an agent's default. Such an entry keeps its records and stays visible, marked as no longer signing in.

**Recovery: "Same computer as…"** An entry nothing signs in with any more can be folded into a computer that runs agents, from Settings, Devices. This is the narrow case that exists: one side is live, the other has the work and no keys. Folding two live entries, or two entries that both run agents, is not offered.

1. **Preview.** Show both names, the old entry's last contact, and counts: agents set up, chats, open chats, and the old instructions still waiting for it.
2. **Settle the old queue first.** Instructions queued for the old entry are cancelled, and any sent but unacknowledged become uncertain, through the same settlement as retiring a worker. None is ever delivered to the computer it folds into. The two are counted and said apart: a cancelled one never left, an uncertain one may have run, so the person checks before repeating it. An entry left alone for months can hold dozens of git and shutdown commands for chats archived since, and delivering them later would act on real folders.
3. **Move the records** to the live computer in one transaction: agent folders and folder links (when both have one for the same agent or link, the live computer's wins), chat placements, native sessions, chats pinned to the device, imported session records (duplicates by external ID keep the live computer's), review checkouts, transfers, agent defaults and the default for new chats. Settled command history stays with the old entry.
4. **Retire the old entry** with the reason, keep the live computer's name, recompute its setups, ask it to check the folders it now owns when connected, and publish the change.

The computer's own files, keys and journals are untouched: its identity doesn't change, only the records that were filed under a second name.

**The chats it gets back have to work, not only move.** The live worker's journal has never seen them, and it finds a chat's folder there. So with each agent's folder the home also sends the folders of that agent's chats placed on the computer (`WorkerFolderSetup.chats`), from the records it already keeps. The worker asks its own journal first and uses the home's record only for a chat it didn't prepare. Every way into a chat's files goes through that one lookup: files, changes, terminals, opening in an app, Git, and reopening. Three rules keep it safe:

- **Only the agent's project.** The worker opens a folder the home names only when it's the agent's own folder there or in the same Git repository, compared by real path. It looks every time and remembers nothing, before and after work comes back to that folder, because a worktree can be moved and something else put where it was. Anything else is refused as if it had never been sent. Only a folder the worker made itself is taken from its journal unchecked.
- **Open, never delete.** Archiving a chat removes only a worktree this worker made. Any other folder stays where it is, whatever the home records: it may be the agent's own, or one the person made. Using a folder again, when a chat is reopened or moves away and back, never makes it this worker's. The journal keeps what it made through trimming.
- **Come back to where it ran.** Reopening an archived chat, or moving one back, names the folder it last ran in on that computer. One that ran in the agent's own folder reopens there, and never in a new worktree. One moved back returns there too, while the folder is still on its branch.
- **Set up once.** The setup script and the agent's copied files are for a new worktree. Work that comes back to a folder it already ran in finds it as it was left, local settings included. A folder that an unfinished move only made still gets its setup when the move is tried again, even at a path the work ran in before that folder was removed. This holds on the Home too.
- **Never publish the base branch by moving.** Many recovered chats work in the agent's own folder, on `main`. Moving one would commit unfinished work there and push it, and then stop, since the other computer has that branch checked out. The move stops before it commits anything and says to put the work on a branch of its own first, whether that branch is the agent's base branch or only the repository's default, which the remote is asked for. The same holds for any chat in an agent's own folder, on any computer.

An older worker ignores the added records, so its recovered chats take messages but their files and terminals open only once Ri is updated there.

- [ ] Prevention: moving a key off an entry with folders, placements or defaults leaves it active. Moving it off an empty entry still retires it.
- [ ] Recovery: records move, the old queue is cancelled (never sent), conflicts keep the live computer's rows, a chat that was open on the old entry sends to the live computer, and repeating the fold is harmless. Refused when the old entry still has keys, either side is the computer running Ri, or the target doesn't run agents.
- [ ] Recovered chats, end to end with a real worker that never prepared them: in the agent's own folder and in a worktree, their files, changes, terminals, messages and Git work, archiving leaves both folders, and reopening after the computer was away returns to the same folder. Moving one to another computer and back, with a restart between, returns to its folder, and archiving it then still leaves the folder and the files Git ignores in it. A folder outside the agent's project is refused, including one that took the place of a worktree since.

### 3. Set a computer up once

**Today.** Each agent is set up on each computer separately, from that agent's Setup tab or when Run on picks a computer it isn't on. With many agents, a newly connected computer runs nothing until the person does this many times. Nothing recognizes a project already cloned on that computer unless it sits in Ri's own projects folder.

**Set up agents on a computer.** One dialog lists every agent for a chosen computer, each with what will happen:

| Status | Meaning | Default |
| --- | --- | --- |
| Ready | Already set up there | Nothing to do |
| Use the copy at … | A clone of the agent's repository was found on that computer | Selected |
| Copy from Git | The agent has a remote and no copy was found | Selected |
| Needs you | No remote, a linked folder to choose, an older Ri there, or the computer is offline | Opens the single-agent setup |

**Finding existing copies.** The plan checks a short list of candidate folders on that computer and accepts one only when its Git remote matches the agent's (the existing `sameRemote` comparison). Candidates, in order: Ri's projects folder for the agent, the agent's folder path on the computer running Ri mapped into this computer's home folder (the same path relative to each user's home), and a folder of the same name beside the agent folders already set up on this computer. A name alone never decides. A folder that isn't a copy is never offered.

**Applying.** One button sets up the selected agents one after another, each through the existing single-agent setup. Agents often share a linked folder, so the second finds the first one's copy. On the computer, a copy is cloned beside its destination and moved into place whole, so setups running at the same moment from two places can't break each other or leave half a project. A finished copy is never removed again, even when a later step of that setup fails: another setup, or the person, may already be using it, and trying again finds it. A failure removes only its own unfinished copy. Each row shows its own progress and result. A failure stays on its row with a retry and never stops the others. Linked folders that can't be resolved send that agent to the single-agent dialog. Defaults are left alone.

**Where it appears.** On a computer in Settings, Devices, its line says how many agents are set up there ("12 of 20 agents"), and "Set up agents" opens the dialog. On the computer itself, This computer, Agents on this computer offers the same once local execution is on. This is the end of "Add a computer": pairing a computer and turning on its agents leads straight here.

- [ ] Plan: a copy found at each candidate, a non-matching folder ignored, no remote means Needs you, an offline computer says so.
- [ ] Apply: several agents set up in one confirmation, one failure leaves the rest set up, a second open shows them Ready. A setup that fails after finishing a copy leaves that copy, and work already in it, alone.

### 4. A default computer for new chats

**Today.** Where a new chat runs is decided in one place (`dispatchExecutionSession`), from the launch's explicit choice or the agent's Run on default: the agent's saved default, otherwise the computer running Ri when the agent is set up there, otherwise the first computer it's set up on.

**Rule.** Add one personal preference, the default computer for new chats. It sits between the agent's own default and today's fallback:

| In order | Where a new chat runs |
| --- | --- |
| A Run on choice for this launch | There, this time only |
| The agent's saved default | There, even while it's away (the chat waits) |
| The personal default, when the agent is set up there | There, even while it's away |
| Otherwise | Today's rule: the computer running Ri when set up there, else the first computer it's set up on |

- It decides new chats only. Where an agent lives (its files, terminal and main chat) follows the agent's own default, never this one.
- An agent not set up on the preferred computer keeps its usual computer. The preference never blocks a start and never substitutes a computer that can't take the work.
- The preference is stored as a nullable personal setting. Existing installations behave exactly as before until someone sets it.
- It applies everywhere a start names no computer: the desktop launcher, the phone's plain +, and `delegate_work` without `device_id`. Scheduled work, main chats and existing chats keep their own rules.
- Run on shows the resolved computer and why ("default for new chats"). The launcher computes it from the same server answer.
- Set it from Settings, Devices on any computer that runs agents ("Use for new chats"), and clear it there. The computers list in the space menu and Settings mark it "Default for new chats".

- [ ] Resolver: explicit beats agent beats personal beats fallback, an agent not set up on the preferred computer falls back, a removed or no-longer-enrolled preferred computer is ignored, an unset preference changes nothing.
- [ ] Phone, launcher and delegation all start on the preferred computer with no extra prompt.

### 5. A message never runs twice

**Already built.** The composer mints a message ID, and a retry with the same ID is recognized and never admitted twice. A message to a chat on another computer becomes one worker command keyed by that message (a unique index), however many paths dispatch it. Worker journals acknowledge by sequence, and a send whose fate is unknown becomes uncertain instead of being resent.

- [ ] Keep and extend the tests: the same message posted twice to a chat on another computer gives one command and one turn, a reconnect replays without a second turn, folding an entry (item 2) never delivers its cancelled queue.

### Release 1 acceptance

Run on isolated development installations, then once on the real setup with the owner. Record versions, outcome and any coaching needed. Unit tests alone don't close it.

1. [ ] Connect a laptop to a Ri running on an always-on computer. Set up its agents from one dialog. A second visit shows them ready.
2. [ ] Make the laptop the default for new chats. Start a chat from the phone with the plain +. It runs on the laptop with no prompt.
3. [ ] Close the laptop's lid. Within about a minute, every screen shows it offline with when it was last heard from. Send the chat another message. It shows as waiting.
4. [ ] Open the lid. The laptop shows online again, the waiting message runs exactly once, and the chat continues.
5. [ ] On a Ri with an imported entry for the same laptop, fold it in with Same computer as…. Its agents and open chats now belong to the laptop, nothing queued for the old entry runs, and those chats send to the laptop, with their files and a terminal open in the folder they were always in.

## Later

These stay the direction. Each is decided again with what release 1 shows, and each keeps the decisions above.

**Offline sending, with a native phone app.** A phone that can't reach Ri keeps what the person sent in a local outbox with a stable operation ID, shows whether each item is a draft, saved on the phone, saved in Ri, waiting for a computer or delivered, and sends it once when Ri is back. Build it once, in the native app, rather than first in the web app and again natively. The share sheet, widgets and lock-screen progress need native code anyway. The server's receipts from item 5 carry over unchanged.

**A native phone app.** For the moments away from a desk: capture text, voice and photos from the app or the share sheet, a short list of questions and finished work, the Deck, and starting or replying to chats with the same default. Push is a hint, and opening a notification reloads the current state.

**Connecting and moving, made easy.** Pair once with a QR code or a short code confirmed on a trusted screen. Guide remote access through the existing HTTPS address or Beamd, never changing exposure silently. Remember several verified routes to the same Ri. Help someone move Ri from a laptop to an always-on computer with the existing stopped move, driven from the desktop, with one scheduler throughout.

**A server without AI.** Let a small always-on server hold the data with no harness or sign-in there. Main chat, heartbeat, scheduled AI work and background calls then run on an explicitly designated AI computer, independent of the new-chat default, through the same bounded harness operations. With no AI computer, data, capture, search and pairing keep working and AI work says it's waiting.

## Engineering notes

| Item | Where it lands |
| --- | --- |
| 1 | `src/lib/workers/hub.ts` (last contact, the liveness gate, replacement), the worker stream and heartbeat routes, worker request errors |
| 2 | `retireIfEmpty` and its callers in `src/lib/db/queries.ts`, a fold operation beside device removal, `DeviceView` counts, Settings, Devices |
| 3 | `src/lib/setups/set-up-agent.ts` and `set-up-here.ts` (candidates), the worker `setup_agent` plan, a batch dialog, Settings and This computer |
| 4 | `user_state` (one nullable column, generated migration), `runOnFor`, the user state operation, Settings, Devices, the computers list, Run on |
| 5 | Tests around the messages route, `queueWorkerCommand` and the fold |

Keep device IDs, chat links, commands and settings working. Additive migrations only. An older worker that can't do something new gets a clear "update Ri on that computer". Diagnostics record last contact, expiry and replacement, selected destination and its reason, and folds, never message bodies, paths or secrets. Update the matching guide pages with each visible change.
