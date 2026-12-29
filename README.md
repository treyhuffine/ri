# Ri

The work OS for the human + agent era.

Agents are becoming co-workers, not co-pilots. The bottleneck is no longer doing the work — it's deciding what to do, handing it off cleanly, and reviewing what comes back. Ri is the system for all three.

> **Status:** pre-1.0, actively evolving. APIs, schema, and the project name itself may still change.

## Why

Every task tool puts you in two roles: the worker *and* the system administrator. Tagging, prioritizing, weekly reviews, snoozing — maintenance compounds until you abandon the system. With agents in the loop, the overhead doubles: now you're administrating their work too.

Ri's design constraint is to keep only enough structure for an agent to engage cleanly, and let AI handle the rest. You capture and execute. The system routes, triages, and resurfaces. Agents pick up clearly-defined work on their own, and surface back into one place when they need a decision.

The fuller product thinking lives in [`docs/prd.md`](docs/prd.md).

## What it's after

- **Keep the human in flow.** One recommended next thing, with a reason. Not a list of 50.
- **Don't rot.** No tags to curate, no buckets to drag between, no weekly review ceremony. The system has to scale with you for years, not collapse under its own weight the moment life gets busy.
- **Treat agents as co-workers.** Every action a human can take is exposed as a typed action to agents — same invariants, same query layer, same data. Agents read your brain, do their job, and queue what needs your call.
- **Make agent review the easy part.** Their work shows up in the same surface you already use. Approving, redirecting, or merging an agent's output should feel like triaging your own thoughts, not switching tools.
- **Stay local.** SQLite, a markdown mirror, and attachments — all under one directory you own. Vector search for semantic recall.

## Stack

- **Framework:** Next.js 16 (App Router), React 19, TypeScript
- **Database:** SQLite (`better-sqlite3`) + Drizzle ORM, vector search via `sqlite-vec`
- **AI:** subscription harnesses via `@agentex/agent` (Claude Code, Codex, Cursor, OpenCode, Antigravity) for chat and background AI; a local embedding model (EmbeddingGemma, on onnxruntime) for search by meaning
- **UI:** Tailwind CSS v4, shadcn/ui (Radix), Vercel AI Elements, Tiptap
- **State:** TanStack Query
- **CLI:** Commander, packaged via tsup
- **Voice (optional):** NVIDIA Parakeet on transcribe.cpp, on the computer, with models downloaded from Settings (docs/voice.md). A Docker sidecar (`modules/parakeet-stt`) is an alternative
- **Package manager:** pnpm (required)

## Install

On a Mac or Linux computer, once releases are published:

```bash
curl -fsSL https://ri.app/install | sh
ri start
```

