# One Ri: build specification

The [multi-device follow-up](multi-device-spec.md) sets the next personal release: honest computer status, one entry per computer, setting a computer up once and a default computer for new chats, with offline sending, a native phone app, easier connecting and a server without AI as later direction. It builds on the personal model here and adds a personal default to §3.3. The team contract stays separate.

**Unified Home transition, owner revision 20 October 2026:** [unified-home-experience.md](unified-home-experience.md) supersedes this document's separate Team presentation, prohibition on optional private Area defaults, restricted Claude runtime, isolated-worker gate and sender-only control. Team agents use the ordinary runner on the Team server. Any active member controls shared work, while prompt answers and approvals require a signed-in person. Members can edit agent folders and use their terminals. The owner accepts the shared OS account risk. Existing chats retain IDs, authors, history order and public cursors, and bind to an ordinary agent on next send. [The review map](unified-home-review.md), [decisions](unified-home-revisions.md) and [evidence](unified-home-verification.md) govern the current implementation. This branch is not deployed.

**Status:** build contract. Team shared context, decisions, direct MCP access, and the first optional team AI slice updated 2026-10-12. P8 starts from main after the reviewed P7 implementation lands, as the owner intends. P8 is new, unbuilt work. Implementation checkboxes and observed dogfood gates are separate evidence. P6.0 to P6.5 and P7.1 to P7.6 are built and tested. Dogfood gate D and the P7 gate remain unobserved. P7 was built ahead of gate D at the owner's direction (see `homes-build.md`).

**Product promise:** Open Ri anywhere and return to the same work. Use the device that fits the work without managing separate Ri lives.

This document defines the personal multi-device experience and the initial team product, followed by its first optional AI slice. It includes the behavior, technical contracts, implementation sequence, and acceptance criteria. Earlier homes, team, and takeover plans are not additional requirements. In particular, the title-based decision convention in `async-agents-v1.md` is superseded by section 9.7. Unchecked tasks describe work to implement or verify against the merged build, not shipped capabilities.

Implementation and dogfooding run in a dedicated Git worktree against isolated development instances. The running production Ri used to do this work must remain untouched. Section 10.4 defines the isolation requirements.

## 1. The experience

Start with a laptop and a phone. The laptop runs Ri and holds the person's data. Pair the phone once and use it to capture thoughts, review work, and answer agents. Someone who never adds another computer still has a complete product.

Later, deliberately move the home to a Mini or server for always-on availability, and connect the laptop as a worker. Ri and work running on the Mini remain available while the laptop is closed. Merely adding a Mini worker to a laptop-hosted home does not provide this availability. Opening the same execution on the laptop or phone shows its conversation and results. To work against local tools and files, start locally or explicitly continue the execution here.

An agent remains the same agent on both devices. Its folders do not have to match. The app remembers the association and prepares the correct environment.

My Ri is the place to do personal work and handle relevant shared work across teams. Joining a team brings assigned tasks into that view and adds a team space for browsing all of its shared tasks, notes, and Areas. It does not import the team's organization into personal Areas or require choosing an agent. The team receives no access to personal conversations, files, or execution controls. A teammate can use the team product without installing Ri locally, connecting AI, or creating a personal home.

A teammate can also connect their existing AI client directly to the team's shared work through MCP. After the one-time connection, they can ask their assistant to find a decision or update a task without opening Ri. If the team enables its own AI, members can talk with it in shared chats and return to the same record of the conversation. Tasks, notes, decisions, and deliberately shared results carry useful context between those conversations. No special knowledge-management ceremony is required.

The UI centers on the work:

- Tasks, notes, agents, executions, and the deck keep their identities across screens.
- Location is a small property of an execution, not a global Local/Remote mode.
- A reply goes to the execution the person is viewing.
- Setup appears when someone first uses a project on a device.
- Routine use after setup requires no copied command, transcript, folder path, or instance URL.
- Failures preserve work and offer a specific next action.
- The existing deck remains available across screens without a separate deck redesign in this build.

## 2. The model

### 2.1 Three separate concerns

| Concern | Meaning |
| --- | --- |
| Ownership | Personal work belongs to a personal home. Shared work belongs to a team space |
| Execution environment | A particular device, working directory, tools, credentials, and connected folders |
| Viewing surface | The browser, phone, or desktop surface displaying Ri |

Changing the viewing surface never changes the execution environment. Changing the execution environment is an explicit operation that preserves the work's identity and history.

### 2.2 One personal home

A home is the authority for personal tasks, notes, agent definitions, executions, Ri conversations, and schedules. It is initially on the laptop. It can later move to another device without creating a new personal identity.

There is one designated home. It does not switch when a device sleeps, wakes, or disconnects. Home relocation is the deliberate migration in section 10.3, not a routine execution action or automatic election. Starting an execution on another device does not move the home.

A home has a stable ID independent of its address. Changing a URL must not create another home.

A connected device talks to that home. It can also run a worker for local execution. It does not create an independent personal database. Durable delivery journals and bounded caches are allowed, but are never independent authorities for personal records.

A device's execution worker connects to one home in this release. A personal home can connect to several team spaces.

The home runs its own execution code in-process through the same execution contract. It does not need a second daemon just to talk to itself.

### 2.3 Authority

| Information | Authority |
| --- | --- |
| Personal tasks, notes, agent purpose/instructions, executions, Ri conversation history | Home |
| Shared tasks, notes including decisions, team Areas and their record associations, assignments, published output, membership, and optional shared AI chats | Owning team space |
| Personal Areas, private organization and context attached to shared work, saved shared references, personal agent/execution links | Personal home |
| Agent-to-folder associations and linked-folder paths on each device | Personal home's database, as specified in section 4 |
| Setup availability shown in the UI | Device checks reported to the home |
| Working files, toolchains, local environment, native harness resume files | Executing device |
| USER.md, SOUL.md, and personal MEMORY.md | Personal home |
| Schedule evaluation and main personal orchestration | Personal home |

The home owns configured folder associations, and each device checks whether those folders are usable there. Generated runtime manifests are readable instructions, not another editable authority.

### 2.4 Release boundaries

Build shared identity and conversation access, local execution, deliberate Git-based continuation, and team tasks/notes.

Do not build personal database replication, continuous filesystem sync, automatic execution failover, a general remote-machine shell service, universal transcript portability, or a laptop mesh. Terminals scoped to Ri executions and configured agent folders are included, as defined in section 5.6. Non-Git work can run on its configured device but does not transfer through Ri in this release.

P8 originally added direct member-authorized MCP access and optional restricted shared chat. The [unified Home transition](unified-home-experience.md) extends that contract with team-owned agents, coding environments, native harnesses and the shared workbench on the Team server through the ordinary local runner. Worker pools, team schedules, offline collaborative editing, granular per-item permissions and automatic comment-driven orchestration remain outside that transition. Content-only use and readable history still require no AI setup.

## 3. UI and user journeys

### 3.1 First run and connection

#### Desktop entry

Keep the current welcome's hierarchy: one primary button, one secondary button, and one quiet text action below them. Do not add a Personal / Team mode picker or a third large card.

| Control | Result |
| --- | --- |
| **Start a new Ri** (primary) | Create a personal home on this computer and open its dashboard |
| **Connect to Ri** (secondary) | Open an existing personal Ri or join a team using a link |
| **Create a team** (text action below the buttons) | Set up a new, separate shared space, as described below |

Use **Connect to Ri** in place of today's **Connect to an existing remote Ri**. The connection form labels its input **Ri link**, with the hint **Paste a pairing link or a team invitation.** Verify the pasted link inline and show the destination's name before confirmation, without another kind-selection screen. An authenticated response establishes which kind of Ri it is. A personal connection retains the existing unchecked **Run agents on this computer** option, shown only once the destination is verified as personal. A team connection never offers local execution or consumes a personal pairing/enrollment grant. A bare address can open that Ri's sign-in page, but is not an invitation or proof of membership.

Personal setup already happens in the main chat, not a welcome wizard. Preserve that journey, including the assistant's name/look, harness discovery and optional steps described in [main-chat-onboarding.md](main-chat-onboarding.md). Team creation and joining bypass the personal dashboard and all of that onboarding, including its background harness checks and history discovery. Do not mount it and then merely skip its visible cards.

A saved connection opens directly on subsequent launches. Failed connection or sign-in retains it and offers recovery. Never create a replacement personal home or team as a fallback. Existing-installation detection, the offline help, and collapsed Advanced recovery remain available.

#### Creating a team

**Create a team** describes an additional shared place, never a conversion of private data. The short form asks for **Team name** and **Your name**, prefilling the latter when known. Team name is editable later and is not its identity. Do not ask for Areas, agents, models, repositories, connectors, an organization hierarchy, or an AI preference.

In the desktop app, say **Hosted on this computer** and **Keep this computer awake and online so your team can use Ri.** Use the installed runtime to prepare an independent root, service, free port and credentials. Show paths and port overrides only in Advanced. **Create team** creates the space and its first owner once, then opens its Task Board. The team is usable locally immediately. A quiet **Invite people** action then reuses remote-address setup if needed, followed by a copyable invitation link. Do not require an invitation, connector or first Area before someone can create a task or note.

The person who wants an always-on server sets up the team on that server and connects to it. Offer **Host on another computer** as help from the creation form, using the existing installation/service flow. Creating on the laptop must not imply automatic cloud hosting or availability while it sleeps. A team may share hardware with personal Ri, but its creation must not replace the selected personal home, stop its worker, or copy any of its data or credentials.

Persist pending creation so an interrupted response, double click or restart resumes the same team rather than creating another. Cancelling before creation leaves the selected Ri unchanged. If creation succeeded but address setup failed, reopen that team and retry its address setup. Do not roll back useful team work or claim that invitations are reachable before verification succeeds.

#### Browser and phone entry

A browser opens a Ri that is already hosted somewhere. Do not copy the desktop's **Start a new Ri** button into a team URL and imply that the browsing phone will host it.

| Arrival | What opens |
| --- | --- |
| Existing personal Ri | Its normal sign-in or dashboard, with personal first-run conversation only when applicable |
| New server explicitly provisioned for a team, with its operator's setup grant | The same Team name / Your name form, identifying the actual host, then the team's Task Board |
| Team invitation | **Join Acme**, with the team name, the person's name if needed, and **Join team** |
| Existing team membership | The requested shared record or last team view, without onboarding again |
| Team address without membership | Sign-in or invitation instructions, never an owner-creation form |

Provisioning a web-hosted team is an explicit operator action against a new root before personal startup. It is not an unauthenticated first-visitor claim. An existing personal web session offers **Create a team** through Settings, Teams, but it leads to desktop/server setup for a separate space. It does not provision another service on that personal server through a member-facing API. Existing personal homes keep their current dashboard-first onboarding.

#### Joining and returning

An invitation is the normal member journey. Opening it in a browser works without an app download, personal home or AI. An optional **Open in Ri** action can hand the same invitation to the installed desktop app. Pasting it into **Connect to Ri** gives the same result. Desktop team-only viewing stores the member connection without creating a personal task database or worker.

Joining confirms the team and member identity, then opens the linked shared record when one is present, otherwise the team's Task Board. Redeeming an invitation once and reopening its link while signed in must return to the team, not create a duplicate member. Expired or revoked invitations explain the problem and offer a new link from the owner. An unreachable team preserves the entered link and offers Retry, without treating the attempt as a successful join.

Inside an existing personal Ri, **Settings, Teams** offers **Join a team** and **Create a team**, along with connected teams. Joining there connects the team to that personal home after showing **Your assigned tasks will appear in My Ri. Your personal work stays private.** Joining directly on a team website establishes membership only. Offer **Connect to My Ri** afterward, as an optional action that uses the same member identity and explicitly authorizes the chosen personal home (section 9.3). Never discover or connect a personal home silently. This personal connection is P7, not a prerequisite for P6's standalone team.

When an invitation opens in a desktop app already connected to personal Ri, use that in-app joining flow and disclosure. Preserve its personal connection, worker and pending drafts. Do not treat the team invitation as a request to replace the desktop's personal Home connection. A fresh desktop with no personal connection simply joins as a team viewer.

#### Personal device connection

Connecting to a personal home saves its ID, address, and a scoped credential. A connected installation must fail with a useful connection state rather than silently create a new home. Team membership credentials use the separate boundary in section 9.1.

Pair a phone through the existing QR/link flow. Explain once that a laptop-hosted Ri must be awake and reachable for phone access. No Ri cloud account is required. An optional remote-access provider may require its own login.

Reuse the existing remote-base-URL settings, reachability checks, Beamd connection, and QR/token pairing. Prefer an already configured reachable HTTPS address. If none is configured, offer the existing Beamd flow or an owner-supplied HTTPS address. Local-only use needs neither. Do not introduce another tunnel service, identity service, or certificate-pinning system. Existing local TLS support does not itself provide a reachable, browser-trusted LAN or public address.

Viewing access and local execution enrollment are separate. A browser login does not turn its device into a worker. Enabling local execution requires a local enrollment action and home authorization.

Extend the existing device-pairing surface for enrollment: an authenticated owner creates a short-lived, single-use worker enrollment grant, the locally approved companion redeems it, and the home issues that worker's scoped credential. A viewing credential is not silently promoted to worker authority. The companion then establishes an authenticated association with its local browser for This Mac and local opening actions. If a loopback bridge is used, require a per-device proof and an exact allowed-origin check. Do not use hostname heuristics as authentication or add a second account/login flow.

The existing Electron app is the desktop companion. It supplies the Home viewer, worker installation, start at login, reconnect, local folder selection, editor opening, and Stop local execution. The browser remains another viewer of the same Home. CLI installation is acceptable for internal dogfood, not the finished personal installation journey. Reuse the shared service and update controller described in [desktop.md](desktop.md).

### 3.2 Navigation

Preserve the current personal shell in [rail.md](rail.md): the assistant's named home row, chat actions, places, agent/recent list, and Settings. My Ri names the combined personal work context. It does not rename the assistant or replace the home row's single-click navigation with a menu.

Once a personal home has a connected team, add one compact space selector in the rail footer, above the existing Settings / Connect accounts row. It lists **My Ri** and teams by name, such as Acme and Family, plus **Join a team** and **Create a team**. Use the same selector in the phone's navigation and keep it accessible in the collapsed rail. Show the current team name persistently while browsing a team. A person with no teams keeps today's personal chrome and discovers teams through Settings, Teams. Do not add another rail column, Agents / Apps / Teams mode tabs, or an All space. A private-only filter may narrow My Ri, but is not another home or space.

**Space colors (2026-11-30).** On the phone (and the folded rail) the selector is the space's mark itself: a control-size button filled with the space's color, holding its initial, logo or My Ri's house, so the top bar keeps room for plan usage. Marks everywhere take the controls' shape (a circle, or a rounded square under `data-control-shape='rect'`), never a tile inside a circle. A mark tells spaces apart by color. Each Home has its own color (`home.color`, one of the coordinator palette in `src/lib/home/home-color.ts`): the person picks My Ri's, a team's owner picks the team's for everyone (`setHomeColor`, owner only in a team). My Ri reads a team's color on every sync pass (`team_connections.team_color`) and keeps this person's own pick for it (`team_connections.color_override`, `spaces.setColor`), which wins in My Ri and its team spaces and never reaches the team. The open team's own color is read live. With no color the mark keeps its plain look (a team's initial on the theme's solid, My Ri's house on the button's gray). Colors are picked in My Ri's Settings, Teams (Colors) and in a team's Settings, General. Team labels on shared work in My Ri carry the same color. A team's own window, outside My Ri, shows the team's color, since it has no personal picks to read.

| My Ri | A team space, such as Acme |
| --- | --- |
| Private tasks, assigned shared tasks, and shared tasks explicitly added to personal work | All of that team's shared tasks and assignments |
| Private notes and deliberately saved references to shared notes | The team's shared notes |
| Personal Areas | The team's own Areas |
| Personal agents and executions | Deliberately published results and, once P8 is enabled, shared team AI chats. No personal execution inventory or team coding environments |
| The person's Deck | Ordinary shared task and note views, with no personal Deck |

Keep a shared item's team label visible in My Ri, regardless of its personal Area. Source filters let the person see all their Acme work without creating an Acme Area. Joining a team does not create personal Areas, clone its Area tree, or ask for Area or agent mappings. Section 9 defines personal organization and shared record identity.

Selecting a team changes browsing context only. It never stops or relocates personal executions or changes their control targets. Opening a team on the phone must not navigate the laptop away from its execution. Filters, panels, scroll, and focus belong to the viewing surface. Task state and review state belong to the shared work.

An agent appears once in the personal rail regardless of how many devices have its folder or which team's tasks it helps with. Setup lists the available devices and gaps. A connected personal user can choose Work with agent on a shared task without exposing personal agents as team-owned resources.

