---
title: Install Ri
description: Get Ri on your Mac, Windows, or Linux computer, or on a server that stays on.
---

Ri runs on one computer. That computer holds your data and runs your agents, and your phone and other computers connect to it. The computer you use every day is fine to start with. A computer that stays on, like a Mac mini or a server, keeps your agents working while your laptop sleeps, and you can [move your Home](/docs/guides/data-and-backups) there later.

You also need an account for at least one AI tool, like Claude or ChatGPT. Ri runs your agents on the plans you already have. See [Harnesses](/docs/guides/harnesses).

## The desktop app

Download Ri for your computer from [ri.app](https://ri.app) and open it.

| Computer | What you need | What you download |
| --- | --- | --- |
| Mac | macOS 13.5 or newer, Apple silicon or Intel | A `.dmg`. Open it and drag Ri to Applications. |
| Windows | 64-bit Windows 10 version 1809 or newer, Intel or AMD | An installer, `Ri-Setup` followed by the version. |
| Linux | x64 or arm64. Ri is built and tested on Ubuntu 22.04. | A `.deb` for Ubuntu and Debian (`sudo apt install ./` followed by the file name), or an `.AppImage` for other systems. Make the AppImage executable, then open it. |

On Arch Linux and Omarchy, install the `ri-bin` package from the AUR instead, with your AUR helper (`yay -S ri-bin`, for example). Your AUR helper updates it with the rest of your system (`yay -Syu`, for example). Open Ri from your app launcher, or run `ri-desktop`.

When Ri opens, it asks how to use this computer:

- **Start a new Ri** keeps your data and runs your agents here. Choose this the first time.
- **Connect to Ri** uses a Ri you already run on another computer. You paste a pairing link from that Ri. See [Your phone and other devices](/docs/getting-started/devices).
- **Create a team** sets up a shared place for work with other people. See [Teams](/docs/concepts/teams).

If this computer already has a Ri, you also see **Use existing Ri on this computer**.

The first start puts Ri's server in place, which can take a few minutes. Then your Ri opens and the [first run](/docs/getting-started/first-run) begins.

### When you close the window

On a Mac and on Linux, Ri keeps running after you close the window, and after you quit the app. It starts again when you log in and comes back after a crash, so your agents keep working. You'll find it in the menu bar or the system tray. To stop it, choose **Stop This Device's Service** in the **Tools** menu, or run `ri stop`.

### Windows is a preview

On Windows, Ri runs only while the app is open. Closing the window stops your Ri and its agents. Ri doesn't start when you log in and doesn't update itself. To update, close Ri and run the newer installer. Your tasks, notes, and chats stay on the computer.

## On a server

Run Ri on a Mac mini, a Linux server, or any Mac or Linux computer that stays on:

```sh
curl -fsSL https://ri.app/install | sh
ri start
```

The installer asks no questions. It checks the download's signature and every file before it installs anything, then puts the `ri` command in `~/.local/bin` and makes sure a new terminal runs it, even if Ruby's own `ri` command is installed. Open a new terminal before you run `ri start`.

The first time, `ri start` asks whether to **Start using Ri here** or **Connect to your existing Ri**. Starting here creates your Home in `~/ri` and sets Ri to run in the background: it keeps running after the terminal closes and starts again after a restart. It prints the address Ri runs at, which is port 4224, and a link that opens Ri in a browser on that computer. Keep that link to yourself, since it always works. For your phone or another computer, make a pairing link instead.

Ri on a server listens on your network over plain HTTP. To reach it from your phone or from outside your network, give it an HTTPS address. See [Your phone and other devices](/docs/getting-started/devices).

To get new versions as soon as they ship, install from the Latest channel:

```sh
curl -fsSL https://ri.app/install | sh -s -- --channel latest
```

See [Updates and channels](/docs/guides/updates) and [Keep Ri running on a computer that stays on](/docs/guides/always-on).

## Preview builds

Try Ri's newest changes with [Ri Nightly](https://github.com/treyhuffine/ri/releases/tag/nightly) for Mac, Windows, and Linux. A new preview is published after Checks and installer tests pass on all five targets. If nothing changed, or a check failed, the previous preview stays available.

Ri Nightly replaces your normal Ri and uses your real data, including chats, agents, and sign-ins. [Back up first](/docs/guides/backups). An older version may not open data a newer one has changed.

Nightly is for testing and can be broken. Install newer nightlies by hand. It is not a channel in Settings. See [Updates and channels](/docs/guides/updates).
