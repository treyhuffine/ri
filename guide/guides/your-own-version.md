---
title: Your own version
description: Ask an agent to change how Ri looks and works on screen, and watch each change appear while you use it.
---

Ri is open source, so its screens are yours to change. Move things around, add a view you miss, or take away what you never use. An agent does the work, and you see each change the moment it's saved, on your computer and your phone. Everything else keeps running, and your chats, tasks, and notes stay the same.

## Make one

1. In **Settings**, open **General** and find **Interface**.
2. Choose **Make your own version**. Your main chat opens with the request already written.
3. Add what you want to change first, and send it.
4. When the agent gives you a link, open it on your Ri and press **Use**.

Ri opens in your version, and you can keep asking for changes. If one breaks something halfway, most of the time your screen stays as it was until the code works again.

Your version is a folder with a copy of Ri's code, on the computer that runs your Ri. If you already have one, choose **Use a folder you already have** and pick it. It runs as you, so use code you trust.

## Use it on your phone

Your choice belongs to the browser or app you made it in. You add a folder once, and then it's on the list everywhere you're signed in. On your phone, find **Interface** in the same place and press **Use** next to your version.

## When the agent stops

Changes show as they're saved while `pnpm interface:dev` runs in the folder. It stops when its chat closes, when Ri updates, and when the computer restarts. Your version stays as you left it, because Ri keeps a finished copy each time the changes pause. To change more, ask the agent to run `pnpm interface:dev` again.

## Go back

In **Settings**, **General**, **Interface**, press **Use** next to **Standard**. If a change leaves you with a blank screen, add `/interface` to your Ri's address and choose there. That page is Ri's own and works whatever happened to your version. The X next to a version takes it off the list and leaves its folder alone.

If your version can't open, Ri shows its own screens and tells you why. After an update of Ri, it may say your version was made for an earlier one. Ask the agent to bring the folder up to date and run `pnpm interface:dev` again.

## What it covers

Your version changes the screens of your own Ri, including the teams you open from it. Nobody else in a team sees it. It can't change what agents can do or how your data is kept, since those aren't part of the screens.
