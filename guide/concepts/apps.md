---
title: Apps
description: Personal apps for the things you keep track of, which run on your computer, which your agents can use, and whose code you own.
---

Some things deserve more than a list: a trip with flights, hotels, and changes, the people you keep in touch with, a job search. Apps give each of those a proper place with its own screens. Your agents can use them too, so "add the hotel confirmation to my Lisbon trip" just works. Every app runs on your computer, keeps its data there, and you own every line of its code.

## Add an app

Open **Apps** in the rail, then **Open your library**. **Recommended apps** lists apps ready to add:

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

## Talk and take photos in an app

An app can take your voice and your photos, if it was built to.

When you tap an app's button to talk, Ri opens its own panel at the bottom of the app and listens there. You see the microphone is on, and with some speech models you see your words as you say them. Tap **Done** and the app gets the words. Tap **Cancel** and it gets nothing. The app never gets the microphone or the recording. If an app asks to listen and you didn't tap anything, Ri asks you first. It's the same voice you use in chats, so [set it up once](/docs/guides/voice) and every app has it.

Add a photo with the app's own photo button, from your camera or your library. An app can also ask Ri to read a photo, so a picture of a page becomes text you can search. That uses your own model through Ri, works with Claude or Codex as your default harness, and only for an app you allowed to do it.

If an app you built doesn't do this yet, use **Change app** and ask for it.

## Update an app

When a recommended app has a new version, its card in your library shows **Update to** with the version. Click it and the app's page shows each step as Ri downloads the new version, checks it, and switches over. The version you have keeps running until the new one passes its checks, so a failed check changes nothing. If you changed the app yourself, the builder brings your change and the update together first.

## Where apps show up

- Apps with their own screens are listed under **Apps** in the rail.
- Your main chat and Ri's other chats connect to an app when you add it. To let an agent use one, allow it in the agent's **Setup**, under **Apps**, or from the app's page. The app then asks what that agent may see and whether it may make changes.
- Apps can also show their screens right inside a chat, when an agent uses them.
