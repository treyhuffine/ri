# Always on, always current: installing, running and updating Ri

**Status:** decided 2026-10-27, revised after three passes of an independent review (section 13.3 lists what changed). Phases A and B are on `main`, reviewed, repaired and qualified on a real release 2026-11-05. The owner ran the cutover in section 10.2 on 2026-11-06. Phases C, D and E are built (section 12 says what remains, and what only the owner can do). Every choice phases A and B need is settled, and what stays open belongs to later phases or future work. Section 11 lists what changes in the current code, and section 12 the order to build it in.

**Promise:** once Ri is installed and a Home is created, it is running whenever its computer is on. It updates itself, along with everything it installs (its skills included), and a person never has to restart, babysit or rebuild it. An update that won't start puts the old version back by itself, exactly as it was. Once a new version has started working, going back is the owner's call, because undoing it could lose what it wrote. This holds for the desktop app and the CLI, on a laptop, a Mac Mini in a closet, or a Linux server reached only over SSH. The standard case takes no flags.

This spec covers the software on a computer (install, releases, updates, the things Ri writes outside its folders) and the processes that keep each Home alive (supervision). It does not change what a Home is or how devices connect to one ([homes-spec.md](homes-spec.md), [homes-model.md](homes-model.md)). Where it differs from [desktop.md](desktop.md) (the service, runtime staging and update sections) or [environments.md](environments.md) (production on the Mac Mini), this spec wins once it is built.

## 1. Why

In the week of 2026-10-20, both Homes on the owner's Mac Mini went down for hours, and nothing brought them back:

| When (MDT) | What happened | Down for | Evidence |
| --- | --- | --- | --- |
| Sat Oct 24, 11:33 | The personal Home stalled. Requests that ran a 4 ms query waited up to 2.5 s, the perf log went silent at 11:34, and nothing restarted it until someone did by hand at 20:20. | 8.8 h | `~/ri/.work/perf.1.jsonl` stall and start records |
| Sun Oct 25, 12:53 | The Mini restarted. The personal Home was started again by hand within 7 minutes, but the team Home stayed down. | 22.8 h | `last reboot`, `~/ri-team-huffine/.work/perf.jsonl` |
| Oct 21 to 23 | The dev Home's server ran out of JavaScript heap (Node's 4 GB limit) after 50 hours. A second Ri server did the same after 55 hours. | n/a | `~/Library/Logs/DiagnosticReports/node-*.ips` |

The Mini was not the problem. FileVault is off, it logs in automatically, it restarts after a power cut and it never sleeps. What was missing is on Ri's side:

- The personal Home runs as `pnpm cli:dev start` in a terminal window. When the server exits, nothing restarts it, and after a reboot nothing starts it.
- The team Home runs as `ri service start`: in the background, but unsupervised. When its server dies, the controller exits on purpose so the OS can restart it, but no OS job exists.
- `ri service install`, which does write a launchd or systemd job, refuses to run anything but a packaged release (`src/lib/service/install.ts`), so neither Home could use it.
- Nothing notices a server that is still alive but no longer answering, which is what Saturday looked like.
- Updating means `stop`, `git pull`, `pnpm i`, `pnpm build`, `start`. Prod is down for the whole build, and stays down if the build fails.

The build itself was also a resource hazard until 2026-10-27: a full-checkout `next build` could pass 150 GB and freeze the computer. That is fixed. cd1b09fc removed the paths that caused it, and `scripts/next-build.mjs` now stops a runaway build (past 64 GB by default, `RI_BUILD_MEMORY_LIMIT_GB`). It matters here because this spec builds releases on the same computer that runs the Homes.

## 2. What a person can count on

1. **It runs whenever the computer is on.** After a crash, a hang, running out of memory, a reboot or a power cut, the Home comes back by itself. A Home that keeps crashing keeps retrying, more slowly, and says why (section 6.2). The only things that keep it down are the OS (section 6.5) and a stop its owner asked for (section 6.4).
2. **It stays current by itself.** New versions download in the background and take effect at a moment that doesn't interrupt anyone (section 7.2), the way Claude Code updates itself. Updating now is one command or one click.
3. **An update costs seconds, and one that won't start undoes itself.** The old version keeps serving until the new one has been fetched or built. A new version that won't start is replaced by the one before it, with the Home exactly as it was before the update. A version that started working and then misbehaves is rolled back on request, for 7 days after the switch (section 7.6).
4. **Nothing else on the computer changes what a Home runs.** Editing a checkout, `pnpm i`, `pnpm build`, or an agent committing to main changes nothing until an update switches over.
5. **One command or one click, and no flags.** Creating a Home also keeps it running. There is no separate "start at login" or "install service" step. Flags exist only for the unusual case: another folder, a second Home, building from source (section 4.1).
6. **A Home keeps its address.** Taking over a running Home, restarting it and updating it never change the address that browsers, phones, the tunnel and connected agents use (section 10.3).
7. **Everything Ri installs stays current with it.** Its skills, the `ri` command and the connections it sets up for other agents are refreshed by each update, never left behind (section 9).
8. **One place to look.** The desktop app, the CLI and the browser show the same status: running or not, which version (this computer's and its Home's), when it last restarted and why, and what an update is waiting for.

## 3. The model

### 3.1 Terms

| Term | Meaning |
| --- | --- |
| **Installation** | Ri's software for one person on one computer: its releases, the `ri` command, the skills it installs for other agents, and the update settings. The desktop app, the install script and a source checkout all produce the same installation, so a computer has one per OS user. |
| **Release** | One version of Ri, complete and unchanging: Node, the server, the CLI, the migrations and the shipped skills, with a manifest of every file (today's runtime: `node/`, `server/`, `runtime-manifest.json`). |
| **Origin** | Where the installation gets releases. Normally **published** releases, on the `stable` channel (or `latest`). For contributors, **a checkout** that Ri builds when asked (section 8). |
| **Home** | A folder Ri runs from. What it is (a personal Home, a team Home, or a connected device) is recorded inside the folder, not given on the command line (section 3.3). Most installations run one, and some run several. |
| **Launcher** | A small shell script that never changes between releases. The OS starts it, and it starts the right release's controller, and puts the previous one back if a new one won't start (section 7.4). |
| **Controller** | One long-lived process per Home (`src/service/main.ts`), started by the launcher. It holds the Home's owner lock, control socket and its own update journal, and runs updates. |
| **Server** | The Home's web server (`dist/service/http-server.cjs`), run and watched by the controller. It serves the Home's pages, so every window showing a Home runs that Home's version of the interface. Agent chats run as its children. |

### 3.2 Software belongs to the computer, data belongs to the folder

The usual case for sharing is the desktop app and the CLI on one computer. They are two ways into the same software, so they should never hold two copies, update on two schedules, or disagree about versions. A second Home on the same computer, like the owner's team Home, is the rarer case, and it falls out of the same design.

Today each Home keeps its own copy of the software under `Application Support/Ri/runtime/<home id>/` (`getRuntimeInstallDir` in `src/lib/service/paths.ts`), about 3.3 GB per release. The desktop app's terminal command is a separate `ri-desktop`, and a CLI installed some other way would be a third thing.

In this design:

- An installation has **one release store**: `~/Library/Application Support/Ri/runtime/releases/<id>/` on macOS, `~/.local/share/ri/runtime/releases/<id>/` on Linux (the existing runtime folder, so `RI_INSTALL_ROOT` keeps its meaning). The desktop app's bundled release, the install script's download and a checkout build all land there. Only the unchanging release files are shared. Next's writable cache lives outside the release, one per release (`runtime/cache/<id>`): Ri uses no image or data cache, so it holds only build-derived data and Homes on one release can share it.
- It keeps **one record per Home** it runs: the folder, the release the Home runs, the release before that, a release waiting to activate, whether it is supervised, and whether its owner stopped it.
- **Each Home keeps its own controller and its own update journal** (today's `update.json`), as today. Homes update independently. They share only the store, under one lock (section 7.5).
- An update **fetches or builds once, then switches each Home** at its own moment (section 7.2).
- The **`ri` command** is a launcher at `~/.local/bin/ri`, like Claude Code's `~/.local/bin/claude` pointing into its versions folder. Commands about the installation (`ri update`, `ri doctor`, `ri start` on a new folder) run the newest release. Commands about a Home (`ri agent`, `ri status`, `ri logs`) run the release that Home is running. That way the CLI never meets a database newer or older than it expects, which is the migration mismatch `ri agent` hits today when the CLI and the server differ. A chat's own `ri` (`RI_SESSION_CLI`) already pins its server's release, and keeps doing so.

### 3.3 The folder says what it is

When a Home starts, it already decides from the folder alone whether it is a Home, a fresh folder, a connected device, or a Home that was retired (`resolveServiceRole` in `src/lib/service/role.ts`). Whether a Home is personal or a team is recorded in the folder too: `ri team create` writes a team mark, and once the database exists the home row's `kind` holds it (`src/lib/home/authority.ts`). So keeping a Home running needs only the folder, and never a "personal" or "team" flag.

### 3.4 Which Home a command means

- **`ri start` and `ri team create` act on a folder:** `~/ri` unless `--root` names another, as today. `ri start` creates a Home there or takes over the one there, so it never picks a different Home than the folder it names.
- **Every other command about one Home** (`ri status`, `ri logs`, `ri stop`, `ri restart`, `ri agent`) finds it from the installation's records. With one Home, it acts on that Home wherever its folder is. With several, it acts on the personal Home, and `--root` picks another.
- **`~/ri` in use always wins.** If `~/ri` holds a Home that hasn't moved to the installation yet, or a connection to a Home elsewhere, commands keep meaning that, even if a team on this computer moved first. A person's tasks must never land in a team because of the order things were installed in.
- **`ri status` and `ri update`** cover every Home the installation runs. `ri status` reports the Home it means in full and every other one on a line, and fails if any of them should be serving and isn't. `--root` limits it to one.

`--root` is therefore needed only to create or take over a Home somewhere other than `~/ri`, or to point a command at a second Home. Today every command assumes `~/ri` unless `RI_ROOT` or `--root` says otherwise (`getAppRoot` in `src/lib/config/paths.ts`).

## 4. Commands and desktop surfaces

### 4.1 CLI

Everyday commands take no flags:

| Command | What it does |
| --- | --- |
| `ri start` | Makes sure the Home in `~/ri` is running and stays running. With no Home there yet, it creates a personal Home. If one exists but isn't supervised (an older unsupervised service, or a Home made before this design), the same command takes it over and keeps its address (section 10.3). A Home running in a terminal is stopped there first, with Ctrl-C, as today. Prints the address and, for a new Home, the pairing link. |
| `ri team create` | Creates a team Home and keeps it running. Prints the setup link (unchanged otherwise). |
| `ri connect <link>` | Connects this computer to a Home elsewhere (unchanged). If it is enrolled to run agents, its worker is kept running the same way. |
| `ri status` | Running or stopped, this computer's version and each Home's, running since, the last restart and its reason, supervision, and the update state. |
| `ri update` | Updates now. It fetches the newest release and switches each Home immediately if it's idle. If a Home is busy, it says what is running and switches it when that finishes. |
| `ri restart` | Restarts at the next idle moment, and says so if something is running. |
| `ri stop` | Stops the Home and keeps it stopped, across restarts too, until `ri start` (section 6.4). |
| `ri logs` | The Home's service log. |
| `ri doctor` | Checks the installation, the OS settings that decide whether Homes come back (section 6.5), and everything Ri installed outside its folders (section 9), including which `ri` a new terminal runs. `ri doctor --fix` makes that Ri's (section 9.1). |

Flags exist only for the unusual case:

| Flag | When |
| --- | --- |
| `--root DIR` | Create or take over a Home somewhere other than `~/ri`, or point a command at a second Home (section 3.4). |
| `ri update --now`, `ri restart --now` | Don't wait for running chats. |
| `ri update --rollback` | Go back one release (section 7.6). |
| `ri update --from <checkout>` and `--from published` | Contributors only: build releases from a checkout, or go back to published ones (section 8). Remembered. |
| `ri update --channel latest\|stable`, `ri update --auto off\|on` | The same settings as Settings > Updates. Remembered. |
| `ri start --foreground` | Today's `ri start`, for debugging. It refuses a Home that is supervised. The options that only make sense for a server run by hand (`--dev`, `--portless`, `--hot` and the HTTP/2 options) also run it in the terminal, and say so. A computer with no release yet, such as a checkout before its first `ri update --from`, runs it in the terminal too, with the command that installs one. |

The `ri service ...` commands stay as the detailed form (`status` as JSON, `awake`, `configure`, `worker stop|resume`, `install`, `uninstall`), so existing scripts keep working. `ri service install` becomes the takeover step that `ri start` runs, and `ri service uninstall` removes supervision while keeping the data, as it does today.

### 4.2 Desktop app

- **First run.** "Start a new Ri" creates the Home and keeps it running in one step. So does choosing an existing Ri on this computer, or creating a team. "Connect to Ri" pairs, as today. Nobody has to find a separate "Start at Login" choice.
- **Updates.** A Home on this computer updates by the rule in section 7.2, the same rule as everywhere else: the update notice shows in the app's window, with **Update when idle** and **Update now**. A Ri update usually changes only pages and server code, and those reach the window through the Home with no app download. The app's own part (its three screens, menus, Quick Capture, notifications and the bridge between the pages and the Mac) downloads only when its own files changed.
  - **The Home is on this computer.** A changed app part comes with the Home's update, and the window relaunches as part of that same restart.
  - **The Home is elsewhere.** A changed app part downloads in the background and takes effect the next time the app starts, the way Claude Code does. A release says what its app part is (`shell.id`), so an unchanged one isn't downloaded at all.
  - **The bridge to the Mac must stay in step, local or remote.** Every Home's pages, including a remote Home's, get the app's bridge, `riDesktop` (`desktop/preload.ts`): opening links, notifications, connection controls and Quick Capture. Only its settings calls are limited to a Home on this computer. The bridge has a version. When a Home's pages need a bridge version this app doesn't have, the window says "Update the Ri desktop app to keep using this Ri", with **Restart now**. That check (`assertBridge` in `desktop/viewer-trust.ts`) runs for a Home on this computer and a remote one alike. The Home's pages also check what the window's bridge offers before using a feature, so an older app loses only that feature instead of breaking.
  - The app updating itself on macOS needs a signed app (section 13.2, open question 2). A copy without an Apple signature still runs a Home that updates itself, it just can't replace its own part, and Check for Updates… says so. A new copy from a dmg does that.
- **Settings, This computer.** Shows the same status as `ri status`, including "This app 0.4.2, your Home 0.4.2". A "Keep Ri running on this computer" switch is on for every Home, and turning it off removes supervision. "Add `ri` to Terminal" writes the launcher, makes sure `ri` in a new terminal runs it (section 9.1), and says what it changed.
- **Settings, Updates** (`src/components/settings/sections/updates-section.tsx`). Shows "Up to date", or what a downloaded update is waiting for ("Waiting for 2 chats to finish"), with **Update now**, which asks first when it would end something, and **Update when idle** when the update isn't already waiting. Under that, the chats by name, each a link that opens it, so a person can stop or answer one (`src/lib/server/operations/service/holding.ts`). They come from a separate request rather than the saved status, which people who can't see every chat can read. A team's Settings shows only the count, for the same reason. Also holds the automatic updates switch and, under Advanced, the channel.
  - This section belongs to the Home's own Settings, not to the desktop app. Like every page, it comes from the Home, so it shows the same in a browser, on a phone or in the app.
  - Who can change it is section 7.1.
  - While an installed update waits on running work, the rail shows one quiet row above Settings, "Update ready" with what it is waiting for (`src/components/workspaces/rail-update-row.tsx`), and the collapsed rail an icon. It opens this section and goes away when the Home switches. Only people who can use updates see it. It reads the status each window already polls, with no poll of its own beyond a slow fallback.
- **App menu.** "Check for Updates…", the Mac convention.
- **Opening the window at login** is a separate, optional preference. It's for convenience and has nothing to do with whether the Home is up.
- **Removed:** Tools > Start at Login… / Disable Start at Login… (replaced by the switch) and Tools > Install terminal command, which today writes `~/.local/bin/ri-desktop` (replaced by "Add `ri` to Terminal", which installs the same `ri` the install script does).

### 4.3 Browser

A browser tab shows a Home's pages, so it runs whatever version that Home served when the tab loaded. When the Home moves to a new version:

- A tab you're looking at shows **"Ri was updated. Refresh"**, and doesn't reload by itself, so nothing you're reading or typing is interrupted. Refreshing first saves drafts the way a reload does today (`reloadVersion` in `src/lib/client/version-reload.ts`).
- A tab in the background saves its drafts and reloads by itself, so it is current when you come back to it.
- A tab whose version can no longer talk to the Home (the API protocol check, `apiCompatibilityIssue`) can't keep working. It shows the same notice, which can't be dismissed.

Today every open viewer saves its drafts and reloads by itself as soon as the build changes (`ServiceConnection` in `src/components/desktop/service-connection.tsx`, mounted in `src/app/layout.tsx`).

The desktop app's window follows the same rule, because it is essentially a browser for a Home's pages:

- **The app carries the whole Ri server.** That's Node, the built web app (`.next-desktop`) and the CLI (`desktop/package.mjs` copies them into the app's resources). The pages are bundled, but as a server, not as files the window opens.
- **When this computer is the Home,** the app starts that server as the local service. The window then loads the service's address on localhost with a local certificate (`local.origin` from the service's `/session`, in `desktop/backend.ts`), the same pages a browser on this computer would get.
- **When the app is connected to a Home elsewhere,** the window loads that Home's own address instead (`remoteViewerOrigin(connected.homeUrl)`). The bundled server then runs only if this computer runs agents for that Home.
- **What the app draws itself** is limited to three screens (`desktop/local-window.ts`): `companion` for first run, connecting and "Ri on this device", `maintenance`, and `loading`. Beyond those come the native parts: menus, Quick Capture and notifications.

