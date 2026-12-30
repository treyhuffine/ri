---
name: {{SKILL_NAME}}
description: Use when a task needs a real web browser, reading a page a plain fetch cannot (paywalled or login-gated articles, JS-heavy pages), acting on a site (clicking, filling a form, posting), pulling a file down from a site, or checking something behind a login. Also when the user says "read this link", "log into", "download from", or "do this on the web". The agent drives a real browser using saved sessions or credentials available for the user's account, and can test login forms.
---

# Agent browser

Ri has a built-in browser the agent drives over the Chrome DevTools Protocol. It reads and acts on real web pages with the sign-ins the user made in it. This is not `web_fetch`. Use it when the content needs a real, possibly logged-in, browser.

**Do not ask the user to close the agent browser so you can take it over.**
Ri's tools attach to an already-open profile automatically. Start with
`browser_tabs(action: "list")`, select a tab by `index`, or use `action: "new"`
with a `url` to open another tab with the same sign-ins. If another driver says
the profile is "already in use", switch to Ri's tools. Ri handles connection
recovery. For login pages and challenges, follow the guidance below.

## When to use it, and when not to

- Prefer a first-party connector when one exists for the service and the job. Reading Gmail goes through the Gmail connector, not the browser. Driving a logged-in account through the browser is the last resort, for content only a rendered page exposes (a member-only article body) or a site with no connector.
- Use the browser for: reading paywalled or login-gated pages, JS-heavy pages a fetch returns empty, filling and submitting a form, posting or replying on a site, downloading a file, checking a status behind a login, and trying out something you built.

## The core loop

The browser never wants a guessed selector or a coordinate. You read a page, it hands back a labelled list of elements with stable ids, and you act on an id.

1. `browser_read(url)` navigates and returns the page. Default mode is `snapshot`, the accessibility tree with `[ref=e12]` ids on every actionable element.
2. Pick an element from the snapshot and act on its ref: `browser_act(kind: "click", ref: "e12")`, or `browser_act(kind: "type", ref: "e7", text: "...")`.
3. Every act returns the fresh page state, so you always act against what is on screen now. It leads with `# New since your last action`: whatever appeared because of what you did (a suggestion list, a menu, a dialog), with refs to act on. On a big page the page state is only those changes plus the region around the ref you used. The refs you already have keep working, and `browser_read` returns the whole page (pass `selector` to read one part of it). Re-read if a ref stops resolving.

Read modes: `snapshot` (default, to act on), `text` (a clean article body, the readability extraction), `screenshot` (a marked image for canvas, closed shadow DOM, or anything the tree cannot express), `pdf` (files the page as a Ri attachment).

Act kinds: `click`, `type`, `press`, `hover`, `select`, `scroll`, `wait`, `upload`, `back`, `forward`, `reload`, `evaluate`, `emulate`. Use `browser_batch` to run a known sequence (type, type, click) in one round-trip. Pass an `idempotency_key` on an act so a retry never submits twice.

## Typing into real widgets

`type` replaces the field's text using real key presses, the way a person types, and the page settles before the result comes back. That is what autocompletes, comboboxes, tag pickers and rich editors need: they react to key events, and their suggestions load after a short delay. The usual pattern is type, find the suggestion under `# New since your last action`, click it. Suggestions are often plain clickable rows with no special role, shown like `- generic "Ada Lovelace" [ref=e3012] [cursor=pointer]`. Pass `typing: "fill"` only to drop long text into a plain field fast (it is the default above 1,000 characters).

## Running JS in the page

`evaluate` runs a JS expression in the current tab (a promise is awaited), signed in as the profile. Prefer clicking and typing, which leaves a readable trail and works the way the site expects. Reach for evaluate when the site's own UI can't do the job, or when one request does what would take hundreds of clicks. Everything it runs is recorded in the browser audit trail. The call ends when the person takes over, or after ten minutes, and the script may go on running on the page. Split a long job into calls that each do a part and return how far they got.

A site may need a cookie that page JS can't read, such as an HttpOnly `xsrf` token sent back as a header. Never try to read it. Write `{{cookie:<name>}}` where the value goes, in a request header or body:

```js
fetch('/endpoint', { method: 'POST', headers: { 'x-xsrf-token': '{{cookie:xsrf}}' }, body })
```

Ri fills it as the request leaves the browser, only for the page's own origin. The value never reaches you, and that is on purpose. The result's `evalRequests` says which placeholders were filled (`cookiesFilled`), which named no cookie there (`cookiesMissing`), and which went to another origin unfilled (`notFilled`). On a page from the web, the script's requests to localhost and private network addresses are refused. On a page that runs there itself they work.

Tabs: `browser_tabs` with `list`, `select`, `close`, or `new`. A click that opens a tab auto-switches to it and the act result says so. The person can look at another tab meanwhile. Your next action still lands in the one you last read, and if that was closed you're told to read again.

## Trying out what you built

