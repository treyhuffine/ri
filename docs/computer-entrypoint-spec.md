# Ri as the entrypoint to the computer

**Status:** proposal, first written 2026-12-07, revised 2026-12-08 after three reviews (Ri results `081bbe5e`, `60a3e22b` and the review of both, `7b900057`). These are ideas and recommendations, not approved decisions. Trey asked for the decisions to be made so the shape is concrete, and said they are not final approval. Every item marked **Proposed** gives its reason and can change. Nothing here is built except what is named as existing. Section 12 lists the open questions.

**Goal:** Ri is where a person starts things on their computer: asking for work, capturing a thought, finding their work, opening an app. On Linux, Ri becomes part of the operating system, starting with the session and owning a key. On a Mac and Windows, it is the same entrypoint as an app. The long-run hypothesis is that a person spends most of their working time (the working number is 90%) in Ri. That number is a hypothesis to test, not the measure of success (section 3).

**The first step is small on purpose.** The reviews agreed: build a thin entrypoint first and measure it, before any file index, window list or system toggle. A full launcher competes with Spotlight, Raycast and Omarchy's own menu on breadth, where Ri has no edge. The part that is Ri's own (capture, asking, delegating, finding work) goes first.

## 1. Why

The direction is where the whole industry is going. Microsoft is rebuilding Windows around agents, with an on-device registry of MCP connectors and an agent workspace. Omarchy 4.6 (December 2026) shipped an agents panel with local models and subscriptions in one place. Being right about this direction is not an edge by itself. Ri's edge is where it is positioned differently.

