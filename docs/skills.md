# Skills and the skill builder

A skill teaches agents one way of working: how you review a pull request,
triage an inbox, write the weekly review. It's a folder with a `SKILL.md`
(YAML frontmatter with `name` and `description`, then markdown instructions),
in the open Agent Skills format every harness Ri runs reads
([agentskills.io/specification](https://agentskills.io/specification)).

Ri shows every skill you have, lets you build and edit them by hand or with
AI, and keeps them where the rest of your tools expect them.

Landed 2026-09-30. Reworked the same day to the location model below, after
the first version's "reach" settings (off, only some agents, also outside Ri)
proved harder to follow than the norms users already know. Drafts landed
2026-10-02: a skill is written before it's installed, so a half-written one
never reaches an agent.

## Written as a draft, installed where it's used

Every new skill starts as a **draft** in `<app-root>/skill-drafts/<name>`.
No harness reads that folder, so no agent uses a draft, however unfinished.
The user installs it when it's ready, or the AI helping them does, when they
ask. Installing moves the folder to one of three places, the same ones
Claude Code, Codex and the rest use, and where it's installed is who uses it:

| Place | Folder | Who uses it |
| --- | --- | --- |
| **Ri** | `<app-root>/skills/<name>` | Every chat Ri runs: the main chat, agents' chats, executions |
| **Global** | `~/.claude/skills/<name>`, linked into `~/.agents/skills` | Every agent on this computer, in Ri and outside it, except Antigravity for now (see Not built yet) |
| **Project** | `<agent folder>/.claude/skills/<name>`, linked into `.agents/skills` | Agents working in that folder, and anyone who pulls the repo once it's committed |

There's nothing else to set: no on/off, no per-agent lists. To limit a skill
to one agent, install it in that agent's project. To share it with a team,
install it in the project (or add a copy there) and commit. To take it away
from every agent without losing it, uninstall it: it goes back to the
drafts.

Installing needs a skill agents can load: nothing flagged as an error (a
name that matches its folder, a description, frontmatter that parses). A
draft can be anything while it's being written. Uninstalling never needs
that.

`.claude/skills` holds the real folder. The `.agents/skills` entry is a link to
it (relative inside a project, so it works in any clone), because Codex,
Cursor, Gemini, Antigravity, OpenCode and Pi read `.agents/skills` while Claude
Code reads `.claude/skills`. A skill someone put only in `.agents/skills`, or in a
project's older `.ri/skills`, is found and edited where it is.

A skill is named by a **ref**: `draft:<name>`, `ri:<name>`, `global:<name>`,
or `project:<workspaceId>:<name>`. A bare name means a Ri skill. Refs are the
view's URL (`?skill=ri:weekly-review`), the API path, and the coordinator
actions' parameter. Installing, moving or uninstalling changes the ref, and
the skill's chats follow it.

### What Ri shows

- Drafts: every folder in `<app-root>/skill-drafts` with a `SKILL.md`,
  first on the Skills tab, since they're waiting on you.
- Ri's skills: every folder in `<app-root>/skills` with a `SKILL.md`.
- Global skills: real folders in either global folder. A link another tool
  put there (pointing somewhere Ri doesn't manage) shows as **Linked** and is
  read only: edit it where it lives, or copy it into Ri. Ri's own shipped
  skills (`agent-work-tasks-notes_ri`, `agent-browser_ri`) aren't listed.
- Project skills: for each agent whose folder is on this computer. Links that
  Codex left in `.agents/skills` pointing at a Ri skill aren't listed: they're
  session leftovers, not project skills.

### How a chat gets them

The `/` picker works in New chat before a chat or worktree exists. It loads
global skills, the selected agent folder's project skills and Ri's installed
library for the chosen harness. Changing the agent or model updates the list,
including a picker already open. The + menu's Skills row opens the same picker.
Once a chat exists, discovery uses its actual working folder and attached
skills, including a builder's exclusions and a try chat's extra skill. Claude's
live inventory narrows the list once available. Drafts and skills marked
`user-invocable: false` stay out. Local discovery is offered only for personal
chats running on this computer.

- Ri's skills are attached to every chat Ri starts (agentex `skillDirs`,
  `src/lib/executor/skills.ts`). Drafts never are. How a harness takes them
  is agentex's business: Claude gets a temporary folder, Codex links them
  into the chat's `.agents/skills` (so an agent's main chat on Codex gets
  none), OpenCode gets them through its session config, and Antigravity
  gets a temporary `.agents/skills` folder added with `--add-dir`, plus each
  skill's real folder, since headless agy won't read a linked file outside
  its workspace (agentex 0.0.46). Cursor gets a temporary plugin of copies
  passed with `--plugin-dir`, copied in fresh before every turn, since a new
  `--add-dir` folder needs Cursor's workspace trust and a plugin loads only
  real folders (agentex 0.0.47). Before that, Cursor chats linked them into
  `~/.cursor/skills` for good. agentex 0.0.47 clears those links.
- Global and project skills aren't attached: every harness reads those
  folders on its own, from the user's home and from the chat's working folder.
  An execution's worktree has the project's committed skills. An uncommitted
  one is only in the agent's own folder, where its main chat runs.
- Two chats differ, decided at home and carried on the session spec because
  the runner may be on another device (`src/lib/skills/exclusions.ts`): a
  skill's **builder** chat never gets the Ri skill it's writing
  (`excludeSkills`), and a **try** chat attaches the draft or project skill
  it tries (`extraSkillDirs`): nothing reads a draft, and a try chat runs in
  Ri's home, not in the project.

### Ri's shipped skills in every project

Ri ships two skills of its own, `agent-work-tasks-notes_ri` (tasks, notes, the
deck) and `agent-browser_ri` (the agent browser). They're always linked into
the home's own `.claude/skills` and `.agents/skills`, so chats started there
have them. Put in the global folders too, they let every coding tool Ri runs
manage tasks and notes from any project. That global install:

- Goes into every harness's own folder for skills in every project
  (`globalSkills` in `src/lib/harness/registry.ts`), not just the
  default's, so a person who switches harnesses later finds them there:
  `~/.agents/skills` (Codex, Cursor, OpenCode), `~/.claude/skills` (Claude
  Code, also read by Cursor and OpenCode) and `~/.gemini/config/skills`
  (Antigravity). Checked 2026-10-20 and 21 against each CLI's docs, and with
  probe skills whose body held a codeword: agy 1.4.3 reads only
  `~/.gemini/config/skills` outside a project, neither shared folder nor
  `~/.gemini/antigravity-cli/skills`.
- Links where a link works and copies where it doesn't. Claude Code and
  Codex use a linked skill. agy lists one, but headless agy that doesn't
  skip permissions is denied reading it when its real folder is outside the
  chat's workspace, so Antigravity's folder gets real copies, each marked
  with the home's path (`.ri-home`) so status and uninstall can tell it from
  someone else's. Copies refresh on install and every `ri start`, so an
  update reaches them, and a link left there from before copies is swapped
  for one. Cursor read a linked skill outside its workspace in agentex's
  checks (CLI 2026.10.19). OpenCode wasn't installed to check links with. Ri
  does this itself (`installGlobalSkills`), since agentex only links.
- Happens at the very start of first-run setup without a question: in the
  web, as a new home's conversation opens, before a harness is checked or
  picked (`agent-skill-install.ts`), and in the terminal wizard through
  `configureGlobalSkill`. Either way only when the home hasn't chosen. Most
  people want it, and few could answer the question before they've used
  Ri. A home seeded with `globalSkillEnabled: false` (an isolated or dev
  home) is never switched on, since the global skills belong to whichever Ri
  installed them.
- Is installed for one agent when that agent is connected on this computer
  (Settings → Ri in other agents → Set up, `connect_agent`, `ri mcp connect`),
  and shown with one-click install and uninstall at the end of Ri in other
  agents (`src/components/settings/agent-skill-access.tsx`, docs/external-ai.md).
- Reports what's on disk, not the saved choice (`inspectGlobalSkills`): a
  link or copy deleted by hand reads as not installed, and an entry holding
  the name that isn't this home's (someone's own skill, another live home's
  link or copy) is named so the person can move it. A dead link, or a copy
  marked with a home that's gone (like a deleted worktree's demo home), is
  neither: no tool can be using it, so installing replaces it. Otherwise
  installing and uninstalling touch only this home's links and copies, never
  a project.
