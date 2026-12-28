# Coordinator on the harness

Connected Teams use the same content action registry and public action names. A personal session discovers authorized Homes with `list_homes` and supplies `target_home_id` to content operations when addressing another Home. The server uses the existing member connection, without another MCP key or member. Reads remain canonical reads and do not create personal references. Explicit destination, revision guards, retry receipts and member attribution apply equally to this route and external Team MCP. Personal external content keys keep their original narrower scope. `list_homes` advertises only what each team server says it serves (`team.nativeOperations`), so an older server never claims a newer operation such as `create_area`, and a call to one is refused with no personal write.

Team-owned chats use the ordinary execution queue, local runner and native binding on the Team Home's server. Their signed session surface calls Team operations under the live requesting member, without opening a personal Home database. The Home authorizes before dispatch. Session and agent credentials cannot answer questions or approve permissions. Native MCP and shell CLI transports share the same action implementation. See [the unified contract](unified-home-experience.md), [testing](team-testing.md) and [deferred isolation](team-isolation.md). Personal-only app capabilities remain unavailable in Team app tools.

The dashboard chat is a real harness session (Claude Code, Codex, …) with
cwd = the app data root and the home HTTP MCP attached: one typed
tool per registry action (`mcp__ri_home__create_task`, …).

There used to be a second surface, chosen by `user_state.coordinatorMode`
through a Skills / MCP switch in the Chat tab and in Settings. Skills mode
(`harness_skills`) ran the same session with no MCP attached and taught it to
act through the CLI (`<cli> agent <action>`). It was retired on 2026-10-05,
since MCP is the surface the app is built around, and the switch, its
resolver (`src/lib/actions/mode.ts`) and the CLI brief went with it. The
column stays (no migration) but nothing reads or writes it, so a home that
had chosen Skills runs on MCP. The older Classic chat (`legacy`, a hand-rolled
streamText agent behind `/api/chat`) was retired before that, in 3dd6586.
The `ri agent` CLI itself stays: executions, scripts and you still use it.

## How a harness coordinator session works

1. The Chat tab ensures a persistent `type='coordinator'`
   chat session via `GET /api/coordinator-chat` (created on the user's
   default harness, stored as `chat_sessions.harness`). "New" archives it
   and starts fresh (`POST /api/coordinator-chat`). This is the app's main
   chat: a coordinator chat with no workspace. Each agent has its own
   main chat too (see [Agent main chats](#agent-main-chats)), and both are
   served by one helper, `src/lib/sessions/main-chat.ts`, keyed by workspace
   id or null (`listMainChats`), so neither ever picks up the other.
2. Sends go through the normal sessions API (`POST /api/sessions/:id/messages`)
   into `executor.dispatch` — the same adapter executions use.
3. `resolveCwd` resolves sessions without a workspace to the **app data root**
   (`~/ri`, `~/ri-dev` in dev). This is also what un-broke scheduled
   `targetKind='coordinator'` fires, which previously threw
   `Session has no resolvable cwd`.
4. Before spawn, `ensureHarnessSession` installs the **surface**
   (`src/lib/coordinator/harness-surface.ts`):
   - `AGENTS.md` at the data root — the role brief (domain model,
     entity-marker syntax, conventions, mode-specific tool guidance), read
     by every harness. Content sits inside `<!-- ri:managed -->` markers;
     user edits outside the markers survive regeneration.
   - No `CLAUDE.md` by default. Claude Code reads `AGENTS.md` since
     2.1.277, but only where the folder has no `CLAUDE.md` (a `CLAUDE.md`,
     a `CLAUDE.local.md`, or one in a parent folder hides it completely),
     and not yet on Bedrock, Vertex or Foundry. So `CLAUDE.md` is only
     ever a one-line `@AGENTS.md` pointer in the managed region (agentex
     ≥0.0.38 `installInstructions` with `includeNativeFiles`), written
     when the installed Claude predates 2.1.277, runs on a third-party API
     provider, or can't be probed (`src/lib/coordinator/claude-agents-md.ts`,
     memoized ten minutes).
     A `CLAUDE.md` holding only our region is removed once it isn't
     needed. One the user wrote keeps their content and gains the pointer
     on top.
   - Never a `GEMINI.md`. Antigravity reads `AGENTS.md` here on its own,
     but its native file is a full copy rather than a pointer, so it is
     deliberately left out of `installInstructions`' runtimes (a test
     checks no `GEMINI.md` appears even with the Claude pointer on).
   - The skills-mode CLI command **bakes the data root inline**
     (`RI_ROOT='…' pnpm --silent --dir <repo> cli:dev` in dev,
     `RI_ROOT='…' ri` in prod). The harness's Bash tool starts a fresh
     shell from the user's profile — server env does NOT reach CLI
     subprocesses, and without the inline root a skills-mode write lands in
     the default (prod) brain. Caught live by the level-4 smoke.
