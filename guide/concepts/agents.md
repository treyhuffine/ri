---
title: Agents
description: An agent is a folder to work in, what it may use, its purpose and your standing instructions, so you never explain a project twice.
---

An agent is a scope for work: a folder, what it may use, what it's for, and the rules you want followed there. You set it up once. After that, every chat you start in it already knows the project, so a one-line brief is enough.

Make one agent per project or part of your life: your app's repo, your writing, your finances. Agents are listed in the rail on the left.

## What an agent is made of

You'll find all of this in the agent's **Setup** tab.

| Part | What it does |
| --- | --- |
| **Name**, **Icon** and **Area** | How you find it. The [area](/docs/concepts/tasks-and-notes) groups it with related tasks and notes. |
| **Purpose** | A sentence or two on what the agent is for. Its main chat keeps this in mind. |
| **Folders** | Where it works. One folder is its primary: chats start there and follow that folder's own instructions files. They can work in every folder listed. **Make primary** changes which one leads. |
| **Instructions** | Standing instructions every chat in this agent gets when it starts, like "run the tests before you say you're done". The agent's main chat follows them too. |
| **Connectors** | Which of your connected accounts its chats may use. See [Connectors](/docs/concepts/connectors). |
| **Apps** | Which of your [apps](/docs/concepts/apps) it may use. |
| **Skills** | The [skills](/docs/concepts/skills) its chats can use. |
| **Browser** | Whether its chats may read and act on web pages, and whose sign-ins they use. |
| **Git**, **Scripts and preview**, **Files to copy** | For a git repo: how chats branch, the commands that set up each chat's copy of the project and start its preview, and ignored files like `.env` to copy into each new copy. |

A folder is optional. An agent for planning a trip doesn't need one, and Ri makes a folder for its files and tells you where.

## On your phone

The **Agents** tab opens with your agents. Its filters are **Agents**, **Unread**, then **Working**. Pick **Unread** for new replies and chats waiting on you, or **Working** to see what is running. Your phone remembers the filter you pick.

## The agent page

Open an agent from the rail. On the left, **Agent** is where you talk to it. Beside it are tabs:

- **Chats:** every chat in this agent, with **All**, **Unread** and **Working** filters.
- **Started chats:** the chats the agent started, once it has any. See [Chats started by other chats](/docs/concepts/chats#chats-started-by-other-chats).
- **Files:** the agent's folder.
- **Preview:** the project running, for an agent with a preview set up.
- **Setup:** everything in the table above.

On your phone, **Agent** is the first tab and the others sit beside it. Started chats are the **Started** filter in **Chats** there.

On a computer, a terminal opens at the bottom with Ctrl and the backtick key.

## The agent's main chat

Each agent has its own main chat, which coordinates that agent's work. Talk to it about the project. It reads what each chat is doing, answers questions about work in progress, steers a chat that's going the wrong way, and starts new chats with a good brief for anything that takes more than a few minutes. Building, fixing and research run in those chats, where you can watch, steer and search them, and the main chat stays free to talk with you.

## The agent browser

Agents can read and act on web pages with the agent browser, a Chromium browser on your Home's computer. Turn it on in **Settings**, under **Browser**. Sign in to a site once and all your agents are signed in, until you sign out. To see it from any device, open [Browser](/docs/guides/browser).

When you ask an agent to work in an account, it can sign in as part of that work. It uses the saved session or credentials for that account that you've given it, including through a password vault it can access. It doesn't ask for separate login permission. If it lacks the credentials or needs verification only you can complete, a card in the chat opens the page for you. Sign in, hand it back, and the agent continues with the saved session. If you're already signed in there in your own Ri browser, the card offers to use your sign-in instead. You don't need to share your password. It can also test login forms, including with test accounts.

The agent can try CAPTCHAs and other verification steps through the page's normal controls. If it can't complete one or the site blocks the browser, it asks for your help.

Each agent has its own tabs and shares your sign-ins. If an agent needs a different account, turn on **Its own sign-ins** in its Setup. To keep an agent off the web, turn off **Let this agent use the browser** there.

## Archiving an agent

When a project ends, use **Archive agent** at the bottom of Setup. It leaves your active list, and its chats are kept.