- **Ri is the user-owned control plane.** The vision says the OS and model vendors will own general assistants, and that Ri's defensible place is the neutral, local, user-owned layer ([philosophy-and-vision.md](philosophy-and-vision.md) section 9). Linux is the only OS the user owns. "The agentic computer you own" is the clearest form of that story.
- **Linux is the most legible OS for an agent.** Almost everything is a plain-text config file or a command (`nmcli`, `systemctl`, `hyprctl`, Omarchy's own `omarchy` commands). A Mac keeps much of it behind settings screens and permission prompts.
- **The OS could be the capture front door.** As part of the OS, Ri could hear every app at once through the desktop's notifications. This pillar depends on section 8, which is parked, so it can't justify scope yet.
- **Snapshots make some changes recoverable.** Omarchy snapshots its system folder with Btrfs and Snapper before each update and can boot an older snapshot. That covers system files only, not the home folder and not anything sent outside the computer (section 6.2). It helps, and it is not an undo for the whole computer.

What it still costs:

- **Install friction.** Replacing someone's OS is the hardest install there is. Most likely Ri users are on Macs. So the entrypoint is built in the desktop app first, and the OS integration is something a person adds.
- **Hardware.** A distribution owns graphics drivers, wifi, sleep and breakage from rolling updates. Following Omarchy carries that cost through Omarchy's own work. Forking would move it to us.

## 2. What this is not

| Not this | Why not |
| --- | --- |
| A fork of Omarchy or another distribution | Omarchy changes fastest in exactly the parts Ri would touch (its shell, its agents panel). A fork means a merge fight on every release and owning the hardware. An add-on plus upstream changes gets the same result. |
| A replacement for Spotlight or Raycast, first | Breadth there is not Ri's edge. App opening is in the first step because it is cheap and deterministic. Files, windows and toggles wait for evidence (section 3). |
| A headless box in a closet | That is the always-on server case, already covered by [always-on-spec.md](always-on-spec.md). Here a person sits at the computer. |
| An OS MCP server built up front | Every harness already has a shell. What is missing is an enforced approval for system changes (section 6), not another way to run commands. |

## 3. The first experiment

### 3.1 What's in and what waits

| In the first step | Waits for evidence |
| --- | --- |
| Summon from anywhere with one key | A file index (Spotlight, `plocate`) |
| Capture that is saved before any model runs | Lists of open windows |
| Ask Ri, which hands off to the main chat | OS toggles (volume, wifi, dark mode) |
| Find Ri's own work: tasks, notes, and new work to add chats and agents | Frecency across everything on the computer |
| Open an installed app, deterministically | System changes from the box (section 6) |

### 3.2 How we know it works

"Time spent in Ri" is the wrong measure. A designer working well in a design app might need Ri for five minutes. **Proposed** measures, counted on the device and never sent anywhere:

- **Time from summon to useful action:** from the key press to an app opened, a capture saved, a chat started or a record opened.
- **Capture failures:** captures that weren't saved, or saved but never acknowledged.
- **Abandoned summons:** the box opened and closed with nothing picked.
- **Reaching for another launcher:** how often the person still opens Spotlight, Raycast or the Omarchy menu for something Ri covers. Asked daily during the trial, since Ri can't count other apps.

**Proposed trial:** Trey uses it as his entrypoint for two weeks on the Mac. First, a baseline: time ten everyday actions done the current way (capture a thought, start a chat about something, find a note, resume a chat, open an app). Pass means: summon to action is faster than the baseline for most of the ten, no capture is lost, abandoned summons fall over the two weeks, and at the end he keeps it as the default. Fail on any of these, and the next steps wait.

## 4. The entrypoint

### 4.1 One box

Today Ri has several ways in: ⌘K search (`src/components/shared/search-overlay.tsx`, built on `search-palette.tsx`, with its filter row), Quick Capture (⌘⇧K, `src/components/dashboard/quick-capture-modal.tsx`), a voice chat (⌘J) and, outside Ri, whatever launcher the OS has.

**Proposed:** one box. The system-wide shortcut opens the same ⌘K box from anywhere on the computer. Capture and voice become ways into it. Reason: one place to start is the whole idea.

### 4.2 The input contract

- **Every row says what Enter will do:** "Open Figma", "Open note: Passport renewal", "Ask Ri: renew my passport". Nothing happens that the selected row doesn't say.
- **"Ask Ri" is always in the list**, even when other rows match, so asking never needs a special key. Unmatched text shows only that row.
- **Enter on "Ask Ri" saves first.** The text is written to the stream right away, the way Quick Capture saves today, and the box confirms it. No model runs before the save. Then the item goes to the main chat, which answers, files a task or starts work.
- **If the main chat can't run** (signed out, rate limited, busy), the item stays in the stream and the box says it's waiting. If the Home itself can't be reached, the box keeps the text as a local draft and says it wasn't saved, as Quick Capture's draft does.

**Proposed:** no separate Ask and Capture keys. Reason: two keys bring back the choice on every entry, which is the decision Ri exists to remove. Saving first makes the choice unnecessary: everything is captured, and the main chat decides whether it was a question.

**Acceptance criteria before the box replaces Quick Capture:** multiline text, pasted images (up to Quick Capture's limit), voice with its waveform, and a draft kept when the box closes. Until it meets all four, ⌘⇧K stays as Quick Capture.

### 4.3 Summoning it

Ri already has a system-wide shortcut for Quick Capture, including the Wayland path through the desktop's global shortcuts portal (`desktop/main.ts` around line 1267, `desktop/portal.ts`, `desktop/shortcut.ts`). The entrypoint builds on it.

| Platform | Proposed default | Reason |
| --- | --- | --- |
| Mac | Option+Space | ⌘Space is Spotlight's. Raycast and the ChatGPT app also use Option+Space, so Ri reports a conflict and offers another key. Settings offers to take ⌘Space. |
| Omarchy | A free chord | Super+Space opens the Omarchy menu. Taking it is offered in Settings, not in first run (section 9.5). |
| Windows | To choose | Alt+Space is the window menu, and Ri runs only while its app is open on Windows, so this comes last. |

New work this needs: `captureAccelerator` in `desktop/shortcut.ts` requires exactly one of Command, CommandOrControl or Control, so it rejects Alt+Space. `matchesHotkey` in `src/constants/commands.ts` compares `e.code` to `Key<letter>` when Alt is held, so it can't match Space. Today's shortcut also shows the whole main window. The entrypoint needs its own small window.

### 4.4 Speed

- Local rows (apps, the Ask row) appear as you type, from an index on the device. No network and no model call.
- Ri's records come from the Home. When the Home runs on another computer they arrive over the network, a moment later, below the local rows.
- The window stays running and hidden, and the shortcut only shows it. It is never created on demand.
- Summon latency (key press to a focused box) is measured on each platform before anything else is tuned.

### 4.5 What it finds in the first step

| Kind | Mac | Linux (Omarchy) | Notes |
| --- | --- | --- | --- |
| Apps | `/Applications`, `~/Applications`, `/System/Applications` | `.desktop` files in the XDG data folders | Opens the app, or focuses it if open. |
| Tasks, notes, decisions, stream | Today's ⌘K search | Same | Already built. |
| Chats and agents | New work | New work | ⌘K doesn't list them today. It offers a separate chat search. |
| Ask Ri | Always present | Same | Section 4.2. |

Later, if the trial passes: files, open windows (`hyprctl clients -j` on Hyprland, Screen Recording permission for titles on a Mac, nothing on GNOME's Wayland) and a small set of toggles.

### 4.6 Where instant stops

**Proposed:** instant rows only open, focus or switch, and later lock the screen or change volume. None needs a confirmation. Sleep is never instant, because it pauses the agents running on that computer. Turning wifi off is never instant, because it can cut the connection to a Home on another computer. Anything that changes the system goes through section 6.

## 5. The computer you sit at and the computer running the Home

A common setup, and Trey's own: the Home runs on an always-on Mac mini, and a laptop runs the desktop app connected to it. The box opens on the laptop. The app's main chat runs on the Home (`src/lib/sessions/main-chat.ts` pins it there).

**Proposed:**

- **Instant rows run on the computer the box opened on.** "Open Figma" opens it on the laptop, never on the Mini.
- **Every Ask item records the device it came from.** When the request is about that computer ("why is my wifi slow", "install ffmpeg"), the work runs in a chat on that device, through the existing worker model (a connected computer with **Run agents on this computer** turned on).
- **If that device can't run agents, Ri says so** and offers to turn it on. It never runs the work on the Home instead. A Linux question answered by a Mac is worse than no answer.
- **Discovery is per device** (section 7). A chat's summary line describes the computer that chat runs on.
- **The Omarchy bar widget shows the Home its desktop app is connected to**, through that app's existing connection, the way the tray menu does (`desktop/activity.ts`). It doesn't call a server directly. The exact transport from the app to the plugin is open (section 12).

## 6. Changing the computer safely

### 6.1 Approvals, as they are today

Chats default to auto mode (`DEFAULT_PERMISSION_MODE = 'auto_all'` in `src/lib/permissions/modes.ts`). In auto mode, shell commands run without an approval card, destructive ones included. Omarchy can also grant passwordless `sudo`, timed or permanent (`omarchy security passwordless sudo`), and while a grant is active an agent's `sudo` doesn't ask either. Cursor and Antigravity don't send approval prompts to Ri at all (`src/lib/harness/registry.ts`). A skill that says "ask first" is guidance, not enforcement.

**Proposed:** system changes requested from the entrypoint ship only with an enforced approval. Either the work runs in a chat started in a mode that asks before shell changes, on a harness that sends approval prompts to Ri, or Ri performs the change itself through an action that waits for the person's approval. On a harness that can't send approvals, Ri shows the commands for the person to run. Discovery and read-only help (what's installed, how to do something) don't change anything, so they can ship first.

### 6.2 Snapshots, as they are

Omarchy's Snapper config covers the system folder only (`default/snapper/root` sets `SUBVOLUME="/"`, and `install/config/snapper.sh` writes `SNAPPER_CONFIGS="root"`). Taking a snapshot needs `sudo`. It doesn't cover the home folder, where `~/.config` and the Home live, and nothing undoes a sent message, a revoked key or a change made on a website.

**Proposed:**

- Before editing a file in the person's own config, back it up beside the original and record how to restore it.
- Before a system change, take a root snapshot when one is configured, as part of the same approved step, so it doesn't ask twice.
- Discovery reports "Snapper is installed" separately from "a snapshot config covers this change".
- The approval stays required whether or not a snapshot exists.

## 7. Computer discovery

Today Ri records a device's platform, hostname and what its worker reports (`devices` in `src/lib/db/schema.ts`). A chat gets its folder, branch, connected folders and tools in its environment (`src/lib/runner/environment.ts`), and nothing about the computer. Every chat rediscovers the machine from scratch.

**Proposed:**

1. **Probe capabilities, not distributions.** When Ri starts on a device, after updates and when a chat asks, it checks which tools exist for each job: packages (`pacman`, `yay`, `apt`, `dnf`, `brew`, `flatpak`), services (`systemd`, `launchd`), windows (`hyprctl`, AppleScript), screenshots, clipboard, network, audio and snapshots. It reads `/etc/os-release` and the desktop session. No model call. Reason: a list of jobs survives new distributions.
2. **Report what's verified separately from what's installed.** A command on the PATH doesn't prove it works in this session, and Snapper installed doesn't mean a snapshot covers a change. Each fact carries the device and when it was observed, and anything about to change the system is checked again first.
3. **Store it as reported facts** beside the device's other reported facts. It grants nothing.
4. **Give chats one short line** about the computer they run on. For example: "Omarchy 4.6 on Arch, Hyprland, pacman and yay, `omarchy` and `hyprctl` commands."
5. **Ship one general skill for running the computer**, installed the way the shipped skills are (`src/lib/agent-skills/shipped.ts`). It teaches how to learn more (`--help`, man pages, the OS's manual) and the rules in section 6. It ships with the read-only help first, and system changes come only after section 6's approval exists.
6. **Use the OS's own skills.** Omarchy links its seven skills (including `omarchy`, for tailoring the system) into `~/.claude/skills`, `~/.codex/skills` and `~/.agents/skills`, the same folders as Ri's global skills, so they coexist there.

Two Omarchy effects on Ri's chats, to verify in the VM:

- `omarchy agent instructions` links `~/.agents/AGENTS.md` into `~/.claude/CLAUDE.md` and the other harnesses' global files. Those personal rules will load in Ri's chats beside Ri's own instructions. That's expected, and worth knowing.
- Omarchy's account switching changes which account `~/.claude` signs in as, so Ri's Claude chats follow a switch. Codex and Grok follow through dispatchers in `~/.local/state/omarchy/agent-accounts/bin`, which Omarchy puts at the front of the shell's PATH. Ri's service PATH may not include that folder, so Ri's new Codex chats may stay on the old account.

## 8. Notifications into the stream (Linux, parked)

**What it is.** Every Linux desktop app sends its notifications over one shared channel, the session bus, to a single notification daemon that draws the cards. Ri could listen to the same messages without replacing the daemon and turn each one into a stream item for triage. For example, a Slack DM asking "Can you review the auth PR today?" becomes a task, or goes to an agent that drafts the review. On Omarchy the shell is the daemon: its `omarchy.notifications` plugin owns `org.freedesktop.Notifications`. A Mac app can't read other apps' notifications at all.

**Parked for its own design session** (Trey, 2026-12-07). Email and Slack alone can send hundreds of notifications a day. What gets in, how it's grouped or batched, what triage costs per item, privacy and consent all need their own thinking before any default is proposed. Notes for that session:

- Omarchy already keeps notification history in `~/.local/state/omarchy/notifications/` (`live.json` and `history.json`, up to 100 rows each and 24 hours of history), with verification codes stored only as a redacted placeholder and no images. Reading that may be simpler than listening to the bus.
- Omarchy runs `dbus-broker`, where listening to other apps' messages needs `BecomeMonitor` on a connection of its own. Whether an ordinary user can do that there is untested.
- A notification is a short preview. Triage gets a pointer, and a connector, where one exists, fetches the rest.

## 9. The Omarchy add-on

There is no single add-on format in Omarchy. There are four layers, and Omarchy has a slot for each. Facts below are from Omarchy's source (`omacom/omarchy`, `quattro` branch, commit `7efcaf13`).

### 9.1 The app

- **Now:** the `ri-bin` AUR package for Arch users generally (section 10). A person installs it with their AUR helper, for example `yay -S ri-bin`.
- **Later, upstream:** Omarchy's Install > AI > Desktop already lists the Claude desktop app, ChatGPT, OpenCode Desktop, T3 Code, Hermes and OpenClaw. T3 Code is the precedent to follow. Omarchy dropped its AUR packages (`omarchy-pkg-drop t3code-bin t3code-nightly-bin` in `bin/omarchy-install-ai-t3-code`) for a self-updating AppImage in the home folder, and runs the app's server through `ELECTRON_RUN_AS_NODE`. Ri's AppImage already updates itself, so an Omarchy installer for Ri would do the same.

### 9.2 The shell plugin

Almost everything on the Omarchy desktop is a plugin inside `omarchy-shell`, built on Quickshell. A third-party plugin is a git repo with a `manifest.json` and QML, added with `omarchy plugin add <url>`, listed at plugins.omarchy.org. Kinds are `bar-widget`, `panel`, `overlay`, `menu`, `service` and `bar`.

**Proposed:** a `ri-omarchy` plugin with a bar widget that shows chats working and what needs the person, and opens Ri on click. It reads its status as section 5 describes.

- Adding a plugin only copies files. It never runs an install hook or asks for `sudo`, so the app and the plugin install separately.
- A plugin runs unsandboxed, with the person's account. `omarchy plugin add --yes` skips Omarchy's warning about that, so when Ri adds its plugin, Ri's own screen shows the repo and asks first.
- An Electron window on Hyprland is an ordinary window. It tiles unless rules say otherwise. The add-on adds window rules so the box floats, centers and stays on top.
- **Proposed:** the box stays the Electron window on every platform. Measure summon latency on Omarchy first, both through the portal shortcut and through a key that runs `ri-desktop` (which starts a second Electron process before handing off). A native QML overlay is considered only if both miss the speed budget.

### 9.3 Keys and startup

The person's own `~/.config` is Omarchy's intended customization layer. It is not untouchable: Omarchy migrations can edit `~/.config/hypr/bindings.lua`.

| What | Where |
| --- | --- |
| A key to summon Ri | `~/.config/hypr/bindings.lua` |
| Ri starting with the session | `~/.config/hypr/autostart.lua` |
| A row in the Omarchy menu | `~/.config/omarchy/extensions/omarchy-menu.jsonc`, keyed by a dotted id |

Hyprland runs every binding on a key. Omarchy's migration `1794387387` switches an earlier `o.bind` to `o.rebind` for exactly that reason. **Proposed:**

- Ri keeps its lines in one Ri-owned file that the person's config includes. The exact include form in Hyprland's Lua config is to confirm.
- Taking Super+Space uses `o.rebind`, so Omarchy's menu doesn't open too.
- Setup is idempotent: running it twice changes nothing. Undo removes only Ri's file and its include line.

### 9.4 The agents

Omarchy's default agent is starred in the agents panel and launched in a terminal with Super+Shift+Ctrl+A or by right-clicking the agents icon. Left-clicking opens the panel. The list of agents is written into `bin/omarchy-default-agent` and pairs terminal tools with usage collectors, so Ri can't add itself, and a desktop app is a stretch for that list. OpenClaw and Hermes are the precedent for an agent backed by an app.

**Proposed:** propose Ri upstream only after people use the add-on.

### 9.5 First run on Omarchy

**Proposed:** when discovery says Omarchy, Ri's first run offers, in one step the person can accept or skip:

1. Add the `ri-omarchy` plugin, showing its repo and Omarchy's unsandboxed-plugin warning first.
2. Add a summon key on a free chord, and the window rules.
3. Start Ri with the session.
4. Add the Omarchy menu row.

Taking Super+Space is offered later, in Settings, once the person has used Ri. Notifications wait for section 8. Nothing here needs `sudo`.

## 10. The Arch package

Built in [dynamismlabs/ri#129](https://github.com/dynamismlabs/ri/pull/129), revised after the same reviews.

- `ri-bin` repackages the stable release's `.deb` for `x86_64` and `aarch64`. pacman owns the app. The Ri inside keeps updating itself, as with the `.deb`.
- No `/usr/bin/ri`, which on Arch belongs to `ruby-rdoc`. The launcher command is `ri-desktop`. The `ri` command comes from "Add `ri` to Terminal", which puts it in `~/.local/bin`.
- The app knows it was installed this way (`resources/package-type`), and its update dialog points to the AUR helper. `pacman -Syu` alone doesn't update AUR packages.
- On every change, CI builds and installs it in an Arch container and opens its real window as an ordinary user, with Chromium's sandbox on, under X on x86_64. It keeps a picture of the window. It publishes only from main, through the protected `aur` environment that holds the key. CI can't install `aarch64` or open the window under Wayland, so a person does that once in the Try Omarchy VM before the key is added.

## 11. Order of work

| Step | What | What it proves |
| --- | --- | --- |
| 1 | `ri-bin`: the real window opened as an ordinary user on Arch, and an `aarch64` install in the Try Omarchy VM | Ri installs, starts its sandboxed window and runs a first start on Omarchy, on the architectures tested. |
| 2 | The thin entrypoint on the Mac (section 3.1) | Whether the box beats today's way to useful work (section 3.2). Everything after it in the box waits on this. |
| 3 | Device routing and the approval boundary (sections 5 and 6) | Computer work runs on the right computer, and system changes ask first, on harnesses that can ask. |
| 4 | Computer discovery and the skill, read-only first (section 7) | Chats know the computer they run on without rediscovering it. |
| 5 | The Omarchy plugin, keys and first-run setup (section 9) | Ri starts with the session on Linux, is one key away and shows what needs you in the bar. |
| 6 | Notifications, after their design session (section 8) | Whether the OS can be the capture front door without flooding the stream. |
| 7 | Upstream pull requests to Omarchy | Ri in Install > AI > Desktop, once people use it. |

Alongside: computer use for apps with no command line. That exploration is Claude-first (screenshots and clicks at coordinates, per-chat app approval) and starts on the Mac.

## 12. Open questions

**The reviewers' three questions, with recommended answers:**

- **What should improve to justify this scope: time spent in Ri, replacing the launcher, or getting to useful work faster?** Recommended: getting to useful work faster, and capture that never loses anything, measured against today (section 3.2).
- **Must capture be saved and confirmed even when the main chat can't run?** Recommended: yes. Save first, then hand off (section 4.2).
- **When the Home runs elsewhere, where does a request about this computer run?** Recommended: on the computer it came from, through its worker, and never silently on the Home (section 5).

**Others:**

- **The name.** "RiOS" is Riverbed's name for its appliance software. "Ri on Omarchy" is the clearest framing for now.
- **Telling a request about the computer apart from other asks.** The main chat decides, or the box marks it. Which, and how it shows?
- **The widget's transport.** How the desktop app hands its status to a Quickshell plugin on the same computer.
- **Following the Omarchy theme.** Omarchy syncs its theme to Claude Code, Pi, OpenCode and Hermes. Should Ri follow it too?
- **Notifications at volume.** Section 8's design session.
- **Ri's `ri` versus Ruby's `ri`.** On Omarchy, whose users are often Rails developers with Ruby from `mise`, the installer's precedence matters more. Leave it, or give an easy way to keep Ruby's?
- **Windows.** The default key, and whether the entrypoint waits until Ri runs in the background there.
- **Upstream timing.** When to approach Omarchy about Install > AI > Desktop and the default agent list.
- **An image of our own.** A Ri image for a dedicated computer is parked. It is a different product from Ri as part of the OS you sit at.

## 13. Related docs

- [philosophy-and-vision.md](philosophy-and-vision.md): the user-owned control plane (section 9) and capture as step 2 of the Horizon 1 plan (section 8.2).
- [always-on-spec.md](always-on-spec.md): keeping a Home running, including on a Linux server.
- [skills.md](skills.md): where skills live and how they install.
- [prd-ingest.md](prd-ingest.md): how captured items move from the stream into the working set.
- [alpha-builds.md](alpha-builds.md): the Linux builds the package starts from.