5. Per-session config (`coordinatorSessionConfig`) — typed agentex ≥0.0.20
   `ProviderConfig` fields, not raw argv. Claude and qualified Codex CLI
   versions support configured MCP isolation. Claude-style file-tool deny
   rules remain a separate capability, enforced by Claude:
   - both harness modes: `disallowedTools: ['Write','Edit','NotebookEdit']`
     (writes must flow through actions — the markdown mirror is one-way and
     direct edits bypass embeddings/mirror/attachment invariants) and
     `strictMcpConfig` (the session sees exactly the MCP surface we
     attach; a stray `.mcp.json` or user-level servers can't leak in).
   - `harness_mcp`: `mcpServers: [{ type: 'http', url, headers }]` — the
     home MCP URL + local bearer token. agentex stages the config
     as a 0600 temp file and passes `--mcp-config` itself; the host-staged
     `tmp/orchestrator-mcp.json` is gone (install removes stale copies —
     they carry a token).
6. Events stream through the existing pipeline (agentex `StreamEvent` →
   `chat_events` → SSE). MCP tool calls render through the same
   `tool-display.ts` humanization the execution view uses; `[[task:id]]`-style
   markers in agent prose render as interactive chips (`EntityAwareText`,
   wired into agent rows in `execution-event.tsx`).

## The coordinator's name

The user names the app's main chat (its first-run conversation,
`docs/main-chat-onboarding.md`, then Settings → Profile, "Your assistant", or
the pencil on the rail's home row, all one editor that also sets its look:
an emoji on a color, a picture, or art made in the app). It's stored on
`user_state.coordinatorName`, null until they pick one, and every reader
resolves it through `resolveCoordinatorName` (`src/lib/coordinator/name.ts`):
null or blank is `APP_NAME`, so a home that never chose follows the product
default. A typed name is stored folded to one line (it's written into the
brief, where a line break would start a new instruction) and capped at 40
characters by `PATCH /api/user-state`.

- **Where it shows.** The top of the rail (the home link, just its face
  when the rail is collapsed, as on tablets), the main chat's header and empty-chat
  intro, and the "From …" chip on messages it sends into executions. Its face
  (`CoordinatorMark`) is its picture, else its emoji on its color, else the
  Ri mark for the default name, else its initial.
- **Where it lands for the model.** `renderCoordinatorBrief` leads with it
  ("You are Atlas, Ri's coordinator", or just "Ri's coordinator" for the
  default) and says the user calls it that. The brief is reinstalled before
  every spawn, and a rename recycles the app's main chat
  (`recycleAppMainChats`, now if idle, else when the turn ends), so the next
  reply comes from a process that knows the new name. Messages it sends to
  executions are labeled with it too (`describeSender`), again only once it
  differs from the default.
- **Not on the agent surface.** `update_user_state` exposes focus fields
  only, and the name is an app setting, so the coordinator can't rename
  itself. It tells the user where to.

## Chat naming + history

