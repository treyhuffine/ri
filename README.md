# Ri

**Hand your work to AI agents, and step in only when one needs you.**

If you run more than one agent, you probably know how this goes. One finished an hour ago and has been waiting for you ever since. Another stopped to ask a question you never saw. You're explaining the same project for the third time this week, and your own to-do list sits in some other app, getting older.

The agents are doing the work, but keeping track of them has become your job.

Ri keeps your agents, tasks and notes in one place, and tells you when something needs you. The rest of the time, you don't have to check.

**[Download Ri](https://www.ri.app/download)** for Mac, Windows or Linux, or [read the docs](https://www.ri.app/docs).

It's free and runs on your own computer. Your agents use the Claude, ChatGPT or Cursor plan you already pay for.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/ri-dark.webp">
  <img alt="Ri on a laptop and a phone. One agent has two chats waiting for an answer, two other agents are working, and both screens show the same thing." src="docs/images/readme/ri-light.webp">
</picture>

<p align="center"><sub>Ri with made-up data. Two chats need an answer, and the phone shows the same two.</sub></p>

## What gets easier

**You stop checking on agents.** Each chat says where it stands in one line. When one finishes or has a question, Ri marks it, and can send a notification to your computer or phone.

**You stop explaining the same project.** An agent in Ri keeps its folder, its tools and your instructions, and it works from the same tasks and notes you do. You write it down once.

**You can walk away.** On a Mac or Linux, your agents keep working after you close the window. Put Ri on a computer that stays on, and they keep working with your laptop shut. You can answer a question from your phone.

**You know what to do next.** Each day, Ri picks a short list from your tasks, deadlines and calendar, and tells you why each one is on it.

**Your list doesn't need tending.** Type, say or photograph whatever is on your mind. Ri sorts it into tasks and notes later, and you can undo anything it decides.

**It has room for the rest of your life.** The trip, the taxes and the friend you meant to call back can sit right next to your work, and your agents can help with those too.

## Try it with one task

1. [Download Ri](https://www.ri.app/download), open it and choose **Start a new Ri**.
2. It asks a few short questions and connects to an AI tool you use: Claude Code, Codex, Cursor, OpenCode or Antigravity.
3. Tell it one thing you've been putting off, and have an agent start on it.
4. Go do something else. The chat will say when it needs you.

[Your first agent and chat](https://www.ri.app/docs/getting-started/first-agent) walks you through it.

To run Ri on a Mac or Linux computer that stays on, like a Mac mini or a server, install it from the terminal:

```sh
curl -fsSL https://ri.app/install | sh
```

Then open a new terminal and run `ri start`. It prints a link that opens Ri in your browser. To use it from your phone, see [Your phone and other devices](https://www.ri.app/docs/getting-started/devices).

## Questions you might have

**What does it cost?**
Ri is free. Your agents run on the AI plans you already have, so you don't need an API key and there's no bill from us.

**Where does my data go?**
Your tasks, notes and chats live in one folder on your computer, with a Markdown copy you can open in any editor. We don't keep a copy. What an agent works on goes to the AI company behind it, the same as when you use that tool on its own. The docs list [everything that leaves your computer](https://www.ri.app/docs/guides/data-and-backups#what-leaves-your-computer).

**Will an agent send an email without asking me?**
Not unless you allow it. When an agent uses an account you've connected, like Gmail or Slack, anything that reaches other people or can't be undone waits for your approval first. You can [change that for each action](https://www.ri.app/docs/concepts/connectors#asking-before-it-acts).

**Do I need to know how to code?**
No. An agent can work in a folder of documents as well as a code project, and the desktop app can install Claude Code or Codex and sign you in.

**Can I use it with other people?**
Yes. A [team](https://www.ri.app/docs/concepts/teams) has its own shared tasks and notes, and your personal ones stay private.

**Is it finished?**
No. Ri is early and changes often. On Windows it's a preview: your agents stop when you close the app, and you install new versions by hand. If something breaks or doesn't make sense, please [tell us](https://github.com/treyhuffine/ri/issues). It helps.

## Why we're making it

A person can only keep a few things in their head. Agents made it easy to start more work, and every piece you hand off is one more thing to remember to check. You can have more help than ever and still feel more scattered.

To-do apps have a similar problem. They work for as long as you keep them tidy, and the week life gets busy is the week you stop.

We think the computer should do that part. You decide what matters, and Ri keeps track of the rest.

## Help build it

Bug reports, ideas and pull requests are all welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers running Ri from source and how the code fits together.

## License

We haven't chosen a license yet. Until we do, you're welcome to read the code, but please ask before you reuse it.
