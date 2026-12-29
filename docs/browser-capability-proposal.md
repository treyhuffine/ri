# Browser Control for Ri

> Proposal for giving Ri's agent a real browser it can read and act through, using the user's own logged-in sessions, as a first-class native capability. Supersedes the browser section of [agent-capabilities-openclaw-hermes.md](agent-capabilities-openclaw-hermes.md). Written after a first-hand study of OpenClaw and Hermes, a scan of the 2026 browser-agent ecosystem, and several rounds of narrowing to the smallest design that fits Ri.
>
> Status: proposed, ready to build. Date: 2026-08-21.

## 1. The goal, and the decision

Ri's thesis is to minimize the decisions and maintenance that let a system rot, and to let AI manage the rest. A browser capability that honors that is not a control panel of restrictions. It is one dedicated browser the agent uses, that the user logs into like any website, driven by two small verbs the model already knows how to use.

The decision:

> Give the agent one dedicated browser (a Chromium-family browser the user picks, running its own profile). Ri attaches to it over CDP when it is open and launches it headless when it is not. The agent reads and acts through two verbs, `browser_read` and `browser_act`. Security is the login scope the user curates, plus oversight (an audit trail and a kill switch) and a silent floor under where it can go. Everything else (cloud, an extension into the real browser, a delegate-the-whole-task operator) is a later adapter behind the same two verbs.

Why this shape fits the goals:

- Minimize decisions. The user's one decision is what to log the agent browser into. There is no allowlist to maintain, no per-site setup, no MCP server to wire.
- Only necessary structure. Two verbs and a read ladder, not twenty actions. The intelligence lives in the model.
- Robust and lasting. The browser is the persistent process and Ri is a thin client, so there is no daemon to leak or babysit.
- Powerful and evolvable. The two verbs are a stable contract, and new backends slot in behind them without changing what the agent sees.

## 2. The two verbs

The model never guesses selectors or coordinates. Read hands it a labeled menu of the page's elements with stable ids, and act consumes an id. Read feeds act.

### browser_read(url?, mode?, selector?, max_chars?)

Navigates if a url is given, then returns the page. Modes form a fallback ladder, tried in order for a plain read and selectable explicitly:

- `snapshot`: the accessibility tree with stable aria-ref ids. Compact, cheap, the default. Interactive and named elements come back as, for example, `- button "Submit" [ref=e12]`.
- `text`: readability-extracted article body plus scoped DOM text. This is the founding Medium job, since the tree is thin on a paywalled single-page app.
- `screenshot`: a set-of-marks image (numbered overlays on interactive elements) for canvas apps, closed shadow DOM, and anything the tree cannot express. The screenshot goes only to the agent's own vision call, never into the saved transcript.

After any navigation, read auto-attaches a fresh snapshot so the agent does not round-trip to re-read.

### browser_act(kind, ref?, text?, typing?, key?, values?, fn?, idempotency_key?)

Performs one interaction. Flat shape with a `kind` discriminator (no nested unions, which some model providers reject). `kind` is a short closed list: `click`, `type`, `press`, `hover`, `select`, `scroll`, `wait`, `upload`, `evaluate`, `back`, `forward`, `reload`. `ref` comes straight from the last read. Every act returns the resulting page state, so the agent always acts against what is currently on screen. Acts carry an idempotency key so a transport retry cannot submit a form twice.

Acts behave like a person at the keyboard (`src/lib/browser/act.ts`, added 2026-10-02 after the Medium writers box failed):

- `type` sends real key events, one character at a time, and replaces the field's text. Autocompletes, comboboxes and rich editors listen for key events, so a value set in one go (`typing: "fill"`) never makes them react. `fill` stays available and is the default above 1,000 characters, where typing key by key would be slow.
- After an act the page settles before the result is built (`settle.ts`): a floor long enough for a typical debounce after typing, then no pending request and no DOM change for a quiet window, capped at a few seconds. Suggestions that load after a debounce are in the result.
- The page state leads with what appeared since the agent's last look, found by diffing aria refs, which stay fixed per element for the life of the document (`snapshot.ts`). A suggestion list that just opened is listed first even when it is portaled to the end of the document. The snapshot covers the whole document from `<html>`, so a popover mounted outside `<body>` is still seen.
- On a big page (a settings page can be 150k characters and 3,000 refs), the page state is only what is new, what changed, and the region around the ref acted on, with a pointer to `browser_read` for the rest. After a navigation it is the whole page, capped like a read. Refs the agent already holds keep working either way.
- `evaluate` runs agent-written JS in the page. See section 6 for how it fits the trust model.

