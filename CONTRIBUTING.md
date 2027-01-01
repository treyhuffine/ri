# Contributing to Ri

Thanks for wanting to help. This page gets Ri running from source, shows how the code fits together, and says what to check before you open a pull request. If you only want to use Ri, [download it](https://www.ri.app/download) instead.

Found a bug, or something that didn't make sense? [Open an issue](https://github.com/treyhuffine/ri/issues). For a bigger change, open one before you start, so you don't build something that's already underway.

Ri is [MIT licensed](LICENSE), and what you contribute is too.

## Run it from source

You need:

- The version of Node in [`.nvmrc`](.nvmrc) (`nvm install && nvm use`)
- [pnpm](https://pnpm.io). npm and yarn won't work here.
- On a Mac, the Xcode Command Line Tools (`xcode-select --install`)
- Claude Code, Codex, Cursor, OpenCode, or Antigravity, installed and signed in, if you want to run agents. No API key is needed.

```bash
pnpm install
pnpm dev
```

`pnpm dev` prints a pairing link. Open it once to sign your browser in, and Ri is at [localhost:42241](http://localhost:42241).

You're on the dev home, `~/ri-dev`, which is separate from any Ri you use yourself. To fill it with a made-up person's tasks, notes, and chats, stop the server and run `pnpm dev:reseed`.

If a native module is missing ("Could not locate the bindings file"), run `pnpm rebuild better-sqlite3`.

### Which command to use

| Command | What it runs | Use it for |
| --- | --- | --- |
| `pnpm dev` | The web app with hot reload, on `~/ri-dev` | Most work |
| `pnpm cli:dev start --dev` | The whole `ri start` path, on `~/ri-dev` | Changes to startup or the CLI |
| `pnpm desktop:dev` | The desktop app with hot reload, on `~/ri-dev` | Changes to the desktop app |
| `pnpm build`, then `pnpm cli:dev start` | A production build, on `~/ri` | Running your own Ri from source |

The last one opens your real data in `~/ri`. The first three use the dev home, so run one of them at a time.

To put a `ri` command from this checkout on your PATH, run `pnpm cli:build && pnpm add -g .`, and `pnpm remove -g ai-task-manager` to undo it. On a Mac, pnpm's global folder (`pnpm bin -g`) has to come before `/usr/bin`, where Ruby keeps its own `ri`.

### Where data goes

Each Ri keeps its data in one folder, called its home.

| Home | Used by |
| --- | --- |
| `~/ri` | `ri start` |
| `~/ri-dev` | `pnpm dev`, `pnpm desktop:dev`, and any `ri` command with `--dev` |
| `~/ri-test` | `pnpm smoke`, which wipes it every time |
| Any folder | `RI_ROOT=<folder>` in front of a command |

The database, attachments, and a Markdown copy of tasks, notes, areas, and the stream sit at the top of the folder. `.config` holds keys and settings for that computer. `.work` holds files Ri can make again. [docs/environments.md](docs/environments.md) has the full picture.

## How it fits together

Ri is a web app with its own server, a SQLite database, a command line, and a desktop shell around it. A few ideas explain most of the code:

- **People and agents change data the same way.** Both go through the functions in `src/lib/db/queries.ts`, which also keep search, the Markdown copy, and attachments up to date. Never write to the database around them.
- **What an agent can do is defined once.** Each action in `src/lib/actions/registry.ts` becomes both a command (`ri agent <action>`) and a tool on the MCP server at `/api/home/[transport]`.
- **There's a second, simpler MCP server** at `/api/[transport]`. It has two tools, `query` and `update`, that take plain language. Don't mix it up with the first one.
- **Chats run on the person's own AI tools.** [Agentex](https://github.com/treyhuffine/agentex) starts Claude Code, Codex, and the others, and `src/lib/harness/registry.ts` is where each one is described.
- **A skill teaches agents how to use Ri.** It's a template in `skills/tasks-notes/SKILL.md`. Its installed name comes from `src/constants/app.ts`.
- **Every device has its own key.** `ri pair`, or Settings, Devices, makes a link and QR code that work once, within 30 minutes, and give the device that opens them its key. `src/proxy.ts` checks the key on API requests.

### Where things are

```
src/
  app/                 API routes
  interface/           the pages, and how the app starts in a browser
  service/             the server
  cli/                 the ri command
  components/          what the pages are made of
  hooks/               data hooks the interface shares
  db/types.ts          types, derived from the schema
  lib/
    actions/           what agents can do
    db/                schema and queries, the only way to write data
    harness/           Claude Code, Codex and the other AI tools
    executor/          running chats
    embeddings/        search by meaning
    config/paths.ts    where files live
desktop/               the desktop app and packaging
guide/                 the user docs, published at ri.app/docs
docs/                  design notes and specs
skills/                skill templates
scripts/               dev data, smoke tests and maintenance
```

### What it's built with

- React 19 and TypeScript, with Vite for the screens and Hono for the API
- SQLite (`better-sqlite3`) with Drizzle ORM, and `sqlite-vec` for search by meaning
- Tailwind CSS v4, shadcn/ui, Vercel AI Elements, and Tiptap
- TanStack Query and tRPC
- Electron for the desktop app
- Speech and search models that run on the computer ([docs/voice.md](docs/voice.md), [docs/search.md](docs/search.md))

## Before you open a pull request

```bash
pnpm ts       # typecheck
pnpm lint
pnpm test
```

GitHub runs these and a production build on every pull request.

[AGENTS.md](AGENTS.md) has the full rules, for people and agents alike. These come up most:

- A new thing agents can do goes in `src/lib/actions/registry.ts`. A new way to write data goes in `src/lib/db/queries.ts`. Route handlers contain no SQL.
- Types come from the Drizzle schema. Don't write them a second time.
- File paths come from `src/lib/config/paths.ts`. Don't hardcode the home folder.
- Add shadcn and AI Elements components with their command line tools, not by copying them in.
- If people will notice the change, update its page in `guide/` in the same commit. After changing a command or an action, run `pnpm guide:reference`.
- Write for people in plain words, without em dashes or semicolons.

## Other commands

```bash
# the dev home
pnpm ri:dev agent list_tasks   # the ri command against ~/ri-dev
pnpm dev:seed                  # fill an empty dev home
pnpm dev:reseed                # rebuild it (the old one moves to ~/ri-dev.previous)
pnpm dev:reset                 # wipe it

# the database (pnpm dev applies new migrations when it starts)
pnpm db:generate                        # make a migration after a schema change
RI_ROOT=~/ri-dev pnpm db:migrate        # apply migrations without starting Ri
RI_ROOT=~/ri-dev pnpm db:studio         # browse the dev database

# smoke tests
pnpm smoke                     # starts Ri on ~/ri-test
pnpm smoke:agent               # a dev server and a real Claude Code session

# packaging
pnpm desktop:demo              # build the desktop app and open it
pnpm desktop:package           # package the desktop app, unsigned
pnpm runtime:package           # package Ri without the desktop app
```

Keep `RI_ROOT=~/ri-dev` on the database commands. Without it, they open your own Ri in `~/ri`.

A few settings are optional. `GROQ_API_KEY` in `.env.local` turns on cloud speech to text, and `pnpm dev:stt` runs a speech server in Docker. Neither is needed.

## Read more

- [docs/prd.md](docs/prd.md): the thinking behind the product
- [docs/environments.md](docs/environments.md): development beside a Ri you use
- [docs/desktop.md](docs/desktop.md) and [docs/windows-first-version.md](docs/windows-first-version.md): the desktop app
- [docs/alpha-builds.md](docs/alpha-builds.md) and [docs/publishing.md](docs/publishing.md): builds and releases
- [docs/always-on-spec.md](docs/always-on-spec.md): how Ri keeps running in the background
- [docs/team-hosting.md](docs/team-hosting.md): running a team
- [docs/slack-buzz-conversations.md](docs/slack-buzz-conversations.md): agents in Slack and Buzz
- [docs/personal-apps.md](docs/personal-apps.md): apps that connect to Ri
- [docs/pebble-index-01-webhook.md](docs/pebble-index-01-webhook.md): capture from a Pebble Index
