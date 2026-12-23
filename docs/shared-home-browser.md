# The Browser view

The person and an agent see the same page. The person watches, signs in or makes a choice, and hands it back, from any device. `guide/guides/browser.md` says how it's used. This says why it's built the way it is.

## What runs where

Two kinds of browser, and one screen for both.

- **On the Home:** Chromium with a persistent profile per agent and one for the person, headless unless asked otherwise. The view gets pictures of the page and sends clicks and keys back. A phone never holds a site's cookies, and the browser's debugging port never leaves the Home. An agent's browser is always this kind, on every device, because it has to go on when a laptop sleeps.
- **In the desktop app:** the person's own browser is real pages in the window (see "Pages in the desktop app"). It has sound, video, files and typing at full speed because nothing travels. Its sign-ins are the same ones (see "One set of sign-ins").

In the desktop app the switcher lists "Your browser" (this computer), "Main chat" (the Home's `agent` profile, where the main chat browses signed in as the person) and each agent. Everywhere else "Your browser" is that Home profile, since there's no other.

| Part | File |
| --- | --- |
| Whose browser is whose | `src/lib/browser/profiles.ts`, `agent-profile.ts` |
| Who has the page | `control.ts` |
| Asking the person in, and telling the agent it's back | `hand-back.ts`, `request-events.ts`, `src/lib/sessions/wake.ts` |
| Pictures, input, tabs, sizes | `viewer-service.ts`, `viewer-page.ts`, `viewer-keys.ts`, `viewer-icon.ts` |
| Wire format and procedures | `viewer-contract.ts`, `viewer-router.ts` |
| Files, downloads and sound over the wire | `uploads.ts`, `downloads.ts`, `sound.ts` |
| Shared sign-ins | `sign-ins/`, `src/app/api/browser/sign-ins/route.ts`, `desktop/browser-sign-ins.ts` |
| Pages in the desktop app | `desktop/browser-pane.ts`, `src/lib/client/desktop-browser.ts` |
| Links from other apps | `desktop/outside-links.ts`, `desktop/default-browser.ts` |
| The screen | `src/components/browser/`, `src/hooks/use-browser-view.ts`, `src/hooks/use-native-browser.ts` |
| The card in a chat | `src/components/chat-ui/approvals/browser-request-card.tsx` |

## Whose browser

An agent's chats and its main chat share one profile, `ws-<workspace id>`. The Home's main chat uses the default profile, which is the person's. `agentBrowserProfile` is the only place that name is made, so the view beside an agent always opens the browser that agent uses. The MCP route binds a chat to it, and `ri agent browser_*` from a chat's shell defaults to it (`chatBrowserProfile`). A chat can still name another profile there when the person asks for it, and the request says which one. Its card switches the Browser beside the chat to it (`show-browser.ts`). The person can switch between them in the view.

A team has no Browser. A browser holds one person's sign-ins.

## Who has the page

One record per profile, in the Home's memory. The Home owns every agent browser while it runs, and the CLI goes through it (`src/cli/lib/browser-dispatch.ts`), so there are no leases to renew and nothing on disk to clean up after a crash.

- Nobody using it: the person's clicks and keys just work. There's no mode to turn on first.
- An agent using it, or thinking between two steps (45 seconds): the person watches. **Take over** ends the running step at its next safe point, never in the middle of an action. A batch stops between its steps and says which ones ran. A script can't be stopped halfway, so the page is theirs once it has ended, not while it still runs. A step that doesn't end within 12 seconds, like one on a frozen page, is left behind: its chat is told, and whatever is left of it can't type or click on the page any more. A step nobody takes over from gets ten minutes, since a script may do a big job, and ends at once when its chat is stopped.
- The person took over: agents can't act, and can't read either, since a sign-in is on the page. The refusal says not to retry and that a message will come. It ends when they hand it back, write to that agent, or stop for three minutes. A message that was already waiting in the queue doesn't count, since they wrote it before they took over.
- An agent asked for them (`browser_open` with a `reason`): a card in its chat opens the page. Doing what it asked counts as taking over. Stopping for three minutes isn't finishing, so the request stays open. Several chats can ask in one browser. The newest shows, and answering it brings back the one before, so nobody waits for an answer that can't come. Writing to one of them hands it the page and settles only its own, and archiving a chat drops what it asked for.

Handing back starts a turn in the chat that asked, or that was refused, with a note to read the page again. Without it an agent that ended its turn would never carry on.

A request lives in memory and its card in the transcript, so opening the card after a restart asks again. It also names the tab, and opening the card brings that tab to the front. Tab ids change when the browser restarts, and then the last tab on the same site is the one.

Closing the browser isn't taking it over. A step that was running is told it was closed, and its chat isn't left waiting for a hand back.

Closing can take a few seconds, since the browser saves its tabs first. Whoever wants it meanwhile waits until it's gone and then gets a new one, with those tabs. Whoever was still opening it when it was closed is told so, and nothing starts again behind the person's back. Opening and closing one browser therefore never overlap (`getSession` and `stopBrowser` in `runtime.ts`).

## Whose tab

The person and an agent share the tab in front, but not where they are. Each chat has the tab it last saw. Its next action goes back there, since refs are numbered per page and the same ref on another page is something else. If that tab was closed, the action is refused and the agent reads again. A plain read shows whatever is in front, which is where someone who just handed it back left it.

A tab the person's own click opened (within five seconds, on the page in front) comes to the front, as a sign-in popup should, unless they asked for it behind. That's settled the moment the tab is made, since a slow site's tab is ready much later. Any other tab a page opens stays behind. Playwright marks everything it runs on a page as a click, which lets that page open tabs, so what Ri reads on its own (a title for the history, where the links are) goes through DevTools instead. Closing a tab goes back to the one it was opened from.

What the person downloads is kept, and isn't reported to the agent as its own.

## A tab that won't open

A browser starts with last time's tabs, and one of those sites may not answer: a VPN that's off, a server that's down. Playwright connects only once every tab has shown its first page, so that one site used to keep a person out of all of them until Ri gave up and started the browser again. A tab that hasn't shown anything within two seconds is now given an empty page at its own address, which keeps its place and its Back and Forward history, and asks its site again once the connection is made (`waiting-tabs.ts`). A browser that just started may still be bringing tabs back, so this goes on until Ri is connected. On Linux it doesn't load the ones behind until something wants them, and one that hasn't begun says nothing at all, so there no answer counts as waiting too. In a browser that was already open, no answer can be a busy page with something of theirs in it, and that one is left alone.

A page that's stuck for good can still block the connection. Then the browser starts again without a window, is connected to, and gets its tabs back after that.

While a tab waits for a site it can't answer Ri either. That's loading, not a page that stopped responding (`waiting` in `runtime.ts`).

## Pictures

Two kinds. While things move, Chromium's screencast sends JPEGs at CSS resolution, about 17 a second. Once the page has been still for a third of a second, the view asks for one at the screen's own resolution. That's what makes text readable, and it costs nothing while nothing changes.

- The screen acknowledges what it has drawn. One to three pictures are on their way at a time, by the round trip, and a newer one replaces one that's still waiting. A slow phone skips pictures and never holds anyone else up.
- Only the parts that changed are replaced, so typing a letter doesn't blur the rest of the page. A blinking caret is remembered and doesn't keep asking for sharp pictures.
- Chromium enlarges the page while it takes a sharp picture. Pictures from meanwhile are dropped, only one is taken at a time, and the size is set again afterwards. Two at once used to leave the page at the wrong size. A click would land somewhere else too, so clicks wait for the picture, a picture waits for a click already on its way and for an agent's step, and a step waits for a picture. The picture arrives before the page is back to its size, and a busy page is handed its clicks first, so the size is set and the page asked to say when it has drawn itself twice: then it's back, and the next picture isn't of the enlarged one.
- Chromium's own bars resize the window now and then, mostly just after it starts. A picture of the wrong size is dropped and another one asked for, or the view would keep showing an older page until something moved. The size Chromium puts on a picture can be ahead of the picture, which would look squashed, so the size in the JPEG itself has to match too.
- A page at rest sends no pictures, so nothing puts a wrong last one right. That happens: when pictures start again within about 20 ms of Chromium swapping in a page from another site, they stay with the old page, and nothing the new one does is ever sent. So 700 ms after the last picture, or after a page change, the view asks for a fresh one. The same picture again means it's right, and it isn't sent on. A different one is shown and checked in turn, further apart each time, up to 8 seconds.
- The page is laid out for the screen last used, but never changes size under a click: the button they pressed would move before the click arrived. An agent that needs a desktop's page gets it back before its next step, and a small screen then shows it scaled down.

Pictures are never written anywhere: not the transcript, the database or the audit log.

## Input

**Everything names what it was meant for.** What they saw and what's there now can differ by the time a click arrives, so a click carries the tab and the width of the picture it was made on, an answer the box it answers, a choice its list, a file the element it was dropped on (while it's sent they can look at another tab, or leave Ri and come back), a sign-in the site on its button, and a hand back the request it's for. If something else has taken its place, nothing happens. Pressing again is easy, and undoing the wrong press may not be. The width is enough, since that's what a page is laid out by.