One set of pages therefore serves the browser, the phone and the desktop window. That is why closing the window never stops the Home, and why an update to the Home updates what every window shows.

## 5. Installing

There are three ways in, all producing the same installation:

1. **The desktop app** carries a release inside it. On first launch it copies that release into the installation's store, unless the store already holds a newer one, because an app never downgrades an installation.
2. **The install script**, for Mac and Linux: `curl -fsSL <install url> | sh`. It detects the platform and downloads the newest published release on the `stable` channel (or the channel passed to it). It checks the release's signature and every file's checksum, stores it, writes `~/.local/bin/ri`, and makes sure `ri` in a new terminal runs it (section 9.1). It installs software only and ends with "Run `ri start`". It never asks questions, since `curl | sh` has no usable input on an SSH session.
3. **A source checkout**, for contributors: `pnpm cli:dev update --from .` builds a release from the checkout (section 8) and installs it. From then on, plain `ri`.

A computer with both the desktop app and the script ends up with one installation, not two.

## 6. Keeping a Home running

### 6.1 Three layers

The OS supervises the launcher, the launcher starts the controller, and the controller supervises the server.

- **Only the OS** survives a reboot, a power cut and the death of every Ri process. It starts the launcher at boot or login and restarts it if it exits with an error.
- **The launcher doesn't come from a release,** so it can rescue a release whose own controller won't start (section 7.4). It is a few lines of shell, with no Ri code. When a new Ri ships a different launcher, a release writes it once it's up and working, and the OS runs it from its next start.
- **The controller** knows whether an exit was planned, whether the server is answering, how much memory it is using, and whether a crash came right after an update. So it restarts the server itself instead of exiting. Today it exits so the OS can restart it (`child.once('exit')` in `src/service/main.ts`). Restarting in the controller is faster, keeps the control socket up so status is visible during a restart, and works on Windows, where Task Scheduler can't see a crashed child (section 6.6).

### 6.2 When the controller restarts the server

| Trigger | What happens |
| --- | --- |
| The server exits without being asked to | Restart after 1 s, then 5 s, 15 s and 60 s, then every 5 minutes. The delay resets after 10 healthy minutes. |
| The server stops answering | The controller probes `/__ri_ready` every 15 s with a 10 s timeout. After 3 minutes without a successful probe it kills the server's process group and restarts it. The probe runs on the server's event loop, so a frozen loop fails it while an ordinary 2 s stall doesn't. Startup has its own deadline instead: three minutes, or 30 for an update's check-only start that applies migrations. |
| The server's JavaScript heap passes 75% of its limit | Restart at the next idle moment. |
| The heap passes 90% of its limit | Drain for 15 s, then restart, even if chats are running, because a crash at the limit is worse. The reason is recorded. |
| Either memory rule, in a server's first 10 minutes | Nothing. A new server hasn't had time to leak, so restarting can't lower it, and one that starts above the line would otherwise restart every time it's idle. |
| 5 unexpected exits within 15 minutes | Slow down to one attempt every 15 minutes, and keep trying indefinitely. The controller stays up, so `ri status` and Settings show that the Home is crash-looping and the last error. If the loop began right after an update, section 7.6 applies first. |

**The controller checks state, not events.** On every probe it asks: should this Home have a server, and does it? If it should and doesn't, and no update, handover or planned restart owns the moment, it starts one on the schedule above. That covers a failed first start, a failed rollback, a failed update whose old version won't restart, and anything nobody wrote a restart for. Only a recovery a person has to finish holds it back (`recovery-required`), because starting a server then could lose data. Exiting is left for a new release that hasn't started work, so its launcher can put the previous one back.

Every restart of the server runs the existing startup cleanup of harness processes whose server is gone (`stopOrphanedHarnesses` in `src/lib/runner/harness-processes.ts`), because killing the server doesn't prove every harness stopped.

The ready probe reports the heap in use, the heap limit and the resident memory. The perf log's minute rollups record the same three numbers, so `ri perf` shows memory over days and the heap limit seen in section 1 can be told apart from a leak.

### 6.3 Running work

Agent chats run as children of the server. This spec was written in a chat running under the production server. A restart ends them. So planned restarts (updates, the 75% memory restart, `ri restart`) wait until the Home is idle, and only crashes, hangs and the 90% memory limit interrupt work.

Recovery after an interrupting restart stays as it is today:
- At startup, the server catches each chat up from its transcript on disk. A message that never got a reply is sent again (`reconcileAllSessions` from `instrumentation.ts`, with the redispatch in `src/lib/executor/health.ts`).
- A chat whose previous harness hasn't confirmed it stopped asks to be restarted.

The "at most once every 3 minutes per chat" limit on re-sending lives in memory (`redispatchThrottle` in `health.ts`), so it resets on every restart. In a crash loop, the slowed retries in section 6.2 are what bound how often a message is sent again: a few times in the first minutes, then once every 15 minutes. Whether to go further and start without re-sending after repeated crashes is open (section 13.2).

Phase B adds one requirement: every chat that was interrupted and not sent again shows as needing the person (unread), so nothing is dropped silently. Phase B's acceptance checks this against a real interrupted chat, because the unread state hasn't been confirmed for every case.

Checking it found that most interrupted chats were dropped silently. Startup re-sent only the person's unanswered message, and not even that within a minute of the agent's last event, which every quick restart is. A chat cut off mid-reply, or waiting on a permission question whose prompt lived only in the server's memory, stayed as it was. So the startup sweep now marks such a chat unread (`cutOffAt` and `cutOffUnseen` in `src/lib/executor/health.ts`). It applies when the chat's newest turn event is the agent at work or the person's own message, not a turn's end. A person's row that was mirrored from a terminal session doesn't count: it carries an ID, and this app's own sends don't. Agent rows can't be told apart that way, since the live parser gives every one an ID (`parseStreamEvent`). It must also be from the last day, after the person last looked, in a chat that isn't already unread and that the startup didn't send again. That makes it idempotent, so a chat is marked once, not at every restart. Opening a chat and the minute sweep never mark it. A chat working toward a goal is taken up again instead (`docs/goals.md`), and so is one that Update now ended (below). Measured on the owner's Home with nothing interrupted, it marks none of 571 active chats: 559 end in a finished turn, 10 are older than a day, and 2 are already unread. Two gaps remain. A chat whose harness never reported its session isn't in the sweep at all. Re-sending more than today is left as it is, since a duplicate send is worse than an unread chat. Moving agent work out of the server, so restarts never interrupt it, is future work (section 13.2).

**A chat that Update now ended carries on by itself.** The person was told what the update would end and said yes to that, not to picking each chat up by hand. It differs from a crash in one way that matters: the Home knows it's coming.

- Right before the switch stops the server, the controller asks it to write down the chats at work (`/__ri_ending`, `noteEndedWork` in `src/lib/service/update.ts`). That's what the rail calls Working (`src/lib/sessions/working-chats.ts`): in a turn, or waiting for a subagent to report back. A chat that only left a command running had finished, so it's left alone.
- The list is a file beside the database (`src/lib/service/ended-chats.ts`), since it's one short list that's read once. It's written before the snapshot and stays through a failed update. The chats ended either way, so the previous release carries them on too.
- **The work stays open while its chat carries on.** At startup every run the last process left is settled as failed (`reapStaleRunningRuns`), and whoever asked for the work hears that: the chat that assigned it, the schedule, the Slack or Buzz thread. For a chat on the list that would be wrong, and the chat that asked might do the work again. So those runs wait instead (`ENDED_BY_UPDATE`), and the chat's next turn finishes the run rather than starting its own (`takeRunEndedByUpdate`). One turn finishes one run, so with several left it's the one somebody waits on. If nothing carries the chat on, its runs fail as they do after a crash. Only this startup step settles runs. The scheduler used to do it again later on, when a run under way could already be this process's own.
- The turns an update ends say nothing on their way out. On Windows the server closes its harnesses itself, which reads like someone stopping them, so those endings are dropped and left to the next server (`leaveTurnsToNextServer` in `src/lib/runner/sink.ts`).
- The next server's startup sweep takes the list, once, and sends each chat "Continue where you left off", saying what the update ended, since the agent can't tell that its subagents, its commands and any question it was asking are gone. A goal gets `/goal resume` as before. The message goes in as an ordinary one with the line "Ri restarted and sent this to carry on" (`pickUpAfterRestart` in `src/lib/goals/after-restart.ts`). It's between Ri and the agent, so a connected Slack or Buzz thread never sees it.
- The person's own message at the end of such a chat is sent again, without the wait for a quiet minute in the chat that a crash needs: the agent is known to be gone.
- The once an hour limit doesn't apply, since a person asked each time. A usage limit still keeps its own Continue, and a chat that can't be sent to shows as unread.
- Only a personal Home does this. A team's chats belong to several people, and its startup never sends for them. A chat on a connected computer kept running there. `ri restart --now` doesn't do it either.

