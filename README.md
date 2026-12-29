<p align="center">
  <a href="https://www.ri.app"><img src="public/brand/ri-app-icon.svg" width="80" height="80" alt="Ri logo"></a>
</p>

<h1 align="center">Ri</h1>

<p align="center"><strong>Get your time back.</strong><br>Your own software factory, and an assistant for the rest of your life.</p>

<p align="center">
  <a href="https://www.ri.app/download"><strong>Download</strong></a> ·
  <a href="https://www.ri.app/docs">Docs</a> ·
  <a href="https://www.ri.app">Website</a> ·
  <a href="https://www.ri.app/changelog">Changelog</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/ri-dark.webp">
  <img alt="Ri on a laptop and a phone, with made-up data. One agent has two chats waiting for an answer, and two other agents are working." src="docs/images/readme/ri-light.webp">
</picture>

Ri is one app for everything you do with AI. You talk to an assistant that knows your tasks and notes, and it puts agents to work. Think of them as co-workers, not co-pilots. An agent takes the whole job and comes back when it's done or needs a decision, which you can give it from your phone.

If you've used OpenClaw or Hermes, the assistant will feel familiar. It runs in the background, remembers things and can work on a schedule. The jobs go to Claude Code, Codex, Cursor, OpenCode or Antigravity, on the subscription you already have. Connect Gmail, your calendar, Slack or any of about 70 other services and your agents can work there too.

You can also build your own apps in it. They run on your computer and keep their data there, and your agents can use them.

## Things you can ask for

- "Fix the signup bug and open a pull request."
- "Every weekday at 8, summarize my inbox and calendar."
- "Add the hotel confirmation to my Lisbon trip."
- "If a customer writes in, draft me a reply."
- "Build me an app to keep track of what I'm reading."
- "Remind me to renew my passport in March."
- "What needs me right now?"

## Writing code

Ri runs the real Claude Code and Codex, so they work the way they do in your terminal. Give each chat its own git worktree and several can work on the same repo at once.

Beside the chat you can read the changes, run the app and preview it, or open a terminal. Pull requests open there too, and you can review them and comment on GitHub without leaving. If you ask, a chat will watch its pull request and tell you when it's ready to merge.

## Running the rest of your life

Most task apps give you a second job: tagging, sorting, snoozing, the weekly review. In Ri you type a thought, say it or take a photo of it, and your assistant files it. Each morning it makes a short list of what to do that day and tells you why each thing is on it.

Some work can happen without you. Put a job on a schedule, or turn on the heartbeat, which looks over your email and your agents through the day and stays quiet unless something needs you. What the assistant learns about you goes in a text file you can read and edit.

## Apps that belong to you

Describe an app and Ri builds it. If it's missing something, say so and Ri changes it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/apps-dark.webp">
  <img alt="An app for keeping up with people, open inside Ri with made-up data. It shows an accountant's page, with a note captured from a chat and the next thing to send her." src="docs/images/readme/apps-light.webp">
</picture>

Four are ready to add: a CRM, a travel planner, a job search tracker and bookmarks. Ri downloads the source to your computer as a git repo, and it's MIT licensed, so you can change anything in it. When a new version comes out, Ri combines it with your changes.

## Where your data lives

Your tasks, notes, chats and files are in one folder on your computer. The main thing in it is a SQLite database, and there's a Markdown copy of your tasks and notes that you can open in Obsidian. We don't have a copy.

Agents send what they're working on to the company behind the model, the same as when you use Claude Code by itself. The docs list [what else leaves your computer](https://www.ri.app/docs/guides/data-and-backups#what-leaves-your-computer), which depends on what you connect.

In your connected accounts, agents ask before they send an email, post a message or do anything that can't be undone. You can [turn that off](https://www.ri.app/docs/concepts/connectors#asking-before-it-acts) for the actions you trust.

## Install

[Download the app](https://www.ri.app/download) for Mac, Windows or Linux, or run `yay -S ri-bin` on Arch. Ri is free.

To put it on a Mac mini or a Linux server that stays on, so agents keep working when your laptop is closed:

```sh
curl -fsSL https://ri.app/install | sh
```

Open a new terminal and run `ri start`. Then [connect your phone](https://www.ri.app/docs/getting-started/devices).

You need an account with at least one of the five agents. The desktop app can install Claude Code or Codex and sign you in. Gmail and other connected accounts work with Claude Code, Codex and OpenCode, but not with Cursor or Antigravity yet.

Ri is early and changes every week. Windows is the roughest: agents stop when you close the app, and you install updates by hand. If something breaks, [open an issue](https://github.com/treyhuffine/ri/issues).

## Why I built it

I was burned out and unproductive at the same time. Every tool that was meant to help made it worse. Organizing, prioritizing, rearranging and reviewing became a second job, so I'd abandon the system, go back to my head or simple notes, and things would start slipping.

I wanted something that did the upkeep for me. Now that agents can do the work too, I want them in the same place as my list, and I want to own all of it. I think personal software is headed the same way, toward apps made for one person, who keeps them.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to run Ri from source and how the code fits together.

## License

Ri doesn't have a license yet, so please ask before you reuse its code.