Input is sent in order and not waited for. Waiting for each key was why typing fell behind on a slow page. The one exception is a key after a click: on a page that just loaded Chromium passes keys on before clicks, so a password would go into the field above. Keys wait until the page has taken the click, for half a second at most. Copying and the toolbar wait for the last key or click the same way.

- Keys go as keys, with the codes a real keyboard has, so a page's shortcuts and Space on a checkbox work. On a Mac, ⌘A and the like carry the editing command Chromium expects.
- An on-screen keyboard has no keys to send. A field that's there but not seen holds a few characters, and what changes in it is read back as text and backspaces.
- iOS opens its keyboard only during a tap, so the view has to know beforehand that a field is there. The sharp picture comes with a list of fields, dropdowns and links, which also sets the pointer. A page that never stops moving never gets a sharp picture, so there the list is read on its own every second.
- Chromium draws a dropdown's list outside the page, so no picture has it. The view shows its own.
- A box the page opened (`confirm`, `prompt`) is answered in the view. One that opens right after another ignores the first half second, or a double click would answer both. Until it is, the page answers nothing else, so everything that would wait on the page checks for one first.
- A frozen page can't be reloaded, only replaced. **Reload** opens the address in a new tab in its place.

## Where they've been

`ri-history.json` beside each profile holds its last 500 pages, never an address with a name and password in it. Tabs aren't there: Chromium reopens its own with their Back history (`--restore-last-session`), and the desktop app keeps its own. **Clear browsing history** forgets the pages and leaves sign-ins and open tabs. The desktop app forgets its own list first, so it can't hand the Home back what was just cleared. The desktop app adds to the person's list and reads it, so it's one list on every device.

