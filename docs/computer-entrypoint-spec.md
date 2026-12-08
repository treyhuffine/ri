# Ri as the entrypoint to the computer

**Status:** proposal, 2026-12-07. These are ideas and recommendations, not approved decisions. Trey asked for the decisions to be made so the shape is concrete, and said they are not final approval. Every item marked **Proposed** gives its reason and can change. Nothing here is built except what is named as existing. Section 9 lists the open questions.

**Goal:** Ri is where a person starts everything on their computer: opening an app, finding a file, changing a setting, asking for work. A person spends most of their time (the working number is 90%) in Ri, and drops into other apps when the work needs them. On Linux, Ri becomes part of the operating system, starting with the session and owning the launcher. On a Mac and Windows, it is the same entrypoint as an app.

This spec covers the entrypoint itself, how Ri learns the computer it runs on, notifications as a capture source, and how Ri becomes part of Omarchy without forking it. The Arch package is on its own branch (section 7).

## 1. Why

The direction is where the whole industry is going. Microsoft is rebuilding Windows around agents, with an on-device registry of MCP connectors and an agent workspace. Omarchy 4.6 (December 2026) shipped an agents panel with local models and subscriptions in one place. Being right about this direction is not an edge by itself. Ri's edge is where it is positioned differently.

- **Ri is the user-owned control plane.** The vision says the OS and model vendors will own general assistants, and that Ri's defensible place is the neutral, local, user-owned layer ([philosophy-and-vision.md](philosophy-and-vision.md) section 9). Linux is the only OS the user owns. "The agentic computer you own" is the clearest form of that story.
- **Linux is the most legible OS for an agent.** Almost everything is a plain-text config file or a command (`nmcli`, `systemctl`, `hyprctl`, Omarchy's own `omarchy` commands). An agent can run the whole computer. A Mac keeps much of it behind settings screens and permission prompts.
- **The OS is the capture front door.** Capture is step 2 of the Horizon 1 plan, and today it means one connector per source. As part of the OS, Ri can hear every app at once through the desktop's notifications (section 5). A Mac app cannot.
- **Snapshots make broad autonomy safe.** Omarchy already snapshots the system with Btrfs and Snapper before each update and boots back into an older snapshot from the Limine menu. A snapshot before an agent's system change makes the whole computer undoable, which fits Ri's review and undo thesis.

What it still costs, and what this spec does not hide:

- **Install friction.** Replacing someone's OS is the hardest install there is. Most likely Ri users are on Macs. So the entrypoint is built in the desktop app first and works everywhere, and the OS integration is something a person adds, not the front door.
- **Hardware.** A distribution owns graphics drivers, wifi, sleep and breakage from rolling updates. Following Omarchy carries that cost through Omarchy's own work. Forking would move it to us.

## 2. What this is not

| Not this | Why not |
| --- | --- |
| A fork of Omarchy or another distribution | Omarchy changes fastest in exactly the parts Ri would touch (its shell, its agents panel). A fork means a merge fight on every release and owning the hardware. An add-on plus upstream changes gets the same result. |
| Ri running on an OS as one app among many | The point is that Ri is the session and the launcher, and that the OS feeds it. |
| A headless box in a closet | That is the always-on server case, already covered by [always-on-spec.md](always-on-spec.md). Here a person sits at the computer, so first run, sign-in and the agent browser all happen on its screen. |
| An OS MCP server built up front | Every harness already has a shell, and Linux already has a command for everything. A few Ri actions with approval cards come later only where an approval is needed (section 3.6). |

## 3. The entrypoint

### 3.1 One box

Today Ri has four ways in that overlap: ⌘K search (`src/components/shared/search-palette.tsx`, with its filter row), Quick Capture (⌘⇧K, `src/components/dashboard/quick-capture-modal.tsx`), a voice chat (⌘J) and, outside Ri, whatever launcher the OS has.

**Proposed:** one box. The system-wide shortcut opens the same ⌘K box from anywhere on the computer. Quick Capture and voice become ways into that box, not separate surfaces. Reason: one place to start is the whole idea, and two boxes mean a choice every time.

### 3.2 What Enter does when nothing matches

Typing shows matches as you type. Enter on a match runs it. The question is what Enter does on text that matches nothing.

**Proposed:** it goes to the main chat, and the main chat files captures itself ("remind me to call the bank" becomes a task, a question gets an answer, work goes to an agent). Reason: asking and capturing make different promises (an answer now versus filed for later), and asking a person to pick one each time is the decision Ri exists to remove. The main chat already decides where things go.

Open: whether ⌘⇧K stays as "capture without waiting" for people who never want an answer (section 9).

### 3.3 Summoning it

Ri already has a system-wide shortcut for Quick Capture, including the Wayland path through the desktop's global shortcuts portal (`desktop/main.ts` around line 1267, `desktop/portal.ts`, `desktop/shortcut.ts`). The entrypoint uses the same mechanism.

**Proposed defaults:**

| Platform | Default | Reason |
| --- | --- | --- |
| Mac | Option+Space | ⌘Space is Spotlight's. Option+Space is the common choice for launchers that sit beside it (Raycast and the ChatGPT app use it). Settings offers to take over ⌘Space for people who want Ri instead of Spotlight. |
| Omarchy | A free chord, with an offer to take Super+Space | Super+Space opens the Omarchy menu ("apps and everything else"). Taking it is a statement the person should make, not a default. |
| Windows | Alt+Space is taken by the window menu, so a chord chosen at build time | Ri runs only while its app is open on Windows, so this comes last. |

Hotkeys are defined in `src/constants/commands.ts` and matched with `matchesHotkey`, as every other shortcut is.

### 3.4 Speed

An entrypoint that takes eight seconds to open Firefox loses to the old launcher on the first try.

- Results appear as you type, from a local index on the device. No network and no model call on the instant path.
- The window stays running and hidden, and the shortcut only shows it. It is never created on demand.
- Anything that needs an agent hands off to a chat and the box closes. The agent's work then runs in the background, the way chats already do.

### 3.5 What it finds

| Kind | Mac | Linux (Omarchy) | Notes |
| --- | --- | --- | --- |
| Apps | `/Applications`, `~/Applications`, `/System/Applications` | `.desktop` files in the XDG data folders | Opens the app, or focuses it if open. |
| Open windows | Needs Screen Recording permission for window titles | `hyprctl clients -j` lists every window | GNOME on Wayland gives an app no list of other windows. Hyprland is the easy Linux target. |
| Files | Spotlight (`mdfind`) | `plocate` or `fd` where installed | Plus Ri's own attachments and agent folders. |
| Ri's records | Tasks, notes, chats, agents (today's ⌘K) | Same | Already built. |
| Instant toggles | A small fixed set: volume, wifi, Bluetooth, dark mode, lock, sleep, screenshot | Same set, through the commands discovery found (section 4) | The only code written per OS. Kept small on purpose. |
| Everything else | Goes to the main chat | Same | Section 3.2. |