- Uninstalled on purpose stays uninstalled: `ri start` reinstalls it only
  while the saved choice is on.
- Isn't offered in the desktop app, which keeps the skills in its own home
  (docs/desktop.md).

The skills list in Apps leaves these two out (above): they're Ri's, not the person's.

## Naming: Apps (the Settings section id is `plugins`)

Skills live in **Apps**, beside the apps a person connects or builds. The
Settings section that manages them is titled **Apps** and keeps the id
`plugins` (`?settings=plugins`, and the older `?settings=connectors` still opens
it, since OAuth returns and links carry it). It was named Plugins until
2026-12-08, when Ri chose Apps over Plugins (`docs/integrations-naming.md`). It
has three management tabs: **Apps** (access to your accounts, the default tab),
**Skills** (know-how), and **MCP servers** (custom tools). The tab labels live
in one list in `src/components/settings/sections/plugins-section.tsx`, so
renaming a kind is one line. The database keeps "integrations" for the
connections it stores, which is what they are. On a personal Home the Settings
entry opens the Apps page itself. Links about a skill open the Skills tab
(`openSettings('plugins', { anchor: 'skills' })`).

A sticky creation row sits above all three tabs: **Connect an app**, **New
skill**, and **Add MCP server**. Tabs organize what is already installed, and
creation actions go straight to their destination from any tab. Connect an
app returns to the catalog and focuses search. Add MCP server opens the
form immediately, independently of catalog loading. Switching tabs retains
unfinished form input. The desktop and mobile Create menus and Search also offer
all three actions.