- **Open it.** Pages on `localhost` and the private network open like any other. `localhost` is the computer Ri runs on, so an app started on another computer needs an address that reaches it. Ri's own address and cloud metadata addresses are refused.
- **See it on another screen.** `browser_act(kind: "emulate", device: "phone")` shows the tab as a phone does, or `tablet` or `computer`. `appearance: "dark"` or `"light"` does the same for the color scheme. Each stays until you change it. When the person takes the tab they get it at their own size, and yours is back with your next step. Set `device: "computer"` again when you're done.
- **Show it.** `browser_record(action: "start")`, do the steps worth watching, then `browser_record(action: "stop")`. It returns a video as a Ri attachment. Put it in your handoff's attachments when something works from start to end, or when the steps to a problem are easier to see than to read. Keep it short. It ends when the person starts using the tab, and the result says so.

## Reuse the open browser

An open agent browser is ready to use, not a reason to stop. `browser_read`,
`browser_act`, and `browser_tabs` attach to the running profile automatically.
Use `browser_tabs(action: "list")` to see its tabs, `select` with an `index` to
continue in one, or `new` with a `url` to open another tab with the same
sign-ins. Other agents work in the same browser at the same time, in tabs of
their own that you can't see or disturb. Chats of the same agent share its tabs,
so coordinate work when several of them browse at once.

Use Ri's browser tools or `ri agent browser_tabs --input '{"action":"list"}'`
from the signed CLI. Do not launch Chrome or Brave directly against the profile,
start another Playwright persistent context on it, or delete its singleton lock
files. Those approaches compete for the same profile instead of connecting.
An "already in use" error from another browser driver means use Ri's tools,
not ask the user to close the browser. `browser_close` closes all of your
agent's tabs. It's the kill switch, not routine cleanup.

Each agent has its own tabs, and the user sees them beside its chats. The
browser tools and the signed CLI both use those unless you name another
profile. When the user asks for the tabs they have open themselves, use the
signed CLI with their profile, for example `ri agent browser_tabs --input '{"profile":"Your browser","action":"list"}'`.
This still connects through Ri, rather than launching another browser.

## Profiles and logging in

The user and their agents normally share one browser, each with their own tabs. So you're signed in where they are, and signing in or out of a site does it for the user and all their other agents. Don't sign out of a site or switch its account unless they ask.

The user can also have other profiles, such as Work, each a separate browser signed in to its own accounts. They can put you on one, and then the same goes for whoever else is on it. `browser_profiles` lists them by the name the user knows (`called`), and says which one you're signed in with (`signed_in_as`, empty for the user's own). When the user names one ("check it in my Work profile"), pass that name: `browser_read(url, profile: "Work")`. Keep passing it for the rest of that job, since the next call without it is back in your own tabs. Never use another profile unless they ask.

To be someone else on a site, such as a test user, pass `profile: "<name>"` with a name of your own from the signed CLI. A profile you name is a separate browser that starts signed out. `browser_profiles` lists them, the default is shown.

Being asked to work in an account includes signing in when needed. Reuse its saved session first. If sign-in is required and you have credentials for that site and account, fill and submit the login form without asking for separate permission. Credentials may come from the user or a credential source they have given you access to, such as a 1Password vault. This applies to real accounts and test accounts. Login-form testing can also proceed without credentials when the test does not need them, such as checking empty-field validation.

If you do not have the needed credentials, or sign-in requires verification only the user can complete, call `browser_open(url, reason: "Sign in to Northwind")` and end your turn. They get a card in this chat that opens the same page from any of their devices, and you get a message when they hand it back. Start the reason with a verb and keep it to a few plain words. You cannot see the page while they have it, so read it again afterwards and check that it's done. If you went on in another tab meanwhile, the message says which tab to select. They do not need to share their password with the agent. The profile keeps the cookies and session, so you can continue in the same profile after they sign in and reuse it later while the session remains valid.

## Hand back when blocked

A `blocked` field describes the page state. Handle it according to its kind:

- `login`: follow the sign-in rule above. The signal alone is not a reason to stop or ask for permission. Some sites ask in a box of the browser's own, before there's any page to read. The message says so. Open the address with the name and password in it (`https://name:password@host/path`), or ask with `browser_open` and the person gets that box.
- `challenge`: try to complete the site's normal verification flow with the browser controls. A CAPTCHA alone is not a reason to stop. If you cannot complete the challenge, it requires the user's action, or the site reports a hard block, hand back with what needs attention. Do not loop on failed attempts.

## Files

A download the browser triggers is captured straight into Ri attachments and returned on the act result. To upload, pass a Ri attachment: `browser_act(kind: "upload", ref, attachment: "<fileName>")`.

## Safety

The user decides the agent's reach by what they log the profile into. What is signed in is what the agent, and a malicious page under prompt injection, can touch. Read within an already-signed-in site freely. Acting on the user's real accounts is acting as them, so favour reading, and hand back anything the user did not clearly ask for. `browser_status` shows what is running and the recent activity, and `browser_close` is the stop.