### 6.4 Stopping

`ri stop`, "Stop" in the desktop app, and turning off "Keep Ri running" are the only ways a Home stays down. A crash loop is not one of them: it keeps retrying (section 6.2).

- **Stop** records that the owner stopped it. At the next boot or login the controller sees the record and exits successfully, so the OS doesn't restart it. `ri start` clears the record. A person who stopped their Home had a reason, and having it come back after a restart would surprise them. Status shows "Stopped by you at …" so a forgotten stop is visible.
- **Turning off supervision** removes the OS job and keeps every file.

### 6.5 What the OS decides, and what Ri checks

| OS | Supervisor | Starts after a reboot | Ri checks and says |
| --- | --- | --- | --- |
| macOS | Per-user LaunchAgent `app.ri.service.<id>`, as today, in the GUI login domain (`gui/<uid>`) | When the user's session starts, so on an unattended Mac only with automatic login | If automatic login is off: after a restart or power cut, the Home waits until someone logs in. If FileVault is on: after an unplanned restart nothing starts until someone unlocks the disk, and planned restarts can use `sudo fdesetup authrestart`. Whether the Mac restarts after a power failure (`pmset autorestart`), and whether it sleeps (keep-awake already exists: `ri service awake`). |
| Linux | systemd user unit, as today. It restarts a failed launcher every 30 s with no start limit, as launchd does, and writes the controller's output to the service log | At boot only with lingering on | If linger is off, prints the one command to fix it (`sudo loginctl enable-linger $USER`), since Ri can't run `sudo` quietly. |
| Windows | Task Scheduler (section 6.6) | At boot and at logon | n/a until built |

**What macOS lets Ri open.** macOS asks before a program reads an external drive, or the Desktop, Documents and Downloads folders. It remembers the answer by where the program is, and counts everything that program starts (the server, harnesses, git, terminals) as the same one. Our job's first program is the controller's Node, and that used to be inside the release, whose folder is new with every update, so macOS asked again after each one. So on a Mac the launcher keeps its own copy of the active release's Node, `runtime/<home id>/Ri`, and runs the controller on it. It copies again only when the Node differs (a clone, so it takes no space), and runs the release's own when it can't. Everything after the controller still runs on the release's Node. A process that replaces itself (`process.execve`) keeps the identity it started with, so the controller can't move itself (measured on macOS 27.2).

It has to be a copy, never a link. Staging hard-links the same Node into every release (section 7.5), and apps' Node is a hard link too, so one file has many names and macOS may go by any of them. Measured on macOS 27.2: programs started from four releases all counted as one of them, and adding a hard link to a running program's file changed which program macOS took it for. A copy has one name, and kept it.

Both `ri doctor` and Settings also warn when free disk space drops below the larger of 20 GiB or the database's size, because a full disk takes a Home down whatever supervises it, and an update's snapshot needs room (section 7.4).

A Mac that must serve before anyone logs in would need a system LaunchDaemon. That process couldn't reach the user's login keychain, where harnesses keep their sign-ins. It isn't planned (section 13.2).

### 6.6 Windows supervision (later)

Windows uses a Scheduled Task running as the user, triggered at boot and at logon, that runs the launcher. This is OpenClaw's approach. Because the controller restarts the server itself, the task only has to keep the launcher alive, which avoids Hermes's gap where a crashed gateway stays down on Windows. The first desktop preview packages native Windows dependencies, including `node-pty` and `better-sqlite3`. A headless Windows release and launcher remain future work.

The [first native Windows preview](windows-first-version.md) has a narrower
scope: an unsigned x64 installer and a Home that runs while the desktop app is
open. It uses the controller's existing server supervision without an OS job,
shared release installation or update feed. Closing the app stops its Home.
The Scheduled Task and always-on promise above remain future work.

## 7. Updating

### 7.1 Automatic by default, and who can change it

Automatic updates are on for every installation, with an off switch, in two places. Turning it off also stands down an update already waiting:

- **Settings > Updates**, in any window showing the Home: browser, phone or desktop app.
- **`ri update --auto off`** (and `--auto on`) in the CLI.

The switch applies to the whole installation, so every Home on that computer follows it.

**Who can change update settings.** Today only this computer's own pairing key can (`isInstallationOwner` in `src/lib/service/owner-auth.ts`). Paired devices and team credentials are excluded on purpose, because those settings decide what software the computer runs. This design keeps that rule and widens it by exactly one step:

- **This computer's own pairing key** (the CLI and the desktop app on the computer itself) can change everything: the switch, Update now, the channel, the origin, rollback and uninstalling.
- **The owner of the personal Home on this computer**, from any of their paired devices, can also turn automatic updates on or off and press Update now or Update when idle. All of them only ever move to a release the installation already trusts, so none can install anything new. The maintenance window stays with the computer's own key, so Update when idle and Don't update yet from a paired device never set or remove one. That is how the Mini's updates are switched from a laptop.
- **A team Home's Settings shows the update state** but changes nothing when the computer also runs a personal Home, because the switch belongs to the computer, and the computer's owner is the personal Home's owner. On a computer whose only Home is a team (a team server), the team's owner gets the same two rights from their devices.
- **Team members** never change update settings.

A connected computer has no separate switch of its own, because it follows its Home's version (section 7.7).

Setup never asks about automatic updates. Most people can't judge the choice before they've used Ri, and a question at setup turns a default into a decision. Instead, `ri start` ends its output with one line, "Ri updates itself when it's quiet. To turn that off: ri update --auto off", and Settings > Updates shows the switch to anyone who looks. Someone scripting a server's setup runs `ri update --auto off` before `ri start`.

Once automatic updates are on:

- The installation checks for a new published release shortly after a controller starts and every 15 to 20 minutes after that. The desktop app checks on the same interval, with jitter to spread requests across installations.
- A new release downloads in the background, along with the desktop app's own part when that changed (section 4.2).
- When the new release takes effect depends on what is running (section 7.2).
- If a Home hasn't been able to switch for 24 hours, `ri status` and Settings say what it is waiting for ("2 chats running") and offer to update now.
- The CLI prints one line when an update is ready but waiting, and one line after a Home has moved ("Updated ~/ri to 0.4.2"), like Claude Code's update notices. It stays quiet otherwise.

Automatic updates apply to published releases only. A checkout builds only when asked (section 8).

### 7.2 When a downloaded release takes effect

Every Home follows one rule, whether it was set up from the desktop app or the CLI, and whether it sits on a laptop or a server nobody watches:

1. **Show the downloaded update immediately.** A taller card at the bottom right of each window shows the release version, a short preview of its notes, a **What's new** link, **Update when idle** and **Update now**. What's new opens Settings, Updates with the full notes. A build from a checkout has none, so there the link says **View update**. The card stays visible while work finishes or Ri is in use, and hides while those details are open. Every press shows on the click, before the Home has answered (`useUpdateChange` in `src/hooks/use-service-status.ts`), and one the Home refuses goes back with the reason. Update when idle puts the card away for good. Update now with work running first says what it would end, on the click: the window keeps asking the Home what runs while the card is up (`useRunningWork`). **End them and update** goes ahead. If that work finishes first, the card goes back to the two choices. That button never sits where Update now was, and Cancel does, so pressing there again and again can't end a chat. After Update now, the card in that window says what the update waits for, if anything started meanwhile. **Hide** puts it away, and either way it comes back only to say the update failed. Other windows just lose the card, since there's nothing left to answer, and the row beside the chats says what the update waits for.
2. **Wait for one quiet minute.** There is no countdown or extra warning minute. Quiet means all of these:
   - **Nothing is running that an update would cut off:** no chat turn, no app task, no agent background task, no permission waiting on someone, and no terminal a window is showing or that's running a command. A request in flight finishes during the restart's drain (section 7.4).
   - **Nobody is looking at a preview:** a preview counts as use, though it never holds up someone pressing Update now.
   - **Nobody has used Ri for the whole minute:** no typing or clicking in any window, and no calls from agents connected over MCP ("Ri in other agents"). Any new activity starts this minute over.
   - **It's the right time:** the maintenance window and, for an update nobody asked for, the 12-hour spacing also still apply.
3. **Update.** The restart takes seconds (section 7.4).
   - Open windows then show a card with **What's new** and **Refresh** (section 4.3). The installed release's notes remain readable in Settings.
   - An agent whose MCP call lands in those seconds gets an error and retries, as it would after any dropped connection.

**Idle processes don't count as work.** The activity check (`activity()` in `src/service/main.ts`) asks what a restart would cut off, not which processes the server owns. Agent processes stay open for up to 30 minutes after a chat goes quiet (`IDLE_CLOSE_MS` in `src/lib/runner/local-runner.ts`) and resume from their session id when the chat continues, and the agent browser is meant to outlive the server. Counting them would stretch one quiet minute to about 31, and a helper process that never exits would block updates for good. So the check counts only the work listed in step 2, and the drain closes idle agent processes the way it always has (`closeIdleHarnessesForMaintenance`, called through `prepareIdle` in `src/lib/service/validation-boot.ts`). A terminal counts while a window shows it or a command runs in it, since nothing closes a forgotten one and walking away from a long job is normal. A preview doesn't count yet: `ri update` is a person asking, and phase C's quiet check adds it.

Around that rule:

- **Update when idle** is a yes to the rule above: it waits for work and for a quiet minute, and only drops the 12-hour spacing. It works with automatic updates off, where it's how to say "whenever it suits". It's about the moment, not the version, so a newer release takes the waiting one's place and is fetched right away. Update now was about the release on screen, so a newer one asks again. Before 2026-12-27 this button was **Not now**, which held the update for an hour. Its name said nothing about whether Ri would ask again or go ahead, and people who only wanted the card gone pressed it several times. Nothing is lost without it: an update never interrupts anyone, so there was nothing to put off. The hold itself remains as `ri update later`, for a window from before the change and for scripts, and behind **Don't update yet** in Settings while automatic updates are on. Without the hold, the next check of the feed would take the update on again within 20 minutes.
- **An answer counts until the switch starts.** Checking every file of a release takes up to half a minute, and an answer during it is taken and acted on as soon as the check is done.
- **Update now** (in the update notice, in Settings, or `ri update`) skips the quiet minute, and fetches the release first if it hasn't downloaded, as with automatic updates off. In the app, it names the running work it would end and asks. `ri update` waits for that work, and `ri update --now` doesn't.
- **Chats that Update now ends carry on by themselves** (section 6.3).
- **Automatic updates never stop running work.** A Home that is never quiet for a minute keeps its version, and after 24 hours `ri status` and Settings say what it is waiting for.
- **At most one automatic update every 12 hours,** so a Home on `latest` doesn't restart for every release. A release that arrives in between is picked up at the next one.
- **Only people who can change update settings (section 7.1) see the update notice's buttons.** Everyone else sees the refresh notice afterwards.
- **The rail also says an update is waiting.** For those same people, a quiet "Update ready" row above Settings names what it waits for and opens Settings, Updates. `ri update` waits only for running work, so without it a person who ran the command had no sign in the app that the Home hadn't switched.
- **A maintenance window** (`ri update when-idle --hour`) still narrows when step 2 can happen, and carries to later releases. Update when idle and Don't update yet in the app keep it, and Update now goes ahead of it.

For everything else:

| What | When it moves to the new release |
| --- | --- |
| The `ri` command | At its next run. The launcher points at the newest release, the same as Claude Code taking effect at its next start. |
| A browser tab or desktop window | When its person refreshes, or on its own if it's in the background (section 4.3). |
| A connected computer | Its server part when its Home moves, or first when the Home's next release needs it to (section 7.7). Its desktop app part at the app's next start (section 4.2). |

This sits between the tools before it. Hermes never updates itself: it shows a banner, waits for `hermes update`, and then drains running work for up to 30 minutes. OpenClaw leaves automatic updates off for its server by default. Turned on, they wait for running work, give a one-minute countdown, allow one hour's hold, and go ahead anyway after 15 minutes even if work remains. Its connected machines update by default, only when idle, at most every 12 hours. Ri is on by default like Claude Code and OpenClaw's machines, and borrows OpenClaw's hold and spacing. It uses a ready card and a quiet minute instead of a countdown, and has no forced deadline, because a Home's running work is a person's agents mid-task.

### 7.3 Channels

Published releases come on two channels, matching Claude Code's names, which are the ones people already know:

- **`stable`** is the default.
- **`latest`** gets every release as it ships.

The channel is a preference on each computer, not part of a build (`ri update --channel`, or Settings > Updates under Advanced). A channel's pointer can't move backwards on a computer, each channel keeping its own order. Nothing moves to an older version by itself either, so someone who installed from a newer `latest` build and is on `stable` stays put until `stable` catches up.

### 7.4 Switching a Home to a new release

The steps build on `UpdateCoordinator.apply` today. Each Home's own controller runs them for that Home, with its own journal.