Deep links use `?settings=plugins&plugin=skills`, `plugin=mcp`, `plugin=mcp:new`,
`plugin=mcp:<serverId>`, or `plugin=integrations:<providerId>`. The settings store
distinguishes a new opening request from local pane navigation so repeated
shortcuts refocus their destination without a navigation loop. Each catalog
mounts on first visit, and only the active pane handles Escape or scroll.
Interactive examples sit behind a small disclosure below the active catalog.
Their status and account polling starts only when the user opens it.

Run `pnpm exec tsx scripts/plugins-browser-smoke.ts` against `pnpm dev` to check
direct setup, retained input, failed creation, sticky actions, deep links,
desktop and mobile Create, search, and deferred examples at 1440px, 390px, and
320px. It intercepts setup operations with disposable records and never connects
accounts or creates skill files. Screenshots go to `.work/plugins-layout/`.

Why Plugins was the name from September to December 2026 (superseded, see
`docs/integrations-naming.md`):

- "Plugin" has become the name of the installable package across agent
  tools: Claude Code (bundles of skills, agents, hooks and MCP servers),
  Claude Cowork (January 2026), Cursor 2.5's marketplace (February 2026),
  GitHub Copilot's Agent Plugins 1.0 (August 2026), and OpenAI, whose
  ChatGPT App Directory became the Plugin Directory in July 2026 (reported,
  not confirmed first-hand).
- Nobody renamed integrations to plugins. Claude's own directory (Customize)
  has three tabs: Skills, Integrations, Plugins. An integration stays a single
  authenticated connection, and a plugin bundles skills and integrations.

## The builder

**New skill** sits above every tab of the Apps settings section, on the Apps page, in the main Create menu, in Search,
and in the Skills section of an agent's Setup tab. It starts a draft named
`new-skill` and opens it in the builder straight away. Clicking it again
before anything is written opens the same blank draft (nothing in the file
and nothing said in its chats), so walking away never leaves a pile of empty
ones. All Apps, Create, and Search entry points share `useStartSkill`. The
creation acknowledgment seeds the skill detail cache and opens the builder
without waiting for the skill list to refetch.

The builder view (`?skill=<ref>`, `src/components/skills/`) is the agent
view's shape: chat on the left (Build and Try it), the skill on the right.
Write it by hand, tell the AI what it should do in Build (it writes a full
first draft, names it, then asks one or two questions), or both.