### Will the model know what to put in?

Yes, and reliably. Worked example, the agent profile is logged into your retailer account and you ask it to check an order:

1. `browser_read("https://shop.example/orders")` returns `- link "Order #4821" [ref=e5]` and the order list text.
2. `browser_act(kind: "click", ref: "e5")`. The result includes a fresh snapshot with the order detail and `- text "Ships Aug 24"`.
3. The agent reads the ship date and writes it back to you as a note or a chat reply.

The model picks from the elements read showed it, the `kind` enum is obvious, and it sees the result of every step. This is the same loop the frontier models already run in Playwright MCP and in OpenClaw, so it is a well-worn path, not an interface we have to teach.

Two operational actions round it out. `browser_open()` opens the agent browser headed so a human can log in. `browser_status()` reports what is running and carries the kill switch.

## 3. The browser is the sidecar

A browser is always its own process. The persistent, stateful thing is the browser itself (its cookies, its tabs), and Ri is a client that connects to it. This is how Playwright's connectOverCDP works, how chrome-devtools-mcp autoConnect works, and how OpenClaw drives a real Brave today.

So Ri does not own a browser daemon. The rule is connect-or-launch:

- If the agent browser is already open, attach to it and drive it. This is the attended, everyday case, and it is the one that feels good in daily use.
- If nothing is open (a 6am scheduled run with no window), launch the browser headless on the agent profile for the duration of the run, then close it.

Detecting an open browser is unambiguous because Ri owns the profile. Ri always launches the agent browser (from the Settings button, `ri browser open`, or an auto-launch inside a run), starting the chosen Chromium with remote debugging pointed at the agent profile dir. Chromium writes the live port into `<profile>/DevToolsActivePort` on startup. So the check is: read `DevToolsActivePort` in the profile dir, then probe `http://127.0.0.1:<port>/json/version`. A DevTools response means a browser is open and it is definitively ours, because the port came from our own profile dir. A missing file or no response means not running (or stale, so Ri cleans it up and launches fresh). Port collisions and dev-versus-prod confusion do not arise, because `.config` and `.work` are already isolated per data root, so each instance has its own profile dir and its own `DevToolsActivePort`.

The agent rarely opens or checks explicitly. `browser_read` and `browser_act` run connect-or-launch transparently, so the browser just appears when the agent reads or acts. It calls `browser_open` only when it needs a human to see the window and log in, and `browser_status` if it wants to confirm state first.

An already-open profile is usable through these same tools. `browser_tabs` lists
the existing tabs, selects one by index, or opens a new tab with the same login.
Callers on one profile share its active tab. Agents should use Ri's tools rather
than launching another browser or a Playwright persistent context on that
profile. A profile lock is not a reason to ask the person to close the browser.
This guidance is delivered in the chat instructions, the browser MCP server
instructions, the read/open/tabs/status/close tool descriptions, and the opening
of the shipped browser skill. Connection failures describe the automatic
recovery already attempted and direct the agent to diagnostics.

Recovery also accounts for a browser opened directly on a Ri profile, without
debugging enabled or a Ri pidfile. On macOS and Linux, before removing singleton
locks, Ri finds the main browser process using that exact executable and profile
path and stops it. Then it launches the profile with debugging enabled. This
one-time recovery restarts an unreachable browser automatically. A healthy open
browser is connected to in place, preserving its tabs. Recovery never clears the
lock while a matching process is still alive. The kill switch uses the same
profile lookup, so it can also stop an instance opened outside Ri.

Because Ri does not spawn or own the browser in the attended case, a dev hot-reload cannot orphan it and there is no zombie-process problem to manage. The only lifecycle logic is connect-or-launch, plus the single rule that a profile's data directory cannot be open twice at once (so a scheduled run reuses an already-open browser rather than fighting it for the lock).

