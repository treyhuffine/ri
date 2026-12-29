# Background AI through the subscription harness

Every server-side background AI call runs through the user's default
subscription harness (Claude Code, Codex, ...) — the same runtime the
coordinator chat, document chat, and executions already use. No background
feature bills a model API key. **Embeddings** (`src/lib/embeddings/`) are
the one AI call that doesn't go through a harness, since no subscription
offers them: they run on the computer, with a local model the Home downloads
itself, or through a service (OpenAI, Gemini, Voyage, Jina, Mistral) or other
OpenAI-compatible provider the person chose in Settings, Search, with their
own key (docs/search.md). Search uses keywords until one is ready.

This replaced the API-key era where deck generation, the stream urgency
lane, image-capture extraction, and the NL MCP inner agent each called
`openai(MODEL_STANDARD || 'gpt-5.4-mini')` directly.

## Chat naming

Ri owns when a chat gets named, the context, display rules, and the fallback
prompt/model. Agentex 0.0.45 provides the native-first `generateTitle` helper
with an explicit host-supplied fallback. The library supplies no naming prompt
or model and does not persist suggestions.

The fallback uses the device-local execution half of the one-shot helper
(`src/lib/harness/one-shot-runtime.ts`). The home supplies the naming prompt,
harness and model, so a connected runner never reads the home's database to
resolve those choices. The native request and fallback each have a 30-second
budget within a 70-second overall deadline, including metadata reads and cleanup.

- Work and content chats request a title after their first send is accepted.
  Their runner first reuses an existing native title, then invokes native
  generation if available, then uses Ri's callback. Claude uses
  `generate_session_title` with `persist: false`. Codex exposes native title
  reads/writes but no native generator, so Ri's callback supplies generation.
- Main chats remain unlabeled while live. Archive requests a fresh retrospective
  suggestion without reusing the initial native name. Manual names are retained.
  A closed Claude chat uses a short-lived native control session without
  resuming the archived work. That session supplies no custom generation prompt
  and is closed after the naming request.
- A title suggestion carries the revision captured when it was requested.
  `setGeneratedChatSessionLabel` accepts it only while that revision and title
  ownership still match. Every explicit rename or clear increments the revision
  and marks the name manual, so a late result cannot overwrite it. Legacy
  nonempty labels are treated conservatively as manually chosen.
- User renames remain Ri operations. Native synchronization uses `setTitle`,
  never direct writes to harness files or databases. Active sessions sync at
  once. Inactive sessions sync their current Ri name when next started/resumed.
  Automatic names first check for a rename made in the native client while
  offline. Existing native names are adopted without rewriting them. Clearing
  a Ri name remains a local choice when the native setter accepts only nonempty names.
  Native writes are serialized, and an older revision cannot follow a newer one.
- Connected devices receive durable `generate_title` and `set_title` commands.
  Generation runs in the background on the session's device and reports a
  journaled suggestion. The home applies the same revision guard. Naming does
  not block chat sends or the worker's command queue.
- Native title notifications are metadata, not transcript rows. A dedicated
  realtime title event refreshes the chat and rail. Explicit manual names and
  active main-chat naming policy take priority over those notifications.
- Initial generation failure uses truncation. Retrospective failure keeps the
  existing name/snippet. Unsupported or failed native generation calls the
  supplied Ri fallback. Cancellation never starts fallback work.

The execution's header title remains separate from its per-chat title. It is
seeded once, and its own revision preserves later header renames and clears.

### Until the title arrives

A title takes seconds, and up to the 70-second deadline. From the send until
then, every place that shows a chat's title shows its first message there:
muted, one line, cut at 60 characters with an ellipsis. The title replaces it
by arriving.

- **Nothing is stored.** `label` stays null, so the title still lands on an
  untouched chat. Reads that carry a chat's row add `standInTitle`, worked out
  from the first message the chat holds (`getStandInTitle` in `queries.ts`),
  only for a chat with no title. It looks at the first 30 events through the
  `(session_id, created_at)` index. Main chats have none, since they stay
  unlabeled on purpose.
- **It's the person's words, on Ri's own screens.** `messageRequest`
  (`src/lib/sessions/chat-message.ts`) drops the lines Ri adds for the agent
  around a message from another chat or a schedule, by the same rule the
  transcript reads messages with. It isn't the chat's name, so it stays out of
  `list_workspace_sessions` and out of the desktop menu, whose contract is
  that no message text crosses it.
- **One rule for what to show.** `chatTitle` (`src/lib/sessions/chat-title.ts`)
  returns the text, its kind (`title`, `standIn` or `untitled`) and whether a
  title is on its way. Every header, tab, list and link takes its words from
  it and its look from `placeholderTitleClass`. Italics are only for the word
  Untitled. A tab asks for its own title (`own`), the rest for the chat's.
  Until the chat has one, that's its first tab's message, which its other tabs
  carry as `chatStandIn`, so opening a blank tab doesn't change the header.
- **It shows on the click.** `showStandInTitle` (`src/lib/query/stand-in-title.ts`)
  writes the same words into the cached chat, lists and tabs as the message is
  sent, from the launcher, the composer or Retry. A list the home read before
  it saved the message comes back without them, so each read goes through
  `keepStandInTitles`. A send that failed takes its own words back.
- **It can't be renamed while a title is coming.** The title is
  `aria-disabled` and says why on hover, and Rename in the menu is disabled
  (`useChatRename`). Whether one is coming is the home's to say
  (`titleOnItsWay` on the row), and it isn't the same as the chat working:
  naming runs beside the turn, so a quick answer finishes first. The wait
  (`src/lib/sessions/title-progress.ts`) starts as the message is saved, holds
  while its folder is set up, and ends when the suggestion is applied, when
  the message is refused, or 90 seconds after naming started. It lives in
  memory, so a restart ends it too. Then the chat can be renamed with or
  without a title. A name the person cleared never starts one, since Ri won't
  make another.