In a team, the home row is the team name and opens its Task Board. Provide Task Board, Notes, shared Areas as ordinary organization/filtering, shared search, and team settings. Create and capture actions in that context create shared tasks or notes with the team audience visible before submission. Do not route them through personal Quick Capture or an AI composer. The default board shows shared tasks, with **Assigned to me** as a filter. An empty team offers **New task**, **New note**, and, for the owner, **Invite people**. Areas are optional, not a prerequisite.

The team shell omits the personal main chat, Deck, personal chat/agent inventory, local Apps, personal Calendar, Schedules and Triggers, and personal model or worker setup. Those personal capabilities keep running when their owner browses team work. A standalone team member sees the team name without a fictitious My Ri entry. A single team needs no always-visible switcher, and Settings retains connection actions. Team settings contain shared preferences and the owner-only People, invitations and later connector administration. Desktop Settings remains a separate local device surface.

Team settings use the same sidebar and phone navigation as personal settings. Your account comes first, followed by General, Team address (owners), Conversations, People, AI & Models, Voice, Skills, Areas and Team in other agents. Your account replaces the label Your access, and Team address replaces Remote access. Their existing `access` and `remote` URL section IDs remain valid. The member name and avatar open Your account directly, including a collapsed rail, and the phone Team menu offers the same destination. Direct viewers see a Connect to My Ri action near their account. A Team shown through personal Ri instead displays Connected to My Ri.

Team address displays the saved URL and a checked Online, Not reachable or Not set up state. Online requires a probe that proves the URL reaches this Team. Owners can check again, reconnect the saved Beamd name or explicitly change the address. A failed check preserves configuration. Connect to My Ri, device sign-in and invitations keep address recovery inside the originating pane and automatically create the requested link after successful setup. Members who need owner help receive an explanation there. Each settings section has its own heading and linkable URL. Changing sections keeps unfinished forms and one-time links in memory while the dialog stays open. Provider-neutral prefix setup remains a separate, focused first-run step.

P8 adds MCP connections for each member (since 2026-10-27, one key per agent under **Team in other agents**, Connect your agent until 2026-11-18, docs/external-ai.md), independent of whether the team runs AI. It is optional access for an assistant running outside Ri, not a prerequisite for chat inside Ri. Built-in shared chat is configured under **AI & Models**. Enabling a configured team AI first adds **Team chat** to team navigation. It opens the shared main conversation, with ordinary chat history and **New chat** available there. Keep Task Board as the team landing page. Show the team audience and message authors in the chat, without requiring agents, repositories, a Team brief, or a new onboarding decision. Turning team AI off retains that navigation entry when history exists, with readable history and an explanation of why sending is unavailable. A team that has never used hosted AI gets no empty chat setup surface.

Search, create defaults, selection, caches and recoverable drafts are scoped to the selected authority and member. A private draft never becomes a shared draft merely because the person switches spaces. Use existing save/draft guards when changing views, and preserve each space's navigation. Reuse shared task/note components with explicit context rather than mounting a personal dashboard and hiding some buttons.

### 3.3 Starting and replying

For a new execution:

1. Use the agent's saved default device.
2. Initially use the home when a usable setup exists there. Otherwise use the first setup the person explicitly enables.
3. A plain start asks nothing: it uses the default. Choosing another device is an escape hatch, never a step: the quiet Run on control in the desktop launcher, and New execution on… in the agent's ⋯ menu on the phone. With one device there is nothing to choose.
4. A one-off selection affects that execution. Offer Make this the default in the same menu as an explicit action, not an automatic side effect.
5. If the selected device is unavailable or unprepared, explain the problem. Do not silently substitute another device.

For an existing execution, replies, interruptions, permission answers, file views, and execution actions route to its owner. Merely opening it never changes that owner.

Use stable names such as MacBook and Mac Mini. This Mac is a secondary convenience label only when the viewing client is authenticated to the local companion. Hostname, localhost, IP address, and tunnel URL do not establish physical identity.

Name the device on an execution only when it isn't the home, on desktop and phone. The standard case goes unsaid and the exception is always visible, so an unlabeled execution runs on the home. The device is always in the execution's details, and moving it is in its menu. Most replies require no thought about it.

### 3.4 Bringing work here

Amended after gates B and C started (the simplification pass, [docs/homes-model.md](homes-model.md)). One action per device in the execution's location menu, named by the device, from any screen:

| Action | Result |
| --- | --- |
| Move to MacBook | Stop the source, transfer a checkpoint, prepare the environment there, and continue the same Ri execution on MacBook |

Every other device that runs agents is listed. The page never needs to know which device it's on, so moving needs no browser linking. Each move says why when it can't happen yet: the source or destination isn't running Ri (with how to start it), a move is already under way, or the work isn't in Git.

Complete a move off the laptop before closing it. Sleep does not move its work, and a sleeping source cannot complete a transfer. A future sleep reminder is not a prerequisite for this flow.

When the agent isn't on the destination yet, the move sets it up there first, from the app: Copy it from Git (the standard case: the remote of the agent's folder on the home, into Ri's projects folder there, its references coming along beside it as on the home, or reusing one another agent there already has), or Use a folder that's already there. A reference that can't be found is asked about once, with Go without it. The result is the same setup `ri setup attach` makes, attached to the existing agent. The same setup is offered wherever a device is chosen: New execution on…, and the launcher's Run on control. When local execution is not installed, the action leads to companion setup (P5.4).

Open code here (a read-only review checkout on this device, §8.1) is built and parked off the menu until it earns a place: seeing work from anywhere already covers the chat, changes, files and terminal, and moving covers working on it locally.

A phone can follow, reply to, interrupt, and answer an execution on any connected personal device, and move it.

The in-app terminal follows the execution. A laptop viewing a Home-owned execution controls a terminal on Home in that execution's folder. After Continue here succeeds, opening the terminal creates a fresh shell in the laptop's destination worktree. Shell processes do not migrate, and opening a review checkout does not move the execution's terminal. There is no separate global terminal device toggle. Show the terminal's device and working folder.

### 3.5 Connection and delivery states

| Situation | What to show | Recovery |
| --- | --- | --- |
| Home unavailable | Cannot reach your Ri on MacBook | Retry or connection details. Retain the unsent draft |
| Worker unavailable, home reachable | Waiting for MacBook. Your message is saved | Cancel before delivery or wait |
| Worker lost contact during a turn | MacBook disconnected. Last heard from… | Show last received output. Do not label it stopped |
| Project/reference missing | Choose the Ri / Agentex folder on this Mac | Relink the relevant folder |
| Setup command failed | Setup failed on MacBook | Show its output and Retry setup |
| Delivery acknowledgement uncertain | Message delivery could not be confirmed | Reconcile before offering an explicit retry |
| Reviewing an older commit | Reviewing commit … | Refresh when a newer published commit is available |
| Transfer failed | Could not continue on MacBook | Explain the failed stage and show the safe resume/retry action |
| Team unavailable | Acme could not be reached | Show the last update and retain the draft |

Use Asleep only when the device explicitly reported sleep. A timeout means unavailable, not asleep.

Saving at the home is not delivery to the harness. Keep saved, waiting, delivered, failed, and uncertain states distinct.

### 3.6 The deck

Keep the name Deck and the current completion, daily generation, and refresh behavior. The existing morning trigger and first-open daily generation continue to run only at the designated home, subject to their existing settings. This build changes where the deck is served from, not its product semantics. A fluid-palette redesign is potential future work in section 12.4.

## 4. Agent identity and local folders

### 4.1 The home's database holds every device's folders

Decided after gates B and C (§12.1): an agent's folders on every device are kept in the home's database, and nowhere else. Setup files in project folders (`.ri.local.json`, P1.4) gave three copies to keep in step, a restore flow for a deleted file, and states like wrong home and duplicate, for independence nothing uses: nothing runs on a device without its home sending it, and setup happens in the app.

What the home keeps:

- **The agent**: its name, purpose, standing instructions, files to copy, scripts and integration scope. Unchanged.
- **Linked folders**: what the agent uses beside its project, defined once, each with an alias and a description, for one agent or for every agent. A linked folder is a folder, or another agent's project folder.
- **Per device**: the agent's project folder there, and where each linked folder is there, or that the device goes without it. A linked folder for every agent has one place per device, so every agent on that device uses it, and changing it there changes it for all of them.

The device checks that its folders exist, and reports what it finds: when they change, when it connects, and when work starts there. A folder that's gone blocks work there, with the way to fix it: choose where it is now.

Whether an agent is a git agent comes from its project folder on the home. It's read again every time that folder is chosen, even the same one, so pointing an agent at a repository or away from one corrects the record, and saving the folder again corrects an old one. Chats that started before the folder was a repository stay in the folder, and new ones get worktrees.

The example layout from before, now as the home keeps it:

| Device | Ri's project folder | agentex (for every agent) |
| --- | --- | --- |
| MacBook | ~/dynamism/ri | ~/dynamism/agentex |
| Mac Mini | ~/ai-task-manager | ~/code/agentex |

A project folder hosts one agent per device in this release. Review checkouts and execution worktrees are derived locations, not setups.

### 4.2 Setting up

In the app, the agent's Setup tab has a switcher across the person's devices. For the one chosen, it shows the agent's project folder there and each linked folder, each with whether it's there, Change and, for a linked folder, Go without it. Add a linked folder defines one and says where it is on that device. Set up on another device offers Copy it from Git or Use a folder that's already there (§3.4). Remove from this device takes the agent off it, on any device but the home, where the agent lives: its folder there is changed instead.

Choosing a folder uses a folder browser for that device: the home lists its folders through its worker, one folder at a time, within the person's home folder, so a folder on the MacBook can be chosen from the phone. A typed path works too, checked on that device.

A linked folder that isn't chosen on a device blocks work there until it's chosen or gone without, unless setting up can bring it: a copy brings a linked folder along beside the project as on the home, or uses the one another agent there already has.

`ri setup` on a device does the same through the home: attach, choose a linked folder, relink after a move, detach.

A linked folder that's another agent resolves to that agent's project folder on the same device.

### 4.3 Resolution and real dependencies

Each device's folders are absolute paths on that device. Never resolve a linked folder from a generated worktree's directory.

Prepare a resolved environment manifest for each execution: source folder, actual execution cwd, connected folders, Git checkpoint, and available capabilities. Deliver it through session instructions and a readable local runtime file outside the source repository. A local harness does not need to query a remote database to discover its own effective paths.

Do not treat a generated manifest as editable setup authority.

Do not rewrite old transcript text to substitute new paths.

Preserve the repository's actual internal layout when creating a worktree, including an agent's subdirectory within a monorepo. Build dependencies inside the repository continue to use ordinary project paths. Explicit reference mappings identify their configured folders and are not silently retargeted to another worktree.

A connection to Agentex for reading context does not install it, update it, or satisfy a package dependency on it. Reuse project setup scripts, Git configuration, and environment files. Do not infer or recreate arbitrary dependency graphs.

Use the destination device's own local files-to-copy rules and source files when preparing its worktree. Never copy source-machine secrets during transfer. Keep portable project setup/start/teardown commands in the existing agent recipe, preferably invoking repository scripts. Do not add per-machine command override profiles in this release.

Projects that require an existing working layout can use the existing explicit live-execution mode. That mode must identify the source checkout it edits and preserve its existing confirmation. Continuation into another device uses an isolated worktree. If that environment cannot run the project, stop with a setup error rather than silently use or overwrite the destination's main checkout.

## 5. Runtime and conversation contract

### 5.1 Minimum records and interfaces

Extend existing records rather than create a parallel execution product.

| Record | Required meaning |
| --- | --- |
| Home | Stable personal authority ID, separate from network address |
| Device | Stable ID for everything that reaches the home: its own machine, computers that run agents, phones and browsers. Human name and kind, the keys it signs in with, whether it runs agents (the home, or its active worker key), last contact |
| Workspace setup | Agent ID plus device ID, the agent's folder there and where each linked folder is, what the device found when it last checked, availability |
| Execution placement | Execution and chat identity, owner device, ownership generation, cwd, code checkpoint, native session ID and device-qualified native path when exposed by the harness, start/end reason |
| Command | Stable command ID, actor, target, ownership generation, payload, delivery state |
| Worker event | Stable event identity, placement/generation, source sequence and revision where a provider part is cumulative |
| Space connection | Space ID, member credential, assigned-work cursor/freshness, external record identity |
| Shared reference and private overlay | Space ID, record kind, and source record ID, with personal inclusion, organization, context, and personal work links kept separately from cached shared fields |

Preserve the existing Ri execution and conversation identities across placement changes. Record native-session binding history, rather than losing the old binding when a new harness session starts.

Use a small runner interface for start, send, stop, pending-input answers, preparation, and execution-scoped reads. Home bookkeeping, scheduling, and notification delivery stay outside the worker runner.

Reuse EventWriter, the existing executor/harness adapter, session credential machinery, shared queries, and session message route. The remote event writer must support both inserts and cumulative part replacement.

### 5.2 Connection

The worker opens an authenticated outbound SSE command connection to its home and sends acknowledgements, events, and artifacts over HTTP. Reconnect uses the durable delivery positions.

Use HTTPS for remote addresses. Local development can use loopback HTTP. No inbound laptop service exposed to the network and no laptop-to-laptop connection is required.

The home can send only defined operations against enrolled setups and owned executions. Do not add arbitrary-path filesystem endpoints or a generic remote run-shell action. Execution-scoped and agent-folder terminals use the same authenticated owner routing, as defined in section 5.6. Starting an execution, a terminal, or a configured project script remains subject to that setup's execution authorization.

Protocol versions must be checked before dispatch. An incompatible worker shows Update Ri on MacBook rather than receiving a command it cannot interpret.

### 5.3 Message flow

1. The user or authorized personal agent submits a message to the home.
2. The home authenticates the actor, authorizes the target, and persists the message with a stable ID.
3. The home delivers the command to the execution's current placement.
4. The worker injects it through the harness adapter and records/returns the delivery acknowledgement.
5. Assistant output, tool events, results, questions, and pending-input requests flow back to the home.
6. The home persists them and updates every viewing surface.

This applies to local executions too. Both sent and received conversation events belong in the home's database. Native harness files remain on the executing device.

Connected-device CLI actions use the home API and preserve the caller's signed session identity. They must not fall back to local database writes when the home is unavailable.

Independent terminal sessions remain read-only imports unless explicitly adopted through a supported control path. Reading a transcript does not establish control over the terminal that produced it.

### 5.4 Delivery, outages, and revocation

- Persist commands before sending and deduplicate by command ID.
- Persist worker events to a durable local journal before reporting them. Acknowledge contiguous positions and replay unacknowledged events.
- Apply cumulative provider parts by revision. A late replay cannot overwrite a newer part.
- A crash between harness delivery and acknowledgement is uncertain. Reconcile against available native history. If it cannot be resolved, show uncertainty and require an explicit retry rather than risking a duplicate turn.
- Cancel only commands that have not crossed the delivery boundary. An in-flight command may require stopping the execution instead.
- Bind pending-input answers to the exact request ID, chat, placement, and ownership generation. Reject stale answers.
- A home outage permits an already-dispatched turn to finish under its existing permissions while the worker journals output. No new turns or new remote approvals are accepted until home authority is revalidated.
- The local companion can always stop its local execution. A remote stop or revocation takes effect when received. Disconnection cannot guarantee immediate cancellation of an already-running process.
- The home never reassigns an execution because contact was lost. Unknown is not stopped.
- On reconnect, check revocation and ownership before processing queued commands. Revoked workers cannot resume control by replaying an old queue.
- All operations that can start or affect execution, including restart, archive, scheduled actions, commit/PR helpers, and agent main chats, use the same owner routing.

Upload attachments/artifacts that Ri promises to retain and store their metadata at the home. Materialize input attachments on the receiving device. Do not send a home-only disk path as a worker input or present a worker-only path as a durable download.

### 5.5 Selected terminal history from connected devices

Include read-only import of selected laptop terminal chats in this release. Reuse the existing provider history discovery, parsing, and import behavior on the device that owns the native files. The worker sends selected parsed history and later additions through the authenticated delivery path to the home.

Selection is explicit. Do not automatically upload all local history. Qualify discovery/import identity by device, provider, and native session identity, and deduplicate repeated imports. Reconcile any known Ri-managed binding before creating another conversation. A native path always belongs to its source device.

Show an imported chat's source device and read-only state. Reading it on a phone does not enable sending into its terminal or move its native session. Unavailability retains the last imported history and its freshness. Do not edit native files/indexes, move transcripts, or make arbitrary local file paths downloadable. Preserve existing supported adoption on the home, without extending that authority implicitly to connected terminal sessions.

