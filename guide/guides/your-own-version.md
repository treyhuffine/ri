---
title: Your own version
description: Ask an agent to change how Ri looks and works on screen, and watch each change appear while you use it.
---

Ri is open source, so its screens are yours to change. Move things around, add a view you miss, or take away what you never use. An agent does the work, and you see each change the moment it's saved, on your computer and your phone. Everything else keeps running, and your chats, tasks, and notes stay the same.

## Make one

Your version is a folder with a copy of Ri's code, on the computer that runs your Ri. Ask an agent to set it up:

> Get Ri's code from https://github.com/treyhuffine/ri at the same version as the Ri I'm using, in a new folder of its own. Install it with pnpm, then run `pnpm interface:dev` there and leave it running. Give me the link it prints.

The link starts with `/interface`. Open it on your Ri, or paste the folder in yourself:

1. In **Settings**, open **General** and choose **Choose interface**. You can also search Ri (⌘K or Ctrl+K) for it.
2. Under **Add your own version**, enter the folder and a name.
3. Press **Add and use it**.

Ri opens in your version, with its name in blue at the top. Now tell the agent what to change. If it breaks something halfway, most of the time your screen stays as it was until the code works again.

Add only a folder you trust. Your version can do everything you can do in Ri, and so can whoever changes that folder later.

## Use it on your phone

Your choice belongs to the browser or app you made it in. You add a folder once, and then it's on the list everywhere you're signed in. On your phone, open **Choose interface** the same way and press **Use this one**.

## Keep it when the agent stops

Changes show as they're saved only while `pnpm interface:dev` runs. To keep your version without it, ask the agent to run `pnpm interface:build` in the folder. Ri then shows that build, and picks up a new one the next time you open a page.

## Go back

Click the name at the top, or open **Choose interface**, and choose **Standard**. If a change leaves you with a blank screen, add `/interface` to your Ri's address. That page is Ri's own and works whatever happened to your version. **Remove** takes your version off the list and leaves its folder alone.

If your version can't open, Ri shows its own screens and tells you why. After an update of Ri, it may say your version was made for an earlier one. Ask an agent to bring the folder up to date and build it again.

## What it covers

Your version changes the screens of your own Ri. A team's screens stay the same for everyone in the team, even when you open the team from your own Ri. It can't change what agents can do or how your data is kept, since those aren't part of the screens.