1. **Wait and drain.** Wait for the quiet stretch (section 7.2), which Update now and `ri update` skip. While chats, background tasks or questions to a person are running, it only waits: the Home stays open and nothing is hashed, so `ri update --now` can act at any moment. Then drain new work and in-flight requests, and close idle agent processes (existing). A running turn holds its lease until it ends, so Update now stops waiting after 15 seconds and stops the server, which ends the turn. Any other request gets the same 15 seconds and no more, so one left open, such as a page on a laptop that went to sleep, never holds up an update. An idle agent that won't close ends with the server. Only work from section 7.2's list that starts during the drain reopens the Home and waits 5 minutes before the next try, unless someone asks again. A backup is a process of its own that outlives the server, so it's asked about before anything closes, and Update now waits for it too. Any other `ri` command still running once the server has stopped starts it again and waits the same 5 minutes.
2. **Stop the server** (existing).
3. **Snapshot the config folder and the database, every time.**
   - **Why every time.** A release changes stored data at startup even without migrations: `initDatabase` rebuilds search tables and triggers and runs backfills (`src/lib/db/index.ts`), and `migrateIntegrationStorage` converts the connector settings folder (`src/lib/integrations/storage.ts`). So "no new migrations" doesn't mean the old release can read what the new one leaves behind, and only a snapshot makes going back exact.
   - **The database copy must include writes still in its log.** Ri runs SQLite in WAL mode (`journal_mode = WAL` in `src/lib/db/index.ts`), and a stop can end in `SIGKILL` (`src/service/main.ts`), so committed writes can still sit in `data.db-wal`. With the server stopped and the exclusive access lease held, the controller runs `PRAGMA wal_checkpoint(TRUNCATE)` and confirms the WAL is empty, then clones the file: `clonefile` on macOS, or a reflink on Linux filesystems that support it. Both are instant and take no extra space until the database changes. If the checkpoint can't finish or the filesystem can't clone, it falls back to SQLite's backup API, today's path (`createCheckpoint` in `src/lib/service/checkpoint.ts`), which reads the log correctly. Tested with a writer killed after committing (`src/lib/service/snapshot.test.ts`).
   - **How it clones on macOS.** Through `cp -c`, after checking that the snapshot folder is on the same APFS volume (`statfs` type 26). Measured while building: Node's `COPYFILE_FICLONE` flag makes a full copy on macOS (a 300 MB file took 300 MB) and `COPYFILE_FICLONE_FORCE` fails with `ENOSYS`, while `cp -c` took no space. Linux uses `COPYFILE_FICLONE_FORCE`, which works on btrfs and xfs.
   - **Where it goes.** The snapshot is kept in the Home's work folder (`.work/update-snapshots`), on the same disk as the database, so a clone works and a restore can rename instead of copy. The nightly backup leaves the work folder out.
   - **Space: a small margin, and a safe failure.** With a clone, an update needs 2 GiB free. Without one, it needs the database's size plus 2 GiB, because the backup API copies it all at once. An update that doesn't fit waits and says how much it needs. A true worst case can't be budgeted ahead of time, since a clone grows as a migration rewrites pages and SQLite needs room for its log. It doesn't have to be: migrations run in one transaction during the check-only start, before anything is committed, so running out of space there cancels the transaction, the update fails, and the old version keeps running on an untouched database. Requiring the database's size free would block every update on the owner's Mini (20.1 GiB database, 15 GiB free).
   - **Restoring needs no extra space.** A restore renames, never copies. The failed database, with its `-wal` and `-shm` files, is moved aside, and the snapshot is renamed into its place. Config files the newer release added are moved beside it, never deleted, because they can break the restored state: `migrateIntegrationStorage` refuses to start when an old and a new store both exist. The files that say how the service runs the Home stay (`service-supervision.json`, `local-service.json`). Today's restore makes two full copies, one of the failed database and one staging copy of the snapshot (`restoreCheckpointDatabase` in `src/lib/service/checkpoint.ts`). With the owner's 19.6 GiB database and 24 GiB free, it could run out of space at exactly the moment recovery is needed.
   - **Keeping snapshots.** Each Home keeps one snapshot, replaced by its next update and deleted after 7 days. A failed database moved aside by a restore is kept 7 days for diagnosis, or deleted sooner if free space falls below the warning level in section 6.5.
   - **Not copied:** attachments and the work folder, because no release changes them.
   - **Today** the checkpoint copies every file under the root, config and work folders, plus the database, on every update. For the owner's Home that is a 19.6 GiB database plus everything else, on a disk with 24 GiB free.
4. **Start the new release once in check-only mode, every update** (existing: the validation boot). In this mode the server only opens and prepares the database:
   - `instrumentation.ts` returns before starting any background work (`validationBoot` in `src/lib/service/validation-boot.ts`).
   - The server and its WebSocket refuse requests (`RI_SERVICE_VALIDATING` in `src/service/http-server.ts` and `src/lib/trpc/ws-server.ts`).
   - **Nothing that gets slower with the size of the database runs here as a matter of course.** The Home is offline, so an update's downtime follows what the update changes, not how much history there is. Links between records are checked only by a migration that can touch existing rows (`keepsRows` in `src/lib/db/migrate.ts`), before it commits. Adding a table, a column or an index, or renaming or dropping a column, can't break one: 44 of the first 50 migrations. Search indexes that point into another table by rowid are compared with it after any migration (`checkSearchIndexes`), in milliseconds.
   - **There is no check for file damage.** It can't help here: going back restores a copy of the same file, so damage from before the update comes back with it, and a migration commits in one SQLite transaction. The nightly backup checks its own copy (`quick_check` in `src/lib/home/backup.ts`), where finding something costs no downtime. Until 2026-12-10 a full `integrity_check` and three link checks ran on every update with a migration. On a 31 GB database they were most of a 10 minute outage.
   - **An index on a large table still costs its build.** One on `chat_events` reads every row, up to two minutes on that database.

   A normal start immediately does work outside the database: it re-sends unanswered chat messages, resumes agent requests and recovers interrupted moves (`instrumentation.ts`). If a new release did any of that and then failed, restoring the snapshot would erase the record of the work but not the work itself, and the old release would do it again. So **nothing that acts outside the database runs before the update is committed.** When the check-only start passes, the coordinator commits (existing: its `committed` phase).
5. **Activate through the launcher.** The controller writes an activation record next to the Home's record (the candidate release, the previous one, the time), points the Home at the candidate, and exits with code 75. The launcher, which never changes, then starts the candidate's controller. That controller writes a "starting work" mark just before it starts its server, the first moment anything outside the database can happen.
   - **If the candidate exits or misses the startup deadline before writing that mark, twice,** the launcher points the Home back at the previous release, marks the snapshot to be restored, and starts the previous release's controller. That controller restores the snapshot before anything opens the database, and reports the failed update. Up to that mark only the check-only start has run, so the restore is exact and nothing happens twice.
   - **Once the mark is written,** the launcher clears the activation record. From then on the new release has started work, so a failure is the controller's to handle (section 6.2), and rollback is on request (section 7.6).

   This doesn't depend on the candidate's own code working at all, which a crash in its controller's startup would otherwise defeat. Because the launcher starts the next controller itself on code 75, launchd's 30-second relaunch throttle (`ThrottleInterval`) never adds to the downtime.
6. **Refresh what the release installs** (section 9).
7. **Watch the first 10 minutes.** If the new release crash-loops (section 6.2), section 7.6 applies.

A typical update is a drain, a stop, a WAL checkpoint and clone, the check-only start and the real start: seconds of downtime. Measured while building, on a real release: 4 to 5 seconds from the request to stop to the first page served, and about 2 seconds for a rollback. The first switch onto a release that has never run, on a busy machine, took 19 seconds. That needs the release hashed once per update, in full, while the Home still serves (about a minute for its 170,000 files). The steps while the Home is offline, and the new controller's own startup, check only the manifest and the files a Home starts from (`checkRuntime` in `src/lib/service/runtime-manifest.ts`). Hashing at each of those steps had made the same switch take 118 seconds. If the two starts turn out to cost too much, a later change can merge them into one start that holds back every outside action until the commit. It isn't built unless the measurement calls for it.

### 7.5 Keeping releases

**One lock for the whole installation** (a lock file in the store) covers publishing a staged release, switching any Home's pointers and deleting a release. Hashing and copying a release take minutes and run outside it, because a Home switching its pointers while it's offline waits only 5 seconds for the lock. Staging hashes in full only what the store keeps, the new copy or the release already stored, and reads just the manifest from the folder it copies from. Hashing both read a desktop app's 4 GB release twice on every first start (`stageRelease` in `src/lib/service/store.ts`). Today's staging lock is per Home's runtime folder (`stageRuntime` in `src/lib/service/runtime.ts`) and the updater's busy flag lives in one controller's memory (`src/lib/service/update.ts`), so neither covers two Homes sharing a store.

**A release is kept while anything uses it:**
- any Home's record names it (running, previous, or waiting to activate)
- an activation record or a snapshot restore names it
- any running process runs from it, which one process-table check before deleting finds. A chat's own `ri` pins absolute paths into its server's release (`src/lib/executor/session-cli.ts`), so a release can still be in use after its Home has moved on
- it is the newest release

Everything else is deleted after a switch, as Claude Code keeps the two newest versions plus any in use.