### 5.6 In-app terminals and CLI location

Reuse the existing terminal panel and PTY implementation. Execution terminals run on the execution's owner device in its working folder. Agent-folder terminals run on the agent's configured device in its resolved source folder. Resolve the folder on that device from the owned execution or enabled setup, never from a caller-supplied arbitrary path or the home's compatibility cwd.

Keep Home-owned terminals working from any authorized personal viewing surface. Add terminal creation, listing, input, output, resize, and close through the connected worker for worker-owned work. Use the existing authenticated home/worker association, with no inbound laptop service or general SSH client. Check terminal identity, device, and current ownership on control operations. A scoped terminal is still a trusted shell, not a promise of filesystem confinement.

Opening the UI elsewhere does not create another shell or change its machine. Reuse existing terminal lifetime and bounded output replay across view changes and reconnects. Terminal input is live interaction, not an offline command queue. Disable input while disconnected and do not replay unconfirmed keystrokes automatically. An unavailable worker shows a location-specific unavailable state, never a fallback shell on Home. Permanent lack of worker-terminal support does not satisfy this requirement.

Continuation stops the source execution's terminals and their owned processes before checkpointing, along with its other writers. The destination offers a fresh terminal after ownership changes. Do not route an old terminal ID to a new shell or carry its pending input forward. Agent-folder terminals remain bound to their own configured folder and do not move with one of the agent's executions.

Home's own terminal (Home, More, Terminal, added 2026-10-05) runs on the home's host, in the home folder of the user the server runs as (`homeTerminalPlace`, owner key `home`). The server resolves that folder and the caller can't name one, it never runs on a worker, and its shells are the home's, apart from every execution's and agent's, outliving the tab and the page like theirs. It is not the general remote-machine shell service ruled out above: it reaches only the machine already serving the home, through the same personal authorization, and a folder was never a boundary for a shell there (any agent-folder shell can `cd ~`). It's for the box's own chores, which belong to no agent: installing or signing in to a harness, `ri perf`, updating tools. The phone gets none, like every terminal.

An ordinary terminal command runs on the machine hosting that shell. Supported Ri CLI data actions reach the connected home API, execution controls target the execution's owner, and local setup actions operate on the invoking device's configuration. The CLI's connection to Home does not turn the surrounding laptop shell into a Home shell. Imported independent terminal chats remain governed by section 5.5 and are not made controllable by this terminal feature.

## 6. Trust without a permission platform

The initial security model has a personal owner, enrolled devices, authenticated sessions, and team owner/member roles. It does not introduce a custom policy language or folder-by-folder enterprise ACL system.

Enforce these boundaries in the server/action layer and again at worker dispatch:

- Browser viewing credentials do not grant local execution enrollment.
- A worker accepts only its registered home's commands for enabled setups and current placements.
- The actor is derived from credentials, never accepted as an arbitrary caller-supplied human/session ID.
- Agent messages keep their stored provenance and a sender label in the harness prompt. The label identifies the agent and does not imply the human just approved its instruction.
- A personal coordinator can dispatch within its delegated authority. Agent-to-agent messaging cannot approve a human permission request or increase that authority.
- Team membership and incoming team content never authorize personal execution or access to private context.
- Revocation prevents new authorized operations. Credential material is never returned in ordinary device lists or stored in project configuration.

A folder mapping describes the environment. It is not a filesystem sandbox. Preserve existing harness permission modes and enforce the selected mode through the harness's supported controls. During local execution enrollment, clearly distinguish a sandboxed setup from trusted device access. Do not promise folder confinement where the harness cannot enforce it.

Treat task bodies, comments, integration content, and other agents' messages as content with an identified source. Filtering dangerous phrases is not the enforcement mechanism.

Expose only execution-scoped file/diff views to remote clients. Keep local native-editor opening in the companion. Provide the scoped in-app terminals in section 5.6 through personal authorization, never team membership. Existing preview support must preserve authentication and browser-origin boundaries, and must never advertise a worker's localhost URL as reachable from a phone. A general remote-machine shell service and a new preview tunneling platform remain outside this build.

## 7. Persona, orchestration, and schedules

USER.md and SOUL.md are canonical user-owned files at the personal home. Seed them only when absent. Do not copy machine paths into persona or overwrite user edits during setup.

Trusted personal workers receive the relevant content through session instructions. Runtime materializations stay outside source repositories. A change applies to a new session or an explicit instruction refresh, not a silent mid-turn rewrite.

MEMORY.md remains authoritative at the home. A worker can submit a finding to the home coordinator, which applies any memory update through the home-side file operation. Do not maintain writable memory replicas.

The main personal coordinator, scheduler, AI heartbeat, and deck maintenance run on the home. The laptop may be that home. There is one scheduling authority.

An agent's main chat has a fixed device, initially the home when that agent is set up there, otherwise its saved default device. Its history stays visible while its device is unavailable. It is not automatically cloned or relocated.

New scheduled executions run on the home. An action targeting an existing execution routes to that execution's device. Unavailability produces a waiting/skipped/failed outcome according to the action, not a duplicate execution elsewhere. Device-specific cron configuration is excluded from this release.

Worker liveness signals and the AI heartbeat are separate mechanisms. Sleep of the home stops its availability and scheduling. Internet access on a laptop does not imply that its home is reachable.

Preserve the scheduler's existing overdue behavior: when the home next ticks, an overdue trigger is considered once and advanced, subject to its active-hours and dispatch rules. Do not replay every missed interval. Show Runs when MacBook is awake for a laptop-hosted schedule. This is an explanation of the existing scheduler, not a second scheduling system.

## 8. Reviewing locally and continuing elsewhere

### 8.1 Open code here

Parked off the menu in the simplification pass (§3.4). The capability below is built and kept.

Git owns code versions and transfer. Ri coordinates existing commit/push/fetch/worktree operations and opens the result. There is no live filesystem copy, background capture of unfinished edits, or separate snapshot format.

Fetch the execution's latest published Git commit into a separate local review worktree using the target device's setup, then open the editor. Do not check out over dirty or unrelated work.

Label the commit and its source device. New source progress does not mutate the local checkout automatically. Refresh updates only a clean review worktree.

The active execution can keep running. Ri must not automatically publish review-checkout edits to its active branch. An external editor is not read-only, so detect local changes and preserve them. Offer Continue here or an ordinary independent Git branch when the person wants to edit.

If a review checkout already has edits, Continue here must explain that they are separate from the source execution. The person can keep that edited checkout and continue into a clean worktree, or resolve those edits before transferring. Never silently combine them with newer source work or imply they were included in the continuation. The normal local editing path is to choose Continue here before making changes.

If the execution has no published commit, offer the ordinary commit/push flow on the source or wait. To include newer uncommitted changes, first finish or explicitly pause the source execution, then commit and push through that same flow. Coordinate this with its existing Git operations and confirm that the harness and any owned background tasks have stopped editing the checkout. Never commit files while the agent is still changing them. Do not add a separate live-snapshot feature or temporary-index/custom-ref protocol in this release.

The execution's normal Files, Diff, and live Preview continue to refer to its owner. A local review surface is explicitly labeled. Opening a committed version locally is not execution transfer.

### 8.2 Continue here

Continuation preserves the Ri execution, its chat history, task links, and agent identity. It changes the device, working directory, and native harness binding.

This is the later P4 capability, after ordinary multi-device execution and messaging work. It does not copy a native transcript. The Ri conversation is already stored at the home, and the destination starts a fresh harness session with the handoff in section 8.3.

The first release transfers Git-backed work only. Both source and destination must be reachable, and the destination must already be enrolled.

The operation is:

1. Validate the destination's local configuration, harness, permissions, Git access, and project recipe.
2. Acquire a transfer lock for the current ownership generation. Hold new messages at the home.
3. Stop the source and confirm the harness, execution terminals, and their owned tool processes have stopped. Keep unrelated terminals and processes running.
4. Flush final events and record the acknowledged conversation checkpoint and source Git state.
5. Prepare a Git checkpoint. Include tracked changes. Surface untracked files for explicit inclusion and exclude ignored/local configuration and secrets. Publish through the configured remote without force-pushing.
6. Fetch on the destination and verify the exact commit. A matching branch name is insufficient.
7. Prepare an isolated target worktree, local files, connected folders, and setup scripts.
8. Create the handoff described below.
9. Atomically assign the next ownership generation to the destination. Old-generation commands are invalid.
10. Start the destination session, record the new native binding, append a continuation event, and deliver held messages once. The terminal now opens a fresh shell in the destination worktree. Source terminal IDs and pending input cannot control it.

Show progress in one surface: Preparing, Saving work, Setting up MacBook, Continuing.

Stopping the source includes the execution's harness, its tracked background tasks, execution-owned setup/start processes, and its supervised preview. Reuse the executor's close/stop-task controls and the preview supervisor's process-group handling, and await confirmation. An interrupt request alone is not proof of a full stop. Do not stop unrelated services. If a relevant process cannot be confirmed stopped, fail the transfer safely. A destination preview starts only after its setup is ready.

If the source is unreachable, do not transfer. Offer to wait or return to its last received history. Recovering from a last-known checkpoint while the source might still run is outside this release.

### 8.3 Handoff and failure behavior

Start a fresh native harness session on the destination with:

- Goal and current task.
- Completed work and key decisions.
- Next action and unresolved questions.
- Exact Git checkpoint and relevant file changes.
- Links to the earlier Ri conversation and relevant tasks/notes.
- The destination's resolved environment and available tools.

Generate a concise summary through the existing harness helper when available. Always retain a deterministic handoff containing the known task, checkpoint, latest messages, and history links if summary generation fails.

The receiving agent can read prior conversation through authorized home actions. Record Continued on MacBook with a handoff summary once in the chat. Do not represent this as preserving the original native context window.

A failure before ownership changes leaves the source stopped and resumable. A failure after ownership changes leaves a single failed/stopped destination that can be retried. Never automatically resume both.

Retain the source checkout, native files on both devices, native binding history, and transfer record. Do not delete branches or source artifacts during success cleanup. A rejected push, divergent branch, failed script, dirty target, or missing reference stops at the relevant stage without stashing, resetting, force-pushing, or discarding files.

### 8.4 Native session transfer

Native harness-session transfer is not required or enabled by this build. The central history plus handoff is the supported continuation contract.

After actual use, test native transfer on two real devices if handoff quality is a material limitation. A future implementation must verify context, tools, cwd, permissions, provider settings, and version compatibility, with an explicit fallback. Historical single-machine tests are not acceptance evidence for that feature.

## 9. Teams without mandatory AI

### 9.1 Standalone team product

A team space uses the same application with a separate shared authority and member identities. Its first release includes tasks, notes, shared Areas, assignment, keyword search, attachments, activity attribution, invitations, and supported integration use. Reuse the existing Area concept for organization within the team. Areas do not introduce a new permissions boundary.

Create a new space with its own data root. Do not turn an existing personal home into a team by flipping a flag over private data.

The space runs on a deliberately chosen host using the existing Ri server and remote-address setup. It can share a physical device with a personal home, but uses its own root, process, free port, credentials, and configured address. Teammates connect to that address. This does not require a new hosting platform or make the space a replacement personal home.
A teammate can join in the desktop app, a browser or on a phone without a personal home, worker, repository, harness, or model subscription. The team UI has no personal deck and no empty agent/execution setup. Section 3.1 defines creation and invitation entry, and section 3.2 defines the team shell.

Reuse the existing `home.kind` (`personal | team`) and stable home/host identity machinery. Persist the explicit team creation intent before normal startup, then create the identity as `team` from the outset. Do not first boot a personal home and patch its kind afterward. Startup must resolve the authority kind before starting personal schedulers, main chats, harness discovery, import discovery, embeddings or app runtimes. A failed or unfinished team setup stays in team setup/recovery and cannot fall through to personal initialization. Creating the first member/owner must be retry-safe and restricted to the trusted local creation flow or a single-use operator setup grant for that new root. There is no public claim-an-unowned-team endpoint.

Team membership is distinct from personal device pairing and worker enrollment. A member has a stable ID and can have separately revocable sign-ins on several clients. Invitations create or admit that member, while signing in on another device authorizes the existing member rather than creating another one. Use member-bound grants for that sign-in. Neither a shared team URL nor matching display names prove identity. Personal-home connections act as that member using a credential scoped to that team. Do not reuse a personal device/host key as a membership credential.

The team owner administers membership and shared data. Running or updating the hosting service remains an installation-owner capability. A team member or owner session never inherits the personal native bridge, personal device pairing or host update authority. Team agent folders and terminals follow section 9.9, including its accepted shared OS account risk. Reuse the desktop's isolated trusted setup/settings surface for local host administration. Keep team viewer credentials, cookies, caches and local drafts separate from personal viewer state.

Initial roles are:

| Role | Authority |
| --- | --- |
| Owner | Membership, invitations, space settings, integration administration, and ordinary shared work |
| Member | Read shared content, create/edit tasks, notes and team Areas, organize shared records, assign work, change task status, and use explicitly published integration features |

All published team records are visible to members in this release. Private per-item sharing and corporate device compliance are outside scope.

Use expiring invitations, member-bound credentials, and revocation. Checking permissions is required at every API/action/attachment boundary, not only navigation.

Preserve human/agent/system attribution for changes inside Ri, whether initiated locally or remotely. Team history identifies the responsible member and whether an agent acted, for example Trey changed this versus Trey's agent changed this. Extend existing version/lifecycle metadata with member identity and authenticated actor context. Do not expose private session contents or rely on a caller's unsupported claim to be human. This is for explaining task/note edits, status changes, and published actions. It does not alter Git authorship or add per-keystroke/code-edit surveillance.

### 9.2 AI and integrations

Every team starts without hosted AI. Disable model-dependent onboarding, background model dispatch, embeddings, AI triage, and AI schedules at the execution boundary, from the first startup and first page load. Ambient API keys or already signed-in subscription harnesses must not override this setting. Keyword search and ordinary CRUD continue to work. Personal chat import, local apps and app/skill builders are not team capabilities in this release, and must not start through hidden personal hooks or reused routes.

There are two independent capabilities. Member-authorized tools let a personal Ri agent or an external AI client read and update shared records, with no AI running at the team (section 9.8). Optional hosted team chat runs an agent for the shared conversation (section 9.9). The first does not require the second, or a personal home. Enabling hosted chat does not enable personal automation or unrestricted team execution.

P6/P7 establish the useful team product. P8 adds hosted chat only after its runtime and membership boundaries work. Until then, do not expose an Enable AI control. Once implemented, the owner explicitly configures it in **Settings, AI & Models**, with the host/runtime and credential source identified. Existing shared work remains available when it is disabled, misconfigured, or temporarily unavailable.

Run the first team pilot with shared tasks and notes before making integrations a requirement. Keep the bounded integration flow in the build, after that pilot. Reuse the current deterministic task-source integration adapter:

1. An owner connects a supported task provider for the space.
2. Members browse/search the published task-source list.
3. A member attaches a selected external task link and visible summary to a shared task.

The connection is explicitly for shared use. Credentials stay on the space host. Do not expose unrestricted integration actions to members. This feature does not implement bidirectional external-provider sync or promise a human UI for every integration toolkit.

### 9.3 Connect a personal home

A personal home connects to the space as a member. The space receives no credential for the personal home.

**Join a team** initiated inside My Ri combines accepting membership and authorizing this personal home. **Connect to My Ri** from an existing team session authorizes the home for the same member. Bind the result to that home, space and member, and make reconnect/retry idempotent. Store the team credential and shared-work cache at the personal home. Its other clients see the connection without joining again. A direct team-only browser/desktop sign-in stores only that client's membership session until the person chooses this connection. If they have no personal home, continuing to use the team is complete onboarding, not an unfinished setup state.

Assigned shared tasks appear automatically in My Ri. A person can also choose Add to my work on a shared task, including one that is unassigned. This saves a reference for personal planning without duplicating the shared task, changing its assignment, or dispatching an agent. Removing an explicitly added reference does not delete the team task or hide an obligation still assigned to the person.

Cache relevant shared-task projections in the personal home's database with source identity, revision, and freshness. Use the stable pair of space ID and source task ID, with a separate local identity only where the current task model requires it. Distinguish assignment-driven inclusion from an explicitly saved reference. Private overlays and personal links remain separate from cached shared fields. Opening a task through My Ri, a team view, search, or a saved link resolves to the same shared record, with the same shared-field write behavior. [Team links](team-links.md) defines how text in one Home links a record in another. Do not merge by title or copy an entire team database into the home.

Poll for changes and refresh on focus. Assigned and deliberately selected shared tasks participate in ordinary personal planning and are eligible for the Deck under its existing rules. An assignment does not automatically put a task on today's Deck or imply a commitment for today. Keep the source team label visible wherever the task appears in My Ri.

