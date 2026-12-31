# Testing the agent browser (macOS, Chromium)

How to check the agent browser works on your machine. Written for a Chromium-family browser on a Mac (Brave, Chrome, Edge, or Chromium). Two parts: automated checks that take seconds, then a real login test that takes about five minutes.

If `ri` is not installed as a global command, run the CLI from the repo with `pnpm cli:dev` instead, for example `pnpm cli:dev browser doctor`.

## 1. Automated checks (30 seconds)

```bash
pnpm test            # unit tests: the security floor, redaction, config
pnpm test:browser    # real-browser end to end: launches Brave headless, ~5s
ri browser doctor  # confirms your browser is detected and the profile dir is writable
```

`pnpm test:browser` drives a real browser through reads, clicks, typing, dialogs, tabs, downloads, uploads, PDF, and auto-close. It also serves a small fake site through request routing (no network) to check the harder cases: a keyup-driven autocomplete on an input and on a contenteditable, with suggestions in a portal (typed with real keys, listed first, clicked), the same box typed with `fill` staying silent, the changes-only page state on a 3,000-link page, and `evaluate` filling `{{cookie:...}}` for the page's own origin only, scrubbing echoed values, and refusing private addresses. If it is green, the machinery works on your machine. `doctor` should list your browser (for example "Brave") and a writable profile dir.

## 2. Test your real setup (5 minutes)

This is the test that matters: does the agent read and act on a site you are logged into.

1. **Start Ri.** `pnpm dev` (or `ri start`), then open the app.
2. **Turn it on.** Settings, then Browser. Toggle it on and pick your browser (Brave).
3. **Log in once.** Click "Open Browser to sign in", which brings up the Browser in Ri. (`ri browser login https://SITE` opens a window on this computer instead.) Sign into a site you actually have, a paywalled news site or blog you subscribe to is the classic test. Every agent is signed in then. This browser is separate from your everyday one.
4. **Read behind the login.** Point the agent at a members-only page:
   ```bash
   ri agent browser_read https://SITE/members-only-article --mode text
   ```
   You should get the article text back, the thing a plain fetch cannot reach.
5. **Act on a page.** Get a snapshot (it lists elements with `[ref=..]` ids), then click one:
   ```bash
   ri agent browser_read https://SITE            # find a ref like e12 in the output
   ri agent browser_act --kind click --ref e12
   ```
6. **See what it did.** `ri browser status` shows whether a browser is running and the recent activity log.
7. **Kill switch.** `ri browser stop` closes it. Confirm `status` then reports "not running".

You can also do steps 4 to 6 by just asking the in-app agent in chat ("read this URL and summarize it"). The CLI is the same thing without the app.

## What good looks like, and red flags

- **Good:** text comes back on step 4, refs from a snapshot resolve when you click them, `status` shows your activity, and `stop` actually closes the browser.
- **Empty or thin snapshot** on a heavy site (canvas apps, custom widgets): the accessibility tree cannot see it. Retry with `--mode screenshot`, which returns a marked image instead.
- **A `blocked` field in the result:** this describes the page, not an automatic stop. For `login`, working in an account includes signing in with credentials available for that site and account, including through a vault the user has given the agent access to. No separate login permission is needed. If credentials are missing or verification needs the user, sign in with `ri browser login` and let the agent continue in the same profile. Login-form tests that do not need credentials can proceed too. For `challenge`, the agent tries the normal verification controls and asks for help if it cannot complete the challenge or the site reports a hard block. It must not loop on failed attempts.
- **A browser that will not close:** `ri browser stop` is the hard stop. If a window is stuck, it force-kills it.

## Honest limits

- Verified on controlled pages and on this kind of Mac plus Chromium setup. Real, messy, logged-in sites (your specific accounts) are the one thing only you can prove, and step 2 above is how.
- The accessibility tree can be thin on canvas, closed shadow DOM, and some embedded iframes. Screenshot mode is the fallback for those.
- Linux and Windows are not verified yet.
- Check real sites both with a window (`browserHeadlessDefault: false` in `.config/config.json`) and without one, which is how a new Home runs. On its own a headless Chromium announces itself as `HeadlessChrome`, and then Google answers a search with a robot check and Cloudflare-fronted sites such as Medium refuse, so Ri starts it under the name it has with a window (`ordinaryUserAgent`). A browser Ri didn't start keeps its own. A blocked session can stay blocked for a while afterwards, whatever it says.
- Security is the login scope you choose. What you log the agent profile into is its reach, so start with a low-stakes account.
