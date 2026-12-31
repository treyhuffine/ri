---
title: Harnesses
description: Ri runs your agents on Claude Code, Codex, Cursor, OpenCode, and Antigravity, each on the plan you already pay for.
---

A harness is the AI tool a chat runs on. Ri doesn't sell AI or need API keys: it runs the tools you already use, signed in with your own accounts, so your Claude or ChatGPT subscription does the work. Use more than one and pick the best model for each job.

## Install and sign in

Each harness runs on the computer where its chats run. Install it there and sign in once.

| Harness | Account | Install | Sign in |
| --- | --- | --- | --- |
| Codex | A ChatGPT plan, or an OpenAI API key | `npm install -g @openai/codex` | `codex login` |
| Claude Code | A Claude plan, Amazon Bedrock, or an Anthropic API key | `npm install -g @anthropic-ai/claude-code` | `claude login` |
| Cursor | A Cursor plan, or a Cursor API key | The Cursor CLI, from cursor.com | `agent login` |
| OpenCode | The AI providers you set up in OpenCode | `npm install -g opencode-ai` | `opencode auth login` |
| Antigravity | A Google account | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | Run `agy` once and sign in in the browser |

In the desktop app, Claude Code and Codex install and sign in with one click.

Then open **Settings**, under **Models**. **Harnesses and models** shows each harness with its state, such as **Subscription**, **API key**, **Not installed**, or **Not connected**, and the command to run next. **Could not check** means Ri could not confirm its current sign-in. Click **Check again** once you've run the command. A harness signed in with an API key instead of a plan bills you per use, and shows as **API key**.

An amber **Sign in** button appears when Ri confirms that a harness needs sign-in and you have connected it before, chosen it as your default, or have running chats or an enabled schedule that uses it. Unused installations stay in **Models**. A schedule that sends messages to an existing chat follows that chat’s current harness. Failed checks do not count as sign-out, even if OpenCode can list providers but cannot read their connections.

Select **Sign in** to open and focus that harness's controls in **Models**. When space is tight, the top bar shows an amber sign-in icon and a gauge in the color of the most urgent usage warning. Phones show one sign-in icon beside Usage. After signing in, return to Ri or select **Check again**. Chat recovery, Models, and the top bar share the result. The warning also works when usage percentages are turned off. A failed usage refresh alone does not mean you are signed out.

## Pick models

- **Default model**, at the top of **Models**, is what a new chat uses unless you choose otherwise.
- Each harness can have a default of its own, used when you pick that harness for a chat.
- **Harnesses and models** also lets you choose which of each harness's models appear in your menus.
- Antigravity lists one entry per model and shows reasoning choices when the selected model supports them.
- The model menu in a chat can make the model you picked your default.

Model menus show the last loaded list immediately, including after Ri restarts. Ri checks for changes in the background every five minutes while the page is visible. It also checks when it notices a harness update or a change to its sign-in or settings. A failed check keeps the last successful list.

If a model you expect is missing, select **Check for new models** in the model menu. Your search stays open while it checks. When the menu shows one provider, it checks that provider. You can also refresh in **Settings**, under **Models**. Updated lists appear in your other open Ri windows too. A menu loads models for connected harnesses and keeps the current chat's harness visible.

## Choose a model in a chat

The model and its effort decide how a chat works, so the model menu asks for both. Effort is how hard the model thinks before it answers.

The menu opens on the models you actually use. Your favorites come first, in the order you starred them. **Recent** follows, with every other model you've used in the last 30 days. Models that only ran on a schedule don't count.

- Select the star beside a model to keep it at the top. This does not select the model or change your default. Favorites follow you between devices connected to the same Home. In a team, each person has their own favorites.
- **All** lists the models you chose to show in **Settings**, under **Models**, for every connected provider. A provider's own button lists everything it can run.
- Search finds any model you can run, including ones **All** leaves out. Using one of those adds it to your list.
- On a computer, effort sits beside the list, and ⌘1 to ⌘9 pick a model by its number. On Windows and Linux, use Ctrl.
- On a phone, picking a model takes you to its effort, with the current level checked. Tap a level to set it and close, or go back to the list.
- **Ultracode** sits under effort on Claude models that have it.
- **Speed** and **Variant** appear when the selected model supports them.

A pick stays however you close the menu, whether that's **Done**, Escape or a tap outside. To undo it, pick the model you had before. Speed and Ultracode stay how you set them while you try other models. Everything you changed takes effect together when the menu closes, and your draft stays as you wrote it.

### Work toward a goal

An agent usually stops when it finishes a turn, even when there's more to do. Give it a goal and it keeps going until the goal is met. Start your message with `/goal`, then say what done looks like: `/goal every page loads in under a second, and the tests pass`. A goal the agent can check works best.

The goal stays above the message box with how long the agent has worked on it.