Ri already ships this exact pattern for the Parakeet voice service (spawn on demand, reuse if warm, tear down on stop), so it is a known shape in the codebase, not a new concept.

## 4. One agent browser, logged in like any site

- Pick your flavor. `ri browser doctor` and a Settings dropdown list the installed Chromium-family browsers (Chrome, Brave, Edge, Chromium, plus the Playwright cache). The user picks one, it persists as `browserChromiumPath`. Brave and the rest drive by executable path. The default prefers a real installed browser over downloading Playwright's Chromium, and the download, if ever needed, is consented and lazy, never at install time.
- Log in like any website. There is no per-site login catalog. Working in an account includes signing in with credentials for that site and account, whether supplied by the user or available through a credential source they have given the agent access to, such as a 1Password vault. No separate login permission is needed. If credentials are missing or verification requires the user, open the agent browser headed so they can sign in with their password manager, exactly as in a normal browser. They do not need to share their credentials with the agent. Login-form testing can also proceed, including tests that do not need credentials.
- Login needs are conversational. When credentials are missing or verification requires the user, the agent says so in the thread or files a plain task. The user opens the browser and signs in, and the agent continues with that session. Nothing to maintain, no registry, no enumerated flows. This is the anti-rot loop.
- It is a dedicated identity, not your personal browser. The agent profile is separate from the browser you use daily. That, plus what you choose to log it into, is the security boundary (section 6).

## 5. Config and storage

Reuses Ri's existing two-tier split with almost no new infrastructure.

- Non-secret flags extend `AuthConfig` and land in `.config/config.json` at 0600 via `writeAuthConfig`: `browserEnabled`, `browserChromiumPath`, `browserHeadlessDefault`, `browserIdleCloseMs`.
- The agent profile (cookies, session) lives in `.config/browser/profiles/`, which is precious-local (not synced, not lost). This is a correction from an earlier draft that put it in `.work`, which is safe-to-delete scratch and would lose your logins.
- The pidfile, socket, and the regenerable read-spill live in `.work/browser/`.
- Any real secret (a cloud key, an extension pairing secret) uses a sealed store copying the integrations recipe (a 0600 key file, `aesGcmSecretBox`, atomic write plus file lock), never `config.json`.

Two path helpers get added beside the existing ones, `getBrowserProfilesDir()` under `.config` and `getBrowserWorkDir()` under `.work`.

## 6. Security is the login scope you curate

The security model is the one you would use for a human assistant. You decide which accounts it can touch by deciding what to log the agent browser into. The agent then acts freely within that scope. Ri does not cage the agent with origin allowlists, per-action approval prompts, or cross-origin taint. Those are the human-organization scaffolding Ri exists to remove, and the profile's login scope already bounds the blast radius.

What Ri keeps, because it adds safety without restricting the agent or creating rot:

- Oversight, not restriction. A lean audit trail (which pages, which acts, which downloads) that rides the existing execution and transcript UI, and a kill switch that closes the agent browser and stops everything. These let you see and stop, they never block a capability.
- A silent floor. An agent can't open Ri itself or a cloud metadata endpoint, which hands out keys. Until December 2026 localhost and private addresses were refused as well. That stopped agents from looking at what they were building, which is one of the best uses of a browser, and stopped little: they already run commands on the same computer. A page from the web still can't have an agent's script call them.

The one honest caveat, stated so it is a knowing choice. The risk login scope does not cover is prompt injection acting within the scope. A malicious page the agent reads could try to make it act in an account the profile is logged into. The mitigation lives in your framework, it is proportional to what you log in and give write power to. A profile with a Medium subscription and a burner account is low stakes. A profile with your primary email and send access is high stakes. The real knob is which accounts you hand the agent, and the audit trail and kill switch are there to see and stop anything that goes wrong. For the day you do log in something sensitive, an opt-in "ask before acting on this site" seatbelt, off by default, is the planned follow-up. It is not built yet. It would cover every act on that site (not one kind of act), through an approval card in chat like integration writes, and keep its per-profile site list in a file under `.config/browser/`. Until then, the way to keep an agent off a site is to not log its browser in, or to turn its browser off.

### Evaluate follows the same model

