# The Browser view

The person and an agent see the same page. The person watches, signs in or makes a choice, and hands it back, from any device. `guide/guides/browser.md` says how it's used. This says why it's built the way it is.

## What runs where

Two kinds of browser, and one screen for both.

- **On the Home:** one Chromium for the person and their agents, each with their own tabs, headless unless asked otherwise (see "One browser for everyone"). The view gets pictures of the page and sends clicks and keys back. A phone never holds a site's cookies, and the browser's debugging port never leaves the Home. An agent's browser is always this kind, on every device, because it has to go on when a laptop sleeps.
- **In the desktop app:** the person's own browser is real pages in the window (see "Pages in the desktop app"). It has sound, video, files and typing at full speed because nothing travels. Its sign-ins are kept the same as the Home's when both are on one computer, or when the person says so (see "Sign-ins in the desktop app").

In the desktop app the switcher lists "Your browser", the profiles they made and Incognito (all on this computer), then "Main chat" (the Home's `agent` profile, where the main chat browses signed in as the person) and each agent. Everywhere else "Your browser" is that Home profile, since there's no other.

| Part | File |
| --- | --- |
| Whose browser is whose | `src/lib/browser/profiles.ts`, `agent-profile.ts` |
| Making, naming and deleting profiles | `manage-profiles.ts`, `src/lib/db/browser-profile-queries.ts`, `src/hooks/use-browser-profiles.ts` |
| Sign-ins from another browser | `import/`, `src/hooks/use-import-sign-ins.ts`, `src/components/browser/import-dialog.tsx` |
| What's open, and whose tabs are whose | `runtime.ts`, `tab-owners.ts` |
| Who has the page | `control.ts` |
| Asking the person in, and telling the agent it's back | `hand-back.ts`, `request-events.ts`, `src/lib/sessions/wake.ts` |
| Pictures as video, and how many at once | `page-video.ts`, `picture-pace.ts`, and in the view `page-painter.ts`, `video-player.ts` |
| Pictures, input, tabs, sizes | `viewer-service.ts`, `viewer-page.ts`, `viewer-keys.ts`, `viewer-icon.ts` |
| Wire format and procedures | `viewer-contract.ts`, `viewer-router.ts` |
| Files, downloads and sound over the wire | `uploads.ts`, `downloads.ts`, `sound.ts` |
| Sign-ins shared with the desktop app | `sign-ins/`, `src/app/api/browser/sign-ins/`, `desktop/browser-sign-ins.ts` |
| Sharing them with a Home on another computer | `desktop/browser-sharing.ts`, `sign-ins/lock.ts`, `home-keys.ts`, `meeting.ts`, `src/hooks/use-sign-in-sharing.ts` |
| Pages in the desktop app | `desktop/browser-pane.ts`, one for each profile from `desktop/browser-panes.ts`, `src/lib/client/desktop-browser.ts` |
| Links from other apps | `desktop/outside-links.ts`, `desktop/default-browser.ts` |
| Pointing and recording for a chat | `page-items.ts`, `page-recorder.ts`, `recording.ts`, `src/components/browser/browser-picker.tsx`, `page-recording.tsx` |
| The small preview beside a chat, and its floating window | `peek.ts`, `src/components/browser/browser-peek.tsx`, `src/components/browser/floating-picture.ts` |
| An agent's phone size and dark mode, finding words, a site's own password box, passkeys | `looks.ts`, `page-find.ts`, `site-password.ts`, `passkeys.ts` |
| The apps running on the Home's computer | `src/lib/local-apps/`, `src/hooks/use-local-apps.ts`, `src/components/browser/use-local-links.ts` |
| Where an agent may go | `confine.ts`, `own-addresses.ts` |
| The screen | `src/components/browser/`, `src/hooks/use-browser-view.ts`, `src/hooks/use-native-browser.ts` |
| The card in a chat | `src/components/chat-ui/approvals/browser-request-card.tsx` |

## Whose browser

An agent's chats and its main chat share one profile, `ws-<workspace id>`. The Home's main chat uses the default profile, which is the person's. `agentBrowserProfile` is the only place that name is made, so the view beside an agent always opens the tabs that agent uses. The MCP route binds a chat to it, and `ri agent browser_*` from a chat's shell defaults to it (`chatBrowserProfile`). A chat can use another of the person's profiles by its name when they ask for it (see "Profiles"), and the request says which one. Its card switches the Browser beside the chat to it (`show-browser.ts`). The person can switch between them in the view.

A team has no Browser. A browser holds one person's sign-ins.

## One browser for everyone

A person signs in to a site once, and every agent is signed in. That's what people expect of a browser, and asking again for each agent bought little: agents run on the Home as the person, so separate sign-ins were never a lock. The cost is that a page that tricks an agent can act on any site the person is signed in to. The way to keep agents off a site is not to sign in to it here.

So there's one browser, with one set of cookies, and nothing to copy. A profile is whose tabs, and `browserOf` in `profiles.ts` says which browser they're open in:

- **The person's.** Their own tabs, the main chat's, every agent's unless it was given another profile, and a chat's with no agent.
- **One for each profile they made**, and one for Incognito, with the tabs of the person and of the agents they gave it to. See "Profiles".
- **A separate one** for any other name an agent uses from a shell (`ri agent browser_open` with a `profile`), to be someone else for a while, such as testing a sign-up.

**The card says so.** A request to sign in ends with "This signs in your agents too". It's the one moment the person might want a different account, so it's the one place it's said. The view carries it as `everywhere`.

**Everyone is on their own.** A `BrowserSession` is one profile's: its tabs, the one it's on, its downloads, and who has the page. An agent never sees another's tabs, taking over stops only the agent it's done to, and agents work at the same time. Several of them share an `OpenBrowser`, the one connection to Chromium.

**Whose a new tab is.** The page that opened it says so, and whoever has that page gets it. Ri knows the ones it opens by their id. A tab opened with ⌘ or Ctrl held down has no opener, so that goes to the view the click was made in. Anything else is the person's.

**A window per tab.** Every tab Ri opens is in a window of its own. Only the tab in front of its window runs at full speed. A Mac gives the ones behind it so little that on a busy computer they ran 25 times slower, which is just when several agents are at work. The browser has no window on screen unless someone at the computer asks for one (`ri browser open`, or `headless=false`). Then new tabs open in that window, behind what they're doing. It tells sites the same name either way, since the person is there using the page and many sites turn a `HeadlessChrome` away.

**Coming back.** `ri-tabs.json` in the browser's folder notes who has which tabs. When Ri starts again and the browser never stopped, they're matched by id, keep their order and nothing reloads. When the browser itself starts again, Chromium brings back its own tabs with their history. Ri closes everyone else's before it stops the browser, so those are all the person's, whatever address they come back at. After a crash they're matched by address instead. The person keeps theirs, up to the last 30. An agent's are closed, and opened by address when it next browses, so a browser that starts for one agent doesn't open everyone's pages. An address that signs out is never opened again, since that would do it for everyone. A tab whose site is off keeps the address it was sent to, so it works once the site is back.

**When nobody browses.** An agent's tabs are put away after the idle time in Settings, while others go on. The browser closes when nobody has used it for that long.

One Chromium also costs less. Eight pages took 1.7 GB in one and 4.9 GB in eight. The price is that a crash takes everyone's tabs at once, and they come back the same way.

**Before this.** Until December 2026 each agent had a separate browser. Those folders are still on disk and nothing opens them. One that's still running when Ri updates is closed as soon as the shared browser opens. Nothing is moved over: an agent that was signed in somewhere the person isn't asks once. For a short while sign-ins were copied between those browsers instead. It took rules for who wins, for agents with older accounts and for telling a visitor from a sign-in, all to act like one browser. Don't bring that back.

## Profiles

Some people have two accounts on one service: work and personal, or one for each client. Isolation by agent was the wrong answer to that, since the accounts belong to a part of someone's life and several agents work in it. A browser profile is the answer everyone already knows from Chrome.

So a profile is a name the person gave a separate browser (`browser_profiles`, one row each). It starts signed out, with its own cookies, tabs, history and folder. Everything else follows from `browserOf`: an agent on a profile (`workspaces.browser_profile_id`, empty for the person's own) has its own tabs in that browser, exactly as it would in the default one.

**The default asks nothing.** Everyone is in "Your browser" until the person picks another, and nobody has to learn that profiles exist. The switcher shows the name of the one they're in. In a narrow panel it's in the three-dot menu, except in another profile or Incognito, where it stays in sight: that's when the wrong account is a real mistake. An agent's name gets "· Work" only when it isn't on the default. There's no "make this my default". The one with all the agents is the default, and changing which one that is would sign them all out at once.

**Which one an agent uses is the person's choice**, in the agent's Setup. Agents can't change it (`ownerOnly` in `workspaces/[id].ts`). A chat can go to another of the person's profiles by its name when they ask ("look in my Work profile"), (`profileInReach`). A name that's nobody's is refused, with the names there are: people shorten them, and carrying on in its own tabs would be acting in the wrong account. When the person hands a tab in another profile back, the note says which, for the same reason. It works in the person's own tabs there, under the same rules as anywhere: a tab of its own, and nothing they have is touched. Agents can't be put on Incognito, since it's gone the moment it closes.

**Names are how people and agents tell them apart**, so two can't share one, whatever the capitals. The id (`p-<uuid>`) names the folder, so a rename moves nothing.

**Deleting one** puts its agents back on the default, stops its browser, and removes its folder, history and record of sign-ins. Another device may still be looking at it. Opening it again would make it again, signed out and with no name, so `getSession` and `browserFor` refuse (`refuseDeleted`), and the view goes back to the default. The desktop app has its own copy and may have been closed at the time. The Home answers 410 about a profile that's gone, when it next connects or at once if it's listening, and the app clears what it had (`forget` in `browser-panes.ts`).

**Incognito** is one more browser with nothing kept. On the Home its folder is removed as it closes, before it starts, and when Ri starts in case the computer stopped first. In the desktop app its session only ever lives in memory. No history is written, no tabs are saved, and its sign-ins are never shared between the app and the Home. Closing the last tab closes it, which is how someone says they're done. On the Home it also closes when nobody has looked for an hour, counted again from when Ri starts if it was open then (`tendIncognito`).

**In the desktop app** each profile has its own pages and shares sign-ins with the same profile on the Home, when both are on one computer or the person said yes to it. The switcher's names are the ones on this computer. When a chat was asked to use one, its page is on the Home, so "Chats in Work" shows up beside "Work" while there's a page open there.

**A profile belongs to the whole view, not to one tab.** Giving each tab its own would let one window mix them. With agents' browsers in the same switcher, one place to say whose browser this is reads better than a label on each tab.

## Bringing sign-ins in

The first thing a new browser asks of someone is to sign in to everything again, two-step codes included. They already are, in the browser they use every day. So a start page nobody has used yet offers to import, and it's in the three-dot menu and beside each profile in Settings afterwards.

**It reads the other browser on the computer it's asked on.** The desktop app imports into the person's own pages from the laptop it runs on, and the Home into its browsers from the Home's computer. Both use `import/sources.ts` (what's there) and `import/read.ts` (what it has), which touch neither the server nor the database. Listing browsers reads no sign-ins and asks for nothing. `import/give.ts` puts them in.

**On a Mac, listing never opens anything.** Since macOS 27, a program that opens another app's file or lists its folder is held up until the person has answered whether it may (`kTCCServiceSystemPolicyAppDataDetailed`), even for a file with nothing in it but profile names. Every new tab lists the browsers there are, and one read of `Local State` stopped a whole Home until someone sat down at that Mac. Seeing that a file exists is always allowed. So listing only looks for the files (`Default`, `Profile 1` and so on for Chromium), and a browser that may have several profiles is there once, without their names. Once the person has picked it and pressed Import, `cat` and `ls` open what's needed (`import/reach.ts`): they can be left waiting and stopped after three minutes, and Node's few file threads stay free. macOS counts them as Ri. Then the answer is how many sign-ins came in, which profiles there are to pick from, or that macOS said no (`ImportAnswer`).

**The other browser can stay open.** Its database is copied with what it hasn't written into it yet, read, and the copy is removed. A copy made in the middle of a write is made again.

| Browser | What it takes |
| --- | --- |
| Chrome, Edge, Brave, Arc, Vivaldi, Opera, Chromium on a Mac | Two answers. Whether Ri may use the browser's data, asked in the name of the app, or of "node" for a Home. Then a key from the keychain, for which macOS wants the person's password and says "security" wants it, since Ri reads it with `/usr/bin/security`. The window says both before they happen. |
| The same on Linux | A key from the keyring (`secret-tool`, then `kwallet-query`), or the fixed one browsers use without a keyring. |
| The same on Windows | Nothing works. Since 2024 they lock their sign-ins to themselves. They're listed as such, so nobody goes looking for a browser they know they have. |
| Firefox, Zen | Nothing. On a Mac, the first of those two answers. |
| Safari | Full Disk Access for Ri, given in System Settings. macOS doesn't ask, so the window says how once it's been refused. |

**The other browser wins, where it's signed in.** A site that's brought in replaces what was here for the whole of it, subdomains included, or it would be told about two people at once. The window says so. Everyone has been to sites in their old browser without signing in, though, and those would sign them out here. A site gives everyone part of what it gives someone who signs in, so the site stays as it is when the other browser has fewer likely sign-ins (`isLess` in `sign-ins/model.ts`), or none that aren't here too beside more (`staysHere` in `give.ts`). The second is all that tells a work sign-in that ends within the day, or with the browser, such as Microsoft after "No" to "Stay signed in?". Asked for just that one site, it says so instead of leaving it out. Then the ones that end with the browser don't count, since another browser's file seldom has them, and they did ask. When both have as many nobody can tell from outside, and the browser they've used for years is the better guess. So a site they had only looked at there can now and then replace a sign-in here. Leaving out every site that can't be told apart was considered and turned down: importing would leave good sign-ins behind, and signing in once more is the most this costs. A browser can also refuse a cookie. When that's part of the sign-in and there was one here, the one here comes back whole. It takes cookies only. What a site keeps in `localStorage` is in a format browsers don't document and change, and nearly every site can sign someone in again from its cookies. Left behind are cookies tied to one browser (a bot check, analytics), ones from a Firefox container or that a site holds inside another site, ones that have ended, and Ri's own.

**Everything or one site.** Every site is the default, since signing in once for all is the point. "Only this site" is there when they're on a page, for someone who wants their agents on one site and no more. Incognito has no import.

**Cancel stops it.** It can wait minutes for the person to answer macOS, so each browser has one import at a time (`import/under-way.ts`). Cancelling it, or starting another, ends the program that waits, and nothing is brought in later.

**In step first.** Until a browser has caught up with the shared record, a cookie in it counts as one from before, and the record's older one would win. So the desktop app waits for its first look, and the Home joins the browser even when it's open already.

The command (`ri agent browser_import_cookies`) does one site at a time. Like every browser command it goes through the running Home, which refuses it from another device (`ctx.caller.location`), since the sign-ins would come from the Home's computer.

## Who has the page

One record per tab, in the Home's memory. Two chats of an agent work at the same time in tabs of their own, and taking over one leaves the other alone. What the person opens from a tab they have is theirs too. A step that goes on in a window its click opened has that one as well (`join` in `control.ts`), so it shows as the agent's from the start and can be taken over there. A step never lands in a tab it wasn't meant for: when its own closes while it waits it's refused, and when a window closes by itself the chat goes back to the one that opened it, or is told there's nothing to show. The Home owns every agent browser while it runs, and the CLI goes through it (`src/cli/lib/browser-dispatch.ts`), so there are no leases to renew and nothing on disk to clean up after a crash.

- Nobody using it: the person's clicks and keys just work. There's no mode to turn on first.
- An agent using it, or thinking between two steps (45 seconds): the person watches. **Take over** ends the running step at its next safe point, never in the middle of an action. A batch stops between its steps and says which ones ran. A script can't be stopped halfway, so the page is theirs once it has ended, not while it still runs. A step that doesn't end within 12 seconds, like one on a frozen page, is left behind: its chat is told, and whatever is left of it can't type or click on the page any more. A script is the exception. Nothing can end one that's waiting for something, so it can still change the page after those 12 seconds. The other choice is keeping the person out until it's done, which can take minutes, and they came to use the page. A step nobody takes over from gets ten minutes, since a script may do a big job, and ends at once when its chat is stopped.
- The person took over: agents can't act, and can't read either, since a sign-in is on the page. The refusal says not to retry and that a message will come. It ends when they hand it back, write to a chat it's about, or stop for three minutes. It's about a chat that worked there, that asked them for something, or that has said since it's waiting. Any other chat is refused, so writing to one halfway through a sign-in doesn't show it the page. That still holds when the tab they took closes and they go on in one they opened from it. A message that was already waiting in the queue doesn't count either, since they wrote it before they took over.
- An agent asked for them (`browser_open` with a `reason`): a card in its chat opens the page. Doing what it asked counts as taking over. Stopping for three minutes isn't finishing, so the request stays open. Several chats can ask in one browser. The newest shows, and answering it brings back the one before, so nobody waits for an answer that can't come. Writing to one of them hands it the page and settles only its own, and archiving a chat drops what it asked for.

Handing back starts a turn in the chat that asked, or that was refused, with a note to read the page again. A refused chat is told to do other work in another tab, and a plain read shows it that one, so the note also says which one it has back, by its address. A tab's number is another's once one before it closes. Without the note an agent that ended its turn would never carry on.

A request lives in memory and its card in the transcript, so opening the card after a restart asks again. When its tab closes, the chat is told: a sign-in's window closes by itself once it's approved on a phone. A tab with a request open isn't one of those that make room for new ones. It also names the tab, and opening the card brings that tab to the front on the device they opened it on, except beside another chat. What they left open on another device stays as it was. **Hand back** names the tab it was shown for, since a slow screen can be a tab behind. Tab ids change when the browser restarts, and then the last tab on the same site is the one.

Closing the browser isn't taking it over. A step that was running is told it was closed, and its chat isn't left waiting for a hand back.

Closing can take a few seconds, since the browser saves its tabs first. Whoever wants it meanwhile waits until it's gone and then gets a new one, with those tabs. Whoever was still opening it when it was closed is told so, and so is a call that waited behind another, of its own chat or in the same tab, so nothing starts again behind the person's back. Opening and closing one browser therefore never overlap (`getSession` and `stopBrowser` in `runtime.ts`). While others use the browser, closing means one profile's tabs. `ri browser stop` closes all of it.

## Whose tab

Each chat has a tab of its own, and everything it does goes there, since refs are numbered per page and the same ref on another page is something else. When the person picks another tab and then writes to the chat, its next plain read is of that one: "look at this" means what they're looking at. If the chat's tab was closed, its next action is refused until it reads again. That read goes to the tab the closed one was opened from, or to what's shown when no other chat is on it, or else to a new tab. So a sign-in's window that closes a while after it's approved never leads a chat into another chat's tab. A page a chat didn't open is borrowed, whether it was shown that tab or picked it: it can read and act there, and the next address it opens goes in a tab of its own, so it never replaces a form the person is filling in. The same goes for a tab the chat opened itself once the person filled something in there, until that page is gone or they hand it back, also when Ri starts again meanwhile. A click or a scroll doesn't count, or every look around would leave a tab behind. `ri-tabs.json` notes that too, for when Ri starts again. Tabs add up, so the one a chat left longest ago closes to make room. Never a borrowed one, or one the person was the last to use, since those can hold what they wrote. A chat's calls go one after another, and only the one whose turn it is can put the chat on another tab, so a step does what it does on the page it was meant for. Reading while a step still runs is the exception: it shows the tab the step is in. A refused read leaves the chat where it was.

A tab the person's own click opened (within five seconds, on the page in front) comes to the front, as a sign-in popup should, unless they asked for it behind. From a tab they have, it's as private as that one either way. That's settled the moment the tab is made, since a slow site's tab is ready much later. Any other tab a page opens stays behind. Playwright marks everything it runs on a page as a click, which lets that page open tabs, so what Ri reads on its own (a title for the history, where the links are) goes through DevTools instead. Closing a tab goes back to the one it was opened from.

What the person downloads is kept, and isn't reported to the agent as its own.

## A tab that won't open

A browser starts with last time's tabs, and one of those sites may not answer: a VPN that's off, a server that's down. Playwright connects only once every tab has shown its first page, so that one site used to keep a person out of all of them until Ri gave up and started the browser again. A tab that hasn't shown anything within two seconds is now given an empty page at its own address, which keeps its place and its Back and Forward history, and asks its site again once the connection is made (`waiting-tabs.ts`). A browser that just started may still be bringing tabs back, so this goes on until Ri is connected. On Linux it doesn't load the ones behind until something wants them, and one that hasn't begun says nothing at all, so there no answer counts as waiting too. In a browser that was already open, no answer can be a busy page with something of theirs in it, and that one is left alone.

A page that's stuck for good can still block the connection. Then the browser starts again without a window, is connected to, and gets its tabs back after that.

While a tab waits for a site it can't answer Ri either. That's loading, not a page that stopped responding (`waiting` in `runtime.ts`).

## Pictures

Two kinds. While things move, Chromium's screencast sends JPEGs at CSS resolution, up to 60 a second. A Home that macOS runs as a background service gets a quarter of that, see `ProcessType` in `docs/always-on-spec.md`. Once the page has been still for a third of a second, the view asks for one at the screen's own resolution. That's what makes text readable, and it costs nothing while nothing changes.

- The screen acknowledges what it has drawn. How many pictures may be on their way at once goes by how long an answer takes compared with the quickest one lately (`picture-pace.ts`): one to twenty. More than the line can carry stand in line, and a typed letter waits behind them. Fewer leave a long line idle. A newer picture replaces one that's still waiting, so a slow phone skips pictures and never holds anyone else up.
- **From another device they travel as video.** A JPEG is the whole page, some 200 KB for every letter typed. A video says what changed: about 1 KB for a letter and 10 to 20 for a page that scrolls. So a page scrolls at 40 to 60 pictures a second over a home connection where it did 4 to 20. Node can't make video, so a small Chromium of Ri's own does (`page-video.ts`), which opens when someone looks from another device and closes a minute after the last one. Each screen has a video of its own, because one skips pictures that another has time for. It's VP9, which every Chromium makes and never holds a picture back.
- Video never shows the parts that stand still quite the same twice, so the Home compares the JPEGs and says which squares of the page changed. Only those are drawn (`page-painter.ts`), and only that part of the page is sent again sharp.
- Of a square with a caret in it only the caret is drawn, or compression's faint noise around it would blur the words beside it. That noise is as often lighter as darker. Where a good part of two of JPEG's own 8-pixel blocks goes one way it's a new shade, as on a button that's pressed, and all of that square and those around it is drawn (`shadedTiles`).
- Whole pictures are what's left when video won't do: on the Home's own computer, where they arrive at once anyway, on a page without HTTPS, where browsers don't play video this way, and on a screen that fails to play it six times. A phone that took the decoder from a page in the background gets a new start, not whole pictures.
- Brave flips the last bit of a few colors whenever a page reads a picture back. Comparing leaves that bit out, or every letter would look like a change all over the page.
- A page can move just as its sharp picture is taken, which then shows something that no ordinary picture before or after has. If the next picture has changed, the whole page is taken again and not only the changed part.
- Only the parts that changed are replaced, so typing a letter doesn't blur the rest of the page. A blinking caret is remembered and doesn't keep asking for sharp pictures.
- Chromium enlarges the page while it takes a sharp picture. Pictures from meanwhile are dropped, only one is taken at a time, and the size is set again afterwards. Two at once used to leave the page at the wrong size. A click would land somewhere else too, so clicks wait for the picture, a picture waits for a click already on its way and for an agent's step, and a step waits for a picture. The picture arrives before the page is back to its size, and a busy page is handed its clicks first, so the size is set and the page asked to say when it has drawn itself twice: then it's back, and the next picture isn't of the enlarged one.
- Chromium's own bars resize the window now and then, mostly just after it starts. A picture of the wrong size is dropped and another one asked for, or the view would keep showing an older page until something moved. The size Chromium puts on a picture can be ahead of the picture, which would look squashed, so the size in the JPEG itself has to match too.
- A page at rest sends no pictures, so nothing puts a wrong last one right. That happens: when pictures start again within about 20 ms of Chromium swapping in a page from another site, they stay with the old page, and nothing the new one does is ever sent. So 700 ms after the last picture, or after a page change, the view asks for a fresh one. The same picture again means it's right, and it isn't sent on. A different one is shown and checked in turn, further apart each time, up to 8 seconds. The small preview and an agent's recording do the same (`peek.ts`). They also tell Chromium at once that a picture arrived and skip the ones there's no time for, because it drops pictures while a few wait for that answer, and the dropped one can be the last before the page stands still.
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

## What an agent does with a page

**Its pointer.** Each click and key an agent aims at something says where first (`watchWork` in `runtime.ts`), and every view of that tab glides its pointer there. It's drawn by the view, so the page can't see it and no picture of the page has it.

**The small preview.** `peek.ts` sends a chat's page four times a second at most, small, while its agent browses, and only while there's room to show it. It never starts a browser, changes a page's size or brings a tab forward.

**Keeping it on top.** The same pictures, larger, drawn on a canvas that plays as a video in the browser's own picture-in-picture (`floating-picture.ts`). That works in Chrome, Edge, Safari and the desktop app, needs no window of ours, and keeps going while Ri's own tab is hidden. The button isn't there where a browser can't do it. It lives outside React, so it stays when they leave the chat. When there has been nothing to see for 30 seconds it closes, which leaves room for an agent that closes one page and opens the next. Reopening it needs a click, because browsers only float a video from one.

**A recording an agent makes** (`browser_record`). The pictures are put together in a small browser of their own, so the page isn't slowed down and a crash doesn't take the video. It ends when the person starts using the tab, whether they took it over or nobody had it, since what they do there is theirs. An agent can't watch one, so it's told to check its work by reading the page.

**A phone, a tablet, the dark** (`emulate`, `looks.ts`). They last for the agent's steps only. A page the person uses always fits their own screen, and the agent's size comes back with its next step.

**Where it may go.** Anywhere on the web, this computer and the private network, so it can try what it built. Not Ri itself, where the browser could hold the person's own sign-in, at any address it answers on, also when a link or a redirect leads there, and not a cloud's metadata address, which hands out keys to anyone who asks from that computer. A page from the web can't use an agent's script to call this computer or the network it's on, by address or by a name like `printer.local`.

## Pointing for a chat

Beside a chat, the person can pick a part of the page or record what they do. Both end as parts of the message they're writing, never sent on their own.

- **Picking** gives a picture with the thing marked, and words: what it is, what it says, how to find it on the page. The page holds still for it and isn't told, so nothing on it is clicked. Boxes for the parts come from the page once (`page-items.ts`), and pointing is worked out in the view. While they pick, one bar takes the place of the address row, so the page never moves and nothing covers it.
- **Drawing** is the same, with lines. They're drawn in the view over the still page and painted onto the picture when it's added, white under blue so they show on any page. The words name what the lines pass over, because a model reads words more surely than a circle.
- **Recording** gives the video for people, and for the agent a picture of each click as it was made with words beside it. From a longer recording it gets nine, spread evenly over it. It's made on the device they're on (`page-recorder.ts`).

Both work on an agent's page while it works, since they only look.

## Finding words

A picture has no text to search, so `page-find.ts` finds them in the page. It marks them with the CSS Custom Highlight API, which changes nothing the page can trip over. The desktop app's own pages use Electron's. Not found: words inside another site's frame.

## A site's own password box

Some sites, like a staging site or a router, ask who you are before they send a page (HTTP authentication). A browser without a window can't ask, and shows an empty page. So the Home notices the answer that asks (`site-password.ts`) and the view shows the box. What they type goes to that site's own question, once. A wrong one brings the box back, and the browser remembers a right one until it closes. An agent is told what's asked, and a name and password it puts in an address are taken out before the page opens, so they don't show there.

## Passkeys

They don't work yet. A browser without a window has nowhere to ask, and macOS keeps them from an app until Apple allows it. Left alone a request waits for good, with nothing on the screen. So `passkeys.ts` runs in every page before the page's own code, on the Home and in the desktop app on a Mac or Linux (`desktop/page-preload.ts`), since a sign-in page can ask as it opens:

- The page is told there are no passkeys, which makes most sites offer a password first.
- A request only a passkey could answer fails at once, so the site goes on to its other ways. The view says so once, also to someone an agent asked to sign in, with **Import** where that's possible: signing in with a passkey in another browser and importing it works today.
- A request a security key could answer waits 30 seconds for one. Unless it's for a key alone, the view says passkeys don't work meanwhile, since many sites don't say which kind they mean. Electron and Chromium read those from a USB port. One that needs a PIN fails, since neither has a box for it.

On Windows the desktop app leaves it to Windows, which asks by itself.

### What Apple needs

A browser needs the entitlement `com.apple.developer.web-browser.public-key-credential` (macOS 13.3), which [Apple grants on request](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential). The Account Holder of an organization's developer account asks for it [with a form](https://developer.apple.com/contact/request/macos-browsers-passkeys/). Apple's conditions, and how Ri stands:

| Apple asks for | Ri |
| --- | --- |
| `http` and `https` in the app's `Info.plist` | Yes (`PROTOCOLS`) |
| Opening a web address goes straight to that page, as the site made it | Yes, as the default browser too |
| "On launch", a place to type an address, search or a list of bookmarks | Browser has all of it, but Ri opens on a chat. The likeliest reason for a no |

After a yes:

1. Add the capability to the App ID `app.ri.desktop` and make a Developer ID provisioning profile with it. Put the profile in CI as a secret.
2. Put it in the app at `Contents/embedded.provisionprofile` and add the entitlement to the app alone, not to the Node runtime (`runtime-entitlements.plist`). macOS refuses to open an app that claims an entitlement its profile doesn't have, so a build without the profile must leave both out.
3. In the desktop app, answer a page's request with macOS's own passkey window. Electron's `platformPasskeys` (45) can't: it's for an app's own site, needs a file on every site, and tells the site the wrong address (`https://` and the passkey's domain, not the page's). It takes `ASAuthorizationController` with `ASPublicKeyCredentialClientData`, as the npm package `electron-webauthn` does.
4. The first time, macOS asks the person whether Ri may use their passkeys.

This is for pages in the desktop app. One that runs on the Home still has nobody in front of it to ask.

## Where they've been

`ri-history.json` beside each profile holds its last 500 pages, never an address with a name and password in it. Tabs aren't there: Chromium reopens its own with their Back history (`--restore-last-session`), and the desktop app keeps its own. **Clear browsing history** forgets the pages and leaves sign-ins and open tabs. The desktop app forgets its own list first, so it can't hand the Home back what was just cleared. The desktop app adds to the person's list and reads it, so it's one list on every device.

## Apps on the Home's computer

`localhost:3000` is wherever you're standing, so a server an agent starts on the Home is out of reach from a phone or a laptop. The browser on the Home is already standing there, so nothing is tunneled: what runs there opens in it.

A new tab lists them (`src/lib/local-apps/`). The Home asks the system which ports this account's programs listen on (`lsof` on a Mac, `/proc` on Linux, `netstat` on Windows), then asks each for its front page. One rule decides what's listed: a program chose the port and answers with a page. Ports the system hands out (49152 and up, or the Linux setting) are what tests and tools talking to each other use, so those stay out, unless it's a chat's preview, whose port Ri got that way itself. This Ri isn't listed. Another Home on the same computer is, like any other app.

- **Names.** The page's title, else its folder's name, else the program's. The program's folder also says which chat it's for, or which agent.
- **Cost.** It looks only while a new tab is on screen, every four seconds, and a look takes under a tenth of a second. A page is asked for again after a minute, since a page a dev server builds on request isn't free. A slow one never holds up the list: it's there the next time.
- **A stuck drive.** `lsof` can hang for as long as a drive that stopped answering is attached. It's told not to look at drives, and after one gets stuck Ri leaves it for ten minutes.
- **The desktop app with a Home elsewhere.** Its own pages are on this computer, so an app opens in the Home's browser instead, in the profile it was picked from ("Main chat" in the switcher for their own, "Chats in Work" for one called Work). A `localhost` page that won't open here offers that too, when the Home has something at that port.
- **Links.** On another device, a click on a `localhost` link anywhere in Ri opens in the person's browser on the Home if anything is listening at that port. It needn't be on the list: its front page may be missing, or still being built. Otherwise it may be on the computer they're at, so it opens the usual way. A phone runs nothing, so there Ri says it isn't running. A chat on another computer means that computer (`data-runs-on`), whatever the Home has at the same port. A team has no browser, so a handoff there still says where such a link opens.
- **Tools waiting for a sign-in.** `gcloud auth login` and `firebase login` open a port and take the first thing they hear as the answer, so the scan leaves a program started with `auth` or `login` alone. It learns that before it asks a program anything, and one it can't learn it about waits for the next look. On Windows PowerShell says it, which takes about a second, so there an app turns up a look later. Checking a link's port sends nothing at all. A script that signs in without saying so in its arguments can still lose its answer to the scan, on a new tab.

## Phone size

**Phone size** in the menu gives the page a space 390 by 844 (or as tall as there is) in the middle of the panel. Only that space changes. The streamed page is always as big as its space, as it is on a real phone, and the desktop app puts its page wherever the space is, so neither the Home nor the app knows about it. It's set on whole pixels, since half a pixel blurs a page.

It's a width and nothing more: the page isn't told it's on a phone or given a finger, because a site that checks would have to be loaded again. An agent that needs that asks for a phone itself (its `emulate` action), and while an agent has the page it's at the agent's size. It isn't offered for a new tab or where the panel is that narrow already. Each browser keeps it until Ri is loaded again.

## Files, downloads and sound

A page on the Home can't see the person's device, so these three are carried for it.

- **Choosing a file.** The page's file chooser is caught and shown as a box in the view. The file goes to the Home in pieces, so a big one is never held in memory and a cut line can carry on, and is handed to that chooser under its own name. 2 GB each. They stay a day, because a page may read one long after it was chosen. The box is only for the person: an agent uploads an attachment, and while an agent has the page its own chooser is its own.
- **Downloads.** Followed over DevTools, since Playwright says only that one started and ended. Chromium writes the file, and a finished one moves into Ri's attachments. The list says what's running and offers to save it to the device they're on. Its button joins the toolbar with the first one.
- **Sound.** A hidden browser starts with its output off, so nobody near the Home hears it. The page's tab is captured from inside, in a world of its own the page can't reach, and sent as Opus. It listens only to a page someone has clicked, which is when browsers let one play. `getDisplayMedia` is taken away from pages, since the switch that lets Ri capture a tab without asking would let them too. Chromium's "sharing this tab" bars are off: with two tabs captured, going to another page in one crashed the whole browser over a bar that wasn't there. On a Mac, Chromium refuses to capture a page it thinks is out of view, and on macOS 15 it thought that of every page once one tab had been closed, even after a restart. `--disable-backgrounding-occluded-windows` stops it looking. It adds no work, since Ri's pages already run as if they're in view.

## Pages in the desktop app

`desktop/browser-pane.ts` puts `WebContentsView`s in the window, where the Browser's space is. Not a `<webview>` tag, which Electron advises against, and `webviewTag` stays off. Ri's page draws the tabs, the address and everything around a page, and says where the page goes. The pages have a session of their own per Home, a sandbox, no preload and no Ri bridge, and can't reach Ri's page or its sign-in.

- **What's drawn over a page.** A native page is on top of everything Ri draws. While a menu or a dialog reaches over it, the page is swapped for a picture of itself. A passing message, or one of Ri's own cards in the corner (`data-corner-card`), gets a strip kept free at the bottom instead (`native-cover.ts`).
- **New tabs.** Only a tab with nothing in it shows Ri's start page (`blank` in `viewer-contract.ts`). A page can have no address yet, or none at all: a link still waiting for its site, or a receipt another page wrote. Those show as they are, with the address left empty, so one can't pass for another site.
- **Tabs** are per computer and come back after a restart with their Back history. A restored tab is only made when it's shown.
- **Keys.** A page gets its keys first, apart from the few that are the browser's in any browser (`browser-keys.ts`).
- **Asking.** A site's request for the camera, microphone or clipboard, a server's password box and a link to another app are asked in Ri, over the page. A yes lasts until they take it back under More. A no lasts for that page. Location and site notifications are off.
- **Downloads** go to the computer's Downloads folder, marked as coming from the web, so the system checks them like any browser's. Quitting Ri, or updating the app, asks first while one is running, and a stopped one leaves no half file behind.
- **Unsaved work.** Quitting, updating the app and connecting to another Home close every page, so Ri first asks the pages they've used whether they hold changes, the way a browser does when a tab is closed. **Keep open** brings that tab to the front.
- **Not in Electron:** password managers and other extensions, and `window.prompt`. Passkeys have a section of their own above.

A Home older than the app, or an app older than the Home, has the pictures. `hasNativeBrowser` asks the bridge, never the version.

## Sign-ins in the desktop app

The app's own browser is a different one, in Electron, so its sign-ins are the only ones that are copied. On the Home's own computer the two are kept the same. On another one the person is asked first ("Between two computers").

The Home keeps the record (`<profile dir>/ri-sign-ins.json`, readable by its owner only, under `.config`, which backups leave out). It's locked with the Home's own key, which is beside it in `.config`, so a copy of the record alone is no use to anyone. A release from before it was locked starts the record over. The Home's browser and the app's are replicas of it. Both run the same code (`sign-ins/replica.ts`): say what changed since last time, hear what the other changed. The record is on disk before the Home says it has a change, because the app forgets it then. The app keeps only hashes of what it already told the Home, not the values.

**What's shared:** cookies, `localStorage` items that look like a sign-in, and Firebase's keys in IndexedDB. **What isn't:** cookies that belong to a bot check or to analytics, which are tied to one browser and would get the other one blocked; Ri's own, on any address; and sites on this computer or a private network, by address or by a name like `nas` or `wiki.internal`.

**Who wins.** The newer change. A change nobody saw happen, like one found after an app was closed for a week, loses to one that was seen. So does a cookie this browser never had before, when the Home got a real one meanwhile, since most sites hand every stranger a session under the same name. Two browsers on their first visit to a site in the same second are a draw, and the one the Home hears first stands.

**Before a page loads.** That same habit would sign people out everywhere: an app that just opened has lost the cookies that end with it, and the first page it asked for would come back with a stranger's. So the desktop app makes no page until it has heard from the Home once, for five seconds at most. The Home's browser reopens its own tabs before anyone can stop it, so tabs on a site where they signed in or out elsewhere since are stopped and fetched again. Signing out is a change like any other, so it signs them out everywhere, as it does with one browser. Cookies that end with the browser come back from the record after a restart, as they do in a browser that restores its tabs.

**How they travel.** `GET /api/browser/sign-ins` is a stream that says only that something changed. `POST` is the exchange, and carries where they've been as well, so the address field offers the same pages everywhere. Only a person's own device key gets in: not a cookie, a chat's credential, a worker's key, an AI client's or anyone in a team. In the app only its main process calls it, so no page ever holds them, Ri's included.

**Reading a site's storage** means being on that site. One hidden page per browser does it, with every request answered empty, so the site never sees a visit and none of its code runs.

**How often.** The desktop app says so a second and a half after a change, and once more before it quits, for three seconds at most, with what it already knows first, so signing out and quitting right away still signs them out everywhere. The Home looks every 5 seconds while the app is there, else once a minute.

### What can still ask again

Between the app and the Home, a few sites tie a session to a device, a browser or an address, and may want a sign-in on each. A site that replaces its session as it goes can end it when two browsers use it, one of them with what the other had before: in the same few seconds, or when a laptop wakes on an open page. Then it asks once more, on both. An old Chromium without hidden targets shares only cookies. Agents in one browser have none of this.

Chrome and Edge let a site tie a sign-in to a key in one computer (Device Bound Session Credentials, which Slack and Google have begun to use). Copied to the app, such a sign-in is turned away there, and that signs out both. So Ri starts the Home's browser without it (`launch` in `session.ts`), and sites use ordinary cookies as they do for browsers that never had it. The app needs nothing: Electron 44 didn't offer it to a site even when told to, tried on a Mac.

### Between two computers

With a laptop and a Home elsewhere, agents run on the Home, so a sign-in on the laptop is only worth half as much if it stays there. The same machinery keeps the two in step once the person says yes. Until then the Home only hears where they've been.

**One question.** A new tab asks it, before anything else, the first time there's a Home elsewhere that can do it. It names both computers and says it's about every site they're signed in to on either one. The answer is kept beside the profile's tabs (`<home>-sharing.json`, `desktop/browser-sharing.ts`) and is for that Home on that computer, all profiles but Incognito. **Settings**, **Browser** changes it. A no costs nothing later. Turning it off leaves what's in both browsers and forgets the marks, so another yes is two browsers meeting. Nobody is asked about a Home that's too old, has its browser turned off, or belongs to a team, because the app asks for its key first and gets none.

**The lock.** The connection is HTTPS, but a tunnel (Beamd, Cloudflare, ngrok) opens it on the way and closes it again, and what's inside is everything they're signed in to. So the app and the Home lock it themselves (`sign-ins/lock.ts`, Node's own X25519, HKDF and AES-256-GCM).

- The Home has one key pair for good, in `<config>/sign-ins-key.json` (`home-keys.ts`). The app makes a pair each time it starts sharing and never stores it. Its public half travels with each request, so there's nothing to register.
- Each side puts its private half together with the other's public half and arrives at the same secret. It's never sent.
- A question is locked for one profile, and an answer for one question, so neither can be used for another.
- The Home refuses sign-ins that aren't locked unless the app is on its own computer (403). It answers 412 to something locked with a key it doesn't have, and the app asks for the key again.
- The stream isn't locked. All it says is that something changed.

**What it's for.** A service on the way keeps logs, and some show every request in a dashboard. With the lock, no sign-in is ever in one. That's all it does. The app's access key is on every request it makes to the Home, so whoever runs the tunnel could use the Home as the person: open a terminal, read any file, or ask for the sign-ins with a key pair of their own. The person has to trust the service that connects them, for this as for everything else in Ri, and the guide says so.

**What was left out.** The first version also put a fingerprint of the Home's key in the pairing link, remembered it, and asked again when it changed. That stops a service from posing as the Home, which it has no need to do once it has the access key. All a person would ever have seen of it was a question that sounds like a break-in after restoring their Home. A Home with a new key now goes on as before: it answers 412, and the app asks for the new one. Tying each computer to a key of its own, with proof on every request, would be worth something if it covered all of Ri and not just this.

### Two used browsers

A laptop and a Home that were both used for a while have different people signed in to the same site. Taking the newer of each cookie would mix two sign-ins, and the site would end both. So the first time they meet, each site goes whole (`sign-ins/meeting.ts`): to whichever is signed in, and to the Home when both are, since agents may be working with it.

**Who is signed in** has to be told from the names of the cookies (`isLess` in `sign-ins/model.ts`). A site gives a visitor some, and more to someone who signs in, so the side with more of them is. Only names that look like a sign-in and last over a day count at first. A sign-in page hands everyone several that end within minutes, some with a new name each time, and a restart takes the ones that end with the browser from someone who's still signed in. GitHub, Microsoft and LinkedIn all do one or the other, and counting those signed people out on the laptop because an agent once opened the sign-in page. The ones that end with the browser, and what a site keeps outside cookies, decide when the two sides have as many of the first. Importing is more careful, since it can't be undone by the other side ("Bringing sign-ins in"). A sign-in that ends within the day doesn't count here, though, so one can be lost the first time two browsers meet. Counting those would let any short-lived cookie decide which account an agent uses, and it only costs a sign-in that was nearly over.

It can be wrong when a site gives both the same names, as Netflix does. Then they sign in once more, and that's a change like any other. What a site keeps outside cookies only counts if its page is open, since reading it means being there.

After that the newer change wins, as above.

### A computer you lost

Removing it in **Devices** ends its key, so nothing goes either way. The Home answers that key with `removed: true` beside the 401 (`isFromRemovedDevice`), and an app that hears it clears the storage, tabs and marks of every profile it had with that Home, if it ever shared (`removed` in `desktop/browser-panes.ts`). That's everything in Ri's browser there, also what was only ever on that computer. It stops sharing first, so clearing them is never heard as signing out. The app hears it every few seconds while it's open, so if some of it won't go, it's tried again until it does. A 401 without that word clears nothing: it can come from a service on the way. A computer that never goes online again keeps what it has, and the guide says to sign it out at the sites that matter.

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

The desktop half is `desktop/browser-pane.electron.test.ts`, which drives real pages in a real Electron window, and `desktop/browser-sign-ins.electron.test.ts`, which signs in on one side and looks on the other, with Electron and Chromium, on one computer and then on two, where it reads everything that passed between them. `sign-ins/sign-ins.test.ts` covers who wins. `import/read.test.ts` makes up a browser of each kind, locked the way the real one locks it, and never opens one that's really there. `shared-browser.browser.test.ts` has the person and several agents in one real browser: signed in together, working at once, crashing, going idle, and one of them moving to its own.

## What it can't do

- **On the Home:** a whole folder chosen at once, `showOpenFilePicker`, a picture pasted into a page, and dropdowns inside another site's frame.
- **Sound from the Home:** a page without HTTPS or one that forbids being captured, a browser with a window on the Home, and a device whose own browser can't decode it (`AudioDecoder`).
- **In the desktop app:** what "Not in Electron" lists above.