## Files, downloads and sound

A page on the Home can't see the person's device, so these three are carried for it.

- **Choosing a file.** The page's file chooser is caught and shown as a box in the view. The file goes to the Home in pieces, so a big one is never held in memory and a cut line can carry on, and is handed to that chooser under its own name. 2 GB each. They stay a day, because a page may read one long after it was chosen. The box is only for the person: an agent uploads an attachment, and while an agent has the page its own chooser is its own.
- **Downloads.** Followed over DevTools, since Playwright says only that one started and ended. Chromium writes the file, and a finished one moves into Ri's attachments. The list says what's running and offers to save it to the device they're on. Its button joins the toolbar with the first one.
- **Sound.** A hidden browser starts with its output off, so nobody near the Home hears it. The page's tab is captured from inside, in a world of its own the page can't reach, and sent as Opus. It listens only to a page someone has clicked, which is when browsers let one play. `getDisplayMedia` is taken away from pages, since the switch that lets Ri capture a tab without asking would let them too.

## Pages in the desktop app

`desktop/browser-pane.ts` puts `WebContentsView`s in the window, where the Browser's space is. Not a `<webview>` tag, which Electron advises against, and `webviewTag` stays off. Ri's page draws the tabs, the address and everything around a page, and says where the page goes. The pages have a session of their own per Home, a sandbox, no preload and no Ri bridge, and can't reach Ri's page or its sign-in.

- **What's drawn over a page.** A native page is on top of everything Ri draws. While a menu or a dialog reaches over it, the page is swapped for a picture of itself. A passing message, or one of Ri's own cards in the corner (`data-corner-card`), gets a strip kept free at the bottom instead (`native-cover.ts`).
- **New tabs.** Only a tab with nothing in it shows Ri's start page (`blank` in `viewer-contract.ts`). A page can have no address yet, or none at all: a link still waiting for its site, or a receipt another page wrote. Those show as they are, with the address left empty, so one can't pass for another site.
- **Tabs** are per computer and come back after a restart with their Back history. A restored tab is only made when it's shown.
- **Keys.** A page gets its keys first, apart from the few that are the browser's in any browser (`browser-keys.ts`).
- **Asking.** A site's request for the camera, microphone or clipboard, a server's password box and a link to another app are asked in Ri, over the page. A yes lasts until they take it back under More. A no lasts for that page. Location and site notifications are off.
- **Downloads** go to the computer's Downloads folder, marked as coming from the web, so the system checks them like any browser's. Quitting Ri, or updating the app, asks first while one is running, and a stopped one leaves no half file behind.
- **Unsaved work.** Quitting, updating the app and connecting to another Home close every page, so Ri first asks the pages they've used whether they hold changes, the way a browser does when a tab is closed. **Keep open** brings that tab to the front.
- **Not in Electron:** passkeys and Touch ID, password managers and other extensions, and `window.prompt`.

A Home older than the app, or an app older than the Home, has the pictures. `hasNativeBrowser` asks the bridge, never the version.