Or download the app for Mac, Windows or Linux from [ri.app](https://ri.app) or the [newest release](https://github.com/treyhuffine/ri/releases), open it and choose "Start a new Ri". Either way Ri keeps running by itself and updates itself when it's quiet (Windows doesn't update itself yet). Each release lists its files' checksums in `SHA256SUMS`. [docs/publishing.md](docs/publishing.md) covers making releases.

## Quick start from source

```bash
pnpm install
pnpm approve-builds       # one-time: allow better-sqlite3 + sqlite-vec to compile native bindings
pnpm dev                  # Next dev, brain at ~/ri-dev, port 42241
```

Open [http://localhost:42241](http://localhost:42241).

Agent features run through a coding CLI you already use and are signed in to (Claude Code, Codex, Cursor, OpenCode, or Google's Antigravity CLI `agy`), so no model API key is required. Search by meaning runs on the computer too: a personal Home downloads a small model (about 210 MB) on its first start and indexes itself, with no key (docs/search.md). Optional in `.env.local` for development: `GROQ_API_KEY` enables cloud speech-to-text (Parakeet covers STT locally without it).

> **Native modules:** pnpm blocks postinstall scripts by default. `better-sqlite3` and `sqlite-vec` need them to build their `.node` bindings — `pnpm approve-builds` enables them. If you skip it and see "Could not locate the bindings file" later, run `pnpm rebuild better-sqlite3` to recover. macOS needs Xcode Command Line Tools (`xcode-select --install`).

## Use Ri from Slack or Buzz

Open **Settings > Slack & Buzz** to add your coordinator or an agent for two-way conversations through mentions, DMs and threads. You can also find **Add your agent to Slack** under **Plugins > Slack**. Team settings have the same **Slack & Buzz** entry for shared agents and connected channels.

The Slack account Connector in **Plugins** lets Ri search, read and send messages as you. One Slack app can support both account tools and a conversational bot, with separate permissions. The [Slack and Buzz guide](docs/slack-buzz-conversations.md) covers setup, reusing an app and which identity sends each message.

## Electron desktop and background service

Run `pnpm desktop:demo` to build and open Ri in Electron, or `pnpm desktop:dev` for hot reload. The demo uses its own data home and serves the existing Next app over HTTP/2, with certificate trust confined to Electron. No OS certificate installation is needed. After the first production build, `node desktop/launch.mjs --skip-build` opens it again without rebuilding.

Build an unsigned app with `pnpm desktop:package`. On macOS arm64 the output is `release/desktop/mac-arm64/Ri.app`, with its own Node runtime and Ri CLI. `pnpm runtime:package` builds the headless runtime on matching macOS/Linux hosts. The manual [Alpha desktop builds](docs/alpha-builds.md) workflow builds installers and runtime archives for Mac arm64/x64, Linux arm64/x64, and Windows x64, with optional installer lifecycle checks.

The [Windows x64 preview](docs/windows-first-version.md) builds an unsigned
`.exe` installer on GitHub Actions. It runs while the desktop app is open and
keeps the Home in AppData across reinstalls. Windows 10 version 1809 or newer
is required. This preview has no start at login or self-updates. Downloading is limited to Actions artifacts during qualification.

Desktop and CLI can share one explicitly selected local service. Quitting the GUI leaves that service running, and the desktop flushes pending edits before closing. Login supervision, persistent runtime setup, verified updates and SQLite migration/recovery are implemented. Default desktop homes remain isolated. Signed distribution and additional host/provider qualification are still required. The [desktop implementation and delivery plan](docs/desktop.md) covers setup, current verification, publisher configuration and conditional multi-device integration.

## Running the CLI (prod)

The `ri` CLI is the canonical entry point. It bootstraps the brain (auth, skills, voice) and runs the production Next.js server.

From the repo, the simplest path is:

```bash
pnpm install
pnpm build                # Next.js production build
pnpm cli:dev start        # run the CLI from source against ~/ri + next start
```

`pnpm cli:dev` is `tsx src/cli/index.ts` — the CLI itself runs from source, but it spawns a real `next start` against your production build, against the prod brain at `~/ri`. No global install, no bundling step.

Other CLI commands work the same way:

```bash
pnpm cli:dev start --dev          # dev brain (~/ri-dev) + next dev — skip pnpm build
pnpm cli:dev start --no-voice     # skip the STT sidecar
pnpm cli:dev pair                 # make a one-time pairing link + show its QR code
pnpm cli:dev doctor               # diagnostics
pnpm cli:dev agent <action>       # drive the typed agent surface from the shell
```

If you want a real `ri` binary on your PATH (still from this repo, no npm publish):

```bash
pnpm cli:build            # bundle the CLI to ./dist/cli/index.mjs (also runs on install via `prepare`)
pnpm add -g .             # link this repo's `ri` command into pnpm's global bin folder
ri --help                 # confirm the command is available
```

`./dist` is a build artifact, not source, so it is gitignored and never committed. The `prepare` hook rebuilds it on every `pnpm install`, so a fresh clone gets a working binary automatically. Re-run `pnpm cli:build` after CLI changes to refresh the bundle the symlink points at. To undo the link: `pnpm remove -g ai-task-manager`.

For a source installation, run `ri start` from the repository directory so it can find the server build. On macOS, put pnpm's global bin directory (`pnpm bin -g`) before `/usr/bin` on `PATH`, since `/usr/bin/ri` is Ruby's documentation command.

To host a team alongside your personal Home, run one command from the repository:

```bash
ri team create --root "$HOME/family-team"
```

The command prepares the team folder, starts its background service on a free HTTPS port and opens owner setup in your browser. Installing local certificate trust is optional. Choose No to skip, or approve the native administrator authorization dialog if prompted. Name the team and yourself in the browser. Setup then suggests a team prefix based on the name you chose. Save or edit it, or decide later. Saving a prefix does not connect to a remote service. In the team's Settings, choose how people reach it before inviting them. The team keeps running after Terminal closes.

If certificate trust is skipped, fails or is canceled, setup still opens in your browser. The browser may show a certificate warning for the local address. You can retry trust installation later with the same command. Owner setup needs the full printed `/join#setup=…` link. Visiting only the team's base address shows “This team is being set up” until you finish that form.

Retrying the same command resumes an interrupted setup with the same team and data. Once the team has an owner, it opens the existing team instead of offering another owner setup. Your personal Home at `~/ri` stays separate. If a foreground `ri start` still runs for this team, stop it with Ctrl-C first.

The team name belongs in browser setup. Your name is the team's member name, so people can recognize your shared work. It does not create a personal Home, and connecting an existing personal Home later uses the same member. Older commands with `--name` still prefill the team name.

To connect your personal Ri, finish owner setup, then choose **Connect to My Ri** in the sidebar or **Settings → Your account**. If the Team needs a reachable address, owners can set one up inside that same flow using **Use an HTTPS address** or **Use Beamd**. Neither method is selected automatically. Beamd uses the saved prefix, which you can edit before connecting. Successful address setup automatically creates your sign-in link. In your personal Ri, open **Settings → Teams**, paste that link and select **Connect** within 15 minutes. A sign-in link preserves your existing membership and does not ask for your name again. Owners can also check the saved URL and reconnect Beamd in **Settings → Team address**. The personal Home verifies the team's certificate itself, so accepting a local browser warning does not make an untrusted localhost link work there.

Ownership lives in the team's database. The single-use setup link creates the owner and gives that browser a sign-in. Connecting your personal Home gives it a separate sign-in for the same owner, so signing out or losing the original browser does not remove ownership or disconnect your Home. From an existing sign-in, **Settings → You → Sign in on another device** creates a link for a new browser. If every sign-in is lost, run this on the computer hosting the team and open the link it prints:

```bash
RI_ROOT="$HOME/family-team" ri team owner-sign-in
```

This recovers the existing owner without creating another member. If there are several owners, use `team status` to find your member ID, then pass `--member <id>`.

The team prefix is editable when choosing Beamd in **Settings → Team address**. A new team suggests its current name, such as `team-huffine`. Saving this preference during setup neither reserves a public address nor enables automatic reconnect. The remote service checks availability when you connect. Beamd supplies the account and domain suffix, and Ri displays the returned full address. Older automatically generated prefixes such as `ri-team-dvcy` include a short creation-ID suffix to avoid collisions. They keep working until you explicitly choose another prefix. A failed change leaves the saved address intact. Successful setup keeps that chosen Beamd address connected while the server runs and reopens it on later server starts. Supplying your own address turns off Beamd auto-reconnect.

Invitations, **Sign in on another device**, and **Connect to My Ri** only display a link after its remote address verifies. If an address is missing or offline, owners are directed to address setup and other members are told to contact an owner. After an address change, create new links. Personal Homes may need to reconnect at the new address. The previous tunnel is left running for existing clients, but only the newly selected one is maintained across restarts.

For automation, `--no-open` prints the link without opening a browser or changing trust. `--no-start` keeps the provisioning-only operation. `--trust-local` explicitly allows certificate trust installation without the interactive question. The lower-level `service start`, `team setup-link` and `tls trust` commands remain available for administration. A local link opens only on the hosting computer until the team has a reachable HTTPS address.

A Home `ri start` creates keeps running after Terminal closes and comes back after a restart, because the operating system looks after it ([docs/always-on-spec.md](docs/always-on-spec.md)). For foreground development or debugging, `RI_ROOT="$HOME/family-team" ri start --port 4300` remains available.

## Two ways to run dev

| Command | What it does | Use for |
|---|---|---|
| `pnpm dev` | `next dev` only, brain preset to `~/ri-dev` | Fast UI iteration, no bootstrap |
| `pnpm cli:dev start --dev` | Full CLI: bootstrap + Next dev + optional voice | Realistic dev — what end users see |
| `pnpm cli:dev start` | Full CLI against `~/ri` (prod brain, dev tooling) | Daily personal use without rebuilding |

## Data roots

Ri keeps independent brains so dev never touches your real data:

```
explicit RI_ROOT > --dev auto-set (~/ri-dev) > prod default (~/ri)

ri start             → ~/ri        (prod)
ri start --dev       → ~/ri-dev    (dev)
pnpm dev             → ~/ri-dev    (script preset)
pnpm smoke           → ~/ri-test   (wiped on every run)
RI_ROOT=~/x ri start → ~/x         (explicit wins)
```

Each home is a single directory. Content lives at the **root** — `data.db`, the markdown mirror (`tasks/`, `notes/`, `areas/`, `streams/`), and `attachments/` — so the whole home is the unit you sync (git recommended). Machine-local plumbing is tucked into two hidden subdirs: `.config/` (auth token + settings — precious, never synced) and `.work/` (regenerable scratch: worktrees, clones, tmp, backups — disposable, never synced). Resolve paths through `src/lib/config/paths.ts` — never hardcode the data root path.

Installs predating this layout (content under a `brain/` subfolder) convert with `pnpm migrate:layout`: stop the server, run it, restart.

## Architecture overview

### The agent surface

There are two distinct agent surfaces — don't conflate them:

- **Typed action registry** (`src/lib/actions/registry.ts`) — one definition per action, generates both:
  - The CLI: `ri agent <action> [params]` (JSON to stdout)
  - The HTTP MCP server at `/api/home/[transport]`
- **Natural-language MCP** at `/api/[transport]` — two tools (`query` / `update`) that route through `runMcpAgent` for free-form interpretation.

Every handler dispatches through `src/lib/db/queries.ts` — never raw SQL. The query layer enforces search indexing, markdown-mirror sync, and attachment derivation, so agent writes hold the same invariants as human writes.

### Skills

`skills/tasks-notes/SKILL.md` teaches Claude Code, Codex, and compatible harnesses how to use the action surface. It ships as a template: the installed skill name is composed from `APP_SHORT_ID` (`AGENT_SKILL_NAME` in `src/constants/app.ts`, currently `agent-work-tasks-notes_ri`), materialized into `.work/skills/` with the name substituted, so a rebrand propagates from one constant. The `{{SKILL_NAME}}` placeholder in the template is the only source of the name — nothing hardcodes the short id.

By default the skill installs into `~/.claude/skills/` and `~/.agents/skills/`, so agents can manage your tasks and notes from any project. This is the default because it removes an onboarding decision most users can't meaningfully answer. Individual repositories are never written into either way. To scope it back to sessions the app launches from its own directory, use **Settings → Agents → Task and note access** (the app-root install is always present regardless). The CLI installs the app-root copy during bootstrap; the global copy is toggled via `PUT /api/agent/skills/global`.

### Device pairing

The web app uses cookie-based session auth. Other devices (a phone, the CLI on another machine, an agent) pair via `ri pair` or Settings, Devices: a link and QR code that work once, within 30 minutes, and give the device that opens them an API key of its own. Middleware enforces `Authorization: Bearer <key>` on `/api/*`.

### Capture integrations

- [Pebble Index 01 webhook](docs/pebble-index-01-webhook.md)

### Schema

Authoritative schema is `src/lib/db/schema.ts`. Drizzle-derived types live in `src/db/types.ts` — don't duplicate.

## Common commands

```bash
# dev (docs/environments.md)
pnpm dev                  # Next dev only, ~/ri-dev, marked Dev on every screen
pnpm cli:dev start --dev  # full CLI in dev mode
pnpm dev:reseed           # rebuild ~/ri-dev from the synthetic dataset (keeps auth and paired devices, old home goes to ~/ri-dev.previous)
pnpm dev:seed             # seed an empty dev home
pnpm dev:reset            # wipe ~/ri-dev only
pnpm ri:dev agent ...     # the CLI against ~/ri-dev

# production (docs/environments.md)
pnpm cli:dev start        # production on ~/ri, port 4224 (pnpm build first to pick up changes)
pnpm backup               # back up ~/ri now (status, install for the nightly 03:30 job)

# voice (optional)
pnpm dev:stt              # Parakeet STT sidecar (Docker)

# tests
pnpm smoke                # bootstrap smoke (~5s, ~/ri-test)
pnpm smoke:agent          # end-to-end: dev server + headless Claude
pnpm test                 # vitest
pnpm ts                   # typecheck

# database
pnpm db:push              # push Drizzle schema to SQLite
pnpm db:generate          # generate migrations
pnpm db:migrate           # run migrations
pnpm db:studio            # Drizzle Studio

# build
pnpm build                # next build
pnpm cli:build            # bundle CLI to ./dist
```

## Project conventions

- **Use pnpm.** Not npm or yarn.
- **Dev server runs on 42241.** Production defaults to 4224, so both can run at once.
- **Production's database changes only when it starts.** `ri agent` refuses pending migrations. See [`docs/environments.md`](docs/environments.md).
- **Installable UI components** (shadcn, Vercel AI Elements) come in via their CLI tools — don't manually copy component source.
- **Types** are derived from the Drizzle schema. Don't duplicate.
- **API routes** call shared functions from `src/lib/db/queries.ts`. No raw SQL in handlers.
- **Paths** resolve through `src/lib/config/paths.ts` helpers. Never hardcode the data root.
- **action handlers** throw `ActionError` with a stable code, return plain data, and never `console.log`.

See [`AGENTS.md`](AGENTS.md) for the full set of project rules.

## Repository layout

```
src/
  app/                 # Next.js App Router (pages + /api routes)
  cli/                 # `ri` CLI: start, pair, doctor, agent, voice, …
  components/          # React UI
  lib/
    ai/                # provider adapters, agent prompts, deck generation
    db/                # Drizzle schema, queries (the only write path)
    coordinator/      # typed action registry → CLI + HTTP MCP
    mcp/               # NL MCP agent (query/update tools)
    embeddings/        # search by meaning: local model, index, hybrid search
    config/paths.ts    # canonical brain-path resolution
skills/tasks-notes/   # Cross-agent skill template; installed name composed from APP_SHORT_ID, global by default
modules/parakeet-stt/  # voice submodule (Docker sidecar)
docs/                  # PRD, specs, architecture notes
scripts/               # smoke tests, seed-dev, backups
```

## Contributing

Pre-1.0 and moving fast. The right doors:

- **New agent action?** Add it to `src/lib/actions/registry.ts`. Both CLI and MCP pick it up.
- **New write path from the UI?** Add it to `src/lib/db/queries.ts` so agents and humans go through the same code.

Issues and PRs welcome.

## License

TBD.

## Personal apps

Ri bundles no apps. Each personal app is its own MCP server, built with the shared app kit in its own repository, and Ri connects to it like any connector. See [personal apps](docs/personal-apps.md).