- The header is one row: the skill's name, **Get setup help** (icon only on
  a narrow header), and one control for where it's installed, which carries
  the location so nothing else repeats it. On a
  draft it's **Install**, a menu of the places: Ri, Global, or a project. On
  an installed skill it names the place, and the same menu moves it (with a
  check on where it is now), adds a copy to a project to share it with that
  repo's team, or uninstalls it back to a draft. While something's flagged
  as an error, the install and move choices are off and the menu says why.
- A project skill with changes the repo hasn't committed gets **Commit to
  <branch>**, which commits only that skill's folder and link, leaves
  anything else staged or changed alone, runs the repo's hooks, and never
  pushes.
- **Fields** edits the name, "When to use it" (the description, with a
  counter) and the instructions (CodeMirror, byte-exact markdown). The name
  saves on Enter or leaving the field, never per keystroke, since a rename
  moves the folder and restarts the skill's chats. It runs in the same
  serial queue as the other saves, after anything typed before it.
  **SKILL.md** edits the whole file, for keys like `allowed-tools`. A new
  `name:` there renames the skill.
- **Files**, under either view, lists everything beside SKILL.md. Add files
  from the computer (Add files, or drop them on the list), up to 1 MB each.
  They go where the Agent Skills folders say, by extension
  (`src/lib/skills/file-placement.ts`): code in `scripts/`, docs in
  `references/`, everything else (templates, images, data) in `assets/`,
  the same folders the builder AI writes to. Replacing a file asks first.
  Open a file to read it (highlighted, read only), or remove it. Uploads are
  sent as base64 one file per write, so binaries land byte for byte and each
  message stays under the 2 MB WebSocket cap. A file's own changes go
  through the builder chat, or a new version added over it.
- It autosaves. Every save carries the hash it was based on. With nothing
  unsaved, the AI's changes flow into the editor as they land (the view polls
  while the builder AI works). If the file changed under unsaved typing,
  nothing is overwritten: a banner offers the new version or yours.
- A rename or move by the AI or another tab is followed: the view looks up
  where the builder chat went and moves there.
- Problems come from `checkSkill` (`src/lib/skills/format.ts`): the name
  rules, a missing or oversized description, broken frontmatter, and advice
  like over-500-line instructions.

Field edits never reformat the rest of the file. The body is replaced
verbatim, and the frontmatter is only re-serialized (through the `yaml`
Document API, which keeps comments and order) when `name` or `description`
actually changes.

### Short by default

The builder's brief (`src/lib/skills/builder-brief.ts`) sizes a draft to the
request: a one-line ask gets a short description and a body of a sentence or
a few lines, the user's own wording is kept as the skill, and additions are
offered as questions instead of written in. Replies say what changed in a
line or two. The chat's starters ask to finish a draft as short as it can be
and to say what could be cut.

Why, as of 2026-10-28: the brief asked for "a complete first draft" and
listed steps, judgment calls, examples and edge cases as what a body holds.
Asked for one-sentence skills, the builder wrote drafts of about 5 to 6 KB
(complexity-review, simplified English) and recapped them at length, and
both times the user cut them back to their own sentence (0.2 and 0.7 KB).
That matches the Agent Skills guidance that the loading agent is already
capable and every line costs context.

## Agent surface

Ri actions (`src/lib/actions/registry.ts`):

| Action | Notes |
| --- | --- |
| `list_skills` | Every skill with its `ref` and location, drafts included. With `workspaceCwd`, only what a chat there gets (no drafts). |
| `get_skill` | The file, its parts, problems, files, and the `hash` to write against. |
| `create_skill` | A draft, unless `location` installs it right away. A retry with the same content returns the same skill. |
| `save_skill` | Fields, whole content, supporting `files` (text, or a binary with `encoding: "base64"`, 1 MB each, `content: null` deletes), `newName`. Pass `baseHash`: a stale save is refused with a hint to re-read. Refused from other devices. |
| `move_skill` | Install a draft, move an installed skill, or uninstall it (`to: "draft"`). `copy` keeps the original. A retry that already landed returns the skill. |