## One set of sign-ins

A person signs in to a site once, and every agent is signed in. That's the default because it's what people expect of a browser, and because asking again for each agent bought little: agents run on the Home as the person, so separate sign-ins were never a lock. The cost is that a page that tricks an agent can act on any site the person is signed in to. The way to keep agents off a site is not to sign in to it here.

Every browser is still its own Chromium with its own tabs. One browser for everyone would be simpler, but whoever has the page has the whole browser ("Who has the page"), so each agent would stop all the others.

The Home keeps the record (`<profile dir>/ri-sign-ins.json`, readable by its owner only, under `.config`, which backups leave out). It isn't encrypted. Every browser that shares it is a replica: the person's Chromium on the Home, every agent's, and the desktop app's on the same computer. They all run the same code (`sign-ins/replica.ts`): say what changed since last time, hear what others changed. The record is on disk before the Home says it has a change, because the app forgets it then. The app keeps only hashes of what it already told the Home, not the values.

**What's shared:** cookies, `localStorage` items that look like a sign-in, and Firebase's keys in IndexedDB. **What isn't:** cookies that belong to a bot check or to analytics, which are tied to one browser and would get the other one blocked; Ri's own, on any address; and sites on this computer or a private network, by address or by a name like `nas` or `wiki.internal`.

**Who wins.** The newer change. A change nobody saw happen, like one found after an app was closed for a week, loses to one that was seen. So does a cookie this browser never had before, when the Home got a real one meanwhile, since most sites hand every stranger a session under the same name. Two browsers on their first visit to a site in the same second are a draw, and the one the Home hears first stands.

**Before a page loads.** That same habit would sign people out everywhere: an app that just opened has lost the cookies that end with it, and the first page it asked for would come back with a stranger's. So the desktop app makes no page until it has heard from the Home once, for five seconds at most. The Home's browser reopens its own tabs before anyone can stop it, so tabs on a site where they signed in or out elsewhere since are stopped and fetched again. Signing out is a change like any other, so it signs them out everywhere, as it does with one browser. Cookies that end with the browser come back from the record after a restart, as they do in a browser that restores its tabs.

**How they travel.** `GET /api/browser/sign-ins` is a stream that says only that something changed. `POST` is the exchange, and carries where they've been as well, so the address field offers the same pages everywhere. Only a person's own device key gets in: not a cookie, a chat's credential, another computer's key, an AI client's or anyone in a team. In the app only its main process calls it, so no page ever holds them, Ri's included.

**Reading a site's storage** means being on that site. One hidden page per browser does it, with every request answered empty, so the site never sees a visit and none of its code runs.

**How often.** The desktop app says so a second and a half after a change, and once more before it quits, for three seconds at most, with what it already knows first, so signing out and quitting right away still signs them out everywhere. The Home looks every 5 seconds while another browser is open to share with, else once a minute.

### Whose sign-ins an agent has

`whoseSignIns` in `sign-ins/home.ts` decides, and everything asks it.

- **The person's.** Every agent, and a chat with no agent.
- **Its own.** An agent whose **Its own sign-ins** is on (`workspaces.own_sign_ins`), for a different account. Turning it on signs that browser out here only, never at the site, which would end the person's too. Turning it off clears what it had and gives it the person's. Both happen right away in an open browser, and when it next opens in a closed one. Only the person can change it, not an agent.
- **Apart.** A profile an agent names itself (`ri agent browser_open` with a `profile`), to be someone else for a while, such as testing a sign-up. The agent is told that signing in or out in its normal browser does it for the person too.

A team has no Browser, so nothing is shared there.

**The card says so.** A request to sign in ends with "This signs in all your agents". It's the one moment the person might want a different account, so it's the one place it's said. The view carries it as `everywhere`.

**Agents from before.** Until December 2026 each agent had sign-ins of its own, some for other accounts. Nothing may change who an agent acts as behind their back, so on its first look an agent keeps the sites it could be signed in to already (`kept` in the record). It gets the person's everywhere else. Sites give strangers sessions too, so some kept sites were never signed in to, and nothing can tell from the outside.

So one thing ends it: the agent asks to be signed in there (`takeYours`). It knows better than any cookie whether it's signed in, whether the site shows a login page or a 404. Its own is cleared and it gets what the person has. If they could be signed in there, it's told to look again and nobody is asked. If that wasn't enough, it asks again, and then the card is for a sign-in like any other, shared from the moment they make it. The agent is told its account changed, so it can say so when the work needed the old one.

An earlier version guessed from cookies whether an agent's session was over, and shared its cookies when the person handed the page back. Handing back without signing in then signed them out everywhere, and one extra cookie could swap a working account. Don't bring the guessing back.