`evaluate` (agent-written JS in the page) runs for every caller, on any page, with whatever the profile is signed into. It used to be restricted to trusted local callers. That gate was removed on 2026-10-02, after a per-site trusted list with approval cards was considered and rejected, for these reasons:

- Clicks and typing can already change an account's email, add an admin, or export data. Evaluate is a faster route to the same places, not a new place.
- The risk exists only where a login exists. On a site the profile is not signed into, a script can do nothing the page's own scripts couldn't.
- The gate was never a wall. On the home, `ri agent browser_act` from an agent's shell runs as a trusted local caller, so any agent with a shell could already evaluate anywhere. The gate only blocked well-behaved agents.
- It is the integration rule again: connecting an account is the user saying act there.
- Each agent browses its own profile (`ws-<workspaceId>`). Since December 2026 that's its own tabs in the person's browser, unless they put it on another of their profiles, so login scope is what the person signs in to here (docs/shared-home-browser.md, "One browser for everyone").

What evaluate adds is held by guards that block nothing a legitimate script needs (`src/lib/browser/evaluate.ts`):

- **HttpOnly cookies stay HttpOnly.** Some sites need a cookie echoed into a header (Medium's `xsrf` as `x-xsrf-token`), and page JS can't read it. The script writes `{{cookie:<name>}}` in a request header or body, and Ri fills it as the request leaves the browser. It fills only for a request to the tab's own origin, only with a cookie the browser would send to that URL anyway, and the value never enters page JS, the result, the model, the transcript or the audit. A placeholder sent to another origin goes out as written. A value a site echoes back is scrubbed from the result. Passing cookie values into the script as arguments was rejected, because agent-written code could then return the value or send it anywhere.
- **The floor covers the script's requests.** From just before the script until the act settles, requests to Ri and metadata endpoints are refused, and on a page from the web those to localhost and private addresses too (`isRequestAllowed` in `confine.ts`). A service worker is bypassed for that window, so it cannot answer the tab's requests out of the guard's sight.
- **The whole script is audited.** Each evaluate records the profile, the chat that called (the browser MCP carries the session's signed credential), the origin, the script (stored whole under `.config/browser/audit/scripts/<sha256>.js`), the result size, which placeholders were filled, and any error.
- **Large results are capped** and spilled to a file, like a read.

## 7. Fresh eyes: is this enough to act autonomously and replace the user's work?

The two verbs plus auto-snapshot are the right, sufficient core for reading and acting, and the model drives them fluently. But being a real asset that replaces browser work needs three more things, and they are mostly about composing with Ri's existing spine rather than adding browser surface.

1. File transfer, the highest-value addition. A person's real browser work is full of files. Download an invoice, a receipt, a report, a boarding pass. Upload a resume, a document, an image. Ri is a notes app with a first-class attachment system, so this is exactly where browser work becomes durable Ri artifacts. It fits the two verbs without a third:
   - Upload is an act kind. `browser_act(kind: "upload", ref, attachment_id)` sets a file input from a Ri attachment.
   - Download is a session behavior. When an act triggers a download, the browser layer captures the file straight into Ri's attachment store and returns the attachment id, so "download my invoice and file it" ends with a real attachment on a note. This is a small addition and it is what turns browsing into productive output.
2. Graceful handback, so autonomy never dead-ends. When the agent hits a wall it cannot pass on its own (missing credentials, a 2FA prompt only the user can complete, a CAPTCHA it cannot complete through normal browser controls, a hard site block, or a genuinely ambiguous choice), it must recognize it, stop cleanly, and hand back to the human, rather than looping or failing silently. A detected login or challenge alone is not a reason to stop. The handback lands where the human will see it: a message in the active chat thread when the run is attended, or a message in the cron or trigger run's own chat when it is unattended. This is behavior plus read surfacing "this looks like a login or challenge wall," not a new verb, and it is essential for unattended runs to be trustworthy.
3. Composition with the spine it already has. Autonomy is not a special browser mode, it is Ri's existing agent loop running the two verbs inside an execution or a trigger. So the browser plugs into what Ri already owns: triggers and async agents for unattended runs, memory and skills so a recurring browser task (the weekly "check X and summarize") gets faster and more reliable over time, and tasks and chat for asking and reporting back. The browser adds reach. The spine provides the autonomy.

Deliberately deferred, because the core covers most jobs and the model is capable: multiple tabs and parallel browsing (the agent can navigate serially today), a distinct structured-extraction verb (the model structures data from a scoped read), and a delegate-the-whole-goal operator (a later opt-in escape hatch, not the default, because primitives the model drives are more auditable and controllable).

With file transfer and graceful handback added to the two verbs, and the whole thing composed with triggers, memory, and tasks, the agent can genuinely take over the recurring, mechanical browser work a person would rather not do. Read and file articles and documents, pull receipts and invoices into notes, check statuses, fill and submit routine forms, and post or reply on accounts you have chosen to entrust to it, on a schedule, reporting back and asking when it is stuck.

## 8. What OpenClaw and Hermes taught us

Where both converge, treat it as settled and adopt it: a native tool rather than MCP for the inward capability, the accessibility tree as the page model, CDP as transport, and a dedicated profile with persistent sessions. Working in an account includes signing in with available credentials, without separate login permission. Hand sign-in back when credentials are missing or verification requires the user. Try challenges through normal browser controls and hand back when the agent cannot complete them or the site reports a hard block.

Kept from OpenClaw: the accessibility tree with self-resolving refs, the "latency is round-trips" discipline of auto-attaching a snapshot after navigation, and the flat tool schema. Dropped from OpenClaw: the twenty-verb surface, the multi-node gateway machinery, and SSRF as the security spine.

Kept from Hermes: operational hygiene, a lean version of session cleanup and secret redaction. Dropped from Hermes: the multi-vendor cloud registry with billing, the high-level browse-agent as the default, and the general mass of a hosted product.

What neither nailed, and where Ri wins: a genuinely simple log-in-once experience with no operator setup, and a security model that is one human decision (what to log in) rather than a machine of restrictions.

## 9. Build plan

Phase 1, the core, runs on this Mac.

- `src/lib/browser/`: the CDP client (connect-or-launch), the read ladder (snapshot via aria-snapshot, text via a readability pass, screenshot via set-of-marks), the flat act dispatch with idempotency keys, and Chromium-flavor detection.
- `src/lib/actions/registry.ts`: `browser_read`, `browser_act`, `browser_open`, `browser_status` as defineAction actions (Zod raw shapes, snake_case, ActionError codes, ctx.remote branching, auto-attached page state).
- `src/cli/commands/browser.ts` plus a check appended to `doctor.ts`: login, status, doctor, stop.
- `src/lib/config/paths.ts`: `getBrowserProfilesDir()` and `getBrowserWorkDir()`.
- Config fields on `AuthConfig`, and a Settings panel with the browser picker and the "open agent browser" button.
- Proof: log into Medium once, then a scheduled read returns the member-only body headless, and an interactive act loop (read, click, read) works on a logged-in account.

Phase 1.5, productive autonomy.

- Upload act kind wired to Ri attachments, and download capture into the attachment store.
- Graceful handback: login and challenge detection that files a needs-attention item into the stream and ends the run cleanly.
- The audit trail surfaced in the execution and transcript UI, and the kill switch.

Later, opt-in adapters behind the same two verbs.

- A single optional cloud backend for headless scale or stealth scraping, Steel preferred for being open source and self-hostable, never carrying the user's real cookies.
- An extension relay into the user's real all-sites browser, interactive-only, loud consent.
- A delegate-the-whole-goal operator for the genuinely long transactional tail.
- The per-site "ask before acting" seatbelt, and on macOS an optional cookie import so even the one-time login can be skipped for sites already signed into.

## 10. Open questions

- Which readability engine survives Medium's overlay and lazy body best. Decide with a real-site smoke in phase 1.
- Whether a scheduled run reuses an already-open browser or clones the profile to sidestep the single-lock rule.
- Whether download capture defaults to attaching everything or only when the task asked for a file.

---

Anchors verified against the current tree: `defineAction` at `types.ts:57`, `ctx.remote` at `registry.ts:346`, `writeAuthConfig` at `auth/config-file.ts:73`, the SecretBox recipe in `integrations/runtime.ts`, and the `.config` versus `.work` split in `config/paths.ts`. No Playwright or readability dependency exists yet, both are new.
