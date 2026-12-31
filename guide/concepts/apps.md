---
title: Apps
description: Your own apps and the services you already use, like Gmail, Slack, and Notion, in one place where your agents work across all of them.
---

Ri is where your apps come together. Some are services you already use, like Gmail, Slack, Notion, and Linear. Connect them and your agents can read and act there, so "reply to Sam's email" or "file this bug in Linear" is something you hand off instead of doing yourself. Others are your own. A trip with flights, hotels, and changes, the people you keep in touch with, a job search: each gets a proper place with its own screens, runs on your computer, keeps its data there, and you own every line of its code. Your agents work across all of them, so "add the hotel confirmation from my email to my Lisbon trip" just works.

Other AI tools call these plugins or connectors. In Ri they're all apps.

## Connect an app you already use

Click **Connect accounts** at the bottom of the rail. It opens **Apps**, where **Discover** starts with the services most people use. **Apps** in the rail and **Apps** in **Settings** open the same page, and so does **Connect an app** in search (⌘K or Ctrl+K). Pick a service and sign in. Ri can connect Google (Gmail, Calendar, Drive, Docs, and Sheets), Microsoft 365, Slack, Notion, Linear, Todoist, GitHub, Jira, Asana, and dozens more. You can connect several accounts of the same service, like your work and personal Gmail.

Most services connect with a normal sign-in. Gmail and Google Calendar need one more choice first: connect through Composio, a service that stores the connection and handles its requests so you don't have to register anything with Google, or use your own Google OAuth app, which keeps the account's tokens in your Ri. Ri walks you through either.

You don't have to set everything up in advance. When an agent needs an account you haven't connected, it shows a card in the chat with a button to connect it, or **Not now**.

If an account stops working, for example when its sign-in expires, **Connect accounts** shows an amber count. Click it to go straight to that account's page in Apps and sign in again.

## Add one of Ri's apps

**Discover** also lists apps Ri can build and run for you:

| App | What it's for |
| --- | --- |
| Bookmarks | Save a link from anywhere, then find it by what the page said. |
| CRM | Your relationships, conversations, and follow-ups in one place. |
| Job Search | Opportunities, interviews, correspondence, and materials together. |
| Learning | What you learn from books, podcasts, articles, and videos, kept where you can find it again. |
| Travel | Plans, reservations, and changes turned into one trip you can look at and talk about. |

Each shows what it can reach, like your email, before you add it. Click **Add** and Ri downloads the app's code, checks it, builds it, and runs it on your computer. Ri brings what the app needs to run, but the computer needs git installed.

## Build your own

Click **New app**, give it a name, and say what it should do. Ri opens a chat that builds it in a folder of its own on your computer. That chat can't use your accounts, since building an app never needs them. When it's ready, **Install and connect** adds it to your Ri. To change it later, use **Change app**, describe the change, then **Apply change**.

The builder starts with your [default model](/docs/guides/harnesses). Use the chat's model menu to choose another model or harness. Choosing another harness starts a new chat and keeps the app's files.

An app is an ordinary MCP server in its own git repository, so you can read, change, and share it like any other code.

## Add an app you already run

If an app is already running, on this computer or online, use **Add app** and paste the MCP address it shows, like `http://127.0.0.1:4310/mcp`.

If a tool you use has its own MCP server, add it with **Add MCP server** on the Apps page. Give its address, sign in if it asks, then turn each of its tools on or off and choose which ones ask first.

## Talk and take photos in an app

An app can take your voice and your photos, if it was built to.

When you tap an app's button to talk, Ri opens its own panel at the bottom of the app and listens there. You see the microphone is on, and with some speech models you see your words as you say them. Tap **Done** and the app gets the words. Tap **Cancel** and it gets nothing. The app never gets the microphone or the recording. If an app asks to listen and you didn't tap anything, Ri asks you first. It's the same voice you use in chats, so [set it up once](/docs/guides/voice) and every app has it.

Add a photo with the app's own photo button, from your camera or your library. An app can also ask Ri to read a photo, so a picture of a page becomes text you can search. That uses your own model through Ri, works with Claude or Codex as your default harness, and only for an app you allowed to do it.

If an app you built doesn't do this yet, use **Change app** and ask for it.

## Update an app

When one of Ri's apps has a new version, its card in your library shows **Update to** with the version. Click it and the app's page shows each step as Ri downloads the new version, checks it, and switches over. The version you have keeps running until the new one passes its checks, so a failed check changes nothing. If you changed the app yourself, the builder brings your change and the update together first.

## Which agents can use which apps

Your main chat can use every app you connect or add. Each agent uses only the apps you give it, in its **Setup** under **Apps**:

- **Connected services**: pick **All accounts**, which includes accounts you connect later, or choose specific ones. That way the agent for your side project never sees your work email.
- **Your own apps**: allow one here or from the app's page. The app then asks what that agent may see and whether it may make changes.

## Asking before it acts

Reading is automatic. So are changes that stay private and can be undone. Anything that reaches other people, like sending an email or posting a message, or that can't be undone, asks you first. The chat shows a card with what it wants to do, marked **Visible to others** or **Can't be undone**, and you choose **Approve once**, **Always allow**, or **Deny**. When several are waiting, you can approve or deny them all at once.

Change what asks first for each tool under **What agents can do**, on the app's page, with the **Ask first** switch. **Always allow** turns it off for that tool, and you can turn it back on there.

## Where apps show up

- Apps with their own screens are listed under **Apps** in the rail.
- Apps can show their screens right inside a chat, when an agent uses them.
- Type `@` in a chat and pick **Apps** to point the chat at one app or account.

## Which harnesses can use them

Chats on Claude Code, Codex, and OpenCode can use your connected apps. OpenCode needs version 2.3 or newer. Chats on Cursor and Antigravity can't yet, because those harnesses can't be limited to the accounts an agent is allowed to use. That goes for scheduled chats too. See [Harnesses](/docs/guides/harnesses).
