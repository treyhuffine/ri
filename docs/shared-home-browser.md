# The Browser view

The person and an agent see the same page. The person watches, signs in or makes a choice, and hands it back, from any device. `guide/guides/browser.md` says how it's used. This says why it's built the way it is.

## What runs where

The Home runs Chromium with a persistent profile, headless unless asked otherwise. The view gets pictures of the page and sends clicks and keys back. A phone never holds a site's cookies, and the browser's debugging port never leaves the Home.

The desktop app shows the same pictures as everything else. It has no webview (`webviewTag: false`). A native view would need the sign-ins in Electron's own session, apart from the ones agents use, and would only work on the Home's computer. It's worth another look only if browsing becomes a place of its own in Ri.

| Part | File |
| --- | --- |
| Whose browser is whose | `src/lib/browser/profiles.ts`, `agent-profile.ts` |
| Who has the page | `control.ts` |
| Asking the person in, and telling the agent it's back | `hand-back.ts`, `request-events.ts`, `src/lib/sessions/wake.ts` |
| Pictures, input, tabs, sizes | `viewer-service.ts`, `viewer-page.ts`, `viewer-keys.ts`, `viewer-icon.ts` |
| Wire format and procedures | `viewer-contract.ts`, `viewer-router.ts` |
| The screen | `src/components/browser/`, `src/hooks/use-browser-view.ts` |
| The card in a chat | `src/components/chat-ui/approvals/browser-request-card.tsx` |

## Whose browser

An agent's chats and its main chat share one profile, `ws-<workspace id>`. The Home's main chat uses the default profile, which is the person's. `agentBrowserProfile` is the only place that name is made, so the view beside an agent always opens the browser that agent uses. The MCP route binds a chat to it, and `ri agent browser_*` from a chat's shell defaults to it (`chatBrowserProfile`). A chat can still name another profile there when the person asks for it, and the request says which one. Its card switches the Browser beside the chat to it (`show-browser.ts`). The person can switch between them in the view.

A team has no Browser. A browser holds one person's sign-ins.

## Who has the page

One record per profile, in the Home's memory. The Home owns every agent browser while it runs, and the CLI goes through it (`src/cli/lib/browser-dispatch.ts`), so there are no leases to renew and nothing on disk to clean up after a crash.

- Nobody using it: the person's clicks and keys just work. There's no mode to turn on first.
- An agent using it, or thinking between two steps (45 seconds): the person watches. **Take over** ends the running step at its next safe point, never in the middle of an action. A batch stops between its steps and says which ones ran. A step that doesn't end within 12 seconds, like one on a frozen page, is left behind: its chat is told, and whatever is left of it can't type or click on the page any more. A step nobody takes over from gets ten minutes, since a script may do a big job, and ends at once when its chat is stopped.
- The person took over: agents can't act, and can't read either, since a sign-in is on the page. The refusal says not to retry and that a message will come. It ends when they hand it back, write to that agent, or stop for three minutes. A message that was already waiting in the queue doesn't count, since they wrote it before they took over.
- An agent asked for them (`browser_open` with a `reason`): a card in its chat opens the page. Doing what it asked counts as taking over. Stopping for three minutes isn't finishing, so the request stays open.

Handing back starts a turn in the chat that asked, or that was refused, with a note to read the page again. Without it an agent that ended its turn would never carry on.

A request lives in memory and its card in the transcript, so opening the card after a restart asks again. It also names the tab, and opening the card brings that tab to the front. Tab ids change when the browser restarts, and then the last tab on the same site is the one.

Closing the browser isn't taking it over. A step that was running is told it was closed, and its chat isn't left waiting for a hand back.

## Whose tab

The person and an agent share the tab in front, but not where they are. Each chat has the tab it last saw. Its next action goes back there, since refs are numbered per page and the same ref on another page is something else. If that tab was closed, the action is refused and the agent reads again. A plain read shows whatever is in front, which is where someone who just handed it back left it.

A tab the person's own click opened (within five seconds, on the page in front) comes to the front, as a sign-in popup should, unless they asked for it behind. That's settled the moment the tab is made, since a slow site's tab is ready much later. Any other tab a page opens stays behind. Playwright marks everything it runs on a page as a click, which lets that page open tabs, so what Ri reads on its own (a title for the history, where the links are) goes through DevTools instead. Closing a tab goes back to the one it was opened from.

What the person downloads is kept, and isn't reported to the agent as its own.

## Pictures

Two kinds. While things move, Chromium's screencast sends JPEGs at CSS resolution, about 17 a second. Once the page has been still for a third of a second, the view asks for one at the screen's own resolution. That's what makes text readable, and it costs nothing while nothing changes.

- The screen acknowledges what it has drawn. One to three pictures are on their way at a time, by the round trip, and a newer one replaces one that's still waiting. A slow phone skips pictures and never holds anyone else up.
- Only the parts that changed are replaced, so typing a letter doesn't blur the rest of the page. A blinking caret is remembered and doesn't keep asking for sharp pictures.
- Chromium enlarges the page while it takes a sharp picture. Pictures from meanwhile are dropped, only one is taken at a time, and the size is set again afterwards. Two at once used to leave the page at the wrong size. A click would land somewhere else too, so clicks wait for the picture, a picture waits for a click already on its way and for an agent's step, and a step waits for a picture.
- The page is laid out for the screen last used. An agent that needs a desktop's page gets it back before its next step, and a small screen then shows it scaled down.

Pictures are never written anywhere: not the transcript, the database or the audit log.

## Input

Input is sent in order and not waited for. Waiting for each key was why typing fell behind on a slow page. The one exception is a key after a click: on a page that just loaded Chromium passes keys on before clicks, so a password would go into the field above. Keys wait until the page has taken the click, for half a second at most. Copying and the toolbar wait for the last key or click the same way.

- Keys go as keys, with the codes a real keyboard has, so a page's shortcuts and Space on a checkbox work. On a Mac, ⌘A and the like carry the editing command Chromium expects.
- An on-screen keyboard has no keys to send. A field that's there but not seen holds a few characters, and what changes in it is read back as text and backspaces.
- iOS opens its keyboard only during a tap, so the view has to know beforehand that a field is there. The sharp picture comes with a list of fields, dropdowns and links, which also sets the pointer. A page that never stops moving never gets a sharp picture, so there the list is read on its own every second.
- Chromium draws a dropdown's list outside the page, so no picture has it. The view shows its own.
- A box the page opened (`confirm`, `prompt`) is answered in the view. Until it is, the page answers nothing else, so everything that would wait on the page checks for one first.
- A frozen page can't be reloaded, only replaced. **Reload** opens the address in a new tab in its place.

## Privacy

`browser_read` hides what's typed in password and one-time code fields (`snapshot.ts`), and copying from the page leaves out password fields. Reading is refused while the person has the page. Video, keys and what was typed are never logged.

## Tests

`viewer-service.browser.test.ts` runs the service against a real Chromium and the pages that break one: boxes, pages that never finish, pages that stop answering, crashes. `browser-view.browser.test.ts` runs the real screen in one browser showing another, through the real socket with a network's delay on it, at desktop and phone size. `browser-actions.browser.test.ts` covers agents and the person taking turns. They need a Chromium (`src/test/fixtures/test-chromium.ts`).

## Not here yet

- Sound.
- A file chosen on the person's own device for a page that asks for one. An agent can upload an attachment.
- Dropdowns inside another site's frame.
- Downloads started from the view are kept as attachments, and the view doesn't list them.

Making Ri the computer's default browser is a separate question: `docs/default-browser-followup.md`.