- **Titles are list affordances, and only intent-stable threads get them.**
  Work and content chats use `deriveAndSetSessionLabel` after the first
  accepted send. The runner reuses a native title, asks the harness's native
  generator when available, then falls back to Ri's own generator. Coordinator chats
  are relationship-shaped: they carry **no title while live** (the messages
  route skips derivation for `type='coordinator'`), render in History as
  time + last-user-message snippet, and get a **retrospective summary at
  archive time** (`deriveRetrospectiveLabel` — samples the opening message
  plus recent exchanges, fired from the new-chat/resume archive sites,
  with failure leaving the snippet). Re-archiving a resumed thread asks
  for a fresh summary. User renames and clears are retained, with a stored
  revision protecting them from late suggestions. Agentex exposes native
  title metadata and controls, and Ri owns the prompt, model and naming policy.
  Details and native synchronization rules: [Chat naming](background-ai.md#chat-naming).
- The **History** menu in the chat mode bar lists interactive coordinator
  chats (`GET /api/coordinator-chat/history`; scheduled-fire chats excluded).
  Picking one resumes it (`POST /api/coordinator-chat/resume`): the current
  chat is archived, the target flips active, and the harness restores full
  conversation context via its persisted `externalSessionId` on the next
  send. Resumed chats run under the *current* mode's flags regardless of the
  mode they started in.

## Mode semantics

- Switching into a harness mode always starts a **new session** — the flags
  above are read at process spawn, so a fresh process is the clean cut.
- Scheduled coordinator fires are harness sessions like the chat, and
  resolve the mode the same way: unset or `legacy` runs on the MCP surface
  (`resolveCoordinatorMode` in `src/lib/actions/mode.ts`).
- Permission mode defaults to `bypass` (matches executions). The
  `--disallowed-tools` guard holds even in bypass.

## Execution oversight

For work whose outcome should return automatically, use the durable
coordination tools described in [Agent coordination](agent-coordination.md).
`get_session_context` supplies stable agent addresses, `message_agent` with `response: "required"` consults
an existing chat, and `delegate_work` starts a visible execution with a
return path. Completion and blocked-state updates resume the requesting
chat through a durable outbox. Executions receive a focused native
coordination MCP surface and retain the signed CLI fallback.

The coordinator can watch and steer executions (both harness modes; legacy
is frozen and doesn't get these):

- `list_executions` — rail view across workspaces with live `running` /
  `awaitingInput` flags, summed over each execution's open tabs as the app
  does (`rollUpChat`). `openSessionId` is the tab behind them.
- `get_session_messages` — condensed transcript tail (`session-oversight.ts`
  drops noise, one-lines tool calls, truncates content) + pending-prompt
  detail derived from the event log.
- `message_agent`: message an existing chat by stable agent address or
  `session:<chat id>`. `response` must be `required` (automatic returned
  outcome) or `none` (delivery only). `request_id` deduplicates unchanged
  intent. Both modes run through the server's messages operation.
- `delegate_work`: create a chat in `workspace_id` and deliver a complete
  `prompt`, with a required `request_id`. Worktree, device, model, permission
  and task-link rules still apply. The durable request tracks the work and
  returns its outcome automatically. The launch primitive is an ordinary
  internal operation, without a second agent-facing tool.
- `archive_execution` — close out through the server's archive route. A
  dirty worktree fails with `conflict` and a `force` suggestion. The briefs
  say to call it only when the user asks, since every returned result has
  its own Archive chat button.
- `update_workspace` — an agent's name, emoji, area, purpose and standing
  instructions. Integration scopes and the browser widen what the agent can
  reach, so they need the trusted local CLI (`ctx.remote === false`). The
  folder, scripts and files-to-copy stay in the app.
- `get_pending_input` / `answer_pending_input` — fetch and resolve the
  permission/question prompts a session is blocked on, in the server (the
  resolvers are in-memory server state, so a CLI call is passed to the
  server's action route). This matters because a blocked turn never sees
  queued messages — answering is the only way to unblock. An agent can
  answer questions and deny permissions, but only a person approves a
  permission: an agent's approval is refused at home and again by the runner
  holding the prompt (`answerRefusal`, docs/homes-build.md P2.6).

Process-ownership rule (`src/lib/actions/server-client.ts`): the server
process owns every harness subprocess, the running set, and pending-input
resolvers. Registry handlers run in-server (MCP) *or* in a short-lived CLI
process (`ri agent`, from an execution or a terminal) — so DB reads go direct, while live flags and sends go
over the server's HTTP API with the local token. When the server is
unreachable, live flags degrade to unknown (and sends fail with a clear
error) rather than lying.

**Caller identity.** Every harness session is spawned with a credential,
`<chatSessionId>.<HMAC-SHA256(localToken, "ri-session:<id>")>`
(`src/lib/actions/session-credential.ts`). MCP sessions send it as the
`x-ri-session` header on their home MCP config, and every session's
env carries it as `RI_SESSION_CREDENTIAL` for any `ri agent` call it makes. The
MCP route and the CLI resolve it to `ctx.actor`. A bare id, a forged
signature or a credential for a deleted chat resolves to no actor, which is
what a human at the CLI gets. This is identity, not authorization:
`ctx.remote` still decides what a transport may do.

**Provenance.** `message_agent` and `delegate_work` pass the
caller's credential to the messages route, which verifies it, stores the
sender on the event (`chat_events.sender_session_id`, a soft reference), and
hands the receiving harness the message behind a one-line label such as
`[Message from the "ri" agent's main chat, sent on the user's behalf]`
(`src/lib/sessions/sender.ts`). The stored text stays as sent, and
`get_session_messages` marks those rows with `sentBy`. Sending to your own
session is refused at both layers.

Scheduled oversight comes free: coordinator-target triggers fire with this
same surface, so "every morning, check executions and nudge stalled ones" is
just a `create_trigger` with `target_kind=coordinator` — which the
coordinator itself can create on request.

## Agent main chats

An agent (a workspace, in code) has its own main chat that coordinates its
work (docs/agents-view-spec.md). It is a coordinator chat with the
workspace set and no execution:

- **Routes.** `GET /api/workspaces/:id/chat` (ensure), `POST .../chat/new`,
  `GET .../chat/history`, `POST .../chat/resume`. Same shapes as the app's
  main chat. Resume refuses another scope's chat. An archived agent keeps
  its chat and history but never starts or resumes one.
- **Where it runs.** `resolveCwd` puts it in the agent's folder, git or not.
  That is the one exception to "a git workspace without a worktree gets no
  cwd".
- **Nothing is written into the folder**, whatever the coordinator mode.
  `prepareAgentMainChatSpawn` (`src/lib/executor/agent-main-chat.ts`) sends
  the brief (`renderAgentMainChatBrief`) and the agent's reference folders
  through the session instructions file under the work dir, and attaches
  the home MCP over the session config. Codex would symlink
  `skillDirs` into the folder, so it gets none. Antigravity reads the
  instructions file and sends it ahead of the chat's first message (its
  `skillDirs` go in a temporary folder added with `--add-dir`, never the
  folder, since agentex 0.0.46).
  Cursor and OpenCode drop session instructions, so the brief rides each
  message the chat sends.
- **Scope.** The same as its executions: its integration scopes (when the
  harness isolates MCP), the agent browser on the isolated `ws-<id>`
  profile, and its reference folders.
- **A coordinator, not a worker.** The main chat runs for days, so its
  context is the scarce resource: once it is summarized, it loses track of
  what is running and what was decided. The brief draws the line by how
  much reading or work a job takes, not by whether it is code. The chat
  itself coordinates (reads transcripts, writes briefs, answers about work
  in progress, steers, closes out), does quick lookups of a handful of tool
  calls, including the reading a good brief needs, and answers from its own
  conversation. Everything else starts an execution with `delegate_work`:
  building, fixing or changing files, research, investigation, debugging, a
  doc or report, anything that reads more than a few files or web pages or
  runs more than a couple of minutes, and anything the user would want to
  watch, steer or come back to. A research brief asks for a short report of
  conclusions and evidence, no file changes unless asked, and no installs
  unless the work needs them. Once it delegates, the chat waits for the
  outcome and relays it instead of doing the work too. Project context and
  decisions can be requested in an existing agent main chat, where those
  conversations remain visible. The app's main chat follows the same rule
  for building: building in an agent starts an execution there, never a
  message to that agent's main chat. This is prompt-level, since
  `message_agent` may still reach any session.
- **The git rule.** In a git agent the file-editing tools are denied and the
  brief sends every change, and any reading wider than a quick question or a
  brief needs, through `delegate_work`, because the checkout is what every
  execution's worktree branches from. Only Claude enforces
  the tool filter, so elsewhere it is prompt-only and the adapter logs it. A
  non-git agent has no guard, and its brief edits a file directly only when
  the user asks for that edit in the chat.
- **Recycling.** Session config is fixed at spawn. Instructions, browser,
  folder, integration-scope and reference-folder edits recycle the agent's
  executions and main chat, and name and purpose edits recycle only the
  main chat. A session mid-turn is recycled when the turn ends
  (`recycleWhenIdle`), so a chat editing its own agent never cuts itself
  off. The brief is rendered at every spawn, so a change to its code reaches
  an existing main chat the next time it spawns on a server running that
  code. Claude and Codex read it again when they resume, and Cursor and
  OpenCode carry it with each message. Antigravity reads it only when a
  conversation starts, so it reaches the next new chat there.
- **Where it doesn't show.** Not in Needs Review (interactive orchestration
  chats never are), not in the rail or the agent's execution list (both
  list executions), not in session search.