Releases never change after staging, so staging hard-links every file whose checksum matches a file already in the store. A release that changes only code then costs only its changed files, not another 3.3 GB. Measured: 38 to 47 MiB for each release after the first. A release copied in rather than moved (the desktop app's own, on its first launch) is cloned with `cp -c` on APFS before its shared files are linked, because Node's copy would write all of it again.

Deleting a release removes over 150,000 files, which takes seconds. The controller renames it out of the store under the lock, which is instant, and deletes it without blocking its event loop, since the HTTPS gateway runs on that same loop and a synchronous delete stalled every request for 8 seconds.

### 7.6 Rollback

- **A release that never started work is rolled back automatically.** Its check-only start failed (section 7.4 step 4), or its controller exited before marking that it was starting work (step 5). Up to then only the check-only start has run, which changes the database and config and nothing outside them, and the snapshot from step 3 undoes that. The Home returns to exactly its state before the update, nothing it did is repeated, and status says the update failed and why.
- **A release that has started work is rolled back only on request.** Once its server runs, it may have sent messages, resumed agent work and written chats, tasks and notes in its format. Restoring the snapshot would lose those records without undoing the work. If such a release crash-loops, it slows to retries (section 6.2) and status says rollback is available. `ri update --rollback` (or Settings, with this computer's own key) restores the snapshot after listing what would be lost: chats, tasks and notes changed since the switch. It also warns that work the new release already did, such as a message it sent, may be done again by the old one, because the restored records no longer show it happened.
- `ri update --rollback` on a healthy Home works the same way.
- **Rollback is possible for 7 days,** as long as the snapshot from the switch is kept (section 7.4 step 3). `ri update --rollback`, `ri status` and Settings show until when, and after that say it has expired. A snapshot a recovery still needs is never deleted, whatever its age. Once a new release has started work, its snapshot only serves a rollback on request and follows the 7-day rule.
- **Recovery reads a record, never the disk.** Every step that destroys something first records what it is about to do, and a step's evidence goes only after the record saying it finished. A rollback writes its intent to the update journal before it restores anything, so a crash at any point finishes the rollback when the controller next starts. What recovery restores comes from that record too, because a restore moves the database aside for a moment and a folder without one looks like a new installation.

### 7.7 Keeping versions aligned

Several things have a version, and this design keeps them in step:

| Pair | How they stay aligned |
| --- | --- |
| A Home and the pages it shows | Always the same, because the Home's server serves them. A tab loaded before an update is handled by section 4.3. |
| The desktop app and a Home on the same computer | The same installation, so one update covers both. When the app's own part changed, the window relaunches as part of the Home's update (section 4.2). |
| The `ri` command and a Home | Commands about a Home run that Home's release (section 3.2). |
| A connected computer and its Home elsewhere (a laptop and the Mini) | See below. |

A connected computer has three parts, and each follows its Home differently:

- **What it shows** needs nothing. The pages come from the Home, so the Home's update is already the window's update, after a refresh (section 4.3).
- **Its own server part** runs only if the computer runs chats for its Home (the "Run agents on this device" option). It never runs a release its Home can't talk to, and it moves:
  - **after its Home, normally.** When the Home moves, it fetches the Home's version from the published releases and switches right away, or after the chats it is running finish.
  - **before its Home, when the Home's next release needs that.** Today a Home refuses to update while an enrolled computer couldn't talk to the new release, and asks for "a compatible bridge first" (`homeCompatibilityReasons` in `src/lib/workers/update-compatibility.ts`). Waiting for the Home there would deadlock. So when the Home's update is waiting on it, the connected computer moves to the newest published release that both its current Home and the Home's next release can talk to (a bridge release), and then the Home moves. Publishing keeps bridge releases available for exactly this. A computer the Home's running release already refuses doesn't hold the update, as long as no work from the Home is out on it and the next release keeps every protocol and journal format the running one accepts: it delivers nothing today, so the update strands nothing, and it needs its own update either way. Found live: an old desktop app on another Mac held every update, because each refused request records it as not stopped.
- **The desktop app's own part** downloads only when the app's files changed, and takes effect at the app's next start (section 4.2).

A Home on a version that isn't published, such as one built from a checkout, is the exception. A connected computer can't fetch that version, so it keeps its own, and the compatibility contract (`src/lib/releases/compatibility.ts`) decides whether the two still work together. Both versions show in `ri status` and Settings, and so does which one needs updating.

The pieces exist today: `/api/version` returns the Home's release and API protocols, and connected workers negotiate their protocol (`negotiateWorker`). A Home could also hand its own release to its connected computers. That would align source-built setups too, and is future work.

## 8. Building from a checkout

This origin is for contributors and the owner's own Homes. It produces the same kind of release as a published one, made with the same packaging script, so the owner's Home exercises the path every user gets. It is manual only: `ri update` builds when the owner runs it, and nothing builds on a schedule.

- `ri update --from ~/ai-task-manager` sets the origin, and `ri update --from published` returns to published releases. With a checkout origin, `ri update` builds and then switches as in section 7.4.
- **Which commit.** Ri fetches `origin`. Of the checkout's `main` and `origin/main`, it builds whichever contains the other, which is the newest committed `main`, pushed or not. If they have diverged, it stops and says so. Uncommitted changes are never built.
- **The checkout is never touched.** Not its working tree, its index or its branch. Ri builds in a separate worktree at that commit (`git worktree add --detach`) inside the installation's own build folder. A clean worktree builds with a 15.6 GB peak against 30.7 GB in the full checkout, measured for cd1b09fc.
- **How it builds.**
  - **On the Node the commit pins.** Packaging refuses any Node but the one `.nvmrc` names, so native modules match the runtime the release ships. The installed `ri` runs on the newest release's Node, which is usually that one. When it isn't (a contributor's `pnpm cli:dev update` on their shell's Node, or a commit that moves the pin past the release doing the building), the build gets the official portable Node of that version once, checked against nodejs.org's checksums, keeps it in the build folder's download cache beside the archive packaging ships, and runs install and packaging on it (`buildNode`).
  - `pnpm install --frozen-lockfile` runs in the worktree. pnpm's store links packages instead of copying them.
  - Packaging uses `desktop/package.mjs --headless --release-dir <folder>`, which runs `next build` through `scripts/next-build.mjs` and writes the release straight into that folder. It skips the distribution copy and the archive a published release needs, and clones the deployed dependencies with `cp -c` on macOS (2.8 GB copied before), and the store then moves the files in instead of copying them (`stageRelease(..., { move: true })`). A build needs 8 GiB free and says so if it isn't.
  - The build runs at lower priority (`taskpolicy -c utility` on macOS, `nice -n 10` on Linux), so the Homes keep their share of CPU and disk while it runs.
- **Memory.** Lower priority doesn't reserve memory. A build competes with the Homes for it, and when memory runs short macOS compresses and swaps, which slows everything, the Homes included. A clean-worktree build's 15.6 GB peak is half the Mini's 32 GB, so the Homes stay up but slower for the few minutes it runs. `scripts/next-build.mjs` stops only a runaway (64 GB by default). The owner chose this over stopping builds at a fixed share of memory (section 13.1). The owner decides when to pay the cost by running `ri update`, and phase A measures it with both Homes serving real traffic.
- **The result.** The release is stored (section 7.5), the worktree is removed, and each Home switches as in section 7.4. The release records its commit in `server/ri-release.json`, inside its manifest, so status reads "main a8eb6398". The release identity keeps its strict wire format: its build is the manifest id, as for any packaged release.
- **If the build fails,** the Homes keep running the current release. `ri update` prints the step that failed and the path to its log.

## 9. What Ri installs outside its folders

Ri writes several things outside its own folders, and every one of them must keep working across updates. The rule: **nothing Ri writes outside its folders points into a release folder or a checkout.** Each one points at the `ri` launcher or at a Home's address, and is refreshed when a Home switches releases.

| What | Belongs to | Today | In this design |
| --- | --- | --- | --- |
| **Ri's own skills**, used by every chat a Home runs (`<app-root>/skills`, rendered into `<work>/skills`) | The Home, from its release | Refreshed by the foreground `ri start` (`src/cli/commands/start.ts`), onboarding, `ri skills` and Settings (`installAppRootSkills` in `src/lib/agent-skills/shipped.ts`). The background service never refreshes them, so a desktop or supervised Home keeps its old skills after an update. | Refreshed on every server start, which includes every update. The write is idempotent (it already skips unchanged files), so the cost is near zero. |
| **Global skills**, for every agent on the computer, if the person opted in (each harness's user folder: `~/.claude/skills`, `~/.agents/skills` and the rest, from `globalSkillFolders`) | The installation | Written from one Home's folder and marked with that Home's path (the copy marker in `shipped.ts`), and skipped entirely under the desktop app and the service (the `RI_DESKTOP` check in `src/cli/commands/start.ts`) | Written by the server of the Home that `ri agent` reaches without `--root` (section 3.4), every time it starts, which includes every update, and only when the person turned global skills on. A skill then describes exactly the commands the Home it reaches has. Other Homes on the computer leave them alone. Since the skills call `$HOME/.local/bin/ri`, that server also installs the launcher when this computer has a release to run (`src/lib/agent-skills/startup.ts`). Skills don't say bare `ri`. Codex runs commands in a login shell that puts `/usr/bin` first, where macOS's own `ri` lives, so `ri agent` from the coordinator skill (`skills/tasks-notes/SKILL.md`) can reach Ruby's documentation tool instead. Every skill template writes `"${RI_SESSION_CLI:-$HOME/.local/bin/ri}"`. Inside a Ri chat that is the chat's own pinned `ri`, and anywhere else it is the launcher. The text is identical on every computer and in every release, because the launcher's path is fixed by convention (as Claude Code's `~/.local/bin/claude` is), so nothing is filled in per computer and nothing can drift. If Ri is removed, an agent gets "no such file" instead of quietly running another program. |
| **"Ri in other agents" entries** (MCP servers in Claude Code, Codex and the other harnesses' user configs, `src/lib/external-ai/local-setup.ts`) | The Home | They hold the Home's local MCP address (`localMcpUrl`, from `getLocalBaseUrl`) and its token | Unchanged, because a Home keeps its address through takeover, restarts and updates (section 10.3). `ri doctor` reports an entry that no longer answers. |
| **The `ri` launcher** (`~/.local/bin/ri`) | The installation | The desktop app's `ri-desktop`, or the checkout's own `ri` linked in `~/Library/pnpm/bin` | One launcher, rewritten only when its own format changes |
| **Two lines at the end of a shell's startup file** (`~/.zshrc`, `~/.bashrc` and bash's login file, fish's `config.fish`, or `~/.profile`) | The installation | A PATH line in the login profile, which version managers override | Added only when a new terminal runs another `ri`, each marked `# Added by Ri`, and they name the launcher's fixed path, never a release (section 9.1) |
| **The Home's OS job** (`app.ri.service.<id>`) | The installation | Points at a per-Home runtime launcher | Points at the installation's launcher (section 10.1) |

The owner's nightly backup job (`app.ri.home-backup`, from `pnpm backup install`) is an exception. It runs the checkout's own `tsx` and `scripts/backup-home.ts` (`dailyBackupPlist` in `src/lib/home/daily-backup.ts`), so it keeps needing the checkout. It isn't a product feature, so it stays that way. Making backups part of every Home is open question 6.

### 9.1 `ri` in a terminal

Ruby ships a documentation tool called `ri` too. macOS 26 still has it at `/usr/bin/ri`, Ubuntu's `ruby` package installs one, and rbenv, asdf, mise, chruby and Homebrew's Ruby put their own first on the PATH. mise and chruby do it again in a prompt hook, after every startup file has run. So Ri checks which `ri` a new terminal runs instead of assuming, and when it isn't the launcher, Ri adds what holds against all of them.

- **The check** (`checkTerminal` in `src/lib/service/terminal-command.ts`). Ri starts the person's own shell (`$SHELL`) the way a new terminal does: interactive and login, and on Linux also bash without login, as desktop terminals open it. It starts from the home folder with only the system PATH, runs the prompt hooks once as a terminal does before the first command, and asks the shell what `ri` is. The shell gets no input, writes to /dev/null, and runs in its own session, so it can't open `/dev/tty`. It and everything it started are killed after 10 seconds. A startup file that asks a question, hangs or prints can't stall the check or show through. macOS has no `timeout`, so install.sh keeps time with a loop and kills the process group.
- **The repair**, only when the check finds something else. Two lines go at the end of the file the shell reads last: `~/.zshrc` (or `$ZDOTDIR/.zshrc`), fish's `config.fish`, or for bash `~/.bashrc` and its login file (whichever of `~/.bash_profile`, `~/.bash_login` and `~/.profile` exists, never a new one that would hide another). Other sh-family shells get `~/.profile`.
  ```sh
  export PATH="$HOME/.local/bin:$PATH" # Added by Ri
  function ri { if [ -x "$HOME/.local/bin/ri" ]; then "$HOME/.local/bin/ri" "$@"; else command ri "$@"; fi; } # Added by Ri
  ```
  The function is what holds. A shell runs a function before it searches the PATH, so no hook or later line that reorders the PATH changes what `ri` runs. The PATH line is for what doesn't see shell functions (scripts, `env ri`, `xargs`, `command -v`). If the launcher is removed, the function falls through to the next `ri`, Ruby's included.
- **The mark.** Every line Ri adds ends with `# Added by Ri`. Ri finds its lines by that mark, moves them back to the end when something was added after them, never writes them twice, and leaves every other line as it was. It writes in place, so a startup file linked from a dotfiles folder stays a link. Deleting the marked lines undoes it. The `~/.zprofile` line older installs wrote stays, harmless.
- **The evidence** (2026-11-19, macOS 26.3 with zsh 5.9, bash 3.2 and fish 4.9.3, real rbenv, mise 2026.11.10, asdf 0.20.2 and chruby, and Homebrew's Ruby as the PATH line its install suggests). The old line in `~/.zprofile` lost to every one of them. A PATH line at the very end of `~/.zshrc` held against rbenv, asdf and Homebrew's Ruby, but mise's and chruby's hooks put Ruby's `ri` back in front at the first prompt, and a Ruby line added after Ri's beat it in every shell. The function held in every case, in all three shells.
- **Where it runs.** The install script, in POSIX sh, before it prints "Run: ri start". "Add `ri` to Terminal" and `ri doctor --fix`, both through `addToTerminal` (`src/lib/service/add-to-terminal.ts`). `ri doctor` and `ri update` run the check only, and name the fix by the launcher's full path, `~/.local/bin/ri doctor --fix`, since plain `ri` is the program in the way. The sh and TypeScript copies carry the same probes and lines. `src/lib/service/terminal-command.shells.test.ts` runs both in real zsh, bash and fish against throwaway homes and checks they write the same files.
- **Ruby's `ri` keeps working** (`src/cli/lib/ruby-ri.ts`). When Ri's `ri` gets a Ruby documentation lookup instead of one of its commands (`ri Array#each`, `ri String`, `ri File::Stat`, `ri rdoc:README`, or one of Ruby's options such as `ri -i`), it runs the next `ri` on the PATH that isn't Ri's, with the same arguments, terminal and exit code. A lookup is a capitalized name, or Ruby's method or page syntax. Ri's commands, its options and anything one edit from a command (`ri Statsu`) stay Ri's. A word that is no command gets an error instead of starting Ri, and the error names Ruby's `ri` when nothing of Ri's is close.
- **A partial download runs nothing.** install.sh is all functions, and its last line calls `main`, so `curl | sh` cut off partway does nothing (`scripts/install.test.ts` cuts it at every line).

## 10. Moving existing installations

### 10.1 Today's per-Home runtime folders

Existing per-Home runtime folders (`runtime/<home id>/`, from a packaged desktop app) are left where they are, because a running controller and chats' `ri` launchers point into them. New releases go into the shared store. A Home moves to the store at its first update, and its old folder is deleted by the rules in section 7.5 once nothing uses it.

A Home's LaunchAgent or unit doesn't change: it already runs the Home's own launcher, `runtime/<home id>/launch`, and only the launcher's contents change (format 2). So that change needed no new entry in the installer's list of earlier templates (`previousDefinitions` in `src/lib/service/install.ts`).

**The LaunchAgent's kind (December 2026).** The LaunchAgent now sets `ProcessType` to `Interactive`. Without it, launchd applies what its manual calls light resource limits, and everything Ri starts inherits them. On a Mac mini, everything ran at priority 20 where an app gets 31 or more, and timers were held back. A page in the agents' browser drew 13 times a second. The same page drew 60 times a second as an interactive job, minutes apart. Plain computing was about 10% slower. Interactive means the limits apps have, which is what an agent gets when it's run in a terminal, and the kind fits: a person's screens wait on this process. `taskpolicy -a` on the browser alone recovered only part of it, since the limit is inherited. systemd has no such default, so the Linux unit is unchanged.

A Home that's already installed picks this up at its next `ri stop` and `ri start`, which replaces the earlier template. `ri update` alone keeps the loaded job.

No such folders exist on the owner's Mini. A packaged desktop app on another computer, such as the owner's MacBook, may have one.

### 10.2 The owner's Mac Mini

All three Homes move once phases A and B (section 12) are on main. Every step names its folder and the launcher's full path, because bare `ri` isn't the launcher until step 5: a login shell finds Ruby's `/usr/bin/ri` first, and an interactive one finds the checkout's copy in `~/Library/pnpm/bin`.

1. **Install from the checkout.** Run `pnpm cli:dev update --from ~/ai-task-manager`. This builds `main` into a release and installs `~/.local/bin/ri`. A build needs 8 GiB free. All three Homes keep running as they are: `ri update` leaves a Home that hasn't moved to a release alone, and says how to move it. From here, stop using `personal/ri-homes.sh`: its `pnpm cli:dev start` would now move `~/ri` under the OS by itself, since plain `ri start` keeps a Home running once a release is installed.
2. **Move the team Homes first, as a rehearsal.** Run `$HOME/.local/bin/ri start --root ~/ri-team-huffine`. Its unsupervised controller hands off to a supervised one on the new release, using the handoff `installService` already performs, and keeps `https://localhost:42242`. It refuses while work is running there.
3. **Move the other team.** Run `$HOME/.local/bin/ri start --root ~/ri-ballcoach`, which keeps `https://localhost:62982` the same way.
4. **Move the personal Home.** It runs detached, started by `personal/ri-homes.sh`. Run `$HOME/.local/bin/ri stop --root ~/ri`, then `$HOME/.local/bin/ri start --root ~/ri`. It keeps `http://localhost:4224` (section 10.3). This ends every chat running under that server, including any agent chat, so it's for the owner to run, not an agent.
5. **Clean up.** Remove the checkout's own `ri` link in `~/Library/pnpm/bin`, and make sure `~/.local/bin` comes before `/usr/bin` in the shell's PATH, so `ri` is the launcher. `ri doctor` says which `ri` a terminal runs.
6. **Check, then restart once.**
   - `ri status` shows all three Homes running and kept up by the OS.
   - A browser tab opened before the move still works after refreshing.
   - A Claude Code and a Codex MCP call to the personal Home succeed.
   - The Beamd address answers.
   - Restart the Mini and confirm all three Homes come back through automatic login, with nobody touching it. This is the qualification test for section 2.1.

**Migrations at the move.** A Home moving to its first release has no update snapshot behind it. So when its controller finds migrations to apply, it copies the database first and logs where (`startHome` in `src/service/main.ts`). `ri update --rollback` then says that copy exists and that there is nothing older on this computer to go back to. On 2026-11-05 all three Homes had applied all 32 migrations on `main`, so a move then changes nothing in the database. A migration that fails undoes itself, since it runs in one transaction.

After that, picking up `main` is `ri update`, which builds once and switches every Home. [environments.md](environments.md) "Production on the Mac Mini" describes the result.

### 10.3 Keeping a Home's address

Today the two ways of running a Home serve different addresses:
- A Home started in the foreground serves `http://localhost:4224` (`DEFAULT_PORT`, chosen in `src/cli/commands/start.ts`).
- The background service picks `https://localhost:42242` or the next free port, with a generated certificate (`startHome` in `src/service/main.ts`), and saves it in `local-service.json`.

A takeover that moved the personal Home to the service's address would break everything that holds the old one:
- "Ri in other agents" entries in Claude Code and Codex (section 9)
- open tabs and bookmarks
- pairing links
- the tunnel, whose health check compares its port with the running port (`src/lib/auth/auto-tunnel.ts`)

So a takeover keeps the address:
- **Before the service first starts a Home it is taking over,** it records the Home's current port and scheme (from the Home's running port, as `getRunningPort` reads it) in that Home's `local-service.json`.
- **The service then serves that address.** For a Home that ran on plain HTTP, that means the service serves plain HTTP on that port, which `startHome` doesn't do today.
- **If the port is held by something else at takeover,** the takeover stops and says what holds it. It doesn't pick a new one.
- **A Home created by the service** keeps whatever address it got the first time, as today. A team created with `ri team create` gets its address from the service this way. A personal Home created by `ri start` gets the address a terminal start would have given it: `http://localhost:4224`, or the port passed with `-p`.
- **`-p` doesn't move a Home.** Once a Home's address is recorded, `ri start -p` with another port stops and says the Home's address, instead of breaking the tabs, agents and tunnel that use it.

## 11. What changes in the code

| Today | Change |
| --- | --- |
| Each Home has its own runtime folder, launcher and update record (`getRuntimeInstallDir` in `src/lib/service/paths.ts`, `src/lib/service/runtime.ts`) | One store per installation under one lock, a record per Home, and one `~/.local/bin/ri` launcher. Each Home keeps its own controller and update journal (sections 3.2 and 7.5). Existing per-Home folders stay until nothing uses them (section 10.1) |
| Every command assumes `~/ri` unless told otherwise (`getAppRoot`) | `ri start` and `ri team create` still name a folder. Other Home commands find the Home from the installation's records (section 3.4) |
| `ri service install` refuses anything but a staged runtime (`definition()` in `src/lib/service/install.ts`), and recognizes one earlier job template | Supervision runs the installation's launcher for any Home, with a second earlier template it may replace. A checkout becomes an origin, not something a Home runs from |
| Creating a Home doesn't supervise it: `ri team create` calls `startBackgroundService` (`src/cli/commands/team.ts`), `ri start` runs in the foreground (`src/cli/commands/start.ts`), and the desktop app's "Use this device as Home" leaves Start at Login separate (`desktop/main.ts`) | Creating supervises, and `ri start` takes over an unsupervised Home (section 4) |
| The service always picks its own HTTPS port (`startHome`) | A takeover keeps the Home's port and scheme, including plain HTTP (section 10.3) |
| The controller exits when the server dies and doesn't probe it (`src/service/main.ts`) | Restarts, hang probe, memory limits, and slowed retries that never give up (section 6.2). The perf rollups gain memory fields |
| The runtime launcher starts the controller once, and the OS throttles relaunches to one per 30 s | The launcher keeps an activation record, puts the previous release back when a candidate's controller won't start, and loops on exit code 75 (section 7.4) |
| A downloaded update waits for approval, and the shell updater doesn't download (`src/lib/service/update.ts`, `desktop/shell-update.ts`) | Automatic download and the timing in section 7.2 |
| The activity check counts every process the server owns, idle agent processes included (`activity()`) | The quiet check counts only work in progress (section 7.2) |
| Only this computer's own pairing key can change update settings (`isInstallationOwner`) | The personal Home owner's paired devices may also switch automatic updates and press Update now (section 7.1) |
| Every viewer reloads by itself when the build changes (`ServiceConnection`) | A prompt in a visible tab, a reload in a hidden one (section 4.3) |
| The checkpoint copies the whole Home on every update (`src/lib/service/checkpoint.ts`) | The config folder and a WAL-checkpointed clone of the database, every time (section 7.4) |
| Restoring a snapshot makes two full copies (`restoreCheckpointDatabase`) | An update needs free space for the database's size, and a restore renames (section 7.4) |
| The desktop bridge check runs only for a Home on this computer (`desktop/backend.ts`) | It runs for remote Homes too, against the bridge every Home's pages get (section 4.2) |
| A Home whose update an enrolled computer can't follow waits for a bridge (`homeCompatibilityReasons`), with nothing to move that computer | The connected computer moves first to a bridge release (section 7.7) |
| Releases come only from the signed feed (`checkRelease` in `src/lib/service/release.ts`), and no feed is published | A checkout origin, built on request (section 8). Publishing the feed is phase E |
| A connected computer updates on its own schedule | It follows its Home's version (section 7.7) |
| Staging never moves an existing Home to a new release (`stageRuntime`) | Only the coordinator switches a Home, always |
| Releases are never deleted | Deleted only when nothing uses them, with hard-linked duplicates (section 7.5) |
| Ri's own skills refresh only on the foreground `ri start`, and global skills are skipped under the service and the desktop app | Refreshed on every server start and after every switch, from the release of the Home they reach (section 9) |
| The desktop's terminal command is `ri-desktop`, and the user fixes PATH (`desktop/main.ts`) | One `ri` launcher, with the Home's own release for Home commands (section 3.2) |
| Channels are `stable` and `beta` (`src/lib/service/update-settings.ts`) | `stable` and `latest` |
| `ri stop` has no lasting meaning under supervision | A recorded stop that survives restarts (section 6.4) |
| `ri doctor` doesn't check the OS settings that decide restarts (`src/cli/commands/doctor.ts`) | The checks in section 6.5 and section 9 |
| Installing supervision throws on anything but macOS and Linux | Task Scheduler adapter, phase E |

## 12. Build order

Each phase lands on main with its tests. The owner's Homes move after phase B, and from then on update with `ri update`. So everything that makes switching safe is in phases A and B. Phases A and B need nothing published.

**A. Installation, releases and safe switching.**
- The shared store, its lock, the per-Home records, and finding a Home without `--root`.
- Leaving today's per-Home folders in place (section 10.1).
- The launcher, with its activation record and its release choice for Home and installation commands.
- Retention by use, and hard links.
- The checkout origin, `ri update` (including `--now` and `--rollback`), the snapshot with its space check, rename restore and retention (section 7.4 step 3), the check-only start before every commit (step 4), and automatic rollback of a release that never started work (section 7.6).
- Section 9's skill refresh.

Tests:
- Commit selection against a fixture repository (ahead, behind, diverged, uncommitted changes).
- A snapshot taken with committed writes still in the WAL and the writer killed, then restored: every committed write is there.
- A candidate whose controller fails to import, and one whose check-only start fails: the launcher puts the previous release back and the database is exactly as before.
- A Home with an unanswered chat message while a candidate goes through its check-only start and then fails: the message is sent only once, by the release that ends up running.
- A restore with only the free space left after the snapshot: it succeeds by renaming. An update without room for its snapshot waits and says so.
- A restore interrupted between its renames finishes when it runs again, and running it again once complete changes nothing.
- Two Homes on one store: one waits to activate a release while the other switches and prunes, and nothing either uses is deleted. A running chat's `ri` keeps working after its Home moves.
- Retention, hard links, and the launcher's release choice with zero, one and several Homes.
- Skills refreshed after a switch, with global skills from the release of the Home `ri agent` reaches.

Acceptance:
- Build `main` and switch two Homes.
- Roll one back.
- Account for the disk used.
- Confirm the skills in `<app-root>/skills` and `~/.claude/skills` match the release.
- Measure the downtime of a switch.
- Measure a build while both Homes serve real traffic: the stalls in the perf log, and the memory and swap used.

**B. Supervision and takeover.**
- Creating a Home supervises it.
- `ri start` takes over an unsupervised or foreground Home and keeps its address (section 10.3).
- `stop`, `restart`, `status` and `logs` as in section 4.1.
- The controller's restart policy, hang probe and memory limits, slowed retries that never give up, and the handover loop.
- The recorded stop, memory in the perf log, and the `ri doctor` checks.

Tests: the restart policy with fake timers, plus `desktop/service-lifecycle-smoke.ts` extended to cover each trigger.

Acceptance:
- `kill -9` on the server: back within 10 s.
- `kill -STOP` on the server: restarted within 4 minutes.
- A server forced past 90% of its heap: restarted with the reason recorded.
- A server that crashes on every start: retries slow to once every 15 minutes and never stop, status shows the error, and an interrupted chat's message is sent again only at those retries.
- An interrupted chat after a restart: sent again, or shown as unread (section 6.3).
- A takeover of a foreground Home on `http://localhost:4224`: a tab opened before it works after refreshing, MCP calls from Claude Code and Codex succeed, and the tunnel answers.
- A takeover when port 4224 is held by something else: it stops and says what holds it.
- Restart the Mini: both Homes back through automatic login, with nobody touching it.
- A Linux VM with linger on: back after a reboot with nobody logging in.

**C. Automatic updates and alignment.**
- Automatic download and the rule in section 7.2: the quiet stretch, counting only work in progress, the update notice and its answers, and the 12-hour spacing.
- Who can change update settings (section 7.1).
- The 24-hour waiting notice, `stable` and `latest`, and the shell updater following the setting.
- The CLI's one-line notices, and the refresh notice in browsers and the desktop window (section 4.3).
- Connected computers following their Home, including moving first to a bridge release (section 7.7).

Acceptance, against a test feed:
- A Home with no window open, used only over MCP, with idle agent processes left from a chat, updates after one quiet minute (not 31), and an MCP call during the restart succeeds on retry.
- A Home with a window open shows the update notice as soon as it is downloaded. Update when idle puts it away. A chat or background task keeps installation waiting while the card stays visible.
- A busy Home never updates by itself and says why after 24 hours.
- From a paired laptop, the personal Home's owner switches automatic updates off and presses Update now. A team member can't, and neither can the laptop change the channel.
- A connected computer switches right after its Home, waits when it is running chats for it, and moves first to a bridge release when the Home's update needs it.

Built. Section 13.4 says what ran.

**D. Desktop surfaces.**
- First run that creates and supervises.
- The update notice and refresh notice in the app's window.
- Settings This computer and Updates, "Add `ri` to Terminal" and "Check for Updates…".
- Removing the old Tools items.

Acceptance: a fresh Mac account goes from first launch to a supervised Home in one click, survives a restart, and updates through the update notice. The app updating its own part needs the signed app from open question 2, so that check runs once one exists.

Built. Section 13.4 says what ran.

**E. Distribution.** The install script, a published feed with signing, bridge releases kept available, and the CI release matrix (macOS arm64 and x64, Linux arm64 and x64, already declared in CI). Also the Windows Scheduled Task adapter, with a Windows launcher and Windows release builds.

Acceptance: an SSH-only Linux server goes from `curl … | sh` and `ri start` to a paired Home that updates itself.

The Windows desktop port runs its Home while its window is open. Its Scheduled Task adapter and headless launcher remain future work. The shared [alpha workflow](alpha-builds.md) builds native installers for all five targets without publishing a release or update feed. The dated release verification remains in section 13.4.

## 13. Decisions, open questions and review

### 13.1 Decided

- **Supervision.**
  - The OS supervises an unchanging launcher, the launcher starts the controller, and the controller supervises the server. No other daemon.
  - Supervision is part of being a Home, never a separate step, with an off switch.
- **Commands.** The standard case takes no flags. `ri start` and `ri team create` name a folder (`~/ri` by default). Other commands find the Home themselves, and flags are for another folder, a second Home, source builds and rare settings.
- **Installation.**
  - One installation per computer, shared by the desktop app and the CLI. Releases belong to it, and Homes point at them.
  - Each Home keeps its own controller and update journal.
  - The folder says what kind of Home it is.
  - A Home runs an unchanging release and moves only through the update switch, including for the owner.
- **Addresses.** A Home keeps its address through takeover, restarts and updates.
- **Things outside Ri's folders.** Everything Ri installs outside its folders (skills, the launcher, agent connections, the Home's OS job) belongs to the installation or the Home and is refreshed by updates. Global skills follow the Home `ri agent` reaches. The owner's backup job stays checkout-dependent.
- **When updates happen.** Published releases update automatically, by one rule for every Home:
  - after one quiet minute, where chats, background tasks, MCP calls, open terminals and previews, and people all count, and idle agent processes don't
  - with no countdown. Update when idle puts the card away, and Update now says what it would end first
  - never stopping running work, and at most every 12 hours
  - the `ri` command picks up a new release at its next run, and windows and tabs through a refresh notice
- **Update settings.**
  - One switch for the whole installation, and setup never asks about it. `ri start` names the switch in one line of its output.
  - This computer's own key changes everything. The personal Home owner's paired devices may also switch automatic updates and press Update now. Team members never change them.
- **Switching versions.**
  - Every update snapshots the config folder and a WAL-checkpointed database clone.
  - The launcher puts the previous release back when a candidate won't start, without relying on the candidate's code.
  - Every update starts the new release once in check-only mode before it commits, and nothing that acts outside the database runs before the commit.
  - An update needs free space at least the database's size. A restore renames instead of copying, so recovery needs no more. One snapshot is kept per Home, for at most 7 days.
  - Rollback is automatic only for a release that never started work. After it has, rollback is on request, listing what it would lose and that work already done may be done again.
- **Connected computers.** A connected computer follows its Home's version, and moves first to a bridge release when the Home's next release needs that.
- **Source builds.** They happen only when the owner runs `ri update`, at background priority. They are stopped only on a true runaway (64 GB), not at a fixed share of memory, accepting that a build slows the Homes while it runs.
- **Crashes.** A crash loop slows its retries to once every 15 minutes and never gives up.
- **Interrupted chats.** They are recovered as they are today: replayed from their transcript or sent again. Any that aren't show as unread for the person to restart.
- **Channels.** `stable` and `latest`.
- **The command name.** The command is `ri`. The installer checks which `ri` a new terminal runs, and when it's Ruby's (macOS ships one in `/usr/bin`, and Ruby version managers put theirs first), adds two marked lines that make it Ri's, and Ri hands Ruby documentation lookups on to Ruby's `ri` (section 9.1). `ri doctor` says when a new terminal runs another `ri`, and `ri doctor --fix` fixes it. That covers people typing `ri`. Agents can't rely on PATH, so everything Ri writes for agents names `"${RI_SESSION_CLI:-$HOME/.local/bin/ri}"`, the same fixed text everywhere (section 9).
- **Stopping.** A stop survives restarts.

### 13.2 Open, or future work

1. **Agent work outside the server.** Chats are children of the server, so every server restart ends them. Moving the agent runners into the controller, or into their own supervised process, would let updates and memory restarts happen without waiting for idle or interrupting anything. This is future work, after this spec.
2. **Publishing.** The owner will choose the hosting. Nothing in phases A or B depends on it. What does depend on it:
   - Before phase C: a download address to keep. The feed's address is written into every installation (`release-policy.json`), so changing it later means migrating every installation. Also release signing keys: an offline Ed25519 root key every installation pins, and online keys the root lists in a signed keys file, so a leaked online key is replaced without reinstalling anything (docs/publishing.md, "Signing keys").
   - Before the desktop app goes to anyone else: a Developer ID. macOS opens an unsigned downloaded app only after a warning, and the desktop updater can't apply an update to an unsigned Mac app. This is the same Developer ID decision already open for notifications.
3. **Starting in a safe mode after repeated crashes.**
   - **Failure:** a message whose reply crashes the server is sent again at each retry, so the Home keeps crashing and spends a harness's usage each time.
   - **Likelihood:** low. Nothing like it has been seen, and the slowed retries already limit it to a few sends, then one every 15 minutes.
   - **Cost:** one flag the controller passes after the crash-loop threshold, telling the server to start without re-sending and to report which chats it held back.
   - It needs the owner's OK before it is built.
4. **A Home handing its release to its connected computers,** so source-built setups stay aligned too (section 7.7).
5. **Windows.** The first desktop preview uses native Windows, as decided on 2026-11-06. The Scheduled Task adapter and Windows launcher remain future work.
6. **Backups.** The nightly backup is an owner-only launchd job (`pnpm backup install`). Whether every Home should get one, kept by the same controller, is a separate decision.
7. **Before-login Macs.** A system LaunchDaemon for Macs that must serve before anyone logs in. Not planned, and it can't reach the login keychain.
8. **The desktop app and a plain HTTP Home on the same computer.** Decided in phase D: the app accepts one. A Home taken over from a terminal keeps `http://localhost:4224` (section 10.3), so its `/session` has no certificate, and on loopback there's nothing for one to protect (`isLocalPlainHome` in `desktop/viewer-trust.ts`). Moving it to HTTPS would change its address and break the agents connected to it.

### 13.3 Review, 2026-10-28

An independent review of the 2026-10-27 version checked its claims against the code. What it changed:

| Finding | Change |
| --- | --- |
| Startup changes stored data even without migrations (`initDatabase`, `migrateIntegrationStorage`), so skipping the database snapshot made rollback unsafe | Every update snapshots the database, and automatic rollback is limited to a release that never served (sections 7.4 and 7.6) |
| Cloning only `data.db` can miss committed writes in the WAL after a killed stop | WAL checkpoint before the clone, with the backup API as the fallback (section 7.4) |
| A candidate controller that can't start can't rescue itself | The launcher keeps an activation record and puts the previous release back (sections 6.1 and 7.4) |
| Moving and deleting today's runtime folders could break running Homes and chats, and the installer didn't already handle the template change | Old folders stay until nothing uses them, and the installer gets a second earlier template (section 10.1) |
| The Mini steps would have started the team Home twice and left the personal Home down | `ri start` names a folder, and every step names its root (sections 3.4 and 10.2) |
| A takeover would move the personal Home from `http://localhost:4224` to the service's HTTPS port, breaking agent connections and tabs | A takeover keeps the address (section 10.3) |
| A shared store needs one lock and must keep releases waiting to activate or still running | One installation lock, and retention by use (section 7.5) |
| The Settings gate is this computer's own key, not a remote owner check | Who can change update settings is now defined (section 7.1) |
| The quiet check would count idle agent processes and wait about 40 minutes | Only work in progress counts (section 7.2) |
| Stopping after 5 crashes broke the promise, and the re-send limit resets on restart | Slowed retries that never give up, which also bound re-sends. Safe mode is open question 3 (sections 6.2 and 6.3) |
| Connected computers waiting for their Home could deadlock with a Home waiting for a bridge, and remote windows have no bridge check | Connected computers move first to a bridge release (section 7.7). The bridge claim made here was itself wrong, and the second pass corrected it |
| Background priority doesn't reserve memory | The memory cost is stated plainly and measured in phase A, keeping the owner's choice not to stop builds at a fixed share (section 8) |
| Global skills from the newest Home could describe commands the reached Home lacks | They follow the Home `ri agent` reaches, and take over the old copy markers (section 9) |
| The backup job depends on the checkout | Stated as an owner-only exception (section 9) |
| Safety needed for the Mini's move sat in phase C, and "without a login" was imprecise | Snapshot, activation, rollback and single boot moved to phase A. "Through automatic login" (section 12) |

A second pass the same day found the design sound and three things still to tighten:

| Finding | Change |
| --- | --- |
| A new release that starts work and then fails can't be undone by restoring the database: a normal start re-sends unanswered messages and resumes agent requests (`instrumentation.ts`), so restoring would erase the record of that work and the old release would repeat it. The first pass's single start for releases without migrations had removed today's protection | Every update keeps the check-only start (the existing validation boot), nothing that acts outside the database runs before the commit, and automatic rollback stops at the moment the new controller starts its server (sections 7.4 and 7.6). Merging the two starts is a later optimization, only if phase A's measurement calls for it |
| Recovery could run out of disk: today's restore makes two full copies at the moment it's needed | An update starts only with free space for the database's size, a restore renames instead of copying, and each Home keeps one snapshot for at most 7 days (section 7.4) |
| A remote Home's pages do get a desktop bridge (`desktop/preload.ts`: links, notifications, connection controls, Quick Capture), so the claim that they get none was wrong | The bridge version check runs for remote Homes too, and pages check what the bridge offers before using it (section 4.2) |

A third pass found the design ready to build, with three corrections, all made:

| Finding | Change |
| --- | --- |
| Free space equal to the database's size isn't a worst-case budget, since a migration also needs room for its log and growth | The space rule is a small margin plus a safe failure: a migration that runs out cancels its transaction before the commit (section 7.4 step 3) |
| Rollback expires with its snapshot, and the rollback section didn't say so | Rollback is possible for 7 days, shown in `ri update --rollback`, `ri status` and Settings (section 7.6) |
| "A bad update undoes itself without losing work" promised more than the boundary allows | The promise now says an update that won't start undoes itself, and going back after a new version started working is the owner's call |

Building phase A turned up four more, also folded in: Node's clone flag copies on macOS, so snapshots clone with `cp -c` (section 7.4). The full integrity check runs only when the schema changes (since removed, section 7.4). The store lives in the existing runtime folder. A Home's OS job doesn't change, because its launcher path stays the same (section 10.1).

Running phase A and B on a real release (built from `main` in 620 seconds, using 2.2 GiB) turned up these, all fixed and folded in:

| Finding | Change |
| --- | --- |
| Every step of a switch hashed the whole release again, a minute each, two of them while the Home was offline: 118 seconds of downtime | One full hash per update, before anything stops. Offline steps check the manifest and entry files: 4.6 seconds (section 7.4) |
| A controller learned it could hand over with exit 75 only from the OS job's record, so under a launcher started any other way it took the unsupervised path and the launcher exited | The launcher tells its controller, with `RI_SERVICE_LAUNCHER=2` |
| That unsupervised path started the next controller from the release it had validated, which a rollback never does, so a rolled-back Home ran the newer controller with the older server | It starts the release just selected |
| Deleting old releases synchronously froze the controller, and the HTTPS gateway with it, for 8 seconds | Rename under the lock, delete off the event loop (section 7.5) |
| Copying a release into a store copied every byte on macOS | Clone on APFS, then link shared files (section 7.5) |
| A server whose idle heap starts above 75% would restart every time it was idle | No memory restart in a server's first 10 minutes (section 6.2) |
| A restart's recorded reason carried the multi-line startup report | One line: what happened and the last error the server printed, such as a heap limit crash |
| Tests could reach this computer's real installation folder | Every test gets its own (`src/test/setup-env.ts`) |
| The doctor counted the Home's own port as "in use" | It says the Home uses it |

A fourth pass, 2026-11-05, reviewed the built code against the Mini as it runs today. Its verdict was to keep the design and repair the lifecycle before merging. Every finding held up when checked against the code:

| Finding | Change |
| --- | --- |
| A failed first server start left the controller alive with nothing retrying, so the OS saw nothing wrong | The controller checks on every probe whether this Home should have a server and doesn't (section 6.2). That also closes a failed rollback and a failed update whose old version won't restart, which the review didn't list |
| Moving a team first made it the default Home, so commands aimed at `~/ri` could write into the team | `~/ri` in use always wins (section 3.4) |
| The interrupted-chat check skipped every agent event, because the live parser gives each one an ID and the tests used made-up rows | The ID only counts on a person's row, and the tests use rows from the real parser (section 6.3) |
| `ri status` showed one Home, with no `--root` | It covers every Home, and a Home in a terminal shows as running (section 3.4) |
| Crash windows in rollback and in failed-update recovery could select the rejected release | Recovery reads a record written first (section 7.6) |
| A restore's missing database made recovery treat a personal Home as a connected device | Recovery asks its own record, not the folder (section 7.6) |
| The launcher could wait forever on a frozen controller, and the relay could start a second one beside it | A bounded stop, then SIGKILL |
| A first move could migrate with no copy to go back to | A safety copy first (section 10.2). The full update path was more than a once-per-Home step needs |
| Release pointers moved outside the store lock | They move under it. Staging holds the lock only to publish, or a pointer switch could fail while a release is hashed (section 7.5) |
| A successful update's snapshot stayed past 7 days | Recovery pins a snapshot only while it needs one (section 7.6) |
| Config restore left files the newer release added | They are moved aside, not deleted (section 7.4) |
| `ri service --root` chose its release before its Home, and repeating `ri team create` waited six minutes | Fixed |
| The cutover used bare `ri` and left out a Home | Rewritten for all three, with the launcher's full path (section 10.2) |

Running those repairs on real releases, with crash states written to disk under the real launcher, found two more that the review and the unit tests had missed:

| Finding | Change |
| --- | --- |
| The check that nothing holds the database open ran `lsof` on a path that doesn't exist during a restore, so a crash there could never recover by itself | With no file there, nothing holds it. A failed recovery also says why in the service log |
| A new import from the store reached the snapshot code, whose runtime paths then matched `src/lib/service` in every server trace, and the build's guard stopped it | The clone check has its own module |

A throwaway job on a temporary Home then ran under real launchd, created through `ri start`:

| What happened | Result |
| --- | --- |
| `kill -9` on the server | Back in 3.5 s, on the same controller |
| `kill -9` on the controller | Back in 3 s on a settled Home. Within 30 s of its last start it waits out launchd's throttle: 32 s, and once 90 s under load, which didn't repeat |
| `kill -9` on the launcher | Back in 3.2 s, with no old controller left |
| A release switch | About 8 s offline under load, on the same launcher: the OS never restarted the job |
| `ri stop` | Stayed down past the throttle and when the OS started the job again, and `ri status` said why |
| `ri start` after that | Back on the same address. Right after a stop it can wait out the same throttle: 25 s here |
| Loading the job as a login does | Back in 2.5 s, with nobody running `ri` |
| `ri service uninstall` | The job and its file are gone, and the data is kept |

A real reboot is still the owner's check in section 10.2.

A fifth pass reviewed those repairs. Its checks confirmed that the probe, staging outside the lock and the merged startup hold up, and that an old controller hands off cleanly. It found:

| Finding | Change |
| --- | --- |
| `ri restart` during a first start launched a second server, a regression from the repairs | A first start counts as a start in flight, and other control requests wait for it |
| A crash between recording the commit and writing the fallback left the launcher unable to go back | The fallback is written first, and a crash on either side recovers |
| A restore brought back a supervision record or address that had since changed, and a Home with no OS job then exited 75 and stayed down | Those files are no longer part of a snapshot |
| Recovery that moved the selection, in a controller outside the launcher, kept running the old controller | Any controller whose selection recovery moved hands over, by exit 75 or the relay |
| Lock files kept a wholly new config folder alive, so the next conversion refused to start | A folder none of the restored files live in moves aside whole, locks included |
| An answer to a permission prompt carries this app's own ID, so that chat wasn't marked as cut off | Only a person's message can count as mirrored from a terminal |

Rehearsing the takeovers on throwaway Homes, started exactly as the owner's script starts the real ones, then moved under real launchd, passed: a team running as an unsupervised service kept its address and data, and a detached personal Home stopped cleanly and kept its plain HTTP address. A Home deliberately left one migration behind took its safety copy first, then migrated. Reading the repairs and running these found three more:

| Finding | Change |
| --- | --- |
| The selected release was read before recovery, outside its error handling, so a bad pointer file skipped the recovery that could repair it | The read is guarded |
| Every start after a finished update rewrote its pointers under the store lock, where Homes booting together could time out | A start with nothing to change takes no lock |
| `ri start` on a team with no saved address gave it `http://localhost:4224`, a personal Home's address | The service picks one for it |

A sixth pass, focused on the last three commits, confirmed those repairs and found one thing left:

| Finding | Change |
| --- | --- |
| A controller started from elsewhere, on a Home whose selection hadn't moved, ran the selected release's server under its own code | Every start compares the selected release with the one the controller was loaded from, whatever moved it, and hands over if they differ |

Rehearsing the order the owner might really take, a restart on the merged code with no release and then the cutover's literal commands, found what no review had, because no test Home had run this way or had work running during an update:

| Finding | Change |
| --- | --- |
| Step 1 asked a Home with no release to switch, which it can never do. It waited forever, rehashing the release, and `ri start` refused to move it | `ri update` leaves such a Home alone and says how to move it, and its controller refuses the offer |
| An update waiting on a running chat rehashed the release every 30 seconds and closed the Home to new work each time, and `ri update --now` usually failed with "Another update action is in progress" | While real work runs it only waits. A release is hashed once per update |
| One Home refusing stopped `ri update` for the rest, and an idle Home acting on its update was reported as waiting | Each Home reports its own result, and busy doesn't count as waiting |

A seventh pass reviewed that repair, and found what it had left:

| Finding | Change |
| --- | --- |
| `--now` could never switch during a chat turn, because a turn holds its lease until it ends. It closed the Home for 15 seconds of every 30 instead. A rollback had the same problem | Both stop waiting at the deadline and stop the server, which ends the turn, then take the lease |
| Any process under the server, such as the agent browser, held up an update or planned restart for good, closing the Home and every idle agent each time it tried | Only work counts, not processes (section 7.2). A drain that can't finish reopens the Home and waits 5 minutes |
| A smaller set: a release that failed its check was rehashed forever, `--now` survived a controller restart, and a `ri start` that didn't finish left `ri update` failing | Each is fixed where it happens |

A real turn from a stand-in harness now runs in the qualification, on a real server under the real launcher. An eighth pass and that run found what was still left:

| Finding | Change |
| --- | --- |
| The launcher kept the name of the release it started as a candidate. A later handover looked like that release failing, so the third switch in one launcher session was reverted, with nothing wrong | It reads the record again after each exit: a controller that handed over has already named the next release |
| Opening a lease closed a descriptor to its file, and that drops every POSIX lock the process holds there. On a busy Home, nothing held the activity lease across processes, so drains never waited for work the check doesn't list | The file is only created when it's missing. Tested across two real processes. Handoff now waits for requests in flight too |
| A crash while offline left the gate on disk, and a server can't open the database under it, so the Home stayed down until someone removed the file | Recovery clears it |
| A job in a terminal nobody was watching was cut off by an update or planned restart | A terminal counts while a command runs in it |
| With leases holding, a message queued for a device that's away would hold up plain updates for as long as the device stayed away | A turn that isn't running on this computer lets go of its lease. A restart doesn't touch it |


**Final qualification, from `f3bcae74`, 2026-11-05,** on a real build under the real launcher, with throwaway Homes:

- Lifecycle smoke, 13 of 13: `kill -9` of the server is back in about 3 s, a frozen server is restarted past the hang limit, and a failed first start keeps retrying.
- Every crash state recovers, with and without a launcher.
- Real launchd: `kill -9` of the controller or launcher is back within the OS's 30-second throttle, a switch is down about 5 s, `ri stop` stays stopped, and a simulated login brings the Home back in under 3 s.
- A real chat turn from a stand-in harness: `ri update` waits with the Home open and nothing hashed, `--now` ends the turn and switches with 4 s down, the new server sends the message again so the chat carries on, and without `--now` it switches by itself when the turn ends.
- A real browser tab, holding its WebSocket and SSE stream, doesn't hold up an update. An idle terminal doesn't either, and a command in a terminal nobody watches does until it ends.
- Three switches and more in one launcher session.
- The owner's two orders: moving the Homes as they run today, and restarting on the merged code first, then the cutover's literal commands.

**Not tested:** a real reboot (section 10.2, step 6), the real tunnel and MCP clients, a real Claude or Codex process rather than the stand-in, and Linux.

One finding was left alone: two source builds at once can collide. The result is a loud failed build and no damage, and one person runs builds by hand. The review's call for one authoritative account of each transition is met by a rule rather than a restructure (section 7.6), because the launcher is shell and needs plain files.

### 13.4 Phases C to E, 2026-11-07

Built on the branch `always-on-rest`, then reviewed independently three times, each round on the repair of the one before. Run on real builds against a signed local feed, in throwaway accounts under real launchd.

**What the reviews and the real runs found, that unit tests hadn't:**

- A Home made by the install script had no publisher and never updated, so the publisher moved to one per computer.
- The `stable` channel could never download a promoted release, because asking for a version by number was held to the channel's order.
- The workflow couldn't pass its first run.
- Turning automatic updates off didn't stop a waiting update, and Not now did nothing for the second half of the minute, while the release was being hashed.
- A dmg from a newer `latest` build could move back to an older `stable`.
- The desktop app refused to open a stopped Home after one automatic update, because its preflight was strict about fields. An app can lag its Home for good, so it now reads only what it uses.
- A release was 190,000 files and a 1.13 GB download, past the signing tool's limits, because pnpm leaves an unused second copy of every package and source maps shipped. It's now 100,000 files and 680 MB.
- The install script failed over an existing Home on an older release, because a release's own commands were being handed to that release.
- A disk too full for a snapshot stopped the Home first, then rejected the release. It now waits with the Home serving, by the same measure on any disk.

**What ran end to end:**

- `curl | sh` from nothing, a tampered release refused, then `ri start` under launchd.
- A release published to `latest` and promoted to `stable`, found, downloaded and verified by itself.
- A real browser tab showing the update notice, Not now holding it and it asking again, an MCP call restarting the quiet minute, the switch going off standing it down, and with nobody answering it going ahead with a refresh notice.
- A chat turn from a stand-in harness: an update notice but no closing for its whole length, then the rule ran to a switch with the idle agent process still open.
- Rollback staying put against a feed still offering the newer release.
- A paired device: the switch and Update now work, and the channel, metered, rollback, check and download are refused. With automatic updates off, it fetched the release and moved.
- The dmg, copied to Applications under a new account: one click to a Home the OS keeps running, Settings > This computer, Add `ri` to Terminal, the Keep running switch both ways, the update notice and Update now in the app's window, a team made in the app kept running too, the OS bringing the Home back with no window open, and the app attaching to it again.
- A real connected computer, enrolled through `ri connect` and `ri worker enroll`, following its Home to the new version by itself.

**Not run, and why:**

- The workflow itself and any Linux build. They need a push and a first tag, which is the owner's call. Its logic was read closely, but expect to fix something on the first run.
- The app updating its own part. That needs a Developer ID on macOS. The code is unit tested only.
- A dmg downloaded through a browser, opened on another Mac. Gatekeeper needs a person to allow it in System Settings. A quarantined copy of Ri's Node and native addon both loaded fine here.
- A real reboot, because this computer runs production.
- A connected computer waiting for its own chats, and moving first to a bridge release. Unit tested, since it takes a second release with a different protocol.

## 14. Prior art

- **OpenClaw:**
  - `openclaw onboard --install-daemon` and `openclaw gateway install` set up a LaunchAgent (`ai.openclaw.gateway`), a systemd user unit with lingering, or a Windows Scheduled Task with boot and logon triggers.
  - Its Mac app doesn't run the gateway. It connects to it or enables the launchd job.
  - `openclaw update --channel dev` builds a git checkout of main and restarts the gateway, but needs a clean worktree, and the docs warn against running main in production.
  - Docs: [Windows](https://docs.openclaw.ai/platforms/windows.md), [macOS app](https://docs.openclaw.ai/platforms/mac/child-process), [updating](https://docs.openclaw.ai/install/updating.md), [automatic updates](https://docs.openclaw.ai/install/updating/automatic-updates.md), [development channels](https://docs.openclaw.ai/install/development-channels).
- **Hermes Agent:**
  - `hermes gateway install` sets up a launchd agent with `RunAtLoad` and `KeepAlive`, a systemd user unit with lingering, or `--system` for servers.
  - On Windows it uses a logon task that doesn't restart a crashed gateway.
  - A built-in watchdog exits with code 75 when the event loop stops, so the supervisor restarts it.
  - `hermes update` pulls and restarts through the service manager, and `hermes gateway restart` drains running turns first.
  - Docs: [messaging gateway](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/), [updating](https://hermes-agent.nousresearch.com/docs/getting-started/updating).
- **Claude Code:**
  - The native installer's `~/.local/bin/claude` is a symlink into `~/.local/share/claude/versions/`.
  - It checks for updates at startup and periodically, installs them in the background, and they take effect at the next start.
  - `claude update` updates now, `autoUpdatesChannel` picks `latest` or `stable`, and `DISABLE_AUTOUPDATER` turns the background check off.
  - It keeps the two newest versions plus any in use, and publishes a signed manifest of checksums.
  - Docs: [setup and updates](https://code.claude.com/docs/en/setup).
- **Codex CLI:** `codex update` finds how Codex was installed and runs the matching upgrade, and the terminal UI shows a banner when a newer version exists ([community write-up](https://codex.danielvaughan.com/2026/05/08/codex-cli-codex-update-self-update-command/)).
- **SQLite:** a database in WAL mode keeps committed writes in its `-wal` file until a checkpoint copies them into the main file ([write-ahead logging](https://sqlite.org/wal.html)).
