---
title: Notifications
description: Get told the moment an agent needs you, on your computer, your phone, or Telegram, and nothing more.
---

The point of handing work to agents is to stop watching them. Notifications tell you when one needs you, so you can look away until then.

## Turn them on

In **Settings**, open **Notifications**. It tells you in one line whether you're set up and what to fix.

- **Your computer:** the desktop app shows alerts when an agent needs you or finishes a chat. Turn them on under **Notifications** in the desktop app, and allow Ri in your computer's notification settings when it asks.
- **Your phone and browsers:** open Ri on your phone and turn on browser push there. A phone needs your Ri's HTTPS address for push, and on an iPhone, Ri must be added to the home screen first. See [Your phone and other devices](/docs/getting-started/devices).
- **Telegram:** **Connect Telegram** sends alerts to a Telegram chat.

Each channel can send a test, and you can turn one off or remove it.

## When a chat pings you

Ri makes one promise: if it hasn't pinged you, no chat needs you. So a ping means something, and you can stop checking.

- **A question or an approval** always pings.
- **A chat that ends its turn needing you** pings, whoever started that turn. The ping starts with what it needs from you, like "Give the go for staging".
- **Work you asked for** pings when it's done. If the agent handed parts to subagents, you hear when it has their results, not before.
- **An answer to another chat or a scheduled run's result** pings only when it needs you or failed. When the agent says nothing is needed, the answer has already gone where it was asked for.
- **A goal** pings once, when it's met or when the agent can't go on without you. You don't hear about each step.
- **An agent in Persistent** can work for hours, so it pings with what it has to say or ask along the way.
- **Work that stops before it reports back** pings, so a chat that was Working never goes quiet on you. Its chat is marked unread.
- **A pull request a chat is watching** pings when it's ready, when it's merged, and when it's waiting on you.
- **A failed turn** always pings.

An agent that doesn't say where it stands still pings when it's done. Only an agent saying nothing is needed holds a ping back.

## Choose what reaches you

The routing table sets which events go to which channel:

- An agent needs your input.
- A chat finished.
- An approval is needed.
- The deck surfaced something.
- A message from an agent: your main chat after a check-in, or an agent still at work.
- A scheduled run's result.
- The disk is almost full.

Under **Advanced**, scheduled digests send you a summary on a schedule instead of one alert at a time.

## After an interruption

Ri keeps up to five of the newest unsent alerts for each destination, so coming back does not flood you with old notifications. Desktop alerts expire after 15 minutes. Browser push and Telegram alerts expire after one hour if Ri has not sent them yet.

Expired and skipped alerts stay in notification history. Your chats, tasks, and saved results stay in Ri.

Each destination catches up independently, so a slow service does not delay your other alerts. Turning off a destination stops Ri from starting new deliveries to it.

On a Mac, the desktop app's notifications need a copy of Ri signed by Apple. Preview builds can't show them.
