---
title: Updates and channels
description: Ri updates itself when nothing is running, and you choose how soon you get new versions.
---

Ri keeps itself up to date without interrupting your agents. An update waits for a quiet moment, never stops a running chat, and you can always go back.

## How updates work

Ri checks for new releases shortly after it starts, then every 15 to 20 minutes. You can also check right away in Settings.

When a new version is ready, Ri downloads it in the background and checks it. A card at the bottom right shows the version and release notes. **What's new** opens the full notes in Settings. Then you have two choices:

- **Update when idle** puts the card away. Ri updates by itself at the next quiet moment, and never ends a chat to do it. If a newer version comes out before then, you get that one.
- **Update now** starts right away. If work is running, the card first says what the update would end, such as 2 chats and 3 background tasks. **End them and update** goes ahead, and **Cancel** goes back.

You don't have to choose. If you leave the card alone, Ri updates when things are quiet. The card comes back if an update you asked for fails, and says why.

Changed your mind after **Update when idle**? Select **Don't update yet** in **Settings**. With automatic updates on, Ri asks again after an hour. With them off, it waits until you choose.

In your own Ri, chats that were working when you chose **End them and update** pick up where they left off once Ri is back. Each one gets a message from Ri, so you can see it happened. If another agent, a schedule, or a Slack thread asked for the work, the result still goes back there. Commands an agent left running, like a dev server or a test run, end with the update, and so do terminals. In a team, ended chats wait for the next message.

Ri switches over after one minute of inactivity, once running work has finished. There is no countdown. Using Ri starts that quiet minute over. It updates on its own at most once every 12 hours.

Running work means chats, background tasks, questions waiting for your answer, and terminals in use. A backup that's running finishes first too. Nothing else holds up an update. While it waits, Ri says what for beside your chats. In your own Ri, **Settings** lists those chats by name, so you can open one and stop it.

Before it changes anything, Ri takes a snapshot of your database, so the update can be undone. The snapshot is kept until the next update, and for at most 7 days.

Updates apply to every Ri on the computer: your own and any team it hosts.

### Chats that work for hours

A chat that's [working toward a goal or in Persistent](/docs/guides/harnesses) counts as running even while it waits, so it can hold an update for a day or longer. To update sooner:

- **Stop the chat**, then pick the work up again after the update. Select **Resume** for a goal. In Persistent, send a message, or `/goal` again if that's how it started.
- **Update now**, then **End them and update**, on the card or in **Settings**, ends every running chat and updates right away. In a terminal, that's `ri update --now`. The chats and their goals pick up by themselves once Ri is running again.

Goals also carry on by themselves after a crash or a restart. If it happens twice within an hour, the goal waits for you.

## Settings

In **Settings**, under **Updates**:

- **Automatic updates** is on to start. With it off, update when you choose, from here or with `ri update`.
- Under **Advanced**:
  - **Check for updates** and **Download update** do it now.
  - **Release channel** picks how soon you get new versions. See below.
  - **Limit downloads on this connection** pauses automatic downloads, for example on a phone hotspot. Ri doesn't detect metered networks by itself.
  - **Use a maintenance window** limits when an update may switch over.
  - **Go back to the previous version…** undoes the last update, after showing you what that would lose.

## Channels

| Channel | What you get |
| --- | --- |
| **Stable** | The default. A release moves here once it has proven itself on Latest. |
| **Latest** | Every release as it ships. |

Change it in **Settings**, or from a terminal with `ri update --channel latest` or `ri update --channel stable`.

**Ri Nightly** builds are previews for trying Ri's newest changes. Download the [newest nightly](https://github.com/treyhuffine/ri/releases/tag/nightly) for Mac, Windows, and Linux. A new preview is published after Checks and installer tests pass on all five targets. If nothing changed, or a check failed, the previous preview stays available.

Ri Nightly replaces your normal Ri and uses your real data, including chats, agents, and sign-ins. [Back up first](/docs/guides/backups). An older version may not open data a newer one has changed.

Nightly is sometimes broken and is not a channel you can select in Settings. Install newer nightlies by hand. On Mac and Linux, your existing Stable or Latest setting stays in place. A fresh install starts on Stable. Ri will not offer a release older than your nightly, but can offer the next release once that version ships. On Windows, install newer versions by hand. The download page shows the nightly version, commit, and build date.

## From a terminal

| Command | What it does |
| --- | --- |
| `ri update` | Gets the newest version now and switches every Ri on the computer once running chats finish. |
| `ri update --now` | Switches right away, which ends running chats. In your own Ri, they pick up where they left off. |
| `ri update --auto off` | Turns automatic updates off. `on` turns them back on. |
| `ri update --rollback` | Goes back one version, after showing what that would lose. |

## The desktop app

**Settings**, under **Updates**, manages the Ri you are connected to. If that Ri lives on a server, these are the server's settings. **This computer** shows local desktop and runtime updates. Updating your desktop does not restart a remote Ri.

The desktop app updates itself separately from your Ri. It downloads the new app in the background and switches the next time it opens. On a Mac, a copy of the app that isn't signed by Apple can't update itself: install a new copy from its `.dmg` instead. Your Ri inside it still updates itself either way.

On Windows, Ri doesn't update itself yet. Close Ri and run the newer installer. Your tasks, notes, and chats stay.

On Linux, the AppImage updates itself. A copy installed from the `.deb` doesn't: install the newer `.deb` to update the app. A copy installed from the AUR updates when your AUR helper updates the rest of your system, as in `yay -Syu`. On its own, `pacman -Syu` doesn't update AUR packages. Your Ri inside it still updates itself either way.

## Running from source

A source checkout updates only when you ask. Running `pnpm dev` does not download published updates.

To build and install releases from your checkout, run `ri update --from <folder>`. After that, `ri update` builds the newest committed version of `main`, from your checkout or its remote. It leaves uncommitted changes alone and waits for running chats before switching.

Each build uses the version of Node the checkout names, whatever version your terminal runs. When that version isn't the one running `ri`, the first build downloads it from nodejs.org, checks it against the published checksums, and keeps it for the builds after.

To return to published releases, run `ri update --from published`. Automatic updates then follow the setting in **Settings**, under **Updates**.

If this computer has only ever used a source build, install a published release first to configure its release feed.