Writes go through the app server (`/api/skills/...`), because a rename or
move restarts the skill's chats, which only the server can do.

Installing is the user's call, made in the editor or by asking an agent. The
builder chat's brief tells its AI to install only when asked, and to ask
where. Any caller on the home may install or move a skill (`move_skill`, or
`create_skill` with a location): the app, the local CLI, and the home's own
agent chats, the builder among them. A gate stricter than that would add
friction and no safety, since an agent on the home can already write those
folders through its shell. Callers on other devices are refused, because the
folders are the home's (docs/homes-spec.md §4.1). They can still create a
draft, which nothing uses.

HTTP: `GET/POST /api/skills`, `GET/PUT/DELETE /api/skills/:ref`,
`POST /api/skills/:ref/move`, `POST /api/skills/:ref/commit`. The editor
reads one supporting file through the `skills.fileRefGet` procedure (no REST
route), which answers its text, or `text: null` for a binary or a file over
1 MB. Delete archives
to `<app-root>/.archive/skills/`. Drafts are home content like Ri's skills:
home backups and comparisons include `skill-drafts` (`src/lib/home/`).

## Code map

| File | What |
| --- | --- |
| `src/lib/skills/format.ts` | Parse, check and write SKILL.md without losing anything |
| `src/lib/skills/library.ts` | File work on one skill folder: atomic writes, stale checks, move, copy, archive |
| `src/lib/skills/locations.ts` | The drafts and the three places, refs, discovery, the `.agents/skills` links |
| `src/lib/skills/git.ts` | Uncommitted project skills, and committing one |
| `src/lib/skills/manage.ts` | Everything the routes and actions do, keeping folders, links and chats in step |
| `src/lib/skills/exclusions.ts` | What a builder or try chat gets differently |
| `src/lib/skills/builder-brief.ts` | The builder chat's brief |
| `src/lib/skills/file-placement.ts` | Which folder a file added by hand goes in, and the 1 MB limit |
| `src/components/skills/skill-files.tsx` | The editor's Files list: add, open, replace, remove |
| `src/lib/agent-skills/shipped.ts` | Ri's shipped skills: materializing, the home links, the global links and copies, `inspectGlobalSkills` |
| `src/components/settings/agent-skill-access.tsx` | The one-click install and uninstall at the end of Ri in other agents |

## Not built yet

- **Global skills for Antigravity.** A **Global** skill made in Apps
  lands in `~/.claude/skills` and `~/.agents/skills` only, and agy reads
  neither outside a project. Following the shipped skills means a marked
  copy in `~/.gemini/config/skills`, kept in step with every edit, since agy
  can't read a link there.

- **Skills on other devices.** A chat running on a connected device reads that
  device's own Ri skills folder, and Ri's skills aren't synced there (true of
  hand-made skills before this, too). Global and project skills work there as
  anywhere, from that device's own folders.
- **Plugin bundles.** Installing Claude Code or Cursor plugins (skills plus
  integrations plus commands) as one unit.


## Shared Home library

A Team Home uses the same catalog, file editor and management operations. Owners create unused drafts and install valid skills into the Home library. Members can inspect installed skills. Team requests never discover or manage the computer’s global or private project libraries, and responses use virtual Home paths. Manual editing and installation work while AI is off.

Each admitted worker turn receives an immutable snapshot of installed shared skills through the ordinary runner instructions. Resources are staged read-only in the controller policy. Executable files retain their executable bit. Hidden files, symlinks, malformed instructions and escaping resource paths are refused. A grant supports at most 64 skills, 200 regular files in total, 1 MiB per file and 2 MiB total. The skill cannot expand the chat’s account, tool, folder or member authority. Changing, installing, uninstalling or archiving an installed skill cancels existing shared work before acknowledgment. Draft edits do not cancel work. Send a new message to use the current library.

The common editor retains unacknowledged drafts by Home and member before its debounce. Reopening offers recovery explicitly. A changed sign-in cannot submit the original author’s draft. Hash conflicts pause saving until the person selects a version, and mode changes or location changes wait for the document save handshake.