**Proposed:** rank by frecency (how often and how recently a person picked something), stored on the device. Reason: what a person opens every day should be the first row with no setup.

### 3.6 Where instant stops

**Proposed:** the instant path only does things a person can undo without thinking: open, focus, switch, toggle. Deleting, installing, changing system files or anything needing `sudo` goes through an agent, and Ri's approval card asks first. On Linux the agent takes a snapshot before a system change when the computer has them. Reason: the box runs on a keystroke, so it must never be the thing that broke the computer.

### 3.7 Knowing whether it works

The 90% claim is a hypothesis. **Proposed:** each device counts, locally and never sent anywhere: summons, instant matches picked, hand-offs to the main chat, and searches that ended with nothing picked. Reason: if most searches end in nothing, or people keep reaching for another launcher, the claim is wrong and the counts say so. Trey using it as his own entrypoint for two weeks is the first real test.

## 4. Computer discovery

Today Ri records only a device's platform and hostname (`devices` in `src/lib/db/schema.ts`). A chat is told its folder, branch, connected folders, tools and harness (`src/lib/runner/environment.ts`), nothing about the computer. Every chat rediscovers the machine from scratch, and the entrypoint has nothing to index.

**Proposed:**

1. **Probe capabilities, not distributions.** When Ri starts on a device and after each update, it checks which tools exist for each job: packages (`pacman`, `yay`, `apt`, `dnf`, `brew`, `flatpak`), services (`systemd`, `launchd`), windows (`hyprctl`, AppleScript), notifications, screenshots, clipboard, network, audio and snapshots (`snapper`, Time Machine). It also reads `/etc/os-release` and the desktop session. This takes milliseconds and no model call. Reason: a list of jobs survives new distributions, a list of distributions does not.
2. **Store it as reported facts** beside the device's platform and hostname, like the other facts a device reports. It is display and context only and grants nothing.
3. **Give chats one short line** in the environment block every chat already gets. For example: "Omarchy 4.6 on Arch, Hyprland, pacman and yay, Snapper snapshots, `omarchy` and `hyprctl` commands." Reason: one line costs almost nothing, and it saves every chat several turns.
4. **Ship one general skill for running the computer**, installed the way the shipped skills are (`src/lib/agent-skills/shipped.ts`, `skills/`). It tells the agent how to learn more (`--help`, man pages, the OS's own manual) and sets the rules: snapshot before a system change, ask before `sudo` or anything destructive, prefer changes in the person's own config over system files. No playbook per distribution. The OS's own help is the playbook.
5. **Use the OS's own skills where it ships them.** Omarchy links its seven skills (including `omarchy`, for tailoring the system) into `~/.claude/skills`, `~/.codex/skills` and `~/.agents/skills`. Ri's Claude Code and Codex chats read those folders, so on Omarchy the OS skill arrives for free.

To check on Omarchy: Ri's global skills use the same folders, `omarchy agent instructions` links `~/.agents/AGENTS.md` into `~/.claude/CLAUDE.md` (keeping an existing file as `.bak`), and Omarchy's account switching changes which account `~/.claude` signs in as. Ri's Claude chats would follow that switch.

## 5. Notifications into the stream (Linux)

**What it is.** Every Linux desktop app sends its notifications (a Slack message, a new email, a calendar reminder, a web app alert) over one shared channel, the session bus, to a single notification daemon that draws the cards. Ri can listen to the same messages, the way `dbus-monitor` does, without replacing the daemon. Each notification becomes an item in Ri's stream, where triage decides what it is.

**An example.** A teammate sends a Slack DM: "Can you review the auth PR today?" The notification lands in the stream. Triage makes it a task due today, or hands it to an agent that opens the PR and writes a first review, and the person sees the result in their deck.

**Why it matters.** Step 2 of the Horizon 1 plan is capture: a day's real work lands in Ri without the person carrying it there. Today that means building one connector per source (email first, then Slack). On Linux, the notification channel gives every app at once, including ones Ri will never have a connector for. A Mac app cannot read other apps' notifications at all, so this only exists because Ri is part of the OS.

**What it does not do.** It does not replace Omarchy's cards. Omarchy's shell is the notification daemon: its `omarchy.notifications` plugin owns `org.freedesktop.Notifications` and draws the deck. Ri only listens.

**Caveats:**

- A notification is a short preview: a title and a line, often cut off. Triage gets a pointer, not the whole message. The connector, where one exists, fetches the rest.
- Noise. Many notifications mean nothing. Triage has to be good, and people need an easy way to turn an app off.
- Privacy. Notifications carry verification codes and private messages. Omarchy stores codes only as a redacted placeholder in its own history. Ri must do at least the same, never keep images, and let a person choose which apps feed the stream.
- To verify in an Omarchy VM: that listening on the session bus works under Omarchy's bus setup for an ordinary user, and what a Chromium web app's notification looks like when it arrives.

**Parked for its own design session** (Trey, 2026-12-07). Email and Slack alone can send hundreds of notifications a day, so what gets in, how it's grouped and what triage costs at that volume need their own thinking before any default is proposed. Until then nothing here is proposed beyond the listening itself. Open in section 9.

## 6. The Omarchy add-on

There is no single add-on format in Omarchy. There are four layers, and Omarchy has a slot for each. Facts below are from Omarchy's source (`omacom/omarchy`, `quattro` branch, commit `7efcaf13`, read 2026-12-07).

### 6.1 The app

Omarchy installs software from Arch's repositories, the AUR and its own package repository (`pkgs.omarchy.org`), where it packages every coding agent. Its Install > AI > Desktop menu already lists several agent desktop apps.

- **Now:** the `ri-bin` AUR package (section 7). A person installs it from Install > AUR or with `yay -S ri-bin`.
- **Later:** a pull request adding Ri to Install > AI > Desktop. One of them is the closest precedent: Omarchy's installer keeps its AppImage in the home folder and runs the app's built-in server through `ELECTRON_RUN_AS_NODE`, which is Ri's shape too.

### 6.2 The shell plugin

Almost everything on the Omarchy desktop is a plugin running inside `omarchy-shell`, built on Quickshell: the top bar and its widgets, panels, overlays, menus and background services. A third-party plugin is a git repo with a `manifest.json` and QML, added with `omarchy plugin add <url> --enable` (`--yes` for scripts and agents), and listed at plugins.omarchy.org. Kinds are `bar-widget`, `panel`, `overlay`, `menu`, `service` and `bar`.

**Proposed:** a `ri-omarchy` plugin with a bar widget that shows chats working and what needs the person, and opens Ri on click. Reason: the top bar is where Omarchy shows state, and "what needs you" is the one thing a person should see without opening Ri.

Limits that shape it:

- Adding a plugin only copies files. It never runs an install hook and never asks for `sudo`. So the app and the plugin install separately, and Ri's first run ties them together (section 6.5).
- Third-party plugins get a narrow interface: their own service and lifecycle, no other plugin's services. The plugin talks to Ri's local server, not to Omarchy's notifications service.

**Proposed:** the entrypoint box itself stays the Electron window on every platform, including Omarchy. Reason: one implementation everywhere. A QML overlay would look more native and open faster, so it stays an open question (section 9) if the Electron window misses the speed budget.

### 6.3 Keys and startup

Omarchy's defaults belong to its package and are overwritten on update. A person's own changes live in `~/.config`, which updates never touch:

| What | Where |
| --- | --- |
| A key to summon Ri | `~/.config/hypr/bindings.lua` |
| Ri starting with the session | `~/.config/hypr/autostart.lua` |
| A row in the Omarchy menu | `~/.config/omarchy/extensions/omarchy-menu.jsonc`, keyed by a dotted id |

The package's launcher command (`ri-desktop`) is what these call.

### 6.4 The agents

Omarchy has a default agent: starred in the agents panel, launched in its own terminal with Super+Shift+Ctrl+A, and opened by the agents icon in the top bar. The list of agents is written into Omarchy's source (`bin/omarchy-default-agent`), so Ri cannot add itself. That needs an upstream pull request. OpenClaw and Hermes are the precedent for an agent backed by an app with its own runtime.

**Proposed:** propose Ri upstream only after people use the add-on. Reason: an upstream change is easier to argue with users behind it, and the add-on works without it.

### 6.5 First run on Omarchy

**Proposed:** when Ri starts on a computer whose discovery says Omarchy, its first run offers, in one step the person can accept or skip:

1. Enable the `ri-omarchy` plugin.
2. Add the summon key, and offer Super+Space.
3. Start Ri with the session.
4. Add the Omarchy menu row.
5. Notifications into the stream, once its design session settles how (section 5).

Each is a command or an edit to the person's own config, so each can be undone the same way. Reason: the standard case should take one click, and nothing here needs `sudo`.

## 7. The Arch package

Built in [dynamismlabs/ri#129](https://github.com/dynamismlabs/ri/pull/129), separately from this spec. `docs/publishing.md` (Arch Linux) describes it once merged.

- An AUR package named `ri-bin` that repackages the stable release's `.deb` for `x86_64` and `aarch64`. The package manager owns the app, and the Ri inside keeps updating itself, as with the `.deb`.
- No `/usr/bin/ri`. On Arch that file belongs to the `ruby-rdoc` package. Stock Omarchy installs `ruby` without it, so the clash is rare, but pacman refuses a package that claims another package's file. The launcher command is `ri-desktop`. The `ri` command still comes from "Add `ri` to Terminal", which puts it in `~/.local/bin`.
- The app marks the copy as pacman's (`resources/package-type`), so its update dialog says it updates with the system instead of pointing at a newer `.deb`.
- CI (`.github/workflows/aur.yml`) builds and installs it in an Arch container, and publishes when the AUR key exists, following stable promotions.

Ri's own `ri` command shares its name with Ruby's documentation tool. The installer already makes Ri's win in new terminals. On Omarchy, whose users are often Rails developers with Ruby from `mise`, that matters a little more (section 9).

## 8. Order of work

Each step is useful on its own, and each proves something before the next starts.

| Step | What | What it proves |
| --- | --- | --- |
| 1 | The `ri-bin` package, tested in the Try Omarchy VM on arm64 | Ri installs and runs on Omarchy. Shows where Omarchy keeps skills and how its bus behaves. |
| 2 | Computer discovery and the skill for running the computer | Agents act on the computer without rediscovering it, on Mac and Linux. |
| 3 | The entrypoint in the desktop app | The 90% claim, tested on the Mac, where people are. |
| 4 | The Omarchy plugin and first-run setup | Ri as the session on Linux: started at login, one key away, visible in the bar. |
| 5 | Notifications into the stream, after its own design session | The OS as the capture front door. |
| 6 | Upstream pull requests to Omarchy | Ri in Install > AI > Desktop and as a default agent, once people use it. |

Alongside: computer use for apps with no command line. That exploration is Claude-first (screenshots and clicks at coordinates, per-chat app approval) and starts on the Mac. It is the agent path for the parts of the computer that no command reaches.

## 9. Open questions

- **The name.** "RiOS" is Riverbed's name for its appliance software. "Ri Linux" or no OS name at all ("Ri on Omarchy") are the candidates.
- **Capture without waiting.** Does ⌘⇧K stay as a separate "file it, don't answer" key, or does everything go through the main chat (section 3.2)?
- **Electron or QML on Omarchy.** If the Electron window misses the speed budget, does the Omarchy entrypoint become a native overlay in the plugin?
- **Following the Omarchy theme.** Omarchy syncs its theme to Claude Code, Pi, OpenCode and Hermes. Should Ri follow it too?
- **File index scope.** Which folders the entrypoint searches by default, and what it never indexes.
- **Notifications at volume.** Its own design session: hundreds a day from email and Slack alone. What gets in, how it's grouped or batched, what triage costs per item, and whether consent is per app on or per app off.
- **Listening on the bus.** Confirm an ordinary user can monitor notifications under Omarchy's session bus.
- **Ri's `ri` versus Ruby's `ri`.** Leave the installer's precedence as it is, or give Rails developers an easy way to keep Ruby's?
- **Windows.** Ri runs only while its app is open there, so the entrypoint comes last and its default key is still to choose.
- **Upstream timing.** When to approach Omarchy about Install > AI > Desktop and the default agent list.
- **An image of our own.** A Ri image for a dedicated computer (built on an image-based base such as Fedora's bootc) is parked. It is a different product from Ri as part of the OS you sit at.

## 10. Related docs

- [philosophy-and-vision.md](philosophy-and-vision.md): the user-owned control plane (section 9) and capture as step 2 of the Horizon 1 plan (section 8.2).
- [always-on-spec.md](always-on-spec.md): keeping a Home running, including on a Linux server.
- [skills.md](skills.md): where skills live and how they install.
- [prd-ingest.md](prd-ingest.md): how captured items move from the stream into the working set.
- [alpha-builds.md](alpha-builds.md): the Linux builds the package starts from.
