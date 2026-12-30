---
title: Your phone and other devices
description: Reach your Ri from your phone, a browser, or another computer, and run agents on more than one computer.
---

Your Ri lives on one computer, but you can check on it from anywhere. Your phone, a browser on any computer, or another computer with the desktop app all show the same Ri, always in sync. Nothing is copied to them: they're windows onto the computer that runs your Ri.

## Pair a device

Every device gets its own key, which you can remove at any time.

Removing a computer also turns off its desktop alerts. Its notification history stays available. If its [browser](/docs/guides/browser) shared sign-ins with your Home, that stops too. The next time Ri is opened there and online, it clears everything in its browser: open tabs and sign-ins, even ones you only used on that computer. Until then they're still on it. If you lost it, also open your most important accounts and sign out your other devices there.

1. In **Settings**, open **Devices** and click **Add device**.
2. Give it a name, pick its type (a phone or a computer, for example), and click **Create pairing link**.
3. Scan the QR code with that device, or copy the link to it. Ri tells you when the device has signed in.

A pairing link works once, within 30 minutes. After that it opens nothing, so a link left in a message or a screenshot can't let anyone else in. The device shows up in your list once it has signed in. If the link was already used or ran out, make a new one.

Opening a link in a browser that's already signed in just opens Ri and leaves the link unused, so you can still use it on the device it's for.

Links made before Ri had one-time links are different: each one holds its device's key, so it keeps working until you remove that device.

Each browser or app on a device signs in with its own link. To add another one, click **Make another link** once the device is paired, or open the device's details later and choose **New pairing link**.

From a terminal on the computer that runs Ri, `ri pair` does the same and prints the link and a QR code. On [your first run](/docs/getting-started/first-run), **Phone** on the setup card does it for a phone, address and all.

The pairing link offers the addresses your Ri knows: your remote address, the address you're using now, and your local network. Use the remote address for a phone, so it works away from home.

## Reach Ri away from home

To use Ri from outside your network, give it an HTTPS address. In **Settings**, under **Devices**, set the **Remote base URL**: the address another device would open to reach this computer. Beamd gives you one in a click once you sign in, and only devices you pair can open it. Anything else that forwards to Ri's port works too, such as Tailscale, a Cloudflare Tunnel or ngrok, or your own reverse proxy. Ri checks that the address really reaches it.

A phone needs HTTPS for the microphone and for notifications.

## Put Ri on your phone's home screen

Open your HTTPS address on your phone and pair it. Then:

- **iPhone or iPad:** open Ri in Safari, tap Share, then **Add to Home Screen**.
- **Android:** open Ri in Chrome, then choose **Install app** or **Add to Home screen** from the browser menu.

An app on an iPhone's home screen keeps its own sign-in, apart from Safari's. If Ri asks for a pairing link when you open it there, make another one and paste it.

Ri then opens like an app, with **Chat**, **Agents**, **Deck**, and **More** along the bottom and a plus button for quick capture. You can talk to your main chat, check on every agent, answer their questions, capture a thought, and start a new chat on any of your computers. Your phone doesn't run agents itself.

## Use Ri on another computer

Install the [desktop app](/docs/getting-started/install) on the other computer and choose **Connect to Ri**. Paste a pairing link made for a computer, from **Settings**, under **Devices**, on your Ri. It must be the HTTPS address. From a terminal, `ri connect` with the link does the same, then opens Ri in that computer's browser, already signed in. A link made for a phone or a tablet is refused, and still works on the device it was made for. If a computer's link is refused, update Ri on that computer first, since older versions can't read it.

Connecting doesn't create a second Ri. Your tasks, notes, and chats stay on the computer that runs your Ri.

## Give a script its own key

A script or an iPhone Shortcut can't open a link, so it gets a key instead. Add a device and pick **Script or Shortcut** as its type, or run `ri pair --type service`. Copy the key when it's shown, since Ri shows it once. Anyone who has it can use your Ri, so give it only to a script you trust. It works until you remove it. [Capture and the Stream](/docs/concepts/capture-and-stream) shows what a script can send.

## Run agents on more than one computer

A connected computer can also run chats, in its own folders, with its own harnesses. That's useful when a project lives on your laptop, or one computer has tools another lacks.

- When you connect in the desktop app, check **Run agents on this computer**.
- Later, open **Settings** on that computer, go to **This computer**, and turn it on under **Agents on this computer**.
- From a terminal on a computer you connected with `ri connect`, run `ri worker enroll`. To enroll with a code instead, make one with `ri worker grant` on the computer that runs your Ri and pass it with `--code`.

**Settings**, under **Devices**, lists everything that reaches your Ri in two groups. **Computers** are the ones that run agents, with your Home first. **Other devices** are your phones and browsers, with when each was last active. Open a device's details to see the keys it signs in with and the version of Ri it runs.

## Set up your agents on a computer

An agent runs on a computer once its project is there. Set them all up in one go: in **Settings**, under **Devices**, each computer says how many of your agents are set up on it, and **Set up agents** opens a list of every agent with what will happen to it. On the computer itself, **This computer** has the same button once its agents are on.

- **Use the copy at…** means Ri found the project already on that computer, by its Git address, and uses it as it is.
- **Copy it from Git** means Ri copies the project down into its own projects folder there.
- **Needs you** means there's a choice to make first, like a project with no Git address or a linked folder Ri can't find. Pick **Set up…** to make it.

Tick the agents you want and choose **Set up**. Ri does them one after another. If one fails, the rest carry on, and that one says why with **Try again**.

## Choose where new chats start

When an agent is set up on more than one computer, a new chat starts on your Home unless you say otherwise. To change that, use **New chats start on** under your computers in **Settings**, under **Devices**. A new chat from the desktop, your phone's plus button, or another agent then starts on that computer, as long as the agent is set up there. An agent that isn't stays where it was.

Two things still come first. An agent can have a computer of its own, saved with **Make this the default** in **Run on**. And **Run on** picks a different computer for one chat, without changing anything else. Your schedules, heartbeat, and main chat keep running on your Home, which stays on.

## See which computers are online

Once a second computer runs agents, the space switcher lists your computers under **Computers**. It's at the bottom of the rail, and at the top of the screen on your phone. Each computer has a dot:

- **Green:** it's online and can take work.
- **Gray:** it's asleep, or offline with when it was last seen. A message you send to a chat there waits and goes when it's back.
- **Amber:** it needs an update before it can take work.

A computer that stops answering turns gray within about a minute, even if it never said goodbye, like a laptop closed mid-chat. Your Home comes first, marked **Home**, because it holds your Ri. Pick any computer to open **Settings**, under **Devices**, where the same dots appear.

## The same computer twice

A computer can end up in **Devices** twice, for example when you bring in a Ri it used to run on its own, or connect it again with a new link. The old entry keeps that computer's agents and chats, and says **No longer signs in**.

Choose **Same computer as…** on it and pick the computer it really is. Ri shows what moves first: the agents, the chats, and anything still waiting for the old entry. The agents and chats move to that computer, and the old entry leaves the list. Anything that was waiting for the old entry is cancelled instead of sent, so nothing old runs by surprise. If the old entry was sent something and never confirmed it, Ri says so, because it may have run.

Each chat carries on in the folder it was already using on that computer, with its files and terminal. Archiving one of these chats leaves that folder on the computer, so nothing in it is lost. If a chat's files or terminal don't open, update Ri on that computer.