- **Pause** stops the agent, and **Resume** picks the work back up. **Stop** pauses the goal too.
- **Edit** puts the goal back in the message box so you can change it.
- **Clear** drops it. The agent finishes what it's doing.
- Your messages go straight to the agent while it works, so you can steer without stopping it.
- You hear once, when the goal is met or when the agent can't go on without you. Answer it and it carries on. Messages you queued earlier wait until you do.
- If your plan's usage limit stops it, Ri can continue when the limit resets. **Clear** or pause the goal and Ri won't.
- If Ri or your computer restarts in the middle, the agent picks the work back up by itself.
- An update waits for it. See [Chats that work for hours](/docs/guides/updates#chats-that-work-for-hours).

You can type these too: `/goal pause`, `/goal resume`, `/goal clear`, or `/goal` alone to see where it stands.

Goals work in Claude Code and Codex chats. On a Codex model with **Persistent**, `/goal` turns that on instead, so the agent works in one long turn with nothing to pause. It takes the place of a goal the chat already had. Select **Stop** to end it. When it ends, the chat goes back to the effort you had. Like any long run, a goal uses more of your plan.

### Let a chat work for hours

Some work isn't done in one sitting: watching a release, working through a long list, waiting on something, and acting when it changes. **Persistent** is for that. The agent keeps going for up to a day, waits when there's nothing to do, checks again, and tells you what matters as it goes.

Pick a model that has it, such as GPT-6.3 Astra on Codex, then choose **Persistent** at the end of its effort list. Other models don't show it.

- It's for this chat only. It's never your default, and new chats and schedules don't use it.
- When it's waiting, the chat says until when.
- Your messages go straight to the agent, even while it waits. To hold one until the work is done, open the arrow beside the send button and choose **Queue**. On a phone, press and hold the send button.
- You get a notification when it has something to say or ask, without waiting for it to finish.
- To end it early, select **Stop**. Then you can change the effort.
- An update waits for it, even while it sleeps. See [Chats that work for hours](/docs/guides/updates#chats-that-work-for-hours).

A long run uses more of your plan than a short one, so give it work worth the time.

### Change models mid-chat

Some changes need a new chat, such as switching providers after a chat has started. Those models carry a small new chat mark. The menu explains why and waits for **Start new chat**. Closing it instead starts nothing. A chat with no messages yet switches without asking. Either way, what you've typed moves to the new chat's box, ready to send. While a chat is working, its effort, Ultracode, and speed wait until the turn finishes.

**Add provider** opens the supported choices. Pick one to reach its install and sign-in controls. Setup names the computer where your chats run.

A favorite that becomes unavailable stays visible with a reason. You can remove it or reconnect its provider. A favorite never changes to another model by itself.

## Give a big job to many agents with Ultracode

Some work is too large for one line of thought, such as a wide refactor or a review of a whole project. With **Ultracode** on, Claude splits bigger tasks across many subagents by itself and brings the results together. Smaller requests still run the usual way.

Ultracode is a switch of its own, so it goes with any effort. The model button says **Ultracode** while it's on. On a phone, a small branching icon takes the place of the button's arrow.

It uses more of your plan, so Ri doesn't remember it the way it remembers effort. Turn it on for a chat or a schedule when the work calls for it. To start every new chat with it, turn it on in your default model, in **Settings**, under **Models**.

Ultracode needs Claude Code 2.1.284 or newer. If the switch is missing, update Claude Code on the computer where your chats run, then select **Check for new models**. On a connected computer, update Ri as well. Until then, a chat there with Ultracode on won't run and says what to update. Some models don't have it. Codex has an effort level called Ultra, which is part of its effort list and separate from this.

## Know your limits

Plans have usage limits. **Usage & budget**, at the bottom of **Models**, shows what your agents have spent, with an optional monthly cap. **Show at** chooses when your plan's usage appears in the top bar: at 50, 80, and 90 percent to start.

If a refresh is unavailable, the top bar keeps the last reported usage. Readings never disappear just because they are old. A known reset or a newer reading updates the warning. Open **Usage** to see when it was reported. Allowances measured at different times show their own ages.

On a phone, the gauge beside Search shows the same thing in one small button. Once a plan passes a level that's on, the gauge gives way to that plan's icon inside a ring that fills as the plan is used. The ring turns amber at 80 and red at 90. When more than one plan is past a level, they share the ring: each takes its own part of it, with its icon beside that part. Tap it to see each plan's percentage and when it resets.

## How the harnesses differ

| | Claude Code | Codex | Cursor | OpenCode | Antigravity |
| --- | --- | --- | --- | --- | --- |
| Connected apps and the agent browser in chats | Yes | Yes | No | Yes, on OpenCode 2.3 or newer | No |
| Works toward a goal with `/goal` | Yes | Yes | No | No | No |
| Asks you questions and permissions in Ri | Yes | Yes | No, it follows its own permission settings | Yes | No, it follows its own permission settings |
| Change the model in a running chat | Yes | Yes | No | Yes | No |
| [See what a turn changed](/docs/guides/turn-changes) and restore the files | Yes | Yes | Yes | Yes | Yes |
| [Go back to an earlier message](/docs/concepts/chats#go-back-to-an-earlier-message) in a new tab | Yes | Yes | No | Yes | No |

Every harness gets your agents' standing instructions. Antigravity reads them when a chat starts, so changed instructions reach its next new chat.

Switching a chat to another harness starts a new chat.