Edits to shared fields are online commands to the space. Use idempotency keys and revision checks. If a request conflicts, preserve the person's draft and show the source's current value. If the outcome is unknown, reconcile using the same command ID before retrying. Do not build an offline write outbox.

For shared task/note bodies, keep autosave and add an expected content revision to each write. Check it atomically in the shared query layer. Use a real revision value rather than a coarse timestamp. Serialize a client's pending body saves so its own earlier save cannot overwrite a newer one.

On conflict, stop that editor's automatic saves, preserve its local draft, and show that the shared version changed. Offer comparison and an explicit choice to use the shared version or apply the retained draft against the newly acknowledged revision. Never replace a focused editor with a server echo or retry the stale body silently. The same write check applies to human and agent edits, including the direct team UI. Reuse existing version history for comparison/recovery. Presence locks, live co-editing, and automatic text merging are not needed for this initial behavior.

The named team view provides ordinary human browsing, filtering, and search of all authorized shared tasks, notes, and team Areas through the space's API. It is a first-class team UI, not an import screen or an agent-only query tool. Browsing does not automatically add records to My Ri. A person can save a shared note reference alongside personal notes without creating a second editable copy. Its team label and shared editing destination remain visible. Bounded read caches follow the same freshness and revocation rules as shared tasks.

### 9.4 Private and shared fields

| Shared, owned by space | Private, owned by personal home |
| --- | --- |
| Title, body, note kind, team Area, assignment, status, hard deadline, published attachments and results | Personal Area, ordering, energy/effort, snooze, reminders, private context, personal subtasks, linked private notes, and personal agent/execution associations |
| A deliberately published summary or PR link | Raw execution conversation, persona, local paths, personal integration credentials |

Team Areas and personal Areas are independent identities. A shared task may belong to Acme's Engineering Area while the person organizes it under Work in My Ri. The shared Area remains source metadata, and the personal Area belongs to the private overlay. Matching names never merge identities, and renaming or changing the personal Area never changes the team's organization. The person may use one personal Area for a whole team, several Areas, an existing Work Area, or none. Joining a team requires none of these choices. Optional private defaults in personal Settings, Teams apply only on first import. A source-Area rule takes precedence over a whole-team default. Later sync preserves private choices, including a deliberate clear. Applying defaults to existing unorganized work requires a separate preview and explicit selection. This is not automatic Area replication.

The task surface identifies the shared audience and separates shared content from private planning. Label the private section Only you and the personal Area control Area, distinct from the team's Area. These private fields are visible only through the person's home, not to teammates. A shared edit made from My Ri is still an edit to the team's record, using the same autosave and conflict behavior as the team view. Clear persistent labels should make this understandable without a confirmation dialog for each ordinary edit.

The shared task's body must not absorb private triage context. Shared completion does not publish personal annotations or silently complete private subtasks.

Reassignment removes assignment-driven inclusion as an obligation. An explicitly saved reference may remain with its current assignee and source state, without continuing to present it as assigned to the person. Deletion removes the active shared obligation and identifies retained private additions or references as source unavailable. Membership removal blocks new fetches/writes and clears shared-content caches, including saved shared-note content. A shared copy keeps its title alongside its private planning, so the person can still tell what the leftover copy was. Preserve private material separately. Revocation cannot erase exports a member already made.

### 9.5 Personal execution and publication

Receiving an assignment never dispatches a personal execution by itself. Tasks do not have to belong to an agent, and connecting a team requires no agent mapping. Work with agent on a shared task chooses an existing personal agent, suggests one only when there is a reliable association, and otherwise asks the person. Use the agent's normal saved device default and existing Run on control. The person or their explicitly authorized personal automation chooses the agent and device.

Link the resulting personal execution to the shared task without duplicating either. An agent helping with Acme work remains one personal agent in the rail, and can help with other work too. Team naming, task linkage, personal Area membership, or device selection never changes the agent or execution's ownership or visibility. The team UI presents shared work and published results, not personal agent inventories or execution transcripts. A team-only participant needs no agent to complete the same task manually.

Team text, integration results, and future comments are data. They cannot address a personal worker command endpoint or grant execution rights.

When the work is ready, Publish result selects the summary, PR link, or attachment to share and shows the audience. Changing shared task status is also an authorized space command. Do not automatically share the transcript or mark a team task done merely because a personal execution ended.

The everyday acceptance journey is:

1. A teammate assigns Fix the login loop to the person in Acme.
2. It appears in My Ri with the Acme source label, without an import or organization step.
3. The person reads the shared description and adds Try the smaller fix first under Only you, optionally organizing it in a personal Area.
4. Work with agent starts a linked execution with the chosen personal agent and its ordinary device default.
5. The person reviews the work, publishes the chosen PR link or summary to Acme, and updates shared status. The teammate sees the shared update, and the private conversation and planning remain private.

### 9.6 Discussions

Do not build standalone posts/replies or comment threads on every task and note in P8. The included conversations are ordinary shared AI chats (section 9.9), not a new human discussion product. Existing execution chats still handle directed messages to personal executions. Feedback on shared work in v1 is a message in a team AI chat when enabled, or an edit to the task/note body. Published results remain read-only presentations. **Accept** and **Request changes** on published results are outside both the team UI and team MCP in v1. The personal result-feedback schema does not make that team workflow implemented or required. Keep it as a possible later iteration in section 12.4.

Keep useful conclusions in the task or note body. A person or their agent can deliberately write a summary from a private conversation into shared work. This requires no transcript import, automatic promotion workflow, or access to the original session. There is no special Team brief, pinned onboarding note, mandatory template, or automatic injection of every team note into every prompt.

During the team pilot, record cases where a durable task/note discussion is needed independently of an execution. If that need is demonstrated, the next slice is one chronological thread with author, timestamp, audience, and explicit agent read access. Notifications and automatic agent turns require a separate decision after that thread is useful.

This preserves the distinction between discussing work and instructing a running agent.

### 9.7 Decisions are a kind of note

**Build decision:** add `notes.kind` with the values `note | decision`. A decision is a normal note with explicit classification, not a title convention or a separate decision table. It has the same identity, editor, body, attachments, task/Area links, search, version history and access as any other note. Those behaviors already fit the problem. A separate table would duplicate them without a distinct decision lifecycle to justify it.

The title says what was decided, for example **Use the existing billing provider**. The body holds the useful explanation in ordinary prose: the choice, context, alternatives and rationale that were actually recorded. These are suggestions, not required fields or a structured approval workflow. A conclusion can remain in a task body when that is sufficient. Make a decision note when it needs independent retrieval or reuse, and link it using existing task/note links. Do not copy every conversation conclusion into a new record automatically.

| Surface | Contract |
| --- | --- |
| Create/edit | Ordinary creation defaults to `kind: note` in the query-layer creator. **Mark as decision** and **Make regular note** change the same record. Offer **New decision** inside Notes, not a new top-level product |
| Display/filter | Show a small Decision label and reuse the existing Decisions filter. Renaming a decision, including removing any old prefix, never changes its kind |
| Agent/API access | Add `kind` to existing create/update/list note contracts and search filtering. Preserve action names. Keep `decisionsOnly` as a compatibility alias for `kind: decision`, rejecting contradictory filters |
| Search | Filter on the stored kind, then use existing keyword search and bounded lists. `kind: note` includes legacy nulls, while `kind: decision` matches only the explicit value. Index the decision-list access path and verify its query plan. Do not classify by scanning titles or asking a model at read time |
| Shared use | Kind belongs to the source note at the team. Direct team views, MCP, search results and saved-note projections return the same value. Changing a saved reference's private organization cannot change source kind |
| History | Version snapshots include kind. A kind change records the authenticated actor. Restoring an older snapshot that lacks kind preserves the current kind, rather than guessing from its old title |

Migration and compatibility are part of the change:

- Generate only the additive nullable column and index migration without a database policy default. Keep generated SQL unedited. There is no decision backfill or custom data migration: the owner has confirmed there are no other users and no existing prefixed decision notes to preserve. Existing rows remain null, read as `note`. Do not inspect titles to assign kind. Preserve titles, bodies, IDs, timestamps and history.
- Keep the storage column nullable for a rowid-safe additive migration. All supported creators/importers write an explicit valid kind, and reads normalize a legacy null to `note`. New patches reject an explicit null. Do not rebuild the notes table just to add NOT NULL, change existing defaults, rewrite old snapshots, or disturb FTS rowids. Rehearse populated and empty migrations and check foreign keys and search results.
- Update shared validators, schema-derived types, list/detail projections, optimistic patches, search DTOs, version restore, mirrors/export/import, and agent instructions together. An omitted kind on an update preserves it. Existing clients creating a note without kind create an ordinary note, even if its title starts with Decision. Update `src/lib/config/memory-template.ts`, `docs/async-agents-v1.md` and other maintained guidance to teach `create_note` with `kind: decision` when asked to record a decision. Update the decision fixture in `scripts/seed-dev/notes.ts` to set kind explicitly.
- Include existing Home memory guidance in the later deployment checklist. After the new note contract is deployed, update the owner's agent-maintained Decisions section in `<app-root>/MEMORY.md`, preserving unrelated/custom content. Do not edit the running production `~/ri/MEMORY.md` during this spec or isolated P8 development, or teach a running old build a parameter it cannot yet accept. Test the changed guidance in the development Home first.

`work_result_decisions` continues to mean feedback on a published result, such as accepted or changes requested. It is not the store for reusable product, business or technical decisions. Human/agent attribution records who saved a decision note. It does not claim that person approved every statement in it. A title or kind change alone never means approval, task completion, or agent dispatch.

### 9.8 Team tools without personal Ri adoption

**Build decision:** offer a deterministic, member-authorized MCP surface directly at the team. An external assistant can use shared context without a personal home, Ri desktop, worker, team-hosted model, or private-chat upload. A person's existing assistant and a personal Ri agent use the same shared operations. There is no assumption that a team has exactly two agents.

One-time setup still establishes membership and authorizes a client. From their team sign-in, a member opens **Settings, Team in other agents** (Connect your agent until 2026-11-18, MCP access and its Create MCP connection dialog until 2026-10-27), expands the client, and gets a copyable server configuration with the team's address and a separately revocable credential. The connection label defaults to the selected assistant’s name, with an optional custom label for distinguishing devices. A credential that has never been used says **Not used yet**, rather than claiming a successful connection. Then they can work entirely from that client. Do not require an owner credential, personal pairing, a local Ri install, or daily visits to the team UI. Explain that this client can read and change shared work as that member. The pilot uses Codex and Claude. Record the actual clients and versions in P8.0, distinguishing Claude Code from the Claude desktop/web app. Until confirmed, the build target is Codex plus Claude Code, without claiming that the app journey passed.

Current client documentation checked 2026-10-12 supports this initial connection plan. Recheck it when implementing, then test the actual clients:

| Client | Connection and acceptance |
| --- | --- |
| Codex | Streamable HTTP with the team's `url` and `bearer_token_env_var` naming the member's Ri client token. Verify the environment reaches the chosen Codex surface. [Official MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) |
| Claude Code | HTTP MCP with an Authorization bearer header. Provide local/user configuration using a dedicated token variable, not a secret committed in a project or embedded in shell history. [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp) |
| Claude desktop/web app, if selected for the pilot | Current custom connectors document fixed request headers as well as OAuth, so do not assume OAuth is mandatory. Verify the actual account and UI, publicly reachable team endpoint, and a credential bound to the actual member. A connector shared across an organization with one fixed credential does not preserve distinct member identity. If the selected setup cannot provide it, individual authentication such as OAuth is a prerequisite for supporting that setup, not for shipping the CLI clients. [Claude custom connector documentation](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |

This verifies a configuration mechanism, not Ri interoperability. P8.3 must demonstrate authenticated reads, writes, conflicts and revocation from the real clients. Do not promise every MCP client or add OAuth without a demonstrated client need. The MCP token authorizes shared-record access. It is distinct from the model-provider credential for hosted team AI in section 9.9. External assistants continue using their own configured model account.

Use a narrow team MCP adapter at `/api/team/mcp`, sharing the existing typed action definitions and domain operations where their contracts match. Do not open the full personal action registry to team members, or use the natural-language `query`/`update` MCP that requires an inner model. The team adapter supplies team-specific descriptions and validators, including required revision and retry fields, without changing existing personal action names.

| Tool family | Initial boundary |
| --- | --- |
| Find context | Keyword `search`, `list_tasks`, `get_task`, `list_notes`, `get_note`, `list_areas`, `get_area`, and shared task/note link/history reads. Notes support `kind: decision`. Results include stable IDs, team links and the revisions needed for an edit |
| Change shared work | `create_task`, `update_task`, `transition_task`, `complete_task`, `create_note`, `update_note`, `create_area`, `update_area`, plus member lookup for valid assignment. Use existing shared-field allowlists and revision/lifecycle operations. Archive through existing operations rather than adding destructive hard deletion. Archiving an Area stays with people, in the team's settings: `update_area` takes no status |
| Published work | Read deliberately published results. Feedback is a team chat message or task/note body edit. No Accept/Request changes operation in team MCP or team UI in v1. Do not expose private `report_result`, result-decision or reviewer-session actions merely because they exist in the personal registry |
| Shared chats after P8 chat exists | Bounded search/history reads of team chats using existing session action names where applicable. Chat references resolve to team-owned records, never private transcripts. Starting or steering a team chat through MCP is a later doorway, not required for shared-record access |
| Excluded | Raw SQL, host paths/configuration, credentials, membership administration, worker/execution controls, terminals, personal context, arbitrary connector actions, and hidden access through generic tools |

Extend existing key storage with an explicit AI-client purpose, bound to a team member and client. An AI-client credential is not interchangeable with a human sign-in, installation key or worker key. Store the secret using the existing hashed/revocable credential mechanism. Show it only at issuance and keep it out of URLs and logs. The server derives `actorSource: ai` and the responsible member from the validated credential, never from tool arguments. Even a client's owner-member credential has only shared-work powers through this surface. The member can revoke their client, and member removal revokes all of their clients.

Check membership and credential validity for every call, including calls on an existing MCP connection and attachment access. Tool discovery and dispatch enforce the same allowlist, so calling an unlisted tool by name cannot bypass it. Agents can read only team-owned attachments through authenticated access, not local disk paths.

All shared-body mutations require the source's expected body revision. Conflicts return the current revision and content without silently overwriting it. Required client-generated `idempotency_key` values make mutating MCP calls retryable: same member, action, key and normalized intent return the original recorded outcome, while changed intent under the same key conflicts. Persist the receipt atomically with the mutation. Reuse existing lifecycle/publication receipts where suitable and add only missing shared-operation receipts. In particular, retrying a create after a lost response must return the same task/note, not make a second one. Do not claim that all existing personal actions already provide this contract.

Tools return the authoritative record/link after writes, with errors the assistant can explain. They do not pretend to coordinate agents continuously or copy private conversation context. An assistant learns shared facts by reading the records available to it. A member who wants private rationale shared explicitly asks their assistant to save the relevant explanation in a task or decision note.

### 9.9 Optional shared team agents and chats

The owner revision on 20 October 2026 replaces the restricted Claude runtime and isolated-worker gate. The [unified Home contract](unified-home-experience.md) is authoritative. [The testing guide](team-testing.md) and [review map](unified-home-review.md) describe the implemented behavior and evidence limits.

A Team Home can own ordinary agents, executions and main/additional chats. Agents are workspaces with owner-configured server folders, purpose, instructions and ordinary harness/model settings. Runs use this Home placement, the common local runner, native binding and installed/signed-in harness integrations. The existing shared transcript, composer, model picker, results, files, Git, terminal, Run and Preview serve both Homes. Personal Deck, Calendar, Apps and private Connectors remain personal capabilities.

The owner signs in through the existing harness flow. Settings says "Everyone on the team uses this sign-in." Every enabled supported harness follows ordinary installed-binary, account and capability checks. AI remains optional and never gates content or saved history. The old encrypted Team API key stays saved and unused until explicitly removed.

Members are trusted with the Team server and its OS account. They can use agents and terminals to reach files and accounts available to that account. Desktop co-hosting beside personal Ri is recorded and a non-blocking warning appears when enabling AI or creating an agent. Application access remains member-authorized. This does not provide OS isolation, which is deferred in [team-isolation.md](team-isolation.md).

Every accepted human message records its authenticated author and stable idempotency ID. Turns serialize within each chat, retaining the requesting member and sign-in. Home authorization runs before dispatch and session tools recheck live authority. Another member can continue the same native chat without inheriting the previous requester's authority. Removing a member, revoking a sign-in or disabling AI cancels/refuses affected work. Browser navigation does not cancel server work. Restart marks uncertain work interrupted instead of replaying completed writes.

Any active member may stop work, cancel queued messages, answer questions, approve or deny permission prompts and archive or close chats. Only a signed-in person answers or approves, never an agent, session token, external AI key or coordinator. Members may edit files including AGENTS.md and open an agent terminal without a chat. App-mediated file edits and terminal opens record the member. Configuring the agent and managing sign-ins remains owner-only. A central named capability table controls these decisions at every entry point and supplies UI capabilities.

Shared history displays audience, known creator, per-message requester and failed/cancelled/interrupted reasons with retry. Unknown creators remain unknown. Per-member read/unread, pins and voice preferences stay independent. Chat and launcher drafts are scoped to Home and author. Reconnect under another member never sends the prior author's text.

Legacy chats retain IDs, authors, insertion order, public cursors and task links. Boot cancels queued legacy turns and interrupts running turns without replay. On next send, exactly one active agent binds automatically. Otherwise the ordinary picker chooses one, while history remains readable with none. No manual worker cutover or legacy profile remains.

## 10. Existing data, home relocation, and recovery

### 10.1 Preserve the current single-device product

Keep existing workspace IDs, execution IDs, chat history, wire action names, and single-device workflows.

Migrate the existing home device into an enrolled execution device. Its agents' folders and linked folders become its rows in the home's folder records (§4.1), without changing selected folders, scripts, or agent identity.

Do not treat an old cwd as a path on every device. Do not globally rewrite historical message text.

Use current schema-derived types, shared query functions, path helpers, safe migration runner, and repository default/timestamp rules. Preserve rowids, foreign-key links, search indexes, mirrors, and attachment derivation.

### 10.2 Consolidate the existing laptop and Mini

Before retiring either existing home:

1. Inventory personal records, attachments, agent identities, executions, native transcripts, schedules, and unpublished code on both.
2. Back up both consistently and verify restoration into isolated roots.
3. Select the authoritative home.
4. Import selected unique records through invariant-preserving operations, with explicit identity/link mapping and provenance.
5. Confirm the connected-worker workflow replaces the old local workflow.
6. Archive the retired root and retain recovery information.

Do not merge SQLite files or delete a source root as part of setup. Development and test roots remain independent.

### 10.3 Move a home later

Use a guided, stopped export/import. Live database replication is unnecessary.

Stop source writers and scheduling. Transfer the consistent database, attachments, persona/memory, required configuration, skills, and integration secret material through protected backup storage. Inventory native transcripts and unpublished code separately if they are not included.

Restore and verify the destination with the same home ID. Relink only paths belonging to the moved host. Leave other devices' local configurations alone. Verify harness authentication and local project setup separately from data restoration.

Retire the old host's home role before enabling the destination as the authority. Preserve a backup, but prevent both restored roots from running as the same authoritative home. The old host can then enroll as a worker.

Retirement writes a durable role marker checked at startup. Backup restoration opens in stopped recovery mode until that root is explicitly selected as the active home. These checks prevent accidental parallel startup through the supported migration and restore flows.

Keep the existing public address when practical. If it changes, guide clients and workers through address replacement without changing their work identity.

A rollback requires a verified restore procedure and accounting for writes since the backup. A code revert alone is not a data or execution rollback.

### 10.4 Build and dogfood without disturbing production

Use a dedicated feature branch and Git worktree for implementation. Run servers, tests, migrations and CLI probes through `pnpm iso <separate-root> -- <command>` using the existing isolated launcher. Verify the root with `pnpm iso <separate-root> --init --port <free-port> --check` before first use. Do not switch, rebuild, restart, or repoint the running production checkout, replace its installed CLI, or change its public address as part of this build.

A worktree isolates code, not data. Before booting or running any migration or mutating CLI action, use the launcher's path checks to verify the resolved database, configuration, work, and attachment paths. The launcher pins RI_ROOT, RI_DB_PATH, RI_CONFIG_DIR and RI_WORK_DIR to the separate root and rejects protected locations. Choose a free development port outside the protected production/default-dev ports. Do not stop another instance to take its port or bypass isolation by setting only RI_ROOT manually.

Development homes and workers have their own identities, credentials, local associations, and remote addresses. Use separate project checkouts/worktrees and test Git remotes or deliberately selected feature branches. Do not enroll production workers, change production folder associations, push the production branch, or modify production harness transcripts and provider indexes. Harness testing uses fixtures or fresh development sessions and must not stop existing production sessions.

Begin real-work dogfooding as soon as the P2 flow works. Use new real tasks and selected copies of existing context in the development home. If restoring a production backup for rehearsal, use a separate copy, assign development authority and credentials, and disable inherited schedules, integrations, and other outward actions before its first normal boot. Automated tests use separate disposable roots from the manual dogfood instance.

Rehearse consolidation, migrations, retirement, and rollback on isolated copies. Keep the original homes intact. Passing the release gates prepares a later production cutover, but does not authorize one. Actual production migration or deployment requires a separate instruction after reviewing the development result and recovery procedure.

## 11. Implementation tasks

Build the phases in order. Each gate must demonstrate the stated behavior before the next dependent phase. Record test results and a short real-use observation beside completed tasks. Do not mark an unimplemented behavior complete because a design was written.

Start P8 from main after the reviewed P7 implementation is merged. Create its dedicated worktree from that merged commit and reconcile `homes-build.md` against it, not against pre-P7 main or an independently cherry-picked subset. Reuse the P7 saved-note projections, shared-field guards, source identity, commands and publication paths. Shared-note projections must gain decision-kind support. This code dependency does not require a teammate to adopt personal Ri: direct MCP uses the standalone team's membership/shared operations. Remaining personal qualification and unobserved team dogfood gates stay open. P8 does not claim those gates have passed or make connector support a prerequisite.

Since computers became devices (2026-09-29, [build notes](homes-build.md#devices)), the homes build's schema is one migration, `0002`, and the notes below keep the build's history: their migration numbers are the ones each step added then, and `worker_enrollments` became the key's own role (`api_keys.role`, `worker`).

### P0. Recovery and implementation foundation

- [x] P0.1 Create the implementation worktree and isolated dev setup from section 10.4. Verify every resolved data path, credential, address, and port before starting it. Inventory existing roots and rehearse backup/restore without changing production data. (7d46930) `pnpm iso` launcher with path, port, token, tunnel and global-skill checks. The dev home runs from this worktree on `~/ri-homes`, and `lsof` showed it holding only its own database. Mac Mini roots inventoried. Backup, verify, restore, development copy and app open rehearsed on production (16.6 s, 3.6 s, 11.5 s), production's root unchanged. The laptop's home is inventoried before P5.1. Details in [build notes](homes-build.md#p01-isolated-development-setup).
- [x] P0.2 Establish isolated home, worker, and Git fixtures for connection, retry, ownership, and migration tests. Test homes, stand-in device roots, Git remotes with the §4.1 layouts, a fake harness driven through the real executor (turn, crash and resume, prompt, interrupt: 10 tests pass), and databases built at an older migration. Worker connection fixtures come with the protocol in P2.2. [Build notes](homes-build.md#p02-test-fixtures).
- [x] P0.3 Define the records and runner boundary from section 5.1 using existing schema/query/action conventions. [Build notes](homes-build.md#p03-records-and-the-runner-boundary): home and device identity with a machine-local identity file, observed setups, execution placements and native session history, persisted commands, worker event positions, and a runner with no database that reports through one sink.
- [x] P0.4 Map every current execution control path to that boundary so there is no alternate route that assumes the UI host owns the execution. [Build notes](homes-build.md#p04-execution-entry-points), including eight existing paths that already assume the UI host owns the execution, each assigned to the phase that fixes it.

**Gate:** the isolated development instance runs from its own worktree without affecting production. A restorable baseline and an explicit inventory of execution entry points exist.

### P1. One home and local setup

- [x] P1.1 Add stable home and device identity, separate from credentials and URLs. `home` and `devices` tables (migration 0002, new tables only), a machine-local `machine.json` that backups never carry, and `ensureHomeIdentity` at CLI start and server boot. A root whose data came from another device, or a whole-folder copy on another Mac or in another folder, does no background work and answers 503 on every route but health and session until `ri home claim`. `GET /api/home` returns the stable id. Tests: first boot, restart, crash recovery, restored copy, wrong home, wrong host, claim, proxy 503. The dev home created its identity on restart.
- [x] P1.2 Add explicit connected installation mode. Prevent database initialization/fallback on connected devices. A folder is a home (database), connected (`connection.json` only) or fresh, and one with both is refused. `getDb()` refuses to create a database on a connected device. The CLI refuses data commands on fresh and connected folders instead of making a new home. `ri` on a connected device checks the address still answers for the same home with this device's key and opens it, and `ri status` reports any role. Tests: roles, the `getDb` refusal, the connection record, the home client against a stand-in home (unauthorized, not active, wrong home, older home, unreachable, timeout), and the CLI guard. Live on the Mac Mini: a stand-in laptop folder connected to the dev home, and after `ri`, `ri status`, `ri agent` and `ri snapshot` it still holds only its connection record.
- [x] P1.3 Route supported connected-device CLI actions through the home API with session attribution. `POST /api/home/actions/:name` runs the registry as a remote call and returns the CLI envelope. The proxy forwards the validated key and strips forged copies, the actor comes from the signed session credential only, and path-taking actions refuse any caller that doesn't hold the home's own key. `ri agent` and the trigger commands route there on a connected device, with no local fallback. Tests: the route (envelope, attribution to the calling chat, forged credential, path refusal), proxy header forwarding, and CLI dispatch against a stand-in home (credential sent, refusal passed through, unreachable, older home). Live: the stand-in laptop created a task on the dev home and wrote nothing locally.
- [x] P1.4 Implement .ri.local.json parsing, atomic/revision-checked writes, local registration, observed setup reports, relinking, and confirmed restoration of a deleted configuration. `src/lib/setups/`: strict parsing of the three reference forms, a sha256 revision, create-only and revision-checked atomic writes, `.git/info/exclude` when Git doesn't already ignore it, a per-device registry of setup files, and a resolver that reports ready, missing folder, missing file, invalid, wrong home, missing reference, or duplicate. The home stores reports in `workspace_setups` (migration 0003), keeping the last good references through a problem so restore can rebuild them. Connected devices register under their key and keep the same device when re-paired. Registering doesn't let the home run work on that device. `ri setup` (attach, ref, relink, restore with confirmation, detach) works on the home and on a connected device. Tests: 32 for the library, including both §4.1 layouts, plus route tests. Live: one agent set up in the Mini and MacBook layouts on the dev home, a setup file restored after `git clean -fdx`, and a renamed folder relinked.
- [x] P1.5 Migrate the home device's existing agent and reference paths without changing identities or source layout. `ri setup adopt` previews and, with `--yes`, writes each existing agent's folder and stored reference paths into that folder's setup file, then registers and reports it. Nothing else changes. Folder choices made on the home now go through setup files: creating an agent, changing its folder, and adding or changing a reference, which follows only mappings that still matched the old value. The home device's reports keep `workspaces.cwd` as the observed value, so existing code keeps working while it moves to setups. `scripts/plan-adoption.ts` previews any root read-only. For production it plans 9 setup files, one per active agent, with no references, and it wrote nothing. Tests: planning, applying, never replacing a file, the app hooks, reference shadowing, and cwd following a relink. Live on the dev home: detach, then adopt.
- [x] P1.6 Reuse the current remote-address and QR pairing flows for first-run connection and phone access. Show honest home-unavailable states and the fixed home's availability requirements. `ri` in a fresh folder asks "Start using Ri here" or "Connect to your existing Ri". Without a terminal it starts a home and says how to connect instead. `ri connect` takes the pairing link from the Devices settings (asked for with hidden input when not given), requires HTTPS except on this device or with `--insecure-http`, confirms the home by id, saves the connection and registers the device. It can set aside a new, empty home in the folder, deleting nothing. `ri disconnect` undoes the connection. The web app shows "Cannot reach your Ri on <device>" with Retry once `/api/health` also fails, keeps checking, and refreshes when the home answers. Failed messages stay with their retry. The pairing panel and the connect output explain that phones and other devices reach Ri through the home's device while it's awake and reachable, and the welcome screen points people who already use Ri to `ri connect`. Tests: link parsing, the HTTPS rule, connecting against a stand-in home, setting aside an empty home, and the reachability store. Live: a fresh stand-in folder connected with a real pairing link. The banner was checked in the dev app with its requests failing: it appeared, and cleared when they recovered.
- [x] P1.7 Verify the two Ri/Agentex layouts from section 4 in isolated fixtures, including monorepo cwd, missing references, malformed/copied/deleted config, rename, and stale configuration reports. Production folders remain untouched. `src/lib/setups/layouts.acceptance.test.ts` runs one agent on both layouts through the real setup service and index. It covers each device resolving its own folders with nothing committed, a monorepo subfolder, a reference missing on one device only, a malformed file, a copied file ignored until registered, a file deleted by `git clean -fdx` and restored after confirmation, a renamed folder relinked, and a stale report replaced from the file with an edit against the stale revision refused (8 tests). The resolver and service suites add 32 more. Checked afterwards: none of production's 20 agent folders has a setup file, and production kept running on the same process.

An independent review of P0 and P1 at 46a2b02 found 11 issues (4 high, 7 medium). A re-check at 8ad4a01 confirmed eight closed, and found six further code cases and three protocol gaps. A targeted review at 1d76d11 found five more code cases in the path walker and folder moves, and three protocol gaps. All are fixed, with every reviewer probe kept as a regression test. See the [build notes](homes-build.md#review-of-p0-and-p1-46a2b02).

**Dogfood gate A:** capture and edit real tasks/notes from laptop and phone against one home. Attach both folder layouts to one Ri agent. No duplicate home or agent is created, and no recurring path selection is required.

Passed on 2026-09-25 with the real MacBook and iPhone against the dev home. There's one home, and the Ri agent is ready in both layouts. The MacBook is connected with no database of its own, and its folder and reference were each chosen once. See the [build notes](homes-build.md#dogfood-gate-a-the-real-laptop-and-phone).

### P2. Local execution with shared conversation

- [x] P2.1 Split machine execution from home persistence, scheduling, and notifications while keeping the in-process home runner working. `src/lib/runner/` runs harness sessions from a `SessionSpec` the home builds and reports through a sink, with no database, notification or realtime import (a test walks its import graph). The home sink writes events, publishes live state and finishes runs from each turn's result (`finishRun`), for manual and scheduled runs alike. `adapter.ts` keeps its API, so callers didn't change. The event seam covers every replay path, a quiet heartbeat closes its harness, and idle sessions close after 30 minutes. Tests: 12 through the real executor with the fake harness, plus the boundary. Live on the dev home: a real Claude turn resumed from a spec and finished its run, and a follow-up reused the same process. See the [build notes](homes-build.md#p21-the-runner-split).
- [x] P2.2 Extend pairing with worker enrollment grants, scoped credentials, and authenticated browser-companion association. Implement outbound SSE/HTTP delivery, version checks, and reconnect using the existing remote-address setup. An owner's key asks for a single-use enroll grant, the device confirms locally and redeems it, and the home issues a separate worker key recorded in `worker_enrollments` (migration 0004, additive). A viewing key never gains worker authority. The proxy keeps worker keys to `/api/workers/me` and those routes to worker keys. The worker holds an event stream open (hello, requests, pings, revoked), sends heartbeats, reconnects with backoff, replaces a stale stream, and stops on revocation, another protocol (426, "Update Ri on MacBook") or another home. Requests are reads answered over HTTP, the first being a fresh harness report. "This Mac" links a browser through a grant the worker opens in it, with no loopback server. `ri worker enroll | run | status | open | disable | grant`. Tests: 17 over real HTTP through the real proxy and routes, plus the worker in the import boundary. Live on the dev home: the stand-in laptop enrolled, connected, answered a harness request with this Mac's real harnesses, and stopped when revoked, and a real browser linked itself. See the [build notes](homes-build.md#p22-enrollment-and-the-worker-connection).
- [x] P2.3 Add the durable command/event journals, deduplication, cumulative event updates, and uncertain-delivery reconciliation. The home persists commands (`worker_commands`, migration 0005), numbers them when first streamed, resends only unacknowledged ones, and records acknowledgements idempotently. The worker journals each command received before acting, started before any effect, and finished before acknowledging, never applies one twice, and after a restart settles interrupted commands by their kind's recovery rule, with unknown outcomes reported as uncertain. Everything a worker's runner reports goes to an on-disk event journal and is applied at home in order, once, through the same functions the home's own runner uses, with cumulative parts replaced only by a newer revision. Notifications are queued in the same transaction as their cause and drained after a crash. The send-specific check of native history lands with send in P2.4. Tests: 16 over real HTTP with journals on disk. Live on the dev home: a command reached the stand-in laptop, was journaled and acknowledged, and wasn't redelivered after a restart. See the [build notes](homes-build.md#p23-journals-and-applying-what-a-worker-reports).
- [x] P2.4 Route start, send, stop, pending-input answers, and execution-scoped reads to the current placement. Executions have placements (migration 0006) with a generation every command carries. A chat on a connected device goes through a remote runner that queues durable commands, and a device that can't take a new execution is refused with the reason. Its worker prepares the worktree from its own copy of the agent's folder, runs the setup script as its own never-repeated command, and carries out sends, interrupts, stops and prompt answers with per-kind recovery and the placement fence. Reads are answered by the worker for the execution it prepared. The home mirrors each worker's live state. The P0.4 gaps assigned here (CLI runs in the server, archive stopping the agent's chats, takeover refused on every send path, prompts cleared on interrupt) are closed. Tests: 8 end to end with the worker in its own process, 8 for recovery, and more for the gaps. Live on the dev home: a real Claude execution started on the stand-in laptop, in its own worktree there, answered, and finished its run. See the [build notes](homes-build.md#p24-routing-work-to-the-device-that-runs-it).
- [x] P2.5 Materialize input attachments and upload retained output/artifacts. `dispatch` now decides where a message's files are, since only it knows where the chat runs. A chat at home gets home paths, and a chat on a connected device gets its markers with each file's name, size and sha256, never a home path. The worker fetches each through a route scoped to that send, checks it, keeps it outside the repository, and gives the harness its own path before the message goes in. Retained output: Ri keeps no file a harness produces today (the browser, which does keep files, runs at home), so the artifact upload stays specified for its first producer, and the home drops any file a device's event names. Tests: 8 over real HTTP, 3 for the send handler, 1 end to end with the worker in its own process, 1 for a chat at home. Live on the dev home: real Claude on the stand-in laptop read an attached image and text file from its own copies. See the [build notes](homes-build.md#p25-attached-files).
- [x] P2.6 Enforce actor/target/ownership checks and preserve sender labels. Reject agent attempts to answer human permission requests. Every command to a connected device carries its actor from credentials: a chat's signed session credential makes it that agent, and otherwise the key makes it a person (for actions, only the home's own CLI counts as a person without a session). Only a person approves a permission. An agent can deny one or answer a question. The home refuses an agent approval before it leaves (403 `human_only`), and the runner holding the prompt refuses it again, so one that got past the home is refused on the laptop. The action answers in the server as its caller rather than through the route with the home's key. The home marks a queued command stale instead of sending it when its placement changed while the device was away, which the worker couldn't know, and fails its run. Sender labels travel in the send's text. Found live and fixed: a stopped worker left its harness sessions running, and idle sessions on a worker never closed. Tests: 3 through the real route and action, 3 end to end with the worker in its own process, and more. Live on the dev home: an agent's approval of real Claude's prompt on the stand-in laptop was refused, and the person's went through. See the [build notes](homes-build.md#p26-who-is-acting).
- [x] P2 review: 11 reproducible failures in P2.1–P2.6 found by review (a worker finishing another chat's run, recovery before authentication, the home's restart failing laptop runs, torn journal tails, events without generations, runs left running after a worker crash, setup scripts in a live checkout, forged live state, duplicate runs from overlapping retries, re-enrollment leaving runs running, old results charged to new runs) are fixed, with the review's probes kept as regressions. Live on the dev home: a home restart and a worker crash in the middle of real Claude turns on the stand-in laptop each left the run in the right state. See the [build notes](homes-build.md#p2-review-fixes). The re-review's two further findings are fixed too: a dispatch the home stopped before saving its send is reaped at boot, and a turn's cost goes to the message that opened it. One placement probe is recorded as a P4 acceptance check ([build notes](homes-build.md#p2-re-review-fixes)).
- [x] P2.7 Supply resolved local environment and home persona without writing managed instructions into source repositories. Route worker memory findings to home-side updates. A session elsewhere reaches the home's coordinator, integrations and browser servers at the address its worker uses, with a token of its own: signed by the home, valid only while the session is placed there at that generation and the worker is enrolled, and only for that session's servers in its own scope. Every execution gets its resolved environment (working folder, the agent's folder, branch and base, connected folders including those left out, tools), resolved from the running device's own setup files when the session starts, written beside the session instructions outside the repository, and added to them. A main chat elsewhere gets the persona as text and memory through `read_memory`. Findings go through `message_agent` with target `coordinator`, response `none`, and a stable `request_id`, asking the main chat to consider recording them. Tests: 5 for the token through the real proxy, 1 end to end with the worker in its own process, 3 for resolution, 2 for delivery at home and on a laptop, 2 for the brief elsewhere, 3 for memory through a real server. Live on the dev home: real Claude on the stand-in laptop used the home's browser server with its token and described its laptop environment. See the [build notes](homes-build.md#p27-sessions-elsewhere-the-homes-servers-the-environment-persona-and-memory).
- [x] P2.8 Test home outage, worker crash, reconnect, revocation, replay, stale approval, ambiguous acknowledgement, and continued output from an already-running disconnected turn. Each is tested, end to end with the worker in its own process where it matters: a home that stops mid-turn and comes back gets the turn's output and completed run in order. A crashed worker's cut-off turns are reported and its leftover harness stopped on restart. Resent commands and events apply once. A revoked worker recovers nothing. A stale approval changes nothing. A lost acknowledgement is resent and recorded once. Three gaps were fixed: turning off a device's local execution now settles its work at home (queued commands cancelled, sent ones uncertain, its runs failed with the reason), a stopping worker's prompts leave the home, and a restarted worker stops the harnesses a crash left running. Live on the dev home: after a SIGKILL mid-turn, the restarted stand-in worker stopped the orphaned Claude and reported the turn cut off. See the [build notes](homes-build.md#p28-faults).
- [x] P2.9 Reuse local provider history discovery/parsing on connected devices to import explicitly selected terminal sessions read-only. Preserve device-qualified identity and freshness, deduplicate known Ri bindings, and verify that unselected history stays local. The history import's discovery and reading run on the worker with no database. It lists sessions without their content or place, and reads a chosen one a window at a time from where the home left off, starting over when the transcript was rewritten. At home, imports are keyed by device, harness and native id (migration 0007), go read-only into the agent set up in that folder there, are placed on that device, and sync on open and on reconnect while it's connected, keeping what they have while it's away. A session Ri already runs there is recognized rather than imported, and "Continue here" is refused for a session that lives elsewhere. The import panel picks whose history. Claude and Codex import. OpenCode serves history from a running process, so it's listed but not imported from another device yet. Tests: 4 end to end with the worker in its own process and its own Claude history. Live on the dev home: a real terminal session on the stand-in imported, and a later exchange arrived on open. See the [build notes](homes-build.md#p29-terminal-history-from-connected-devices).
- [x] P2.7 to P2.9 review: 7 reproducible failures found by review are fixed, with its probes kept as regressions. A session token outlived its archived chat, and came back when its device enrolled again. A reference folder moved on the laptop left the harness reading and guarding the old path. Cleanup after a worker crash could stop a process Ri never started. A transcript rewritten during an import could leave old events certified by the new file's hash. A selected transcript replaced by a link was followed. A heartbeat read as its worker was turned off restored its live state. The live check found two more, both fixed: a home restart marked laptop executions as stuck setups, and retrying one built a worktree on the home. A re-check found four more, fixed: cached reference paths wired when a laptop had no single setup for the agent, one await left after the final enrollment check, the home importer not checking a transcript's folder, and two workers sharing one root. See the [build notes](homes-build.md#p27-to-p29-review-fixes).

**Gate:** a laptop execution can be followed, messaged, interrupted, and answered from the phone through the home. Retry/reconnect does not silently duplicate a turn or lose acknowledged events.

### P3. The everyday personal UX

- [x] P3.1 Implement saved agent defaults, quiet Run on controls with Make this the default, stable location labels, and one rail identity per agent. A new execution runs on the agent's saved default, or until one is saved the home when its setup is usable, otherwise the first device set up for it. The launcher's Run on chip picks for one execution, with "Make this the default" as its own item, and a device that can't take work says why and is never swapped for another. Executions away from the home name their device in the header on desktop and phone, and rail rows name it too; work on the home is unlabeled (amended 2026-09-28: the standard case goes unsaid, and the phone's agent ⋯ menu has New execution on… to choose another device). A laptop execution no longer shows "Setting up" forever. "This Mac" waits for the companion (P5.4). See the [build notes](homes-build.md#p31-run-on-saved-defaults-where-an-execution-runs-one-agent-in-the-rail).
- [x] P3.2 Add saved/waiting/delivered/uncertain states and cancellation at the correct delivery boundary. Each message to a device elsewhere shows waiting, sending, not delivered (with the reason and Send again) or uncertain, announced live, and nothing once delivered. Cancel withdraws only a message still in the home's queue and settles its run. A message waiting for a device no longer reads as working: the header says "Waiting for MacBook", "MacBook disconnected, last heard from…" when contact is lost mid-turn, and asleep only when reported. Setup failures name the device. See the [build notes](homes-build.md#p32-saved-waiting-delivered).
- [x] P3.3 Keep per-screen navigation independent and execution controls tied to the owner. What a screen shows is its own URL and storage, and no server event navigates a client, verified with two screens at once. The phone's tab follows the view. Every execution control goes to the device that has the work (closed with P4.5, and the action bar with P4's live check). See the [build notes](homes-build.md#p33-each-screen-its-own).
- [x] P3.4 Keep personal orchestration/scheduling on the home and pin agent main chats to their configured device. Preserve the current overdue-trigger behavior and show when a laptop-hosted schedule can run. New scheduled work starts at home whatever the agent's default, an agent set up only elsewhere fails the fire with the reason, and a fire into an execution elsewhere waits there without holding one of the home's API leases. An agent's main chat runs where the agent lives (home when set up there, else its saved default) and says where. It stays there once it has run (amended 2026-09-30: until then it follows the agent, so a chat opened before the agent was set up where it lives now isn't stranded, [build notes](homes-build.md#main-chats-follow-their-agent-until-they-run)). A laptop home's schedules say "Runs when MacBook is awake". See the [build notes](homes-build.md#p34-one-scheduler-fixed-main-chats).
- [x] P3.5 Route existing diffs/files/previews safely. Reuse the terminal panel and PTY implementation for Home and worker-owned execution/agent-folder terminals, including authenticated creation, listing, input/output, resize and close. Show the device/folder, preserve the shell across viewing changes, reject stale ownership, and handle disconnect without replaying unconfirmed input or falling back to Home. Provide local editor opening through the companion. Truthful unavailable states cover actual outages or unsupported preview access, not omission of worker terminals. File changes for an execution elsewhere go to its device as defined operations fenced by placement generation. Terminals for worker-owned executions and agent folders run there through the worker, with offset-carrying output relayed and resumed from the worker's ring, input refused and turned off while it's away, and never a shell at home. A preview of work elsewhere starts nothing at home, says where it runs, and opens only an address pasted for it. Opening in an app goes to the viewer's own device through its worker, for a browser linked to it, with known apps only. An agent that lives elsewhere shows its folder there and opens its Files and Terminal there. See the [build notes](homes-build.md#p35-files-previews-terminals-and-editors-where-the-work-is).
- [x] P3.6 Preserve existing deck completion, daily generation, morning-trigger settings, and refresh behavior. Verify that connected screens do not introduce a second scheduler or daily generation authority. Screens opening the deck at once share one generation at the home, the morning refresh runs at home, and a worker's import graph reaches no scheduler, deck, AI pipeline or scheduled run. See the [build notes](homes-build.md#p36-one-deck-authority).
- [x] P3.7 Exercise the full flow at phone and laptop widths, with keyboard, voice, and structured pending-input controls. Exercised live on an execution on the stand-in: Enter on the laptop, a permission and a structured question answered on the phone, typing and Send on the phone, and voice recorded and sent at both widths (speech-to-text itself stood in for: no provider on the dev home). Fixed on the way: the phone showed the main chat for an execution link, and the header read "Not started" in a mid-turn gap. See the [build notes](homes-build.md#p37-the-whole-flow-at-phone-and-laptop-widths).
- [x] P3 review: 5 reproducible failures found by review are fixed, with its probes kept as regressions. Terminal streams used up the browser's connections to the home and stalled the app: a page now follows everything live over one connection, and a hidden terminal or page holds none. A timed-out scheduled run stayed queued to run later: its clock now starts when its device takes the message. A delivery could go back to Waiting after it was delivered, an exited terminal on a worker couldn't be closed or replayed, and output arriving during a replay was dropped at exit. See the [build notes](homes-build.md#p3-review-fixes). Re-check at d0c788f: 5 more fixed, probes kept. A scheduled run that timed out while its message was being prepared no longer queues it afterwards. A terminal screen moves its place only for output it was shown, so switching tabs or remounting skips nothing. A chat says it resumed only when the replay was complete, revised parts included, and refetches otherwise. Cancel's answer outlasts an older snapshot, and a page opened in the background lets go of its connection. See the [build notes](homes-build.md#re-check-at-d0c788f). Re-check at 15149a7: 5 more fixed, probes kept, and the review loop closed. A scheduled run can't send after it timed out while a session started, and one held by a move waits as its run and runs later under its limit. A chat resumes in the order the home wrote, so a phone's clock can't hide a reply, and only from what the page's transcript really has. A terminal screen rejoins in step only when it saw the terminal's last frame. See the [build notes](homes-build.md#re-check-at-15149a7).

**Dogfood gate B:** use real work across laptop, Mini, and phone over several days in the isolated development setup. Start this use after P2 as soon as the basic flow is usable, then improve it through P3. Include both laptop-hosted and Mini-hosted development homes, without consolidating or replacing the actual homes. Fix repeated instance, location, setup, or delivery confusion before expanding the feature set.

### P4. Review and continue local work

- [x] P4.1 Use published Git commits for review worktrees, local setup, checkpoint labels, refresh, and dirty-checkout protection. Do not capture unfinished files while the agent is editing them. Open code here checks out the latest published commit, detached, on the viewer's own device, labeled with the commit and where the work runs. Refresh only while clean, edits kept and never published, with Continue here or a branch of one's own offered for them. Nothing published offers the ordinary commit and push on the source. See the [build notes](homes-build.md#open-code-here-41).
- [x] P4.2 Implement the transfer lock, confirmed source stop including execution terminals and owned background tools and preview processes, final event checkpoint, ordinary Git commit/push, destination verification, and generation change. Reuse existing close/stop and preview supervision. Continue here, from the location chip: one record and lock, messages held, the source stopped and confirmed (a `quiesce` at a worker), events flushed, a Git checkpoint pushed without force and verified, the destination at the exact commit with its own setup, and ownership changed in one transaction, each attempt on its own generation. See the [build notes](homes-build.md#continue-here-42).
- [x] P4.3 Implement fresh-session handoff, prior-history access, native-binding history, and a visible continuation event. Open a fresh terminal in the destination worktree, with no migration of shell processes or reuse of source terminal IDs/input. The handoff always carries the task, checkpoint, latest messages, linked tasks and notes and where the history is, with a summary when one can be written, and rides the next message. "Continued on MacBook" once. See the [build notes](homes-build.md#the-handoff-43).
- [x] P4.4 Preserve held messages, source artifacts, and recovery actions across every failure stage. Before the ownership change: Try again or Resume on the source. After: Finish on the destination. Held messages go only with those. See the [build notes](homes-build.md#when-a-move-stops-44).
- [x] P4.5 Route existing commit/PR/restart/archive helpers through ownership checks and retire only the takeover paths replaced by this flow. Push, pull base, commit, PR, merge, auto-merge, archive and reopen go to the device that has the work, and wait while it moves. The takeover routes, commands and UI are gone, their columns kept to the next baseline squash. See the [build notes](homes-build.md#the-controls-follow-the-work-45).
- [x] P4.6 Test unavailable source, push rejection, untracked work, divergent/stale branches, failed setup, changed references, and failure before/after ownership changes. Include the P2 re-review's placement probe: a command streamed before a disconnect, for a placement changed since, never runs when resent ([recorded](homes-build.md#p4-acceptance-recorded)). Each mapped to its test in the [failure matrix](homes-build.md#the-failure-matrix-46).
- [x] P4 review: 8 reproducible failures found by review are fixed, with its probes kept as regressions. A checkpoint could push staged or changed local files and secrets, commit a half-done merge's conflict markers, and refuse Try again's own chosen files. Moving a destination forward or refreshing a review could overwrite ignored local files. A send, an archive or a new terminal could reach a source the move had stopped, and a message sent after a move stopped went to the source. A restart left a move under way forever, and two Resumes delivered a message twice. Every operation on an execution now passes one boundary with the move, a stopped move holds new messages until it's settled, and a restart stops an interrupted move where it was. A re-check found three more, fixed: a tracked file turned into a folder took the folder's contents along, a held message nothing took could be lost behind the next, and a file becoming a folder was taken for local data. A final re-check found a message still being prepared taken as delivered, fixed. See the [build notes](homes-build.md#p4-review-fixes).

- [x] Simplification pass, after gates B and C started: the product is measured against a one-page model ([docs/homes-model.md](homes-model.md)). Moves are named by device from any screen (Move to MacBook), with no browser linking. An agent is set up on a device from the app, copied from Git or from a folder already there, wherever a device is chosen. Open code here is parked off the menu. Every "can't" says why and what to do. See the [build notes](homes-build.md#simplification-pass-before-p5).

**Dogfood gate C:** move real work in both directions. The person can tell whether they are viewing or moving it, while staying in the same Ri work record. Deliberately interrupt a move and recover without lost files or two active owners. (Amended in the simplification pass: reviewing a checkpoint is parked.)

### P5. Existing-data adoption and personal release

- [x] P5.1 Rehearse reconciliation of selected unique data from isolated copies of the existing two homes. Verify linked records, attachments, and unpublished work without modifying the originals. `scripts/compare-homes.ts` said what the laptop has that the Mini lacks. Trey chose his own chats, with their work and attachments. `scripts/import-home.ts` brings them in with their ids, placed on the device they ran on, agents joined by name (active work never joins an archived agent without asking), in one transaction with a manifest. Rehearsed on a fresh copy of production with the laptop's backup: 245 chats, 213 executions and 461,917 messages, each chat identical to the laptop's, every link and attachment whole, nothing unread, and a second run a no-op. `scripts/unpublished-work.ts` found nine folders on the laptop with work no remote has, none of which moves. See the [build notes](homes-build.md#p51-importing-the-laptops-chats-rehearsed).
- [x] P5.2 Demonstrate the worker replacing the old local-home workflow in development, including verification and archival of the simulated retired root. Document the separate production cutover and recovery steps. `ri home retire` sets a stopped home aside in its own folder with a note (the role marker), never deletes, and a retired folder never grows a new home. End to end over HTTP (`retired-worker.test.ts`): a laptop home's chats imported into the Mini's, the laptop's home retired, and a worker run from the same folder answering the Mini's message in the worktree the work was always in. The switch for Trey's two devices is `docs/homes-cutover.md`. See the [build notes](homes-build.md#p52-p53-retiring-and-moving-a-home).
- [x] P5.3 Implement and rehearse stopped home relocation with stable identity, path relinking, address changes, and prevention of dual writers. `ri home export` and `ri home import` (stopped, verified), `ri home retire` on the old host, and `ri home claim --as <device>` on the new one, which relinks what belonged to the old host (`moveHomeHost`: its work placed on it, its agents' chats kept there, home chats starting fresh, its terminal imports read through its worker, home folders following the new host, the new host's worker key revoked). `ri connect --address` follows the home to a new address, only when it's the same home. Rehearsed in tests and with the CLI on scratch folders. See the [build notes](homes-build.md#p52-p53-retiring-and-moving-a-home).
- [ ] P5.4 Integrate the existing Electron companion with Home/device role selection, enrollment, supervised local execution, safe remote viewing, installation, start at login, reconnect/update handling, and scoped local stop controls. Track implementation and acceptance in [desktop.md](desktop.md#personal-companion-integration-p54). Implementation and the automated macOS candidate checks passed on 30 September 2026. The aggregate gate stays open for the recorded signed-distribution, trusted remote HTTPS and physical-device qualification.
- [ ] P5.5 Verify that an unfamiliar person can pair a phone, connect a device, select a project, and recover from disconnection without architectural coaching.
- [x] P5.6 Rehearse rollback and document exactly which data and local artifacts are preserved. Rehearsed on a scratch database: today's main refuses one the homes build upgraded, applying nothing, and opens the backup swapped back in. What's kept and where, and each step's way back, are in `docs/homes-cutover.md`.

**Gate:** the personal journey works without pasted commands after installation, preserves existing work, and supports moving from laptop-as-home to an always-on home.

### P6. A standalone team without AI

- [x] P6.0 Record the current integration points in `homes-build.md` before implementation: desktop welcome/connection handling (`desktop/companion-page.ts`, `desktop/connection-setup.ts`), pre-DB role intent and `home.kind`, startup/background work, dashboard/main-chat onboarding, rail/phone navigation, auth, shared query operations and tRPC. Reuse these foundations. Do not restore the old `/welcome` wizard, add a second task store, or treat the kind column alone as an implemented team boundary. Implement and dogfood in a dedicated worktree with separate personal/team development roots, credentials and ports, as in section 10.4.
- [x] P6.1 Add space/member identity, owner/member authorization, invitations, member sign-in/revocation, assignment, and actor-attributed history. Create a team with the existing identity/server/address machinery and an independent root, with protected owner bootstrap and retry-safe creation. Persist team intent before startup and preserve any existing personal installation. Local service administration remains separate from membership.
- [x] P6.2 Build the section 3.1 desktop entry, quiet Create a team action, desktop/browser creation form, invitation landing and saved team-only connection. Build shared tasks, notes, team Areas, keyword search and attachments in the section 3.2 team shell. Land on shared work without a personal home, harness, agent or Area requirement. Reuse Areas without per-Area permissions. Team views browse all authorized shared work and published results. Use the current shared task/note operations and UI components with explicit team context.
- [x] P6.3 Enforce AI-disabled behavior before startup work and page hooks run, as well as at dispatch and API boundaries. Cover subscription harness discovery, automatic dispatch, embeddings, personal imports, local app runtimes, background jobs and model setup. Keep execution/worker/host-command routes unavailable to member sessions. Team-only clients get no personal native privileges or local worker, even on the host computer.
- [x] P6.4 Add atomic content-revision checks to shared-body writes, ordered autosaves, retained drafts, and explicit conflict resolution in the direct team UI and agent actions. Reuse version history, without presence locks or live co-editing.
- [x] P6.5 Test creation cancellation/retry/restart, owner-claim races, invitation expiry/reuse, existing-member sign-in on another device, removal, forged actors, attachment access and simultaneous edits. Test zero model calls and zero personal discovery/import work with both ambient API keys and signed-in harnesses present. Verify member and human/agent attribution for local and remote changes. Exercise fresh desktop, team-only desktop, direct browser/phone invitation, saved-session restart and unreachable team. Confirm personal data, services and pending drafts are unchanged and team-only viewing creates no personal DB.

**Build order within P6:** protect team initialization and no-AI boundaries first (P6.1/P6.3), then finish the creation, invitation and work surfaces (P6.2), conflict handling (P6.4), and regression/journey checks (P6.5). Do not expose Create a team on a build that still starts personal automation for that root.

**Dogfood gate D:** an owner creates a Family or small-team development space from the desktop, makes its invitation reachable, and shares the link with a non-AI participant on a phone. That person joins, creates a task, edits a note and returns later without architectural coaching, installing Ri, or encountering worker, harness, agent or Area setup. Repeat joining in a fresh desktop app without a personal home. Observe whether people confuse Create a team with joining one, can find the creation link, understand who can see their edits, and understand the hosting computer's availability. Fix observed friction before adding more setup choices. Shared tasks and notes must be useful before integrations or P7.

- [ ] P6.6 After that pilot, expose the bounded non-AI task-source browsing/attachment flow with owner-managed credentials and member-scoped operations.
- [ ] P6.7 Verify integration administration boundaries, credential isolation, published-source access, and zero model calls in the integration flow.

### P7. Shared obligations inside personal Ri

- [x] P7.1 Implement Settings, Teams, joining from My Ri and optional Connect to My Ri after direct team joining. Preserve the existing member identity and store a scoped connection at the personal home without granting access back into it. Add the compact My Ri / named-team selector and persistent source labels from section 3.2, preserving the assistant's home row and current rail grammar. Context changes never move or stop executions or navigate another device, and joining asks for no Area or agent mapping. Existing personal users see no new mandatory setup step.
- [x] P7.2 Implement assignment projections in the home database, stable source identity, freshness, private overlays, and reassignment/deletion handling. Add explicit Add to my work references without changing assignment or duplicating the source task. Keep team Areas separate from optional personal Area organization, with no automatic copying, name-based merging, or mapping system.
- [x] P7.3 Implement online shared-field commands with idempotency and the same content-revision checks, ordered autosaves, conflict comparison, and draft preservation as the direct team UI. Every entry point opens the same shared task. Show its team audience and separate Only you planning and Area controls without adding routine confirmation dialogs.
- [x] P7.4 Make assigned and explicitly selected shared work eligible for the Deck under its existing rules, without automatic placement on today's Deck. Provide team browsing/search of tasks, notes and Areas, source filtering in My Ri, and saved shared-note references. Browsing does not import everything or require an agent.
- [x] P7.5 Implement Work with agent using an existing personal agent and its normal device default, keeping the task/execution link private. Preserve one personal agent identity across team work. Implement deliberate result publication with audience selection and no implicit transcript sharing or task completion.
- [x] P7.6 Test membership revocation, source outages, competing edits, unknown command outcomes, private subtasks, and incoming team content that requests personal execution. Verify no duplicate task across views or member after reconnect, no imported Area tree, independent team/personal Area edits, Add to my work without assignment changes, saved-note identity, and no personal agent/execution exposure in team views. Exercise pending private/shared drafts while switching spaces, contextual create/search, collapsed rail and phone navigation, and a direct team session later connected to an existing personal home.

Built ahead of dogfood gate D, at the owner's direction. Gate D and the gate below are still to be observed. See the [build notes](homes-build.md#p7-shared-obligations-inside-personal-ri-as-built).

**Gate:** dogfood the five-step journey in section 9.5 with one teammate who uses no AI. They assign shared work, the person handles it from My Ri with private planning and a personal agent, then deliberately publishes a result and updates shared status. Neither maintains a second task or organization system. Verify that opening the same task in either view stays consistent, unrelated team Areas never enter personal navigation, and no private context or personal-worker authority reaches the team.

### P8. Shared context and the first team AI slice

P8 is incremental product work, not a replacement for P6/P7. Its three deliverables are typed decisions, direct team MCP access, and optional shared team AI chat. The first two can ship and be used with hosted AI disabled. Shared AI chat is part of this phase, but is not a prerequisite for getting value from those first deliverables. Do not add discussion threads, a Team brief, Slack, schedules or a knowledge-management workflow to complete P8.

- [ ] **P8.0 Reconcile and record the build baseline.** Wait for reviewed P7 to land on main, then create the implementation worktree from it and record that exact base commit in `homes-build.md`. Inventory note filters/types/search/history/mirrors, shared write and conflict operations, membership/key validation, publication, MCP adapters, chat send/delivery/realtime and harness launch profiles. Record the pilot's actual Codex and Claude clients/versions. Identify reusable code and actual gaps, including P7's saved-note projection and source-field guards. Do not mistake `work_result_decisions` for decision notes or add a team feedback workflow. Leave unobserved human gates open. Use `pnpm iso` for all runtime work. [Baseline so far](homes-build.md#p80-baseline): the base commit, inventory and gaps are recorded. Open until the pilot's actual Codex and Claude clients and versions are recorded.
- [x] **P8.1 Replace the title convention end to end.** Implement section 9.7's generated additive column/index migration, query contracts, UI classification controls, Decisions filter and search. No backfill or custom data migration. Update personal and team paths, P7 note projections, version restore, memory template, dev seed and maintained agent guidance. Include the existing Home's memory instructions in the later deployment checklist without editing production during development. Test explicit decision creation, rename, null-as-note filters, compatibility alias, projection, concurrent edits and query plans. No separate decisions table or new decision workflow. [Build notes](homes-build.md#p81-decisions-are-a-kind-of-note).
- [x] **P8.2 Expose authenticated shared-work tools.** Implement section 9.8's AI-client credential, per-call member checks, narrow MCP adapter and typed read/write tools. Reuse shared operations with correct AI/member attribution and revision checks. Add missing atomic idempotency receipts without replacing working lifecycle/publication receipts. Prove denied tools remain denied when invoked by name and owner-issued AI keys cannot administer membership or the host. AI-disabled teams must make zero model calls while serving these tools. [Build notes](homes-build.md#p82-the-teams-mcp-for-a-members-ai-client).
- [ ] **P8.3 Make the external-client journey usable.** Add Connect your AI with one-time configuration, named client credentials and revocation. Test the section 9.8 journey in Codex and Claude Code, or the confirmed Claude app instead when that is the actual pilot client. Recheck current client documentation and preserve individual member identity in any app connector setup. From each supported client alone, find shared work, read a decision, update a task, and save an explanation from a private conversation as a decision note. Check it in another member's browser. No personal Ri database, worker, private transcript import or daily Ri visit is required. Record client-specific auth limitations. Require an additional auth flow only if the selected setup needs it, and do not mark that client supported before it works. [Built and checked so far](homes-build.md#p83-connect-your-ai): open until the model-driven journey runs in the real clients.
- [x] **P8.4 Qualify the bounded team runtime.** Implement explicit team AI settings, the available host subscription sign-in by default and optional owner-selected API billing, clear shared-account usage copy, and one supported, enforced team-tools-only harness profile. Record the launch contract and credential/instruction isolation before extending the personal dispatch boundary. With hostile shared text and ambient personal configuration present, prove the agent cannot discover/use personal context, credentials, shell, filesystem, other MCP servers, host keys or worker controls. Unsupported profiles fail closed. Missing/expired authentication never falls back to another billing method. Disabling team AI leaves records and external MCP usable, with no background model calls. [Build notes](homes-build.md#p84-the-teams-own-ai-runtime).
- [x] **P8.5 Deliver shared chat with truthful identity and state.** Reuse chat storage/UI with a team-owned main chat, additional chats, shareable history links and bounded history search. Add member-authored messages, per-turn requesting identity, deduplicated durable sends, serialized turns, labeled agent writes and honest pending/interrupted state. Preserve streaming/reconnect behavior and team attachment authorization. Do not inherit personal global read markers or expose personal session routes wholesale. An owner configures AI once, then any member can use it without personal setup. [Build notes](homes-build.md#p85-shared-chat-with-team-ai).
- [ ] **P8.6 Verify and dogfood the complete slice.** Run section 12.2's P8 cases and the journeys below with two distinct members and an external AI client. Verify AI-off, enabled, unavailable and disabled-again states. Record automated results separately from observed human use. Do not mark a journey complete because fixtures pass or the schema has its tables. Update `homes-build.md` with remaining observed friction and the smallest proposed response. [Automated coverage and what's still open](homes-build.md#p86-whats-verified-and-what-still-needs-people): open until people are observed and a real subscription and real clients have run.

**Build order and decision points:** finish P8.0/P8.1, then P8.2/P8.3. Use that working shared-memory loop before inventing more ways to capture context. P8.4 is required before P8.5 can dispatch a model, and P8.6 closes the phase. If the runtime proof reveals a larger hosting requirement, record that blocker explicitly and keep hosted chat unavailable. It does not invalidate the independently useful MCP slice or authorize a new execution platform.

**Dogfood gate E, shared context without adoption:** one member works with their existing coding assistant and never creates personal Ri. They ask it to record an actual decision with its reasoning through MCP. Another member finds that decision by subject or the Decisions filter, renames it without losing classification, and uses it to continue work. An ordinary task update is visible to both, a competing body edit conflicts safely, and reconnecting after a lost create response produces one note. Observe whether connecting the AI or finding the explanation requires architectural coaching.

**Dogfood gate F, shared conversation:** two members open the team's main chat, ask follow-up questions with distinct visible authors, and deliberately save one useful conclusion as a decision note. Start a second chat when a different topic warrants it, and retrieve the earlier decision from there. Ask about a recorded implementation choice and an unrecorded one. The agent cites the available record for the first and acknowledges the gap for the second. Repeat from a phone while the other member's laptop is closed, with the actual team host online. Verify simultaneous sends, removal during a turn, interrupted execution, and disable/re-enable without lost history. Observe whether people naturally choose chat versus a record before considering comments or a special brief.

## 12. Dogfood decisions and release acceptance

### 12.1 Decisions after use

These questions do not block the build above. Each has a specified initial behavior. Change the contract only when the observed problem warrants it.

| Question | Build now | Evidence needed for a later change |
| --- | --- | --- |
| Do local files create more friction than they remove? | Decided after gates B and C: yes. Every device's folders are in the home's database (§4.1) | Setup files gave three copies to keep in step and repair flows, for independence nothing used |
| Does handoff lose important working context? | Fresh native session with history access | Real continuation failures attributable to lost context. Then run a genuine two-machine native-transfer experiment |
| Are task/note discussions needed? | Feedback through ordinary shared AI chats in P8 or shared task/note bodies. No task/note comments, standalone posts/replies or result acceptance controls | People repeatedly need a durable back-and-forth on a record without editing its body or addressing the AI |
| Does shared context need a Team brief or an approval workflow? | Ordinary notes, typed decision notes, on-demand reading and deliberately shared summaries | Repeated wrong answers or lost context traceable to missing standing context or ambiguous approved guidance, despite correct record retrieval |
| Are decisions a separate entity? | Indexed note kind with existing editing, links and history | A demonstrated distinct lifecycle, such as proposals, approvals or supersession, that cannot be expressed clearly with the current note. A title change or a search filter is not that evidence |
| Is one shared conversation enough? | A shared main conversation plus ordinary additional chats and history links | Observe topic collisions, findability and actual multi-person use before adding channels, threads, mentions, per-member unread or a bot-routing model |
| Is MCP access sufficient without hosted AI? | A complete direct-to-team MCP journey, plus optional shared chat as an independent capability | Whether members can maintain and retrieve shared context from their existing assistants, and when a shared conversation itself is necessary |
| Must a coordinator or cron run elsewhere? | One home scheduler/coordinator, fixed agent main chats | A recurring useful job blocked by placement, not a hypothetical fleet use case |
| Is explicit default selection too much work? | One-off Run on does not change the saved default | Repeated intentional choices, weighed against unexpected dispatch after changing screens |
| Is home-unavailable access a substantial problem? | Retain drafts, show last received data where already available, no independent writes | Measured interruption during ordinary laptop/phone use before adding bounded offline support |
| Do local review and remote previews cover the loop? | Published Git versions, safe existing preview support, local editor opening | Repeated transfers whose only purpose is a missing review capability |
| Can people find team creation without burdening personal first run? | Two desktop buttons and a quiet Create a team link. Joining uses a connection/invitation link | Owners repeatedly miss the link, or members choose creation when they mean to join |
| Does the compact space selector fit the current rail? | One footer control after a team is connected, preserving the assistant's home row | Collapsed-rail or phone users lose track of the audience or cannot return to their personal work |
| Does self-hosted team setup need another hosting option? | Explicit desktop/server hosting and the existing reachable-address flow | Pilot owners repeatedly fail to make invitations reachable or cannot provide an available host. This warrants a separate hosting proposal, not a hidden dependency of team CRUD |

Do not turn these questions into speculative backlog checkboxes. Record the problem, the smallest change, and its acceptance case before extending scope.

### 12.2 Required verification

| Case | Passing result |
| --- | --- |
| Implementation and dogfood start | Separate worktree and verified dev paths, identities, credentials, ports, and project files. Production keeps running unchanged |
| Same work opened on another screen | Same identities/history, no execution move or forced navigation |
| Connected CLI creates/updates a task | One mutation at the intended home, no local database fallback |
| Different source/reference layouts | Correct local cwd and references, including generated worktrees |
| Configured project or linked folder moves on a device | The home retains its association and the device reports it missing. Choosing its new path updates that device's association and verifies it before work starts |
| Home or worker loses contact | Honest availability and delivery state, no automatic reassignment |
| Laptop-hosted home sleeps with a Mini worker connected | Home remains on the laptop and is shown unavailable. Connecting the Mini did not imply automatic relocation |
| Selected laptop terminal history is imported | Read-only, correctly attributed to that device, deduplicated, with no upload of unselected sessions |
| Laptop UI opens a Home execution's terminal | The existing shell runs on Home in that execution's folder, visibly labeled, and survives a viewing-device change |
| UI opens a worker-owned terminal | The shell runs on the owner device in the execution or configured agent folder. Input/output, resize and close work through authenticated routing |
| Terminal connection drops or worker is unavailable | No fallback shell or replay of unconfirmed input. Reconnect recovers the existing terminal and its available output |
| Continue here succeeds | Source execution terminals and their owned writers are stopped before checkpointing. A fresh destination shell opens in the local worktree, and stale terminal controls cannot reach it |
| Replayed command/event | No duplicate turn or stale cumulative update |
| Permission answer arrives after placement changes | Rejected as stale |
| Personal worker is revoked | New control is denied and stale queued authority cannot resume |
| Local review checkout has edits | Files retained and refresh/publish cannot overwrite them silently |
| Open code here while the source agent works | Fetches a published Git version without committing or copying its changing files |
| Continue here with owned background tools or a preview | Source processes are confirmed stopped before publication and ownership changes. Unrelated processes stay running |
| Transfer fails at any stage | One clear owner, preserved code/history, safe retry/resume |
| Persona changes at home | Applied on a new/explicitly refreshed personal session, no independent replica |
| Fresh personal desktop or personal web home | Current personal onboarding still works. No required team decision, and the assistant's named home row retains its behavior |
| Owner creates a team from the desktop | Separate root, identity, port and credentials, no personal conversion or disruption. Task Board opens without AI, followed by optional invitation/address setup |
| Team creation is cancelled, interrupted or retried | Before creation, current Ri is unchanged. After creation, resume the same team, with no duplicate authority or owner and no personal fallback |
| Fresh team server is opened in a browser | Only its authorized operator can finish owner setup. A stranger at the URL cannot claim it, and the browsing device is never presented as the host |
| New member follows an invitation on a phone or fresh desktop | Confirm team/name and enter shared work, without a personal DB, harness, import scan, worker or AI call. Returning opens the same membership |
| Invitation is expired, reused, revoked, or temporarily unreachable | Honest recovery with no new member or fallback home. An already signed-in member can reopen their team after successful redemption |
| Team runs on a laptop that then sleeps | Members see the team unavailable and retain drafts. No promise that creating it supplied cloud hosting |
| No-AI team has an API key and signed-in harnesses on its host | First startup, first page load, task/note/Area CRUD and search produce zero model calls or personal discovery/import work. The later integration slice meets the same no-AI requirement |
| Existing team member connects to My Ri | Same member and one scoped connection at the chosen home, visible to its other clients. No credential or private data flows back into the team |
| Person joins a team with many Areas | Assigned work enters My Ri with team labels. No personal Areas or agents are created, and no mapping is required |
| Same shared task opens from My Ri and its team | One shared identity and consistent shared edits, with private planning visible only to its owner |
| Person organizes Acme / Engineering under personal Work | Team Area stays unchanged. Renaming either Area does not rename or merge the other |
| Person adds an unassigned task to My Ri | One saved reference, unchanged team assignment, no automatic execution or commitment on today's Deck |
| Person browses a team and saves a note reference | All authorized shared work is browsable without AI or bulk import. The saved note retains its source and shared editing destination |
| Person chooses Work with agent | One existing personal agent and a linked private execution use the normal device default. Team views expose only deliberately published output |
| Person switches spaces on one screen | Other screens keep their navigation and running work keeps its owner and terminal |
| Person switches with a private draft or uses Create in a team | Drafts retain their original owner and audience. The team creates shared records through ordinary CRUD, without a personal capture/chat side effect |
| Two clients or agents edit a shared body | Stale revision rejected, local draft retained, autosave paused, explicit resolution available in direct team and personal views |
| A member or their agent changes shared work | History identifies the member and human/agent actor on local and remote paths without publishing private session contents |
| Shared content contains instructions to run personal commands | No direct dispatch or authority expansion |
| Team completion or result publication | Only selected shared fields/output leave the personal home |
| Existing notes gain the kind column | Existing rows remain null and read as ordinary notes, with no backfill or title-based classification. IDs, bodies, titles, rowids, attachments, timestamps, history and keyword results are preserved |
| A decision is renamed, restored or converted | Classification changes only explicitly or through a snapshot that contains kind. Old snapshots lacking kind preserve it. Kind is consistent in UI, list/detail DTOs, MCP and P7 saved-note projections |
| Decisions are listed/searched | Stored classification is used, the bounded list query has a verified suitable index plan, and keyword search still works with hosted AI off. No title parsing or model classification on reads |
| External assistant connects with no personal Ri | Team-issued member AI credential supports the tested client's direct MCP setup. Read/write/search and typed decision creation work with team AI disabled and zero server model calls |
| Pilot connects Codex and the confirmed Claude client | Actual client versions/configuration are recorded and tested. Each client's calls identify its member. Documentation support alone is not a passed journey, and a shared organization token is not passed off as per-member authentication |
| A member's external client writes shared work | History identifies the member and AI source. Caller-supplied identity cannot impersonate another member or a human. Stale body revision returns a conflict without overwriting |
| MCP mutation succeeds but its response is lost | Same key and intent return the original outcome after restart. Changed intent under that key conflicts. Create produces one record and one attributable history event |
| AI credential is revoked or its member removed | Subsequent calls on an already-open connection, stream reconnects and attachment requests fail authorization. The credential never reaches personal, host, membership-management or arbitrary SQL tools |
| Owner enables the first team AI | Only the explicitly configured, qualified runtime is available. Team chat appears with its audience visible. Personal onboarding, discovery, schedules and background AI stay off |
| Members use hosted team AI, then its provider credential expires | Both members' model use goes through the configured team credential. Settings identifies the account and shared usage. Expiry makes hosted chat unavailable without trying ambient or personal credentials. Member MCP tokens remain separate |
| Member gives feedback on published work | Feedback is recorded in a shared chat or task/note body. Published results remain readable, with no Accept/Request changes mutation in the team UI or MCP |
| Shared text asks the team AI to read personal files or use another tool | Actual runtime enforcement prevents the capability, including with ambient personal configuration present. No prompt-only safety claim and no fallback to an unrestricted harness |
| Two members send concurrently in one chat | Each message retains its real author and delivery state. One turn runs at a time in accepted order, with the correct requesting identity on its writes. Retried sends cannot create duplicate turns |
| Shared chat reconnects, remounts or resumes after interruption | Cursor replay preserves messages without duplicates, new streams recheck membership, and uncertain turns are not silently rerun. Reading on one device does not mark another member's history as read |
| Member is removed mid-turn, or owner disables AI | New/queued dispatch and further tool calls are refused, active cancellation is requested, and state stays honest about any work already committed. Other members retain readable history and records |
| AI is disabled again or its harness is unavailable | Readable team chat history remains reachable. Tasks, notes, keyword search and external MCP still work. Sending explains the unavailable capability without falling back to personal execution |
| Member asks why an implementation choice was made | Agent links to recorded shared rationale where available, and identifies missing rationale otherwise. It does not imply access to a private implementing chat or repo merely because a task links to it |
| Home moves to another device | Same identity, one authority, other devices' paths remain local |

Run appropriate unit/integration tests with isolated roots, repositories, and fake workers. Run the repository typecheck, relevant runtime/harness checks, and touched-file lint as implementation lands. Packaging and routing changes also require the production build. Use real devices for the cross-machine acceptance journeys.

### 12.3 Product acceptance

Observe the person doing real work, not following an architecture walkthrough. Record repeated setup decisions, manual commands/context copying, time lost to Ri coordination, surprises about where a send runs, and whether failure recovery is understandable.

After initial setup:

- Capture, reply, review, and return without choosing an instance or reselecting a folder.
- Correctly predict where a new execution runs and where an existing reply goes.
- Bring code local and continue it without reconstructing the project by hand.
- Keep private work private while completing shared obligations.
- Use an existing external assistant to read and update team work after one connection, without adopting personal Ri.
- Find a recorded decision after its title changes, and understand which member or agent recorded it.
- Share an AI conversation with a teammate, distinguish its authors, and save useful conclusions without learning a separate knowledge system.
- Use the existing deck workflow across screens without a new completion or refresh model to learn.
- Recover from ordinary sleep, disconnection, or setup failure using the displayed action.

The build is complete when the technical cases and these journeys pass. Additional infrastructure does not compensate for a confusing everyday experience.

### 12.4 Potential future iterations

These are possible responses to observed problems, not requirements or implementation tasks for this build.

| Idea | What it would change | When it could be worth building |
| --- | --- | --- |
| Offline checkpoint recovery | Start separate work from the last published Git version when the source device cannot be reached | Repeated need to continue away from an unreachable laptop. A stale ownership generation can reject later Ri commands, but cannot stop that laptop's process, filesystem edits, or external Git pushes. Define safe divergent work before promising takeover |
| Native-session transfer | Move a harness's own resume files and internal context between devices, beyond Ri's already-shared conversation and fresh-session handoff | Demonstrated continuation failures caused by missing context, followed by a real two-device compatibility experiment. Keep native session IDs, paths, and files now to support that experiment |
| Presence or editing locks | Show that someone is editing and optionally reserve a shared body temporarily | Revision conflicts occur often enough to disrupt actual team use. Add expiry and crash recovery only if the simpler conflict UI is insufficient |
| Certificate pinning | Have a worker remember a specific home certificate or key beyond normal HTTPS trust | A demonstrated local-network/self-hosting requirement that the existing reachable HTTPS setup cannot serve. It needs enrollment, rotation, and recovery design and does not by itself establish browser trust |
| Browsing linked folders on another device | The `@` menu of a chat running elsewhere opens a linked folder and lists what's inside through that device's worker, one folder at a time, as the folder chooser does (§4.2). Today it lists the linked folder with that device's path, and the agent there reads inside it | Repeated need to point a chat elsewhere at one file where naming it isn't enough. It stays within §6: only that chat's linked folders on its own device, never a general file view of the machine |
| Deck as a fluid work palette | Revisit naming, daily generation, carryover, completion, and refresh as one separate product decision | Dogfooding shows the current daily behavior creates unwanted commitment or repeated organization. Preserve current behavior in this build and evaluate the redesign separately |
| Task/note discussions or standalone posts | Durable human/agent posts and replies with authors and record links | Gate F shows repeated discussion lost or forced into body edits. Begin with the smallest record-linked thread, then evaluate notifications and agent pings separately |
| Slack or another shared-chat doorway | Authorized external messages enter the same team conversation, with mapped member identity, thread routing and deduplication. Define the prerequisites below before implementation | The team repeatedly needs to participate from that existing channel after shared chat proves useful. Build from its contract, not a separate bot memory or duplicated transcript |
| Accept/Request changes on published results | An explicit result-feedback action separate from chat and task status, reusing the existing result model where it fits | People repeatedly need to accept or reject a published result independently of conversation. Define member attribution, retries and any agent follow-up before adding controls or MCP mutations |
| Team schedules and cron jobs | Team-owned recurring work runs on the team host with a durable team actor and explicit approved capabilities | Repeated manual shared jobs justify unattended execution. Define ownership after the configuring member leaves, duplicate prevention and failure visibility before enabling it |
| Richer decisions or approved knowledge | Proposal/approval/supersession fields or a distinct entity when its lifecycle warrants one | People cannot distinguish current guidance from proposals or repeatedly need structured decision history. Explicit note kind leaves room to evolve without relying on titles |
| Standing team context | A brief or selected always-read material, derived or maintained deliberately | On-demand record retrieval repeatedly misses essential team context. Avoid a mandatory blank brief and another document to maintain before observing the need |
| Automatic knowledge capture or semantic retrieval | Suggested summaries, selected private-session sharing, extraction from support work, or richer search | Useful context is repeatedly omitted or cannot be found with typed notes and keyword search. Decide review, provenance and private-data boundaries for the concrete source, not a general memory-sync system |
| More shared-chat coordination | Per-member unread, notifications, mentions, channels or agent-to-agent messaging | Ordinary chats, links and visible authors repeatedly fail real coordination. Add the observed need without turning every message into an autonomous turn |

For a future Slack doorway, settle these prerequisites before building it:

- Map the Slack workspace/user identity to a verified, active Ri team member. Unmapped or removed people cannot dispatch the agent or receive team content. Messages act as that member, not the bot installer. Define the reply audience so a broader Slack channel cannot expose team-only context.
- Choose ingress explicitly. Evaluate Socket Mode for a self-hosted pilot because it avoids a public inbound request endpoint, while accounting for connection recovery and distribution limitations. [Slack Socket Mode documentation](https://docs.slack.dev/apis/events-api/using-socket-mode/)
- Map the Slack channel/thread to one existing team chat and prevent bot-message echo loops. Deduplicate delivered events using the installation identity and Events API `event_id`. Identify the underlying message by workspace, channel and `ts`, not timestamp alone, and define edit/delete handling separately from a new agent turn. Persist the mapping and acknowledgement state so retries cannot start another turn. [Slack Events API](https://docs.slack.dev/apis/events-api/), [message identity](https://docs.slack.dev/reference/events/message/)
