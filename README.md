<p align="center">
  <a href="https://www.ri.app"><img src="public/brand/ri-app-icon.svg" width="80" height="80" alt="Ri logo"></a>
</p>

<h1 align="center">Ri</h1>

<p align="center"><strong>One app for all your AI agents.</strong><br>They write your code, work in Gmail and your other tools, and build you your own apps.</p>

<p align="center">
  <a href="https://www.ri.app/download"><strong>Download</strong></a> ·
  <a href="https://www.ri.app/docs">Docs</a> ·
  <a href="https://www.ri.app">Website</a> ·
  <a href="https://www.ri.app/changelog">Changelog</a>
</p>

<p align="center">Ri automatically connects to the agents and plans you already use.</p>

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/ri-dark.webp">
  <img alt="Claude, ChatGPT, Gemini, Cursor and OpenCode connected to Ri. In Ri, one agent has five chats, each running on a different one of them, and two are waiting for an answer." src="docs/images/readme/ri-light.webp">
</picture>
</p>

- Ri runs on your computer, and you own your data.
- Steer it from your phone.
- Use the AI plans you already pay for.
- Use it alone or with your team. Your personal work stays private.

## A software factory on autopilot

Give your agents a goal and go do something else. They write the code, open the pull requests and fix the checks that fail. You come in to approve.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/factory-dark.gif">
  <img alt="A board where agents work through a goal. Ten tasks move from To do to Working to Done, three of them come together as one release, and it goes live after one click on Approve." src="docs/images/readme/factory-light.gif">
</picture>
</p>

Say how far you want them to go. "Fix the checkout bug, open a PR, fix any checks that fail and merge it once it's green" gets you a merged pull request, or a question if the agent gets stuck.

Ri runs the real Claude Code and Codex, so they work the way they do in your terminal. Several can work on the same repo at once, each in its own git worktree. Beside the chat you can read the changes, run the app, open a terminal, and review the pull request with comments that post to GitHub.

## Get more done. Get your time back.

Your agents do the long part. You give them the goal, answer a question when one comes up, and approve the result.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/day-dark.webp">
  <img alt="A day with three agents. You give them their goals at 9:00, answer one question from your phone at 11:30 and approve the work at 4:00. In between, Claude Code, Codex and Cursor keep working." src="docs/images/readme/day-light.webp">
</picture>
</p>

- **Several agents work at once.** Put one on each job, and none of them waits for another.
- **Work starts without you.** Schedule what repeats, and it's done when you sit down.
- **They fix their own mistakes.** When a check fails, the agent fixes it and tries again.
- **You don't explain things twice.** Every agent works from your tasks, notes and instructions.

## Things you can ask for

- "Fix the signup bug and open a pull request."
- "Every weekday at 8, summarize my inbox and calendar."
- "Add the hotel confirmation to my Lisbon trip."
- "If a customer writes in, draft me a reply."
- "Build me an app to keep track of what I'm reading."
- "Remind me to renew my passport in March."
- "What needs me right now?"

## Stop checking on your agents

Ri tells you when one needs you. When an agent finishes or needs a decision, your phone gets a notification that says what it needs. Each chat says where it stands in one line.

There's also an assistant that can see all of their work. Tell it what you need and it hands the job to the right agent, or ask it what's waiting on you. If you've used OpenClaw or Hermes, it will feel familiar. It runs in the background, remembers things and can work on a schedule.

Think of the agents as co-workers, not co-pilots. Each one takes a whole job and comes back when it's done or has a question.

## Leave your desk

Answer from your phone. You see the same agents and the same chats there, so you can settle a question in line for coffee and the agent carries on.

Put Ri on a server, or on that Mac mini you bought for OpenClaw, and your agents keep working while your laptop is closed.

## Bring your agents to your team

Share tasks and notes with the people you work with. Pick up a team task and hand it to your own agent. Your team sees what you share back, and your own tasks, notes and chats stay with you.

[How teams work](https://www.ri.app/docs/concepts/teams)

## Use the AI plans you already pay for

Claude Code runs on your Claude plan and Codex on your ChatGPT plan. Cursor, OpenCode and Antigravity run on theirs. You pick one for each chat, and there's no extra AI bill or API key to manage.

## Works with the tools you already use

Connect Gmail, your calendar, Slack or any of about 70 other services, and your agents can read, draft and update there. Any tool with its own MCP server works too. Agents ask before they send an email, post a message or do anything that can't be undone, and you can [turn that off](https://www.ri.app/docs/concepts/connectors#asking-before-it-acts) for the actions you trust.

Your to-do list and notes are in Ri as well. Type a thought, say it or take a photo of it, and your assistant files it. Each morning it makes a short list of what to do that day and tells you why each thing is on it.

## Need an app? Ask for it, and it's yours

Tell an agent what you want to keep track of, and it builds you an app for it. The app runs on your computer and keeps its data there, and your agents can use it too. If it's missing something, say so and Ri changes it.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/apps-dark.webp">
  <img alt="My CRM, an app open inside Ri. It shows an accountant's page, with a note captured from a chat and the next thing to send her." src="docs/images/readme/apps-light.webp">
</picture>
</p>

Four are ready to add: a CRM, a travel planner, a job search tracker and bookmarks. Ri downloads the source to your computer as a git repo, and it's MIT licensed, so you can change anything in it. When a new version comes out, Ri combines it with your changes.

## You own all of it

Your tasks, notes, chats and files are in one folder on your computer. The main thing in it is a SQLite database, and there's a Markdown copy of your tasks and notes that you can open in Obsidian. What your assistant learns about you is in a text file you can read and edit. We don't have a copy of any of it.

Agents send what they're working on to the company behind the model, the same as when you use Claude Code by itself. The docs list [what else leaves your computer](https://www.ri.app/docs/guides/data-and-backups#what-leaves-your-computer), which depends on what you connect.

## Install

[Download the app](https://www.ri.app/download) for Mac, Windows or Linux, or run `yay -S ri-bin` on Arch. Ri is free.

To put it on a Mac mini or a Linux server that stays on:

```sh
curl -fsSL https://ri.app/install | sh
```

Open a new terminal and run `ri start`. Then [connect your phone](https://www.ri.app/docs/getting-started/devices).

You need an account with at least one of the five agents. The desktop app can install Claude Code or Codex and sign you in. Gmail and other connected accounts work with Claude Code, Codex and OpenCode, but not with Cursor or Antigravity yet.

On Windows, agents stop when you close the app, and you install updates by hand. If something breaks, [open an issue](https://github.com/treyhuffine/ri/issues).

## Why I built it

I was burned out and unproductive at the same time. Every tool that was meant to help made it worse. Organizing, prioritizing, rearranging and reviewing became a second job, so I'd abandon the system, go back to my head or simple notes, and things would start slipping.

I wanted something that did the upkeep for me. Now that agents can do the work too, I want them in the same place as my list, and I want to own all of it. I think personal software is headed the same way, toward apps made for one person, who keeps them.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to run Ri from source and how the code fits together.

## License

Ri doesn't have a license yet, so please ask before you reuse its code.