What's kept is found by cookies, and by what the open tabs' sites keep in their pages. A sign-in that lives only in a page's storage, on a site that isn't open during that first look, is missed and becomes the person's.

### What can still ask again

A few sites tie a session to a device, a browser or an address, and may want a sign-in on each. The newest sign-in is the shared one, so a site that allows only one of them signs the others out, and an agent that needs it is better off with its own. A site that replaces its session on every request can end it when two browsers use it in the same second, and then it asks once more. An old Chromium without hidden targets shares only cookies.

### Later: more than one computer

Sign-ins stay on the computer they were made on. The desktop app shares them with a Home on that computer only (`here` in `desktop/browser-sign-ins.ts`). With a Home elsewhere it sends the pages they visited and nothing else.

The machinery works across computers, so this is a choice and not a limit. With a laptop and a Home elsewhere, agents run on the Home, so signing in on the laptop doesn't sign them in. The person signs in once more in the Home's browser, from any device. Sharing would save that second sign-in. Before turning it on:

- Ask once on that computer, in plain words, and let them change it in **Settings**. Off until they say yes.
- Encrypt the record on the Home, since it would hold everything they're signed in to on the laptop.
- Try it with real accounts. Some sites end a session that shows up in two places, and that would sign them out on their laptop.
- Find out whether anyone misses it. The second sign-in may be rare enough not to matter.

## The notice

One line says who has the page and what to do about it. While they're only watching it floats over the page, so the page keeps its size as an agent comes and goes. Once the page is theirs to use, because an agent asked for them or they took over, it gets a row of its own below the page, where it can't cover the button they need. A phone always has the row.

## Links from other apps

The desktop app can be the computer's default browser. **Settings**, **This computer** asks for it, and nothing else does.

- `outside-links.ts` takes `http` and `https` addresses and saved web pages, from every way a system hands them over (`open-url`, `open-file`, arguments at the start and from a second start). A name and password in the address are taken out. Up to twenty wait until there's a Home to show them in, newest kept.
- A link opens a new tab in the person's own browser and brings the window forward. What's showing stays where it is: the Browser opens beside a chat, and Settings closes, because it would cover it. If no page of Ri's takes the link within five seconds, the window goes to one that does.
- A saved page can load and link to files beside it, as in any browser. A page from the web can't reach a file.
- Electron would let a saved page read every other file on the computer and send it away. The installed app turns that off with a fuse (`electronFuses` in `desktop/package-files.mjs`). A copy run from source has Electron's own binary, so it still can.
- Once Ri is the default browser, signing in to a connector happens in it, and that ends at `ri://`. The browser hands those to the app itself instead of asking the system to open Ri.
- **Being chosen.** Each system wants the person to say so. A Mac asks once, and the other half follows a yes. Windows opens its own Settings page, and Ri is on it because the installer registers it (`windows-installer.nsh`). Linux takes the app's word, so on Linux Ri asks when the Home is another computer. A copy that isn't installed can't be one and doesn't offer it.

Not yet: links handed from an iPhone or another Mac (Handoff). While the Home can't be reached a link waits.

## Privacy

No name or value of a shared sign-in is written anywhere but the record.

`browser_read` hides what's typed in password and one-time code fields (`snapshot.ts`), and copying from the page leaves out password fields. Reading is refused while the person has the page. Video, keys and what was typed are never logged.

## Tests

`viewer-service.browser.test.ts` runs the service against a real Chromium and the pages that break one: boxes, pages that never finish, pages that stop answering, crashes. `browser-view.browser.test.ts` runs the real screen in one browser showing another, through the real socket with a network's delay on it, at desktop and phone size. `browser-actions.browser.test.ts` covers agents and the person taking turns. They need a Chromium (`src/test/fixtures/test-chromium.ts`).

The desktop half is `desktop/browser-pane.electron.test.ts`, which drives real pages in a real Electron window, and `desktop/browser-sign-ins.electron.test.ts`, which signs in on one side and looks on the other, with Electron and Chromium. `sign-ins/sign-ins.test.ts` covers who wins, and `sign-ins/agents.integration.test.ts` agents sharing them, having their own, and keeping the ones they had.

## What it can't do

- **On the Home:** a whole folder chosen at once, `showOpenFilePicker`, a picture pasted into a page, and dropdowns inside another site's frame.
- **Sound from the Home:** a page without HTTPS or one that forbids being captured, a browser with a window on the Home, and a device whose own browser can't decode it (`AudioDecoder`).
- **In the desktop app:** what "Not in Electron" lists above.