## Stream triage

The coordinator owns the capture inbox (`list_stream` → `promote_stream` /
`dismiss_stream`, plus `create_stream_item` to file ambiguous captures INTO
it). `promote_stream` is the one compound action in the registry: it creates
the task/note AND stamps the stream row's promotion links
(`promotedToType/Id/At`) in a single call — same two steps the stream UI
does client-side, but atomic from the agent's perspective. Raw text and
attachments carry into the created entity; the agent's job is shaping the
title (imperative for tasks), not rewriting the user's words. Dismissals are
attributed (`dismissedBy: 'agent'`) and items stay searchable — triage, not
deletion. "Triage my stream every morning" is a one-line
`target_kind=coordinator` schedule.

## The registry is the contract

Both harness modes act through `src/lib/actions/registry.ts` — the CLI
and the MCP are generated from it. The legacy chat agent's whole surface now
exists there: tasks, notes (`update_note` included), stream triage, areas,
deck (`get_deck`, `update_deck`, `regenerate_deck` — direct pipeline call,
no HTTP hop), `search` (hybrid; degrades to FTS without `OPENAI_API_KEY`),
and user state. Archive-over-delete is intentional: there are no delete
actions.

## Old names

Until 2026-11 this role was called the orchestrator, and the word covered
three things. They now have three names: **Ri's actions** (the `ri_home` MCP
server at `/api/home/`, "Ri:" on a tool row), **coordination** (messages
between chats, the `coordination` server) and the **coordinator** (a main
chat's role: the `coordinator` chat type, address and schedule target).
"Orchestrator" read as pulling strings behind the scenes, and in Ri the
person is in charge, so the role is a coordinator. People still see "main
chat".

The old names keep working, all in `src/lib/coordinator/legacy-names.ts`:

- An action given `target: "orchestrator"`, `targetKind: "orchestrator"` or
  (for `search_sessions`) `type: "orchestration"` runs with the current name
  (`withCurrentNames`, applied in `runAction`).
- `/api/orchestrator/*` serves the same handlers as `/api/home/*`
  (`src/app/api/orchestrator/`), and the proxy and session scopes read it as
  the new path (`currentHomeApiPath`). Other agents' settings, sessions
  started before an update and devices on an older release use it.
- A client that signed in with OAuth at `/api/orchestrator/mcp` keeps that
  URL as its resource: its 401 challenge, protected resource metadata and
  authorize request all name the address it uses.
- A device or CLI that reaches a home on an older release falls back to the
  old path (`fetchHomeApi`).
- An import from a home that hasn't updated maps its `orchestration` chats
  (`currentChatType`).
- Old transcripts' `mcp__orchestrator__*` tool rows show as "Ri:" too.

Migration `0041_coordinator-rename` renamed the `user_state.orchestrator_*`
columns, dropped the retired `orchestrator_mode`, and rewrote the stored
`orchestrator`/`orchestration` values in `triggers`, `chat_sessions` and the
two coordination tables. Value-only updates, so rowids and search indexes
are untouched.

## Known gaps (v1)

- **No typewriter streaming** — harness events land at block granularity.
  agentex ≥0.0.20 supports it natively (`includePartialMessages` →
  `assistant_delta`/`thinking_delta` events, purely additive — the
  consolidated `assistant` event still fires with a matching `messageId`);
  the remaining work is ours: forward deltas through `chat_events`-less SSE
  and reconcile in the chat UI. Streaming won't fill empty thinking rows:
  current Claude and Codex models return no reasoning text at all. Claude's
  progress updates do stream, as `assistant_delta` with
  `phase: "commentary"` (see `docs/agentex-thinking-capture-spec.md`).
- **Codex**: Agent Ex supports attached configured MCP servers on new and
  resumed threads. Ri qualifies CLI 0.160.0 or newer before exposing scoped
  Connectors, the browser, and execution coordination tools. Configured MCP
  isolation does not imply enforcement of Claude's file-tool deny rules.
  See [Agent coordination](agent-coordination.md) for the current contract.
- **Attachments**: the brief teaches the session to `Read`
  `attachments/<name>` (in the home dir) when a message carries `[[file:…]]` markers —
  works for text/images the harness can read natively; no extract-text
  pipeline (docx etc.) on this path yet.
- **Quick actions** ("What's next?" etc.) went with the Classic chat. The
  harness chat has none yet.
- ~~`agentex@0.0.19`: `ProviderConfig.mcpServers` generates a `--mcp-server`
  flag that doesn't exist in Claude Code ≥2.1.x~~ — fixed upstream in
  0.0.20 (we wrote the spec: `docs/agentex-mcp-and-controls-spec.md`).
  MCP attachment now goes through typed `mcpServers`; `extraArgs` is down
  to the permission-mode flag.

## Files

- `src/lib/coordinator/harness-surface.ts` — surface install, brief
  rendering, typed per-session config (`coordinatorSessionConfig`,
  `homeMcpServer`) (+ tests in `harness-surface.test.ts`)
- `src/lib/config/agents-md-template.ts` — managed markers + base brief
- `src/lib/coordinator/claude-agents-md.ts` — whether the installed Claude
  Code needs the `@AGENTS.md` pointer in `CLAUDE.md` (+ tests)
- `src/lib/executor/adapter.ts` — cwd fallback, coordinator branch in
  `ensureHarnessSession`, `recycleWhenIdle`
- `src/lib/executor/agent-main-chat.ts` — an agent main chat's spawn
- `src/lib/sessions/main-chat.ts` — ensure/new/history/resume for any main
  chat; `src/app/api/coordinator-chat/*` and
  `src/app/api/workspaces/[id]/chat/*` wrap it
- `src/lib/actions/session-credential.ts` — caller identity
- `src/lib/sessions/sender.ts` — the sender label
- `src/components/chat/harness-chat.tsx` — the harness chat column
- `src/components/dashboard/content-panel.tsx` — the Chat tab's header (`ChatHeaderBar`)
- `skills/tasks-notes/SKILL.md` — bundled skill (CLI/MCP conventions)