- **A title reaches every list.** The title event refreshes the rail, the
  chat and its tabs, and also Recent and open search results
  (`use-global-session-stream.ts`).

## The helper: `src/lib/harness/one-shot.ts`

Generalizes the pattern `deriveAndSetSessionLabel` pioneered
(`src/lib/sessions/derive-label.ts`): resolve the harness, spawn one
tightly-bounded `provider.execute` through `@agentex/agent`, read
`result.summary`.

- `runHarnessText(opts)` — one bounded call, returns the final text.
- `runHarnessJson(opts)` — adds a JSON-only instruction (the call site
  supplies a hand-written `shape` string kept next to its zod schema),
  parses tolerantly (`extractJsonObject` strips fences/prose), validates
  with zod, and retries once with the rejection reason before throwing.
- `resolveBackgroundHarness()` — `defaultHarness` from user state
  (the same default the coordinator chat uses), falling back to Codex
  when no choice is saved. Existing saved choices are preserved.
- `backgroundModelFor(provider, tier)` — `fast` = the provider's cheap
  alias (`CHEAPEST_MODEL`: haiku / gpt-5.4-mini); `standard` = the user's
  `defaultModel` when it belongs to the provider, else the CLI's own
  default model. Cursor and OpenCode have no cheap alias or bundled catalog,
  so both tiers use the CLI's default model.

Antigravity background calls fail clearly before a provider is launched.
Its headless CLI honors auto-approval but does not enforce agentex's tool
filters or MCP isolation. Selecting it as the default does not silently
switch to another harness. Automatic titles use their existing snippet
fallback. A disabled rollout flag likewise refuses all background calls.
Antigravity's cheap-model entry is explicitly null because its discovered
slugs have no stable cheap alias.

### Safety posture

- `strictMcpConfig` always — ambient MCP (stray `.mcp.json`, user-scope
  servers) never leaks into a background call.
- Tool-less calls run `skipPermissions: true`, `maxTurns: 1`, and deny
  `Write`/`Edit`/`NotebookEdit`/`Bash`.
- Tool-using calls attach explicit `mcpServers` plus an `allowedTools`
  allowlist and run with `unattendedPermissionPolicy: 'deny'` — everything
  outside the allowlist is refused.

### Tool wiring per harness

Claude supports MCP attachment (`capabilities.mcp`), so tool-using calls
attach the home MCP (and the integrations MCP where relevant) over
localhost + the local bearer token. Codex has no MCP wiring in agentex yet:
call sites check `harnessSupportsMcp()` and fall back to running at the app
data root, where the installed AGENTS.md surface routes the same actions
through the CLI (Bash stays available on that path for exactly this
reason). When agentex lands Codex MCP support, the fallback branch
disappears and the allowlists light up there too.

## Call sites

| Feature | File | Tier | Tools |
| --- | --- | --- | --- |
| Deck context gathering | `src/lib/ai/generate-deck.ts` | standard | `search`, `get_day_shape`, read-only integration actions |
| Deck structured generation | `src/lib/ai/generate-deck.ts` | standard | none (JSON) |
| Stream urgency lane | `src/lib/stream-triage/urgency.ts` | fast | none (JSON) |
| Image-capture extraction | `src/lib/capture/extract-image.ts` | standard | file reads (images already saved to the attachments dir) |
| NL MCP inner agent | `src/lib/mcp/agent.ts` | standard | read-only action allowlist (`query`) or the full surface (`update`) |
| Session label derivation | `src/lib/sessions/derive-label.ts` + `src/lib/runner/titles.ts` | native, then the chat's model | none |

The NL MCP agent harvests its `entities` / `innerSteps` payload from
harness `tool_call` / `tool_result` stream events instead of ai-sdk steps:
MCP tool names carry the action (`mcp__ri_home__<action>`), and on the
CLI path the action envelope (`{ok, action, result}`) printed on stdout
names it. Uncited/hallucinated ids remain impossible — entities come only
from observed successful results.

## What was deleted with the migration

- `POST /api/chat` and the whole in-process chat stack it fronted
  (`src/lib/ai/adapters/*`, `chat-tools.ts`, `agent-prompt.ts`,
  `inline-text-attachments.ts`, `extract-pdf-for-openai.ts`,
  `src/lib/attachments/normalize-image.ts`, the `unpdf` dependency). All
  chat surfaces are harness sessions; attachments flow through
  `expandMarkers`.
- OpenAI STT (`openai/whisper-1`, `openai/gpt-4o-*-transcribe`). Providers
  are Parakeet (on the computer, docs/voice.md) and Groq, plus the browser Web
  Speech fallback. A stored `openai/*` voice model resolves through
  `resolveVoiceModel` in `src/lib/stt/transcribe.ts`, which drops unknown
  ids down to auto-pick instead of erroring.

## What still touches OpenAI intentionally

- Embeddings only when the person picks OpenAI, or another provider at
  OpenAI's address, in Settings, Search (`src/lib/embeddings/services.ts`). The default
  is the local model, and Ri holds no OpenAI key for them (docs/search.md).
- The dev playground (`/api/playground/chat`) — an explicit manual
  model-testing page.
- Manual scripts: `db:triage` / `db:retriage` / `eval:triage` default to
  OpenAI unless `--provider claude` is passed.

## Env vars

- `MODEL_STANDARD` / `MODEL_FAST` / `MODEL_CAPABLE` no longer drive any
  runtime feature — only the manual triage/eval scripts read them.
- `MCP_MODEL` still pins the NL MCP inner agent's model id explicitly,
  overriding the default-agent selection.
