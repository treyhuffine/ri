# One Ri: build notes

Working notes for building [the homes build specification](homes-spec.md). The spec is the contract. This file records how the build runs, what was found, and the design decisions the spec leaves to implementation. Sections are numbered by the spec task they serve.

Historical tool names below record what was exercised at the time. The current agent-facing interface is documented in [Agent coordination](agent-coordination.md).

## P0.1 Isolated development setup

Production must stay untouched while this is built (spec §10.4). A worktree isolates code, not data: every path helper falls back to `~/ri` when `RI_ROOT` is unset, and a shell started inside a harness session inherits that session's caller credential and Claude Code's own session variables. Isolation therefore comes from paths, checked before anything runs.

### The launcher

`pnpm iso <root> [--init] [--port <n>] [--tunnel <name>] [--check] [-- <command...>]` (`scripts/isolated.ts`, rules in `src/lib/config/dev-isolation.ts`):

- Builds a clean environment. Inherited `RI_*` variables (including `RI_SESSION_CREDENTIAL`), `CLAUDECODE`, `CLAUDE_CODE_*`, `CLAUDE_PID` and `CLAUDE_EFFORT` are removed. `CLAUDE_CODE_MESSAGING_SOCKET` and its token point at the session that launched the command, so a harness started by a dev server would otherwise run as that session's child.
- Pins `RI_ROOT`, `RI_DB_PATH`, `RI_CONFIG_DIR` and `RI_WORK_DIR` under the root and resolves them through the real path helpers.
- Refuses, after following symlinks, when a resolved path lands in `~/ri` (production), `~/ri-dev` (other sessions' dev server on 42241) or `~/ri-test` (the smokes wipe it), when the root contains one of those, when the port is in use, when the root's config carries production's token or tunnel name, and when it would install the shipped skill machine-wide.
- `--init` creates the root (0700) and seeds `globalSkillEnabled: false` and `onboardedAt`. The terminal wizard otherwise runs on the first interactive `start` and installs the skill into `~/.claude/skills`, replacing production's copy.

### Running the dev home

```sh
pnpm iso ~/ri-homes --init --port 42251 --check
pnpm iso ~/ri-homes --port 42251 -- pnpm -s cli:dev start --dev --no-open --no-voice --port 42251
```

- Open it at `http://127.0.0.1:42251`, not `localhost`. Every instance names its session cookie `ri_session`, and browsers don't separate cookies by port, so a dev tab on `localhost:42251` and a production tab on `localhost:4224` in one browser log each other's live updates out. Production is normally reached at its Beamd address, which is a different host.
- Stop it by stopping the launcher process. Never use `ri stop` for an isolated instance: without a runtime record, `stop` falls back to the default dev port, which belongs to a different instance.
- The dev address (a separate Beamd name) is set up when cross-device testing starts. Pass it with `--tunnel`, and leave production's `ri-trey` tunnel alone.

Verified 2026-09-24: the dev home started from this worktree with its own host token, the startup sweep found nothing to act on, `lsof` showed the server holding only `~/ri-homes/data.db`, and production kept running on the same process with no machine-wide skill installed.

### Existing roots (Mac Mini, 2026-09-24)

Taken with `scripts/inventory-root.ts`, which reads a root without writing to it. `~/flow*` roots are retired and out of scope.

| Root | What it is | Notes |
| --- | --- | --- |
| `~/ri` | Production home | 5.3 GB database (652k chat events), 613 tasks, 247 notes, 17 areas, 14 agents (9 active), 186 executions (49 active), 645 chats, 11 schedules, 9 keys. 507 attachment files, all referenced ones present. 425 native transcript paths recorded, 251 still on disk. One active execution has 15 commits on no remote ("Validate New Calculations Against Old Values", InsiderFinance). No reference folders. About 11 GB of old `data.db.bak-*` copies and 74 GB of worktrees sit in the root. |
| `~/ri-dev` | Other sessions' dev home, running on 42241 | Not used by this build |
| `~/ri-test` | Smoke home | Wiped by every smoke run |
| `~/ri-homes` | This build's dev home | Created for this build |

The laptop's home is inventoried before the consolidation rehearsal (P5.1), from a consistent backup rather than a broad copy of its folder.

### Backup and restore

`src/lib/home/backup.ts`, driven by `scripts/home-backup.ts`:

- `backup <root> <out>`: a checksummed copy of the database, attachments, `.archive`, persona and memory files, user skills, and `.config` apart from what belongs to the machine (`browser/`, `tls/`, `cli-config.json`, integration locks). Every other top-level entry is listed in the manifest with the reason it was left out.
- The source is only read. A database with `-wal`/`-shm` files may be in use, so it is copied with SQLite's online backup in one step (a stepped backup restarts whenever another connection writes, and a running home always writes). A database without them is cloned. Opening a WAL database read-only creates those files, which the tests caught.
- `verify <dir>` checks every file's size and checksum, `quick_check`, and every table's row count against the manifest.
- `restore <dir> <new-root>` refuses a root that already has a database and verifies what it wrote.
- `dev-copy <root>` (`src/lib/home/dev-copy.ts`) makes a restored copy safe to boot, as §10.4 requires. It clears the token and tunnel, revokes every key, disables schedules and notification channels, removes integration credentials and push subscriptions, clears every chat's native session id (Claude Code resumes a session by id from any folder, so the copy's first message would append to production's transcript), and moves every folder path under `<root>/.detached/` so provisioning, continuing or scripts fail as "folder missing" instead of touching production's repositories.
- `pnpm iso <root> -- pnpm tsx scripts/home-backup.ts open-check` opens a restored root through the app and reads it through the shared queries.

Rehearsed 2026-09-24 on production: backup 16.6 s (660 files, 5.6 GB, `quick_check` ok), verify 3.6 s, restore 11.5 s, `dev-copy` (6 keys revoked, 10 schedules disabled, 427 native sessions and 209 folder paths detached), then `open-check` read 613 tasks and 247 notes. The production root's listing was identical before and after. The baseline backup is `~/ri-backups/ri-20260924T210433Z`, and the rehearsal copy was deleted.

## P0.2 Test fixtures

In `src/test/fixtures/`, each checked against the real app by `fixtures.test.ts`:

- `home.ts`: `createTestHome()` gives a private root with every path override set, a config with a known host token, and a database opened through `getDb()`. `cleanup()` restores the environment. `createTestDevice(name)` makes a second root that stands in for another device (config, work dir, and a user folder for its projects) without a database or environment changes.
- `git.ts`: bare remotes, clones anywhere, commits, and `createTwoDeviceLayout()`, the spec's §4.1 example: the app at `~/dynamism/ri` with `../agentex` on the MacBook, and at `~/ai-task-manager` with `../code/agentex` on the Mac Mini, with an optional monorepo subfolder.
- `fake-harness.ts`: `installFakeHarness('claude')` swaps the agentex provider for one that spawns nothing and follows the real event order. Turn scripts can say things, raise a prompt and wait for the answer, emit raw events, and fail. Tests can interrupt, crash or close a session. Driven through the real executor, it covers a turn persisting events and capturing the native session id, a crash followed by a resume of the same native session, a permission prompt answered through the pending-input registry, and an interrupt.
- `migrations.ts`: `createDatabaseAt(dbPath, tag)` builds a database exactly as an older build left it, to seed and then upgrade through `getDb()`.

The worker connection fixtures (a fake worker and a home served over HTTP for reconnect, replay and revocation tests) are built with the worker protocol in P2.2, since they exercise that protocol.

## P1.1 Identity as built

- `home` and `devices` tables (migration `0002`), queries in the "Home and devices" section of `queries.ts`, logic in `src/lib/home/identity.ts`.
- A new home is named "My Ri" and is editable later. A device is named from macOS's Computer Name ("AI Mac Mini"), falling back to the hostname without `.local`.
- The first boot writes `machine.json` with create-if-absent, so the CLI's `start` and the server booting a new root at the same time agree on the ids. If the database insert loses a race, the winner's row decides.
- `machine.json` also records a fingerprint of this machine (a hash of the OS machine id, never the id itself) and the folder's real location. A whole-folder copy carries the file along, so a copy on another Mac (Migration Assistant, a disk clone) needs claiming, and so does a copy or move to another folder on the same Mac. Files written before this was added are bound the first time they match. What this can't prevent: once a copy is claimed, the original keeps running where it is until it's retired (P5.3).
- A root that needs claiming: `ri start` refuses with the reason, the server's boot hook starts no background work (mirror, reconcile, sweeps, tunnel, triggers, scheduler), and the proxy answers `503 home_not_active` to everything except health and session, webhooks, OAuth callbacks and takeover included. `ri home claim` makes this machine the host, reusing its device row when the home already has one, and leaves the previous host as an active device that can reconnect as a worker.
- `dev-copy` gives a development copy a new home id and host device, names it "<name> (dev copy)", and revokes the original's devices in the copy.
- Backup manifests record the home id.

## P1.2 and P1.3 as built

- A folder's role comes from what it holds (`src/lib/config/role.ts`). `getDb()` refuses to create a database where `connection.json` exists, and the CLI's pre-action guard refuses data commands on fresh and connected folders (`src/cli/lib/role-guard.ts`).
- `src/lib/connection/home-client.ts` is the only way a connected device calls its home. It maps failures to the spec's states (§3.5): unreachable, access removed, a different home at the address, not active, an older home, an untrusted certificate.
- The proxy forwards the validated key as `x-ri-api-key-id` and `x-ri-api-key-type`, and `x-ri-caller-location`, after deleting any inbound copies, on every route. Handlers read them with `src/lib/auth/request-key.ts`.
- `ActionContext.caller` says whether the caller holds the home's own key: the one `ensureLocalToken` minted and keeps in this root's config (`src/lib/auth/host-key.ts`), which the home's CLI and its sessions use. A key's `deviceType` label never decides it, and the device APIs no longer let anyone set `host`. It is permission to act on the home's folders, not proof of where the caller physically is.
- Actions a connected device can't run, and why:
  - Folder paths resolve on the home: `create_workspace`, and `list_skills` with a folder. A connected device sets up its own folders through its local setup (P1.4).
  - The trusted local CLI only, as for MCP: `repair_attachment_metadata`, bare-path reference folders, and integration scopes or the browser switch in `update_workspace`.
  - `ri browser` drives the browser on the machine it runs on, so it stays refused on a connected device.
- `ri trigger run` and `ri run cancel` on a connected device run inside the home's server. On the home itself they still run in the CLI process, which is gap 1 in P0.4, fixed in P2.4.

## P1.4 Setups as built

- Files: `local-file.ts` (format, revision, writes, Git exclude), `registry.ts` (this device's `<config>/setups.json`, locations only), `resolve.ts` (reports), `service.ts` (attach, ref, relink, restore, detach, all followed by a full report), `home-context.ts` (the home's side and its in-process link). The CLI's link is `src/cli/lib/setup-link.ts`.
- Actions: `register_device`, `rename_device`, `get_setup_context`, `report_workspace_setups`, `list_workspace_setups`. The calling device comes from the key: the host key means the home's own device, and any other key must have registered.
- A connected device registers on its first `ri setup` or `ri connect`, and keeps the id in `connection.json` and in `known-homes.json`, which outlives `ri disconnect`. The key is linked to the device in `api_keys.device_id`. Registering doesn't let the home run work on that device, which needs P2.2's separate worker credential. The pairing key itself keeps the full access it always had.
- Re-pairing keeps the device: a new key that presents the remembered id is linked to the same device. It never binds to the home's own device or a removed one.
- Every setup change reads the file fresh and refuses a file that can't be read or belongs to another home. Moving an agent sets up the new folder first and clears the old one only after that succeeds. An agent taken out of a readable shared file is simply no longer reported, while a deleted file still is, so it can be restored. Detach never unregisters a folder another agent still uses.
- A report about a folder or file that can't be read keeps the last observed references in the index. That's what restore rebuilds from. An agent removed from a device's files disappears from the index on the next complete report.
- Deliberately not in P1.4: creating an agent from a device with no folder on the home (it needs `workspaces.cwd` to become optional, which is P1.5), editing setups from the web UI, and suggesting folders from harness history.

## P1.5 Adoption as built

- `src/lib/setups/adopt.ts` plans and applies. `planHomeAdoption` / `adoptHomeSetups` in `home-context.ts` run it for the live home, and `ri setup adopt` is the command.
- Adoption is explicit, not automatic at boot, because it writes into the person's folders. The production cutover runbook runs it once. `ri setup` on the home says when agents still need it.
- Stored reference paths are written as absolute paths. The spec allows it (§4.3: absolute paths stay local to that device), and it changes nothing about where they point.
- Home hooks: `POST /api/workspaces` and `create_workspace` check the folder can hold the setup before creating anything, then call `setHomeFolder`. If that still fails, the new agent is archived and the error returned. `PATCH /api/workspaces/:id` with `cwd` sets up the new folder before changing the database, and returns 400 with the old setup intact on failure. The reference routes and actions call `applyReferenceToHomeSetups` and return which setup files were updated or failed. A rename carries this device's own value to the new name. The dev-only scratch agent is left as it was.
- `workspaces.cwd` is the home device's observed folder, updated from its reports and never the other way round. It stays until P2 moves the executor to setups. An agent with no folder on the home (created from another device) needs `cwd` to become optional, and comes with P3.1's "use the first setup the person enables".
- Production preview (`scripts/plan-adoption.ts ~/ri`, read-only): 9 setup files, one in each active agent's folder (`/Users/agent/ai-task-manager` and eight under `/Users/agent/code`), with no references.

## Review of P0 and P1 (46a2b02)

An independent review ran the branch through `pnpm iso` in `/private/tmp`, and found four high and seven medium issues. Each was first reproduced by the reviewer's probe, now kept as `src/test/regressions/homes-review.test.ts`. All are fixed:

1. `deviceType: 'host'`, which any paired device could set, decided "on the home". Now the home's own key decides, and `host` is reserved.
2. Webhooks, OAuth callbacks and takeover skipped the unclaimed-home check. The check now runs before them.
3. The launcher compared paths as spelled, so a symlink into production passed. It follows links now.
4. A failed folder change deleted the old setup and returned 200. It now sets up the new folder first and fails with the old one intact.
5. Answering "No" still set an empty home aside. It now takes only an explicit yes, and only after the home accepted the link.
6. Detaching one agent from a shared folder left it stuck as broken. Detaching it again unregistered the folder, silently dropping the other agent too.
7. Renaming a reference reset this device's own value to the default.
8. Setup changes didn't check the file's home before writing.
9. Gateway errors (a tunnel's 502 while the home sleeps) counted as the home answering, so the offline bar never showed on a phone.
10. A whole-folder copy that included `machine.json` started as the home. Identity is now bound to the machine and folder.
11. `getDb()` opened a database beside a connection record.

The review agreed with the P0.3 runner design, and asked for the exact home and worker messages (command ids, placement generations, event positions, replay that can't double-count) to be written down before P2 code. They are in [P2 protocol](#p2-protocol-home-and-worker-messages).

**Re-check at 8ad4a01.** Eight fixes were confirmed closed. Three were partial, with six new code cases now kept in `src/test/regressions/homes-recheck.test.ts`, and three protocol gaps. All are fixed:
- A dangling symlink (one pointing at a file not yet created) still passed the launcher. Paths are now resolved one component at a time, following dangling and relative links, and a path that can't be resolved, such as a symlink loop, is refused.
- Two reference bugs:
  - A deliberate omission (`null`) was treated as unmapped and reset.
  - Renaming a global reference took over an agent's own reference of the old name.

  Both are fixed. A setup file that can't be updated is now reported as a failure, not skipped.
- A rejected edit could already have moved the folder. The whole patch is validated first, and the move is undone if the database still refuses.
- A failed cleanup of the old folder left the agent set up twice. The old folder is checked before anything is written, and the new one is put back if the cleanup still fails (`src/lib/setups/move-undo.test.ts`).
- Three protocol gaps are now covered:
  - durable command receipt, with recovery for every command kind;
  - notifications queued in the event's own transaction, with sending to outside services stated as at-least-once;
  - dedicated worker routes for attachments and artifacts, with the bytes stored before the event that refers to them is acknowledged.

**Targeted review at 1d76d11.** It covered the path walker, folder moves, and the new P2 sections, and found five code cases and three protocol gaps. Notification queueing was confirmed complete. The reviewer's probes are kept in `src/test/regressions/homes-targeted-path-review.test.ts` and `homes-targeted-move-review.test.ts`. All are fixed:
- `link/..` still escaped the launcher's check, because `..` was collapsed before the link in front of it was followed. The walker now keeps `..` until everything before it is resolved, in the input and in link targets.
- Moving an agent had three more ways to lose or duplicate a setup:
  - a failure while unregistering the old folder, after its file was gone, left no setup anywhere;
  - a failed registration, or a failed report to the home, happened outside the undo;
  - moving to another name for the same folder (a symlink) deleted the live file.

  Every setup operation (attach, move, reference, relink, restore, detach) is now one `SetupChange` (`src/lib/setups/change.ts`). It records the exact bytes and registration it replaces, and undoes everything, newest first, if a step, the report, or the caller's last step fails. Folders compare by identity on disk, so a second name for a folder is a change of spelling only, and the registry holds a folder once.
- A rejected agent edit moved the folder back through an ordinary move, which rebuilt the setup from defaults and lost local choices such as a left-out reference. Saving the agent is now the change's last step, so a refusal undoes the move exactly.
- Three protocol gaps are now covered:
  - Command numbers are assigned when a command is first streamed, so a cancelled command leaves no hole in the receipt cursor.
  - The setup script in `prepare` is journaled like `run_script` and never re-run automatically.
  - An artifact's bytes and its event are both kept on the worker before any upload, under a file name minted once, so an outage or crash loses neither and a retry repairs the same file.

## P2 protocol: home and worker messages

Written before P2 code, as the review asked. It refines the P0.3 records below; where they differ, this section wins. It is the contract the worker, the home's routes, and the home's in-process runner all follow.

### Credentials

- **Worker key.** An `api_keys` row with `device_id` set and a worker scope, issued only by redeeming an enrollment grant (P2.2). A viewing key never gains it. The worker routes accept only worker keys, and a worker key reaches nothing else. The device the worker acts as comes from the key, never from a field it sends.
- **Session tokens for sessions on a worker.** A harness on the laptop still calls the home's Ri, integration and browser servers. Giving it the worker key would let a session act as the worker, so the home mints a token per session instead. The token is bound to the chat, the device and the placement generation, reaches only those servers, and resolves to that session as the actor, with location `elsewhere`. The home's own sessions keep using the home's key.

### Connection

- `GET /api/workers/me/stream?after=<seq>` is a server-sent event stream. It sends `hello`, `command`, `request` (an ephemeral read), `revoked`, and a keepalive `ping`. `after` is the worker's durable receipt cursor (see Command receipt and recovery), never merely the last command it saw.
- `POST /api/workers/me/commands/:id/ack` reports a command's delivery state.
- `POST /api/workers/me/requests/:id/result` answers a read.
- `POST /api/workers/me/events` delivers a batch of journaled events, and returns the highest contiguous position stored.
- `POST /api/workers/me/heartbeat` sends every 20 seconds: protocol, version, harnesses, `awake | asleep | stopped`, and the placements the worker holds (execution id and generation).
- Every request carries `x-ri-worker-protocol`. A home that can't speak it answers `426` with "Update Ri on MacBook". It never sends a command the worker can't read.

### Commands

```ts
interface WorkerCommand {
  id: string;            // UUIDv7, stable: the idempotency key
  seq: number;           // per device, assigned when first streamed: where a stream resumes
  kind: 'prepare' | 'send' | 'recycle' | 'interrupt' | 'stop_task' | 'stop' | 'answer_pending_input'
      | 'run_script' | 'write_setup' | 'git';
  target: { executionId?: string; chatSessionId?: string; generation?: number };
  actor: { source: 'human' | 'ai' | 'system'; sessionId?: string | null; apiKeyId?: string | null };
  issuedAt: string;
  payload: unknown;      // per kind
}
```

- **Persisted first.** A command is written to `worker_commands` in the same transaction as what it acts on. For `send`, that's the user's `chat_events` row, whose id the payload carries. Only then is it streamed.
- **Numbered when streamed, never when queued.** In one transaction the home gives a queued command the device's next `seq` and marks it `sent`, then writes it to the stream. A command cancelled while queued, or found stale before streaming, never gets a number. So the numbers a worker sees have no holes, and its contiguous receipt cursor always advances. A command resent after a reconnect keeps its number.
- **Delivery states:**
  - `queued`: saved at home.
  - `sent`: written to the stream.
  - `delivered`: the worker acknowledged it applied it. For `send`, the harness accepted the message.
  - `failed`: the worker refused it, with a reason.
  - `stale`: the generation didn't match.
  - `uncertain`: see below.
  - `cancelled`: withdrawn before `sent`. A `sent` command can't be cancelled. Stopping the execution is the way out.
- **`send` carries everything to start or resume the session:**
  - the session spec (harness, model, permission mode and its provider config, instructions, reference aliases and descriptions, the coordinator and integration servers with the session's token, first-turn brief), plus the chat's current native session id;
  - the text as the harness should receive it, with markers and sender label already applied;
  - attachments as `{ fileName, originalName, mimeType, size, sha256 }`, which the worker downloads through the worker attachment route (see Attachments and artifacts). A home disk path is never sent;
  - the `runId` the home created for the turn.
- **Reads are not commands.** Tree, file, diff, status, diff stats, folder discovery and history listing go as `request` with a timeout and are never persisted.
- **`recycle` waits for earlier work.** Acceptance of a `send` does not mean its turn finished. A selection change queues a recycle barrier that waits for earlier turns, background tasks and prompts before closing the handle. Later sends wait. During the idle wait, permission answers and controls may pass for that chat or a sibling chat with a live handle, active turn, background work or pending prompt. A quiesce that includes the waiting chat may also pass. Controls for a chat that has not started remain behind its initial send. An explicit close fails earlier unsent messages for the closed chat held behind the wait, preventing a new process from starting after that close. A later send with a different selection applies the same idle barrier, covering snapshots prepared before a settings change but queued after its recycle.
- **The worker preserves native identity.** Recycles and accepted sends journal the native session id actually used. A later queued spec can predate that identity, so the worker resumes its latest recorded identity for the same chat and placement. These notes survive journal compaction. Close failures never permit a later send to reuse a handle with stale settings.

### Command receipt and recovery

Seeing a command on the stream is not receipt, and applying it is not acknowledgement: either can be cut off by a crash or a dropped connection. So both sides keep durable state.

- **The worker journals every command before acting on it.** It is appended to `<workDir>/commands/<homeId>.jsonl` as `received` and flushed to disk. The worker's receipt cursor is the highest `seq` with a contiguous run of durable `received` records, and that cursor is what it asks the stream to resume after. A command id already in the journal is never applied twice: a replayed one gets its recorded outcome back.
- **Each command then records what happened.** `started` goes in before a command with effects outside the journal (injecting a message, running a script, a Git operation). `finished`, with its result or error, goes in afterwards. The acknowledgement is sent only after `finished` is on disk.
- **Acknowledgements are resent until the home confirms them.** The ack route is idempotent by command id and returns the state the home recorded. The worker keeps resending on reconnect until the recorded state matches.
- **The home resends what wasn't acknowledged.** After a reconnect, `sent` commands with no ack go out again, and the worker's journal keeps them from being applied twice.
- **After a worker restart,** each command left `received` or `started` without `finished` is recovered by kind:

| Kind | Recovery |
| --- | --- |
| `send` | Look for the message in the native history: found is `delivered`, missing is `uncertain`. Never re-sent automatically |
| `interrupt`, `stop_task`, `stop` | Safe to repeat. Re-apply if the placement is still this device's |
| `recycle` | Safe to repeat after verifying placement. Wait for idle, preserve native identity, then close. Later sends remain ordered behind it |
| `answer_pending_input` | Re-apply if the prompt with that request id is still pending, otherwise `stale` |
| `prepare` | Journaled step by step, because only some steps can safely be repeated. Creating the worktree, checking out the branch at the checkpoint and copying files are idempotent: inspect and continue from the step that stopped. The setup script is not. It records its own `started` and `finished`, and `started` without `finished` is `uncertain`, as for `run_script`. Preparation stops there, and the home shows "Setup may not have finished" with Run again and Continue without it. It is never re-run automatically |
| `write_setup` | Revision-checked: the file at the target revision means done, at the base revision means apply, anything else means conflict |
| `run_script` | Not idempotent. `started` without `finished` is `uncertain`, shown with Retry, never re-run automatically. The one exception is a preview start: if its supervised process is alive, it's running |
| `git` | Push: done if the remote ref equals the local one, otherwise push again, which is safe. Base update: done if the base is already merged. Checkpoint commit: done if HEAD is the recorded commit |

- **Recovery waits for the home.** A restarted worker recovers nothing until the home has opened its stream and a heartbeat has confirmed which placements are still its own. A placement the home releases is journaled and fences every older command for it (P2 review fixes).
- **Recovery admits controls.** All interrupted commands enter their target queues before new stream commands. Recovery then runs alongside stream consumption, so a received send waiting for permission can receive an answer even if its later recycle has not finished. A worker stopping leaves unsent commands journaled for restart, rather than releasing a blocked send when shutdown makes the old session idle.
- **A delivered send's turn is tracked until it ends.** The journal records when a turn's result is journaled. A turn still open when the worker restarts was cut off with the process, and is reported to the home as failed, never sent again.
- **The home's own runner keeps the same states** in `worker_commands`, writing `started` before and `finished` after each effect outside the database. After a home restart the same recovery table applies, using the home's own native history and worktrees. The home's restart reaps only runs it ran itself: a connected device's runs end when its worker reports them.

### Fencing

- Every execution-scoped command carries the placement generation the home had when it queued it. This includes `interrupt`, `stop_task`, `stop` and `answer_pending_input`, not only `send`.
- The worker keeps the generation of each placement it holds. It acknowledges any mismatch as `stale` and does nothing.
- A pending-input answer must match the request id, chat, and generation. A late answer to a prompt from before a move is rejected.
- **On reconnect**, the heartbeat lists the placements the worker holds. The home answers with any that are no longer the worker's (the device was revoked, or the execution moved), and the worker stops those before it processes any queued command. A revoked worker gets `revoked` and nothing else, so replaying an old queue can't give it control back.

### Events

```ts
interface WorkerEvent {
  position: number;      // per device journal, contiguous from 1
  eventId: string;       // UUIDv7 minted on the worker when parsed
  generation: number;
  executionId?: string;
  chatSessionId: string;
  occurredAt: string;
  kind: 'chat_event' | 'signal';
  chatEvent?: CreateChatEventInput & { partRevision?: number };   // id = eventId
  signal?:
    | { type: 'turn_start' | 'turn_end'; turnId: string }
    | { type: 'turn_result'; runId: string; status: string; costUsd: number | null; summary: string | null; error: string | null }
    | { type: 'pending_input'; requestId: string; request: unknown }
    | { type: 'pending_resolved'; requestId: string }
    | { type: 'native_session'; harness: string; nativeSessionId: string; nativePath: string | null }
    | { type: 'background_tasks'; active: string[] }
    | { type: 'inventory'; commands: unknown }
    | { type: 'prepare_result'; commandId: string; ok: boolean; worktreePath?: string; checkpointSha?: string;
        setup?: 'done' | 'none' | 'failed' | 'uncertain'; error?: string }
    | { type: 'process_state'; running: boolean };
}
```

- **The worker stamps what it knows.** Each event carries the generation of the placement that ran it (for a turn's output, that of the send that opened the turn), which the home requires for an execution's events, and a chat event carries the run of the message that opened its turn. A turn result counts only for a send this device was given for that chat and turn, and a result's cost only for such a send's run (P2 review fixes).
- **The worker journals before it sends.** Each event is appended to `<workDir>/journal/<homeId>.jsonl` with its position and flushed to disk before being posted. The last acknowledged position is kept beside it, and the acknowledged prefix is compacted. After a restart or reconnect the worker resends from the last acknowledged position plus one.
- **The home applies one event per transaction, in order.** A position at or below the stored one is a replay and is skipped. A gap stops the batch and returns the stored position, so the worker resends from there. Otherwise, in one transaction: apply the event, then advance `devices.acked_event_seq`.
- **Applying is idempotent by key:**
  - A chat event inserts by id, and nothing happens on conflict.
  - A cumulative part replaces only with a higher `partRevision`.
  - `turn_result` completes the run by `runId` only if it is still running, and records cost only on that transition.
  - `native_session` upserts the binding.
- **Notifications are recorded in the same transaction as the event that causes them.** When an event completes a run, the pending `notification_deliveries` rows for its channels are inserted in that same transaction, with a key that names the thing itself: `run:<runId>:finished`, never a replay's event id. `notification_deliveries` is already unique on dedupe key and channel. The notifier is split in two: queueing inside the transaction, and sending pending rows after commit, at startup, and periodically. A crash between commit and send therefore loses nothing: the rows are waiting.
- **Sending to outside services is at-least-once, not exactly-once.** The local rows guarantee each notification is queued exactly once and attempted until it's sent. But if the process dies after a provider (web push, Telegram) accepted a message and before the row is marked sent, it will be sent again. Where a provider accepts an idempotency key, the dedupe key is passed as that key.
- **The realtime publish runs after commit.** It only refreshes screens, so a lost publish is corrected by the next read.
- **Old generations stay history, not state.** An event from an older generation is still stored as history, because it happened. Its signals don't change running flags, pending prompts, or run state for the new placement.

### Attachments and artifacts

A worker key reaches only worker routes, and a session token only the agent servers, so files move through two worker routes of their own. Neither falls back to a viewing key or the home's key.

- **Files the person attached, from the home to the worker:** `GET /api/workers/me/attachments/:fileName?command=<commandId>`. It is allowed only when the worker key's device is that command's target, the command isn't stale, and the file name is in that command's payload. The worker checks the sha256, stores the file under `<workDir>/attachments/<homeId>/<chat>/`, outside the repository, and gives the harness that path. Built in P2.5.
- **Files an agent produced** follow the rules below once Ri keeps any. Today it keeps none (P2.5), so they aren't built yet, and the home drops any file a device's chat event names.
- **Files the agent produced are kept on the worker first.** When the harness produces a file, the worker mints its home file name there and then (`<UUIDv7>.<ext>`, the attachments naming). It copies the bytes to `<workDir>/artifacts/<homeId>/<fileName>` and flushes them to disk, and only then journals the chat event carrying the `Attachment` record with its sha256. Both are on the worker's disk before anything goes to the home. So an outage or a crash loses neither, and a turn that keeps running while the home is unreachable keeps its files.
- **Uploaded under that name, idempotently:** `PUT /api/workers/me/artifacts/:fileName`, with the sha256 and the same 50 MiB cap and type allowlist as `POST /api/attachments`. The home accepts it only for a name in the attachments format, and only for a chat on a placement this device held at the event's generation (`execution_placements`). It writes the bytes durably (a temp file, fsync, rename). The same name with the same sha256 again succeeds and changes nothing. The same name with different bytes is refused. A retry therefore repairs the file the journal already names, never makes another.
- **Bytes before the event is posted.** Before posting a batch, the worker uploads every file its events refer to that the home hasn't confirmed. When the home applies an event, it checks each referenced file is on disk with that sha256. If one isn't (a home restored from a backup, say), the batch stops at that event with 409 naming the missing files, and the worker uploads them again from its spool and resends. So an event is acknowledged only once its files are at home.
- **Acknowledgement clears the spool.** A spooled file is deleted once the event that refers to it is acknowledged. An upload whose event never arrives is swept at home after 7 days.

### Uncertain delivery

- For a `send`, `started` is written before the message is injected and `finished` once the harness accepts it (Command receipt and recovery).
- If the worker restarts between the two, it looks for the message in the native history. Found means `delivered`. Not found, or no history to check, means `uncertain`.
- An uncertain send is shown as such, and is retried only when the person asks (P3.2). It is never retried automatically, which could run a turn twice.

### While the home is unreachable

- A turn already running finishes under the permissions it started with. Its output, files included, is journaled.
- A permission prompt waits. The worker accepts no new turns and no approvals, apart from the person stopping work through the companion on that device.
- The home never reassigns an execution because contact was lost, and shows "MacBook disconnected. Last heard from …" rather than stopped.

### The home's own device

- The in-process runner uses the same command records and delivery states, delivering at once.
- It sends its events through the same idempotent apply functions, straight into the database. There's no journal, because there's no network in between.
- Run completion, cost and notifications are therefore driven by `turn_result` everywhere, rather than by `dispatch` awaiting a whole turn.

## P2.1 The runner split

`src/lib/executor/adapter.ts` does three jobs in one module: it resolves what a session needs from the database, it runs harness processes, and it keeps the live state (running flags, background tasks, pending prompts, command inventory). P2.1 separates them along the runner boundary in P0.3, with no change in behavior on the home's own device.

### The pieces

- **`src/lib/runner/`**, the code that runs on the executing device. It imports no database, notification or realtime module, directly or through anything it imports. `src/lib/runner/boundary.test.ts` walks the import graph and fails on one. It holds:
  - `types.ts`: `SessionSpec`, `SendRequest`, `RunnerSink`, `RunnerSignal`, `ExecutionRunner`.
  - `local-runner.ts`: the harness sessions and all live state, which move here from `adapter.ts` and `pending-input.ts`. It spawns from a spec, sends, interrupts, stops tasks, closes, recycles, and answers prompts. Everything it learns goes to its sink.
  - `parse.ts`: `parseStreamEvent`, unchanged, so a worker mints event ids when it parses, as the protocol says.
- **`SessionSpec`**, built by the home (`src/lib/executor/session-spec.ts`). It is plain JSON: the harness, the working folder, the native session id, the permission mode and the mode to return to after plan mode, the model, variant and effort, the provider config the home decided (MCP servers with their addresses and credentials, tool filters, extra arguments), the session instructions as text, any first-turn brief, the session credential, and whether user skills may be attached. What only the executing device knows stays with the runner: the harness runtime's environment and binary paths, where session instructions are written, user skill folders, and legacy skill link cleanup.
- **The home sink** (`src/lib/executor/home-sink.ts`) applies what a runner reports:
  - chat events, inserted or, for a cumulative part, replaced, through `EventWriter`;
  - run telemetry from result events;
  - `native_session`, which saves the chat's native session id;
  - `pending_input` and `pending_resolved`, which write the request and response rows, notify that input is needed, and mirror leaving plan mode;
  - `running`, `background_tasks` and `pending_changed`, which publish to the realtime bus;
  - `turn_result`, which finishes the run and wakes anything waiting on the turn.
- **The live-state facade** (`src/lib/executor/live-state.ts`) answers "is it running, what's pending, which tasks, which commands" for routes, the rail and health. Today it reads the local runner. From P2.4 it merges the mirrors of each worker's reported state. `status-snapshot.ts` reads through it, instead of reaching into the adapter's global state by symbol.
- **`adapter.ts`** stays the home's executor API, with the same exports, so its 30 callers and 25 test files are unchanged. `dispatch` validates the selection, checks the budget, creates the run, builds a spec when the runner has no live session, sends, and waits for the turn. Control functions look up the runner for the chat (`runnerFor`, the local runner until P2.4) and call it.

### Sending and finishing a turn

- `runner.send` resolves when the harness has accepted the message (the delivery acknowledgement), not when the turn ends. The runner then watches the turn and reports `turn_result` with the turn id and run id.
- The home passes a spec only when the runner has no live session for the chat, so a follow-up to a live session does no spec work, exactly as today. If the session died in between, the runner answers `needs_spec`, and the home builds one and sends again.
- **Runs finish from `turn_result`**, through one function (`finishRun` in `src/lib/runs/finish.ts`). It completes or fails the run only while it's still queued or running, records the trigger's last run, settles a quiet heartbeat, ends the run's telemetry window, touches the chat's outcome on failure, and notifies. Manual sends and scheduled runs both use it, so a run finishes even if whatever started it is gone, which is what a worker's turn needs.
- `dispatch` still returns when the turn ends, by waiting on the turn's result at the home. Callers that hold a lease or a timeout keep working. A timeout fails the run first, and the later `turn_result` then changes nothing.
- The concurrency gate (a harness without concurrent send takes one message at a time) stays before the run is created, reading the facade and the target device's harness capabilities, so a refused send still creates no run. A send holds its place from the gate until the runner has it, since building a spec takes a moment, and keeps the chat marked running meanwhile. The runner enforces the gate again.

### Pending prompts

The prompt store moves into the runner, because the harness waits there. The runner decides auto-allow from the spec's permission mode, and on an allowed exit from plan mode it switches to the spec's pre-plan mode, as the adapter did by reading the database. Changing the mode is refused while a turn runs and recycles the session, so the spec's mode stays current. Answers go through `runner.answerPendingInput`, which checks the request belongs to that chat.

### Closing the P0.4 gaps assigned to P2.1

- The event seam: reconcile and Codex replay write through the sink's writer, and running flags, background tasks and pending prompts publish only from the home sink. User messages and run rows are the home's own records and stay home-side.
- A quiet heartbeat check-in now closes its harness when it archives the chat. The runner closes a session idle for 30 minutes with no pending prompt and no background task. The next message resumes it by native session id.

### As built

- `src/lib/runner/`: `types.ts`, `local-runner.ts`, `live-state.ts` (the state and its readers, with no agent engine import), `pending.ts` and `pending-classify.ts` (the prompt store, and turning a request into a prompt), `parse.ts`, `sink.ts`, `errors.ts`, `first-turn.ts`. `boundary.test.ts` walks their import graph, and checks itself against the home sink, which must fail.
- Home side: `session-spec.ts`, `home-sink.ts`, `live-state.ts` (the facade), `placement.ts` (`runnerFor`), `turns.ts`, and `src/lib/runs/finish.ts`. `adapter.ts` keeps its exports. `pending-input.ts` and `status-snapshot.ts` re-export the runner's store and state, and the two prompt-list routes read the light facade.
- `EventWriter.write` resolves true when the event was new. The live writer takes run telemetry only from a result event it inserted. Reconcile replays through the plain writer, and all three replay paths (Claude, Codex, OpenCode) take a writer, so a worker can feed the same loops into its journal. The Codex path no longer inserts directly.
- `dispatch(chat, message, options)` drops its unused writer argument. Scheduled runs pass their `runId`, so the turn's result finishes them. The scheduler's finalizers call `finishRun`.
- The prompt answer route answers through `answerPendingInput`, the runner's check that a prompt belongs to the chat.
- An agent main chat's brief is returned as text (`instructions`), and the runner writes the file.
- The idle close runs in the server's 60-second sweep.
- Tests: `runner-split.test.ts` (12, through the real executor with the fake harness: a spec only when a session must start, `needs_spec`, a second message refused without a run while the first starts on a one-at-a-time harness, runs finished from the turn result with or without a waiter, a late result after a timeout, prompts answered only by their own chat, plan mode followed after leaving it, the idle close and resume, a waiting session left alone, and the quiet heartbeat's close). Three of them were checked by breaking the behavior they cover. The boundary test adds 11.
- Live on the dev home: a Demo execution resumed its Claude session from a spec, answered, and its run completed from the turn result, with cost and summary. A follow-up went into the same Claude process without building a spec.

## P2.2 Enrollment and the worker connection

P2.2 is the transport: how a device becomes a worker, how it stays connected, and how the home asks it things. Durable commands and events, with their journals, are P2.3. Routing real work to a worker is P2.4.

### Records (migration 0004, additive)

- **`device_grants`**: short-lived, single-use grants. `kind` is `enroll` (become a worker) or `associate` (link this device's browser). Each has the sha256 of its secret, the device it names (an enroll grant may name none, making a new device when redeemed), the key that created it, `expires_at`, and when and by which key it was redeemed. Enroll grants last 10 minutes, and association grants 2 minutes. A third kind, `pair`, is what a pairing link carries, and lasts 30 minutes ([Pairing links work once](#pairing-links-work-once)).
- **`worker_enrollments`**: one row per worker key (`api_key_id`, primary key) with its `device_id` and the grant it came from. This row is what makes a key a worker key. A viewing key never gets one: only redeeming an enroll grant creates a worker key, and it's a new key. Revoking the key ends the enrollment.
- **`devices`** gains what a worker reports: `worker_protocol`, `worker_version`, `harnesses` (JSON) and `reported_state` (`awake | asleep | stopped`). All are null until a worker reports, and stay null for the home's own device.

### Enrolling

1. On the device to enroll, `ri worker enroll` explains what enrolling allows and asks to continue. That confirmation on the device itself is the local approval.
2. It asks the home for an enroll grant for this device, with the device's existing viewing key. That request is the owner's authorization, and it names the device the key belongs to.
3. It redeems the grant at `POST /api/workers/enroll`. The grant is the only credential this route takes. The home creates the worker key and its enrollment in one transaction, and marks the grant used.
4. The worker key goes in `<configDir>/worker.json` (0600), which is machine-local and never backed up.

An owner can also create a grant elsewhere (`ri worker grant` on the home, and in the UI later) and type its code on the device (`ri worker enroll --code`).

### The boundary

The proxy resolves each key's scope, forwards it as `x-ri-api-key-scope` with the worker's `x-ri-device-id`, and strips inbound copies of both. A worker key reaches only `/api/workers/me/*`, and only a worker key reaches them. Everything else answers 403, so a worker key can't read tasks, and a viewing key can't pose as a worker. Handlers check the enrollment again.

### The connection

- The worker opens `GET /api/workers/me/stream`, a server-sent event stream. It carries `hello` (the home's id and the protocol it speaks), `request`, `revoked`, and a `ping` every 15 seconds. Commands join it in P2.3, with the `after` cursor.
- Every worker request carries `x-ri-worker-protocol`. A home that doesn't speak that protocol answers 426 with "Update Ri on MacBook", and the worker stops rather than retrying.
- The worker posts `POST /api/workers/me/heartbeat` every 20 seconds: protocol, version, harnesses, and `awake`. The home stores it and updates `last_seen_at`.
- On a dropped connection the worker reconnects with backoff from 1 to 30 seconds, with jitter. A 401 or a `revoked` event stops it: the key was revoked, and it says so.
- The stream checks the key on every ping, so a revoked worker is cut off within 15 seconds.

### Requests

A request is a read with a timeout, never persisted (P2 protocol, Commands). The home sends `request` with an id and kind on the stream, and the worker answers at `POST /api/workers/me/requests/:id/result`. The first kind is `describe_harnesses`, which the worker answers from its own harness runtime. An unanswered request fails after its timeout, and an unknown kind is answered as unsupported.

### This Mac

The worker links its device's browser through the home, with no loopback server. `ri worker open` asks the home for an association grant (`POST /api/workers/me/associations`), then opens `<home>/#associate=<grant>` in this device's default browser. The web app redeems the grant with its own viewing key (`POST /api/devices/associate`), which records that the browser's key is on that device. The grant only proves the page was opened by that device's worker, and it links identity only: the browser key gains no worker authority.

### As built

- Migration `0004_low_roulette`, additive: `device_grants`, `worker_enrollments`, and the four reported columns on `devices`.
- Queries: `createDeviceGrant`, `redeemEnrollGrant` (one transaction: the device, the new key, its enrollment, retiring an earlier worker key for the device, and the used grant), `redeemAssociateGrant`, `getWorkerEnrollment`, `isWorkerApiKey`, `listEnrolledDeviceIds`, `recordWorkerHeartbeat`.
- The proxy forwards `x-ri-api-key-scope` and `x-ri-worker-device-id`, stripping inbound copies, and holds the boundary for `/api/workers/me` and everything under it. `/api/workers/enroll` takes only its grant. Handlers check again through `requireWorker` (`src/lib/workers/route-auth.ts`), which also answers 426 to another protocol.
- Home side: `src/lib/workers/protocol.ts` (shared with the worker), `hub.ts` (live streams and waiting requests), the routes under `/api/workers`, `/api/devices/associate`, `/api/devices` and `/api/devices/:id/harnesses` (`?fresh=1` asks the worker). Revoking a worker key closes its stream at once. A worker error answers 424, not a 5xx, because clients read gateway statuses as the home being unreachable.
- Worker side: `src/lib/worker/` (`config.ts`, `client.ts`, `sse.ts`, `harnesses.ts`, `run.ts`), inside the import boundary with the runner. `ri worker enroll | run | status | open | disable | grant`.
- Ri actions `list_devices` and `describe_device_harnesses`, which reach the server's hub over HTTP, since the home's CLI runs actions in its own process.
- The web app redeems `#associate=` on load and on a hash change, remembers the device in `ri.thisDevice`, and says "This browser is on MacBook".
- Tests: `src/lib/workers/workers.test.ts` (17), over real HTTP through the real proxy and routes (`src/test/fixtures/home-server.ts`), with the real worker loop. They cover enrolling, single-use and expired codes, the home's own device refused, another protocol refused with what to do, one worker per device, both sides of the key boundary with forged headers, a request answered and one answered by the wrong device, reconnecting after a drop, a stale stream replaced, revocation, a different home, turning itself off, This Mac, and the stream reader. The boundary test covers the worker. Writing them found that `/api/workers/me` itself was outside the boundary, which is fixed, and two tests that raced under full-suite load, which now wait on the right side.
- Live on the dev home, after its restart applied 0004 (snapshot first, in `~/ri-homes-snapshots`): the stand-in laptop enrolled, connected, and its heartbeat reported protocol 1 and version 0.1.0. A fresh harness request went down the stream, and the worker answered with this Mac's real harnesses (Claude 2.1.281 and Codex 0.153.4 installed, Cursor and OpenCode missing). Revoking its key stopped the worker at once with the reason, and it removed its enrollment. In a real browser, an association link linked a throwaway key to the stand-in and showed "This browser is on MacBook (stand-in)", both in a new tab and by a hash change in an open page. That second case failed first and is now handled.

## P2.3 Journals and applying what a worker reports

P2.3 makes the P2 protocol's delivery rules real: durable commands with a receipt cursor and acknowledgements, a worker journal of events applied in order at home, cumulative parts that only move forward, and notifications that can't be lost between an event and its delivery. P2.4 then routes real work (send, interrupt, stop, answers) through it.

### At home

- **Migration 0005, additive.** `worker_commands` as in P0.3, with `seq` set when first streamed. `devices.acked_event_seq`, an integer counter starting at 0, the highest contiguous event position stored. `chat_events.part_revision`, null except on a cumulative provider part.
- **Commands.** `queueWorkerCommand` writes a command in the caller's transaction and wakes that device's stream. The stream, on connecting with `after`, numbers queued commands in order and marks them `sent`, then sends every command numbered after the cursor that is still waiting for an acknowledgement. An acknowledged command is never resent. Re-enrolling a device marks its unacknowledged commands `uncertain`, since the earlier worker may have acted on them and the new one has no record. `POST /api/workers/me/commands/:id/ack` records `delivered`, `failed`, `stale` or `uncertain` idempotently and returns the state it holds. A command can be cancelled only while queued.
- **One set of apply functions** (`src/lib/executor/apply.ts`) for everything a runner reports, used by the home's own runner through its sink and by `POST /api/workers/me/events` for a worker. Each event is applied in its own transaction together with advancing `acked_event_seq`: a chat event inserts by id or replaces a part only with a higher revision, a turn result finishes its run, a prompt writes its row. Realtime publishes and notification sending happen after commit.
- **Notifications split in two.** `queueNotification` writes the pending delivery rows inside the transaction that caused them. Sending runs after commit, at startup, and every 5 minutes for rows left pending, so a crash between commit and send loses nothing. Sending to outside services is at least once.
- **Run telemetry** from a result event runs synchronously inside the same transaction.

### On the worker

- **Command journal** `<workDir>/commands/<homeId>.jsonl`: `received` is appended and flushed to disk before a command is acted on, `started` before any effect outside the journal, `finished` with the result after. The receipt cursor is the highest number with every earlier one received, and it's what the stream resumes after. A command id already journaled is never applied again. Its recorded outcome is acknowledged instead.
- **Acknowledgements** are sent after `finished` is on disk, and resent on reconnect until the home confirms the state.
- **Event journal** `<workDir>/journal/<homeId>.jsonl`, with positions from 1 and the last acknowledged position beside it. The worker's runner sink appends each event and signal, flushed to disk, then the poster sends batches from the last acknowledged position. A 409 or a gap answer resends from what the home says it has. The acknowledged prefix is compacted.
- **Recovery after a restart** runs each command left `received` or `started` through its kind's rule (the table in "Command receipt and recovery"). Kinds register their handler and their recovery together, so a kind can't exist without one.

### As built

- Migration `0005_clumsy_clint_barton`, additive: `worker_commands`, `devices.acked_event_seq`, `chat_events.part_revision`, and `chat_sessions.device_id` (null is the home's own device). The generated `ALTER` for the last dropped its `ON DELETE set null`, so the SQL was corrected by hand to match the schema. Rehearsed on a copy of the dev home first.
- Home: `queueWorkerCommand`, `takeCommandsForStream`, `ackWorkerCommand` (a final state stays final; uncertain can still resolve), `cancelWorkerCommand`, the event position, and a revision guard in `replaceChatEventPart`. Routes: the stream sends commands from `after` and when woken, `POST /api/workers/me/commands/:id/ack`, and `POST /api/workers/me/events`, which applies events only for chats that run on the calling device.
- `src/lib/effects/after-commit.ts` collects what waits for commit. `finishRun` splits into `finishRunInTransaction`, the notifier into `queueNotification`, `deliverNotification` and `drainPendingNotifications` (at startup and every 5 minutes), and run telemetry has a synchronous core. The home sink is a thin wrapper over `apply.ts`.
- Pending prompt rows now take their ids from the request id. They used a fresh random id each time, so the same prompt applied twice would have been stored twice, although a comment said otherwise.
- Worker: `command-journal.ts` (received, started, finished, confirmed, the receipt cursor, and compaction that keeps the cursor's place), `event-journal.ts` (positions, acknowledgement, compaction, and a rebase when the home holds more than the journal, as after the work folder was cleared), `sink.ts`, `poster.ts` (one post at a time, and says which positions are gone if the home was restored from an older backup), `commands.ts` (per chat order, no double application, recovery by kind, acknowledgements resent until confirmed), and `durable-file.ts`. The worker loop wires them in, and `ri worker run` installs the worker sink for this device's runner.
- A kind the worker doesn't handle fails with "This device doesn't handle … commands yet. Update Ri here." Real kinds arrive with P2.4.
- Tests: `src/lib/workers/journals.test.ts` (16, over real HTTP with journals on disk): once-only application whatever is resent, recovery after a restart without running again, an acknowledgement outliving an outage, the receipt cursor, cancellation leaving no gap, re-enrollment, an unhandled kind, events in order, offline and across a restart, replays and gaps, refusal for another device's chat, a cleared journal, compacted positions, part revisions, and the notification drain. Four were checked by breaking the behavior they cover.
- Live on the dev home, after its restart applied 0005 (snapshot first): a queued command was numbered, streamed to the stand-in laptop as it connected, journaled received, finished and confirmed, and recorded at home as failed with that message. A restarted worker didn't receive it again. Stopping the worker with Ctrl-C now sends its last heartbeat as `stopped`. It didn't at first: tsx exits on a signal when no listener remains, and the worker's `once` listener was removed before it ran.

## P2.4 Routing work to the device that runs it

P2.4 puts the protocol to work: an execution can be started on a connected device, and everything about it (sends, interrupts, stops, prompt answers, file views) reaches that device.

### Placement

- **`execution_placements`** (migration 0006, additive), as in P0.3: one open placement per execution, whose generation every execution command carries. An execution with no row runs on the home's own device at generation 1, which covers every execution from before this build with no backfill. `worker_commands.source_event_id` is unique, so one message queues one send.
- **`chatPlacement`** says where a chat runs: its execution's placement, or for a chat without one, its `device_id` (null is the home). `runnerFor` returns the home's own runner or a **remote runner**, which turns each call into a durable command stamped with the placement generation. A send is `queued`, not `delivered`, and a stop is `queued`, not yet closed. Callers that report stops (the coordinated stop, the task stop) report a queued one as pending, not as a failure.
- **Fencing.** Events are checked against placements: from the current one they apply fully, from one this device held before they're kept as history without changing live state, and anything else is refused. On the worker, a command from a generation older than the newest it has seen for that execution is `stale`.

### Starting and sending

- `dispatchExecutionSession`, the create route and `start_execution` take a `deviceId`. A device that isn't enrolled, or doesn't have the agent set up and ready, is refused with the reason, never swapped for another (spec §3.3). The home creates the execution and its placement, and queues a `prepare`.
- The worker finds the agent's folder in its own setup files, makes the worktree there (or uses the folder itself for live mode or a folder that isn't a repository), notes it in its journal before anything else so recovery reuses it, and copies the agent's files. The home records the worktree on the placement and the branch on the execution. `executions.worktree_path` stays the home's own path, so nothing on the home looks for the other device's folder. A setup script follows as its own `run_script`, never repeated after a restart that caught it running.
- A message sent before the worktree exists isn't held back. It's queued at once, with a note that its folder is the worktree this device prepares for the execution. The worker carries out an execution's commands in order, so the prepare finishes first. The message is saved from the start.
- `dispatch` builds the spec for the device that runs it: capabilities from its worker's report, reference paths from its setup report, and, since P2.7, the home's servers at the worker's address for the home with a session token. The home's own model catalog stands in for the device's. A second dispatch of a message already queued (the health check's orphan re-fire) returns before creating a run.
- A send acknowledged failed, stale or uncertain finishes its run in the same transaction, since no turn result will come.

### On the worker

`executionHandlers` carries out `send`, `recycle`, `interrupt`, `stop_task`, `stop`, `answer_pending_input`, `prepare` and `run_script` through the local runner. Each kind has its own recovery rule after a restart:

- **send:** received but never started is sent. Started is looked up in Claude's transcript for the session: found is `delivered`, and missing or not checkable is `uncertain`.
- **interrupt, stops:** repeated.
- **recycle:** waits for idle and repeats, preserving the worker's known native identity.
- **answer_pending_input:** stale once the prompt is gone.
- **prepare:** resumes from its note.
- **run_script:** uncertain.

Heartbeats carry the worker's live state, which replaces the home's mirror for that device, and the placements it holds. The home answers with any it no longer holds, and the worker stops their sessions.

### Reads and live state

- **Execution reads** (tree, file, diff, status, diff stats, bulk diff stats, work in progress) for an execution elsewhere are answered by its worker. `src/lib/workspaces/execution-reads.ts` is the same library code the routes use, with no database. The request names the execution, never a path: the worker reads only an execution it prepared, in the worktree it prepared, and the agent's folder from its own setup files. A device that isn't connected answers 409 with "Laptop is not connected right now".
- **Live state** for chats elsewhere is the home's mirror (`remote-live.ts`): running, prompts, background tasks and inventory from each worker's signals, replaced by each heartbeat's snapshot. The live-state facade merges it with the home's own runner, and prompt answers check the prompt belongs to the chat as its device last reported.
- **The health check** leaves a chat elsewhere alone: no reconcile of a transcript the home doesn't have, and no clearing of mirrored state. It only makes sure a message that never reached the queue gets there.

### The P0.4 gaps closed here

1. `run_trigger` and `cancel_run` from the home's CLI now run in the server, where the harness can be watched and stopped.
2. `archive_workspace` stops the agent's chats and terminals like the app route, through one `archiveAgent`.
3. `dispatch` refuses a chat someone took over, whichever path sends: commit, PR, conflicts, help, scheduler, coalesce, or health.
8. Interrupting a turn denies the prompt it was waiting on.

### Also found and fixed

A test could reach production. The home's self-calls fall back to port 4224 when nothing says otherwise, and production answers there on this machine. The test setup now points them at a closed port, and the whole suite still passes, so no test relied on a real server.

### As built

- Home: `execution_placements` queries (`placementOf`, `createPlacement`, `markPlacementPrepared`, `chatPlacement`, `heldPlacement`), `remote-runner.ts`, `remote-live.ts`, `devices.ts` (capabilities and working folder per device), `remote-reads.ts` (now `owner-files.ts`, which also makes changes since P3.5), and the create route's and the ack route's new paths.
- Worker: `handlers.ts` (the kinds above, `executionReads`, `agentFolderHere`, `findInClaudeHistory`), and the journal's notes, generations, placements and prepared worktrees. `ri worker run` gives the worker its handlers and reads.
- Tests:
  - `remote-execution.test.ts` (5) and `remote-start.test.ts` (3) run the worker in a process of its own (`src/test/fixtures/worker-process.ts`) against the home over real HTTP. They cover a turn run there, sending once, a prompt answered from home, an interrupt, a stale placement, preparing from its own repository with a message sent first and the setup script after, reads, a disconnected device, and refusing a device without the agent.
  - `handlers.test.ts` (8) covers each recovery rule and the fence.
  - `runner-split.test.ts` adds the three gaps, and `journals.test.ts` the heartbeat's release.
- Live on the dev home, after its restart applied 0006 (snapshot first): `start_execution` with the stand-in laptop's device made a worktree in the stand-in's own Demo clone, and real Claude answered there, "pong from the laptop". The run completed with its cost and summary. The worktree's tree, status and diff stats came back through the home's own API.

## P2.5 Attached files

P2.5 gets the files a person attaches to a message to the device that runs the chat, and settles what "retained output" means today.

### Files the person attached

- **Where the path is decided.** Expanding a message used to turn each file the agent reads itself (text, code, images, PDF, JSON, XML) into its path at home, before anything knew where the chat runs. Now expansion extracts only what the agent can't read (docx, xlsx, audio, as before) and leaves the rest as `[[file:]]` markers. `dispatch` takes the message's attachments and places them where it routes the send: home paths for a chat at home (`placeFilesAtHome`), and for a chat elsewhere the markers stay and the send carries the files as `{ fileName, originalName, mimeType, size, sha256 }` (`describeInputFiles`). A home disk path is never sent. The messages route and the health check's re-fire are the two callers that carry attachments, and both pass them.
- **The worker attachment route**, `GET /api/workers/me/attachments/:fileName?command=<id>`, serves a file only for a send that names it, to the device it went to, while that send is out and unacknowledged, and while the chat's placement is still at the send's generation. Anything else is 404 (not this device's, or not in the send), 409 (acknowledged, or stale) or 400 (not a stored file name).
- **On the worker**, the send handler fetches each file before journaling `started`, since fetching is safe to repeat. Each is written to a temporary name, checked against its size and sha256, flushed, and renamed. A copy already there that checks out is used as it is, and a partial one a crash left is replaced. The home and chat ids name the folder, so only plain ids are accepted. A dropped connection or short or damaged bytes are tried three times. A file that can't be brought (gone from home, refused, or damaged every time) fails the send with the reason, which finishes its run. The harness gets this device's path where each marker was.
- **Recovery** looks for the message in the native history as the harness got it. The placed path depends only on the home, the chat and the file name, so recovery computes the same text without fetching again.
- The files stay with the chat on that device for later turns to read. They go when the execution's folder there does, which comes with archiving on connected devices (P3 and P4).

### Output an agent produced

- What an agent makes on a connected device is its work in the worktree there. It stays on that device. The home shows it through the worker's reads (tree, file, diff, P2.4), and it leaves through Git. Nothing about it needs uploading.
- "Retained artifacts" in the spec are something else: files an agent produces that Ri keeps at home as attachments, the way it keeps uploads. Ri has none from a harness. The runner persists messages, tool calls and results as chat events, never a file as an attachment. What does save attachments (uploads, capture, the Pebble webhook, favicons, the browser's downloads and page captures) runs at home, the browser included. `runs.artifactRefs` is a different thing: which tasks and notes a run's actions changed.
- So there is nothing on a connected device to upload yet, and the upload protocol above (spool, `PUT /api/workers/me/artifacts/:fileName`, the apply-time check, clearing on acknowledgement, the 7-day sweep) stays specified and unbuilt. Building it with no producer would be transport nobody exercises.
- What P2.5 does enforce is the rule that matters now: a device never presents a file only it has as a download. `WorkerChatEvent` has no `attachments`, and the home drops any a device's chat event names.
- The first producer brings the upload with it: say, harness image output kept in the transcript, or an action that attaches a file from an agent's disk to a note (with P2.7, a remote session's `describe_paths` would otherwise point at the home's attachments directory).

### As built

- `src/lib/attachments/markers.ts`: the marker rules, with no database, shared by home and worker. `expand-markers.ts` leaves files the agent reads itself as markers.
- Home: `src/lib/executor/input-files.ts`, `DispatchOptions.attachments`, `SendRequest.files`, `SendPayload` in `protocol.ts` (shared by the remote runner and the worker), and the worker attachment route.
- Worker: `src/lib/worker/input-files.ts` (`fetchInputFiles`, `placeInputFiles`, `inputFilesDir`), used by the send handler and its recovery.
- Tests:
  - `attachments.test.ts` (8) runs the route and the worker's fetch over real HTTP: who may fetch what and when, reuse of a good copy, replacing a partial one a crash left, damaged bytes, a file gone from home, folder names only from plain ids, and a device's chat event naming a file.
  - `handlers.test.ts` (+3): fetched before `started`, a failed fetch leaves the send unstarted, and recovery looks for the placed text.
  - `remote-execution.test.ts` (+1): with the worker in its own process, the fake harness there gets the laptop's own copy, and the command carries markers and checksums, never a home path.
  - `runner-split.test.ts` (+1): a chat at home gets home paths, and a marker for a file not attached stays.
  - `markers.test.ts` (4).
- Live on the dev home: an image and a text file uploaded there, sent through the messages route to a new execution on the stand-in laptop. Real Claude there read both from `~/ri-homes-laptop/.work/attachments/<home>/<chat>/` and answered "LAPTOP HERON 42" on green, with the passphrase from the text file. The send carried markers and checksums, no home path, and the laptop's copy matched the home's sha256.

## P2.6 Who is acting

P2.6 makes every command say who caused it, from their credentials, and keeps approving a permission a person's call.

### The actor

- `src/lib/auth/actor.ts` derives it, never from anything a caller says about itself:
  - A request with a chat's signed session credential is that agent. Any other request the proxy let through is a person, on the key it accepted.
  - A Ri action with a session credential is that agent. Without one, it's a person only from the home's own CLI, run there or passed to the server with the home's key. Over HTTP with any other key it's an agent, since a person elsewhere answers in the app and an agent there could hold a key it found on disk.
  - A stored message's sender is its `sender_session_id`, else the person, for the health check's re-fire.
- It goes on every command to a connected device: sends (messages route, re-fire), answers, interrupts, task stops, restarts, resyncs, takeovers, the coordinated stop, agent archive, and `prepare` (the create route, and `start_execution`, which now forwards the calling chat's credential). Scheduled and internal work stays `system`.
- The label on a message another chat sent is applied at home, so it reaches a connected device in the send's text, as it reaches a home harness.

### Only a person approves a permission

- One rule, `answerRefusal` in the runner's pending module: an agent can't allow a permission request, which covers tools and leaving plan mode. It can deny one, which never widens what the agent there may do, and it can answer a question.
- The home checks it before an answer leaves (the answer route answers 403 `human_only`, and the action throws `unsupported`, both saying to ask the person). The runner holding the prompt checks it again: the home's own, or a connected device's worker, on the actor the command carries. So an agent approval that got past the home is refused on the laptop.
- `answerPrompt` (`src/lib/executor/answer-prompt.ts`) is the one way to answer, for the route and the action. The action now answers in the server as its caller, instead of calling the route with the home's key, which would have made every agent look like a person there. An agent's deny tells the blocked agent who denied it.
- The coordinator's brief and the action's description say permission prompts belong to the user.
- Permission modes: new sessions default to `auto_all`, `start_execution` may set the mode of the execution it starts, and no action changes an existing session's mode. So an agent can't widen a session's mode to get around a prompt.
- **Open decision (Trey, 2026-09-25: fine for now, keep noted).** The spec's §6 says an agent can't *approve* a permission request, and the P2.6 line says it can't *answer* one. This build follows §6: an agent can still deny one, so the coordinator can redirect a stuck agent with a reason. Refusing agent denials too is a one-line change to `answerRefusal`.
- The limit: an agent that reads the home's own key file can pass for a person on the home. Credentials can't separate processes on one machine (the isolation is paths, not keys). Sessions on connected devices get tokens of their own in P2.7, not a key.

### Ownership before delivery

- The home marks a queued command stale, instead of streaming it, when its chat or execution no longer runs on that device at its generation, and finishes a send's run. The worker's fence can't catch this case: a laptop that was away never saw the newer placement. Checked each time the stream sends. Only a move replaces a placement (P3), but the check is in place first.
- Answers are bound to the request id and the chat at home and on the worker, and to the generation by the fence. The worker takes commands only from its enrolled home's stream.

### Also found and fixed

- Stopping `ri worker run` left its harness sessions running, which kept the process alive after "Stopped.". It now closes them, and each chat resumes from its native session on its next message.
- Sessions on a connected device never closed when idle. The 30-minute idle close ran only at home. `ri worker run` now sweeps every minute too.

### As built

- `src/lib/auth/actor.ts`, `answerRefusal` and `HUMAN_ONLY_APPROVAL` in `src/lib/runner/pending.ts`, `answerPrompt`, `staleQueuedCommands` in queries, `settleUndelivered` (`src/lib/workers/undelivered.ts`, shared by the ack route and the stream), `closeAllSessions` in the local runner.
- The runner interface takes the actor on interrupt, stop, task stop and answer. The adapter's `abort`, `stopTask`, `close` and `answerPendingInput` pass it on.
- Tests:
  - `runner-split.test.ts` (+3): a person approves and an agent is refused but may deny, through the real route with a real credential. An agent answers a question through the action. The action refuses an agent, and a caller elsewhere without a session, and accepts the home's own CLI.
  - `remote-execution.test.ts` (+3), with the worker in its own process: the home refuses an agent approval and queues nothing, an approval smuggled past the home is refused on the laptop while the prompt keeps waiting, and the person's goes through under their key. Sends through the real proxy and messages route carry the person, or the sending chat with its label. A message saved while the laptop was away, for a placement replaced meanwhile, is never sent, and its run fails with `placement_moved`.
  - `handlers.test.ts` (+1) and `remote-start.test.ts` (the prepare's actor).
  - Each new guard was checked by removing it and watching its test fail.
- Live on the dev home: real Claude on the stand-in laptop, in ask mode, asked to run a command. An approval carrying the coordinator chat's credential was refused with 403 and queued nothing, and the prompt kept waiting. The person's approval went through, Claude wrote the file in the laptop's worktree, and the send and the answer carry the person's key. Stopping the stand-in's worker then closed its Claude session and exited, with no process left.

## P2.7 Sessions elsewhere: the home's servers, the environment, persona and memory

P2.7 gives a session on a connected device what a session at home has, without a home path, a home key, or a managed file in a repository. Today only executions run elsewhere (an agent's main chat can live elsewhere once P3.1 lets an agent have no folder at home), so executions are where each piece is exercised, and the main chat's piece is built on the same path.

### The home's servers, reached with a session token

- **Session token.** For a session elsewhere, the home mints `ri_session_<chat>.<device>.<generation>.<signature>`, signed with the home's key (HMAC, as the session credential is). The signature also covers the worker enrollment it was issued to. It carries no authority of its own: the proxy accepts it only while that chat is active and placed on that device at that generation, and while the enrollment it was issued to is that device's current one. Archiving the chat, a move, a new generation, or turning off the device's local execution ends every token for it, and enrolling the device again doesn't bring one back, with nothing to revoke (the last three since the P2.7 to P2.9 review).
- **Where it reaches.** Only the three servers a harness uses: the home MCP, the integrations MCP and the browser MCP, and on each only the session's own scope. An execution reaches integrations for its own agent's allowlist (`?ws=` its agent) and the browser in its own agent's profile (`?profile=ws-<agent>`). An agent's main chat also reaches the home MCP. Anything else is 403. The actor is the session, from the token, with location `elsewhere`, so path-taking actions refuse it as they refuse any caller elsewhere.
- **Addressed through the worker.** The home doesn't know the address a device reaches it by, and shouldn't guess. It sends each server as `ri-home:/api/...` with the token, and the worker puts its own home address in front before starting the harness. The token never touches argv: agentex stages MCP configs as a 0600 file.

### The environment manifest

The spec (§4.3) asks for a resolved environment manifest per execution: source folder, working folder, connected folders, Git checkpoint and capabilities, in the session instructions and in a readable local file outside the repository.

- **The home decides what's expected**: the agent, the home and device names, the working folder, the mode (a worktree, live in the agent's folder, or a plain folder), the branch and base, the reference aliases with their descriptions, and what the session can use (harness, model, permission mode, integrations, browser).
- **The device running it resolves what only it knows**, when the session starts: the agent's folder from its own setup files, each reference from the agent's local setup (`resolveSetups`, as the setup reports do), and the checked-out branch and commit. A reference that's omitted, unset or missing is listed as such, never replaced. A worker never starts against the home's cached copy of its own paths.
- **Delivered twice.** Written to `<workDir>/session-instructions/<chat>.environment.json`, beside the session instructions and outside every repository, and rendered as a short "Your environment" block at the end of the session instructions, which names the file. Written when the session starts, so a change to the agent applies to the next session, never mid-turn.
- Every execution gets it, at home too.

### Persona and memory

- **Persona as text, never as a file.** A session at home that uses the persona reads USER.md and SOUL.md at the home. A session elsewhere gets their text in its session instructions instead, and nothing is copied to that device as a file. Today that's an agent's main chat, which runs elsewhere from P3.1. Executions don't use the persona, at home or elsewhere.
- **Memory stays at home.** MEMORY.md has no copy anywhere else. Two actions, for any session: `read_memory` returns it, and `submit_memory_finding` sends a finding to the home's main chat, labeled with the session that found it, for the coordinator to record in MEMORY.md with its own file tools if it's worth keeping. A session elsewhere reaches them through the home MCP or the CLI there, which calls the home.

### Also for a main chat elsewhere

An agent's main chat brief named other home paths besides the persona: its folder (the home's copy of the agent's folder) and where attached files are. Elsewhere, the folder is the one on that device, its connected folders are the ones that device reported, and an attached file is the path its message gives (P2.5).

### As built

- Token: `src/lib/auth/session-token.ts` (`mintSessionToken`, `verifySessionToken`, `sessionMayReach`), accepted in `src/proxy.ts` before any key lookup, with scope `session` and the chat in a proxy-owned header (`SESSION_CHAT_HEADER`, stripped from anything a caller sends). The home MCP route and `actorFromRequest` take the session from it. `getWorkerEnrollmentForDevice` in queries.
- Spec: `buildSessionSpec` turns a session elsewhere's servers into `ri-home:` addresses with its token (`reachedFromElsewhere`), and the worker's send handler puts its home address in front (`atHome`). `HOME_ADDRESS_SCHEME` in the protocol.
- Environment: `src/lib/runner/environment.ts` (`resolveEnvironment`, `renderEnvironment`), `SessionSpec.environment` built by the home (`expectedEnvironment`), resolved and written by the local runner when a session starts (`writeSessionEnvironment`, removed with the instructions).
- Persona and memory: `personaSection` and `elsewhere` in the main chat brief, `AgentMainChatSpawnArgs.elsewhere` with the folder and references there, `read_memory` and `submit_memory_finding` in the registry, and the coordinator skill's action list.
- Tests:
  - `session-token.test.ts` (5): the token holds while placed, ends on a new generation or a revoked worker, reaches only its servers in scope, and passes the real proxy as its session from elsewhere.
  - `remote-execution.test.ts` (+1), with the worker in its own process: the harness there gets the browser server at the laptop's address for the home with a session token, never the home's key. The token initializes that MCP server through the real proxy, and is refused in another profile and on a worker route.
  - `environment.test.ts` (3): resolved from this device's setup (a worktree, live, a plain folder, each reference state), the home's view kept when there's no setup here, and the rendered block.
  - `remote-start.test.ts` (+1): a laptop execution's environment file and block, with a reference mapped on the laptop and one left out, and nothing of Ri's in the repository. `runner-split.test.ts` (+1): the same for an execution at home.
  - `agent-main-chat.test.ts` (+2): the brief elsewhere carries the persona as text, its folder there, and memory as actions, with no home path. Its spec reaches the coordinator with a session token at `ri-home:`.
  - `registry.memory.test.ts` (3): memory read from the home, a finding reaching the main chat labeled with its execution, and the main chat told to edit the file itself.
- Live on the dev home, with real Claude on the stand-in laptop: it called `browser_status` on the home's browser server, and the home logged `POST /api/home/browser/mcp?profile=ws-<Demo>` answering 200, with the session's token. Asked about its environment, it named the laptop's worktree, the agent's folder on the laptop, its branch and base, and the `agentex` folder as the laptop maps it (`macbook/dynamism/agentex`), not the home's (`mini/code/agentex`). The worktree stayed clean.

## P2.8 Faults

P2.8 tests each fault the spec names, end to end where it matters, with the worker in a process of its own against a home over HTTP. Mapping them to what's already tested found three gaps, fixed here.

### The gaps

- **Turning off a device's local execution left its work hanging.** Revoking a worker key (from the device, or the owner revoking the device) closed its stream and nothing else. Its queued commands waited forever, its sent ones stayed sent, and runs on it stayed running with no one left to report them. Now one path (`retireWorker`) does it all in a transaction: queued commands are cancelled, sent ones become uncertain, and runs still open there fail with the reason, their waiting turns settled. Its live state leaves the home's mirror.
- **A worker that said it was stopping left its prompts at home.** The stopped heartbeat now clears that device's mirror, since a stopping worker closes its sessions and their prompts with them. A device that just goes quiet keeps its mirror: unknown is not stopped.
- **A hard crash left the harness running its tool call.** A restarted worker now stops what its predecessor left, before recovering anything. Their turns are then reported cut off, as before. How it finds them changed in the P2.7 to P2.9 review: first by command line (an orphan naming the worker's instructions folder), which the review showed any process could match, now by what the predecessor recorded starting, checked by start time before each signal (see that section).

### The matrix

| Fault | What must hold | Tested by |
| --- | --- | --- |
| Home outage | A turn already running finishes under its permissions, its output journaled, and everything reaches the home in order once it's back. No new turn or approval meanwhile | `faults.test.ts`: the home stops mid-turn and restarts on the same address |
| Worker crash | A command interrupted mid-way recovers by its kind's rule. A turn cut off is reported failed, never re-sent. A leftover harness is stopped | `handlers.test.ts`, `homes-p2-review.test.ts`, `faults.test.ts` |
| Reconnect | Unacknowledged commands are resent and applied once | `journals.test.ts` |
| Revocation | The worker stops, recovers nothing, and the home settles its work | `homes-p2-review.test.ts`, `faults.test.ts` |
| Replay | Events and commands resent are applied once | `journals.test.ts` |
| Stale approval | An answer for a prompt that's gone, or from an earlier placement, changes nothing | `handlers.test.ts`, `faults.test.ts` |
| Ambiguous acknowledgement | A lost acknowledgement is resent and recorded once. A send cut off between started and finished is checked against native history, else uncertain | `journals.test.ts`, `handlers.test.ts` |
| Continued output | Output from a turn that kept running while the home was away is kept | `faults.test.ts` (the home outage) |

### Also found and fixed

- **The test worker's crash wasn't a crash.** The worker fixture ran through the `tsx` wrapper, which runs the script as a child of its own, so a SIGKILL meant as a crash killed only the wrapper and left the worker running, orphaned. Six were found still running after the first runs of these tests, and were stopped. The fixture now starts the worker as a direct child of Node with tsx's loader.
- The real worker's steps on the way out (close its sessions, tell the home it's stopping) are one function, `finishWorker`, used by `ri worker run` and the test worker alike.
- **A turn's run is fixed when the turn starts.** agentex runs event handlers one at a time, so a message's result can settle before the handler for its turn's last event runs. The run of the message that opened the turn is now held on the open turn, so that order can't move a turn's cost to another run.

### As built

- `src/lib/workers/retire.ts` (`retireWorker`), used by `DELETE /api/workers/me` and `DELETE /api/devices/:id` for a worker key, with `retireDeviceCommands` and `deliveredSendsWithOpenRuns` in queries, and `cancelled` among the undelivered states. `clearDeviceMirror` in the live mirror, used for retirement and for a stopped heartbeat.
- `src/lib/worker/leftovers.ts`, run at the start of `runWorker` (`stopLeftovers` since the review, `stopLeftoverHarnesses` before). `finishWorker` in `run.ts`.
- Fixtures: `startHomeServer({ port })` restarts a home at its address, and the worker process has `kill()`, a `SLOW` turn, and runs as a direct child.
- Tests: `faults.test.ts` (4): the home stops mid-turn and restarts on the same address, and the turn's output and completed run arrive. Turning off a crashed laptop's execution fails its turn under way and cancels its waiting message. A stopped worker's prompt leaves the home and can't be answered. A crashed worker's prompt is answered stale after it restarts, its turn reported cut off. `leftovers.test.ts`: real orphaned processes, only this worker's stopped (4 since the review).
- Live on the dev home: the stand-in's worker was killed with SIGKILL while real Claude ran a 60-second command. The Claude process stayed running, orphaned. On restart the worker logged `stopped 1 harness process(es) left running by an earlier worker`, the process was gone, and the run failed within four seconds with the restart message.

## P2.9 Terminal history from connected devices

P2.9 imports terminal sessions a person picks from a connected device, read-only, reusing the home's own history import (`src/lib/import/external-agents.ts`) on the device that has the native files.

### What moves to the device, and what stays

- **Discovery and reading are split out, with no database** (`src/lib/import/history-source.ts`): listing a harness's sessions through agentex, and reading one transcript from a byte offset. The home runs them for its own files, and a worker runs them for its own. The rest of the importer (the ledger, the chat, the windowed commits) stays at home.
- **Two requests, never commands.** `list_history` returns each session's key, harness, id, title, folder, times and branch: what a person needs to choose, and never a transcript or its path. `read_history` returns one window of a selected session's events, from an offset the home names, with the size and a hash of the transcript up to where it stopped. Only what's selected is read, and only by the home's asking. Nothing else leaves the device.
- **The same checks as at home.** The home sends the size and hash of what it already has. If the device's transcript no longer starts with those bytes (rewritten, truncated, replaced), the read starts over from zero and the home replaces what it had, as the home's own sync does.

### At home

- **Identity is qualified by device.** The import ledger gets `device_id` (null for the home's own), and its uniqueness becomes (device, harness, native id), so the same native id on two devices is two sessions. Migration: a nullable column and a replaced index, no table rebuild.
- **Into an agent set up on that device.** A session imports into the agent whose folder on that device is the session's folder (its setup report). A session from any other folder is listed with the fix (set the folder up as an agent there first), since an agent with no folder at home comes with P3.1.
- **Known sessions aren't imported twice.** A session Ri already runs on that device (an execution there whose native session is that id) is shown as Ri's own. One already imported is synced instead.
- **Placed where it lives.** The imported execution has a placement on that device, so its folder views go to that worker and nothing at home reconciles it as local. It's read-only here: no "Continue here", which would move a session between devices (P4).
- **Freshness.** Opening the chat, and the background sweep, read what's new from the device when it's connected. When it isn't, the chat keeps what was imported and when it was last synced.
- **Harnesses.** Claude and Codex keep their history in files, which the worker reads. OpenCode serves its history from a running OpenCode process, so its sessions on a connected device are listed but not imported yet.

### What a listing shows

Each session's title is what a person chooses by. agentex takes it from the harness's own title, or else the first prompt, as it does for the home's own imports. The listing also carries each transcript's size, so an import is judged current when the home holds all of it, as at home. It never carries a transcript's path or any of the conversation beyond the title.

### Also found and fixed

- `external-agents.ts` had a raw NUL byte in a template string, the one byte its own comments say it avoids, which made `grep` treat the file as binary. It's an escape now, the same string.

### As built

- `src/lib/import/history-source.ts`: discovery, candidates, key parsing, the prefix digest and event mapping moved from `external-agents.ts` unchanged, plus `listedSession` and `readHistoryWindow`. `src/lib/worker/history.ts` answers `list_history` and `read_history`, among the requests every worker answers.
- `src/lib/import/remote.ts`: `discoverRemoteSessions`, `importRemoteSessions`, `syncRemoteImport`, `syncRemoteImportsOn`. The home's own importer ignores imports from other devices and sends their syncs here. `GET` and `POST /api/imports/agents` take a device, and "Continue here" is refused for a session that lives elsewhere, saying where.
- Migration 0007: `external_session_imports.device_id` and the two partial unique indexes. No table rebuild.
- The import panel has a picker for whose history (this device, or a connected one). It says which agent each folder imports into, and why a row can't be imported.
- Not yet: the chat view doesn't say which device an execution is on. Pressing "Continue here" on an import from elsewhere shows the refusal. Showing it up front belongs to P3.5's owner-device views.
- Tests: `remote-history.test.ts` (4), with the worker in its own process and its own Claude history. The listing has nothing of a transcript's content or place. A chosen session imports read-only into the agent there, placed on that device, and only that one: one Ri runs there is recognized, and one from another folder is refused with the fix. It syncs what's new, starts over when the transcript was rewritten, keeps what it has while the device is away, and its status tracks how much of the transcript the home holds. The same native id on two devices is two imports. The home's own importer tests pass unchanged.
- Live on the dev home, after its restart applied 0007 (snapshot first, all 201 chat events kept): the stand-in's real Claude history listed 516 sessions in 76 folders, 9 of them recognized as Ri's own, with no transcript path. A terminal session run in the Demo agent's folder imported into Demo with both messages. Continuing it in the terminal and opening the chat at home brought the new exchange. "Continue here" was refused with where it lives. The panel, screenshotted, showed the picker, "Imports into the Demo agent", the reason on other folders, and "Imported" once synced.

## P2 review fixes

The review of P2.1–P2.6 (`09d788b..694cf64`, 2026-09-25) found 11 reproducible failures. Its probes are kept as `src/test/regressions/homes-p2-review.test.ts`: all 12 failed before the fixes and pass now, along with the migration check. Three probes were adapted to the real path, each noted in the file: re-enrollment goes through the enroll service, the sink probe first journals the send that started the chat's session, and the home-restart probe's run has its send.

### A worker's reports count only for its own work

1. **A turn result finishes only its own send's run.** A worker's `turn_result` is bound to the send this device was given for that chat and turn (`sendForTurn`), from the placement that ran it. The run finished is the send's, whatever the event names. A turn it wasn't sent is ignored. Before, a worker could finish any run on the home by naming it.
8. **The heartbeat mirrors only this device's chats, at the generation it runs them.** The snapshot carries each chat's generation, and the home drops every chat, prompt and background task that isn't placed on this device at that generation. Before, a worker could show a home-only chat as running, with a made-up prompt, and a late heartbeat could restore an old placement's state.
11. **A result's cost goes to its own run.** The worker stamps each chat event with the run of the chat's open turn. The home charges a result to that run when it's one of this device's sends, and never to whatever run is active at home. Before, an old placement's result charged the new placement's run.

### Generations and ownership on the worker

5. **Events carry the generation that ran them.** The worker's sink stamps each event with the chat's generation from its command journal, the newest command for that chat. The home refuses an execution's event without one, instead of assuming the placement it has when the event arrives. Before, every real event had none, so buffered output from before a move was refused rather than kept as history.
2. **No command's effect before the home accepts the worker.** Recovery waits for the first stream the home opens (key valid, protocol and home right) and a heartbeat confirming which placements are still this device's. A placement the home releases is journaled (`released`) and fences every older command for it, across restarts. Before, a restarted worker whose key was revoked ran a setup script it had received before learning it was revoked.

### Runs that never end

6. **A turn a worker restart cut off is reported.** The command journal keeps which delivered sends' turns have ended (`turn_ended`, written when the result is journaled). On restart, after recovery, each one still open is reported to the home as failed ("The turn stopped when Ri's worker on MacBook restarted"), with the generation that ran it. It is never sent again. Before, its run stayed running forever.
3. **The home's restart reaps only its own runs.** `reapStaleRunningRuns` leaves runs of chats on connected devices, including sends still waiting to be delivered: their worker reports how they end. Before, a home restart failed every laptop run in flight, and the laptop's success couldn't undo that.
9. **One message, one run, however many dispatches overlap.** The check that a message was already sent and the reservation of it happen in the same tick, so overlapping dispatches of one chat event can't both create a run. Before, two overlapping retries made two runs for one send, and one never ended.
10. **Re-enrolling settles the runs it makes uncertain.** `enrollWorker` (the enroll route's path) finishes the runs of sends an earlier worker never acknowledged, in the same transaction that marks them uncertain.

### Durability and preparation

4. **A torn journal tail is repaired before anything is appended.** Opening either journal cuts a last record a crash left incomplete, or adds the newline to a whole one, keeping every whole record. Before, the next append ran on from the fragment and turned it into damage mid-file, and the worker couldn't start.
7. **The setup script runs only in a worktree the worker made.** The prepare result says whether it made one (`isolated`), and the home also requires a repository and not live mode. Before, the home compared its own path with the laptop's, so live mode or a plain folder on the laptop looked like a new worktree, and the setup script ran in the person's own folder.

### Also found and fixed

- Tests run under `pnpm iso` inherited that instance's database, config and work paths, so a test that set only the root read and wrote the instance's database. Seven tests failed there for it. The test setup now gives every run a fresh root and clears the other path overrides. The review's three unhandled closed-database rejections don't reproduce after this, in either kind of run.
- The migration probe counted migrations after 0003 rather than expecting three, so the next migration doesn't break it.

### Tests and live checks

- Beyond the probes: an execution event without a generation is refused. A result is charged to its own run from an old placement, and to no run this device wasn't sent. A late heartbeat from before a re-placement changes nothing. The command journal keeps releases, chat generations and open turns across restarts and compaction, and repairs a torn tail. A send for a released placement is stale.
- Suite: 2,536 passed, both plainly and under `pnpm iso`.
- Live on the dev home, with real Claude on the stand-in laptop:
  - A turn completed and its cost landed on its own run.
  - The home restarted while a turn was running there. The run stayed running, then completed with its cost when the laptop finished.
  - The worker was killed with SIGKILL mid-turn. After it restarted, the run failed within two seconds with the restart message.
- Seen in that crash: the orphaned Claude process finished the tool call it was running, then exited on its own at its next write, since its output pipe was gone. So a hard crash leaves at most one tool call running. Cleaning such leftovers up on restart belongs with P2.8's crash tests. (Corrected later: an orphaned Claude can run its whole turn. See [One harness per chat](#one-harness-per-chat).)

## P2 re-review fixes

The re-review of `183391a` (2026-09-25) confirmed the eleven fixes and found two more. Its probes are kept as `src/test/regressions/homes-p2-recheck-extra.test.ts`.

1. **A dispatch the home stopped before saving its send is reaped.** A run is created before its send is prepared and saved, so a home that stops in between leaves a run no worker ever heard of. The boot reaper now keeps a connected device's run only when a send was saved for it (`hasSendForRun`), and reaps the rest like any other.
2. **A turn's cost goes to the message that opened it.** The runner records each message's harness id (agentex's command uuid) with its run, and each `turn_start` names the message that opened the turn. What a turn produces, its result and cost included, belongs to that message's run (`producingRun`), at home and on a connected device. Before, output was charged to the newest message sent, so two overlapping turns costing $3 and $5 were recorded as $0 and $8.
   - A message the harness folds into a turn already running (Claude drains one sent mid-turn) is answered by that turn: its run finishes with it, and the turn is charged once, to the message that opened it.
   - A turn the harness starts on its own (a background task finishing) belongs to no message and no run.
   - A harness that doesn't name the opener: the oldest message still out.
   - The worker stamps a turn's output and result with the generation of the send that opened it, not of the newest command for the chat. This also closes the re-review's third probe, in which a newer command relabeled an old turn's result.

### P4 acceptance, recorded

- A command the home streamed before a disconnect, for a placement that changed since, must not run when resent. Only P4's transfer changes a placement under a running worker today, and whether such a command becomes stale or uncertain (the worker may have received it) belongs to P4, with the transfer lock. Turned on with P4's foundations: the home marks such a command stale as it streams, and never resends it (`homes-p2-recheck-extra.test.ts`).

### Also found and fixed

- **Two messages to a chat with no live session started two harnesses.** The second replaced the first, whose process was never tracked or closed, and the messages went to different native sessions. Session starts are shared per chat now. Found while making the overlapping-cost test deterministic.
- **The test suite called OpenAI.** With `OPENAI_API_KEY` in the shell, every task or note a test saved was sent for an embedding, and the answer arrived after the test had closed its database: the "closed database" rejections from both reviews. The test setup now clears provider keys, and tests that need one set their own.
- **The markdown mirror could keep stale content.** Two overlapping syncs of one entity shared a temp file name and ran in parallel: one failed its rename, and an older one could finish last. Syncs of an entity now run in order, and each write has its own temp file. This was the late log behind the re-review's teardown error.
- The suite now runs clean: 2,543 passed, exit 0, three runs in a row and once under `pnpm iso`, with no unhandled errors.

### Live check

With real Claude on the stand-in laptop, a second message sent while the first message's turn was running a 20-second command was folded into that turn ("The command printed 111, and 6 × 7 = 42"). The turn's $0.080 went to the first message's run, and the second message's run completed at $0.

## P2.7 to P2.9 review fixes

A review of P2.7 to P2.9 at d0fff04 found seven reproducible failures, each with a failing probe. All seven are fixed, and the probes are kept as regressions in `src/test/regressions/homes-p27-p29-review.test.ts`. The live check afterwards found two more.

### Session tokens

- **Archiving a chat ended its token.** Verification checked the placement but not the chat, and archiving leaves the placement as it was. A token is now refused unless its chat is active. The token is a function of what it names, so a chat restored at the same placement is issued the same token again. That's the chat's own, held only by its session, not a revival.
- **Enrolling a device again doesn't bring back a revoked worker's tokens.** A token was bound to its device and accepted under whichever enrollment was current. The signature now covers the enrollment it was issued to, which verification takes from the device's current enrollment, so a token issued to a worker since turned off fails once a new one enrolls. The format is unchanged, with nothing stored. A token is only minted for a device with an enrolled worker.
- Sessions already running on a connected device hold tokens minted before this change, which now fail. They get a new one when their session next starts.

### Reference folders on the running device

- **The flags followed the manifest.** For a session elsewhere, the home built the reference prompt block, `--add-dir` and the edit deny rules from the device's last report, and the runner resolved the current setup only for the environment manifest. A folder moved or left out on the laptop showed its new state in the manifest while the harness still read and guarded the old path. Now the home wires nothing for a session elsewhere. The spec carries the agent's folders as the home expects them (`agentFolders`), and the runner resolves them once when the session starts and builds the prompt block, the read scope, the deny rules and the manifest from that one result. The home's own sessions are wired as before, on the device that runs them.
- The same applied to an agent's main chat elsewhere, which had no manifest to show it. It's wired the same way.

### Processes left by a crashed worker

- **Only what the predecessor recorded starting is stopped.** Cleanup matched any orphan whose command line named the worker's instructions folder, which any process can do, and signalled it with no check that the pid still named the same process. A worker now records its own children (agentex runs each harness as one) with each one's start time and command line, and its own, after every command it handles and on every heartbeat (`worker-processes.json` in its work directory). At startup, a leftover is a recorded process that is still the same process, whose recorded worker is gone. It's checked again right before each signal. Nothing unrecorded is touched, and a process started and orphaned between two records is missed, the safe way to be wrong. This also covers Codex, whose instructions never appear on its command line.

### Reading transcripts

- **A window is certified against the file it was parsed from.** The provider's parser opens the transcript itself, and the hash that certified a window was taken by opening the path again. A transcript replaced mid-window left old events certified by the new file's hash, and later syncs trusted it. Now every read pins the transcript (`pinTranscript`): one handle for every hash, and after the parse and the hash, a check that the path still names that file with the size and modification time it was opened with. A window read while the file changed is refused and read again, up to three times, and nothing of it is committed.
- **The home's own importer had the same hole**, on main too: it commits windows during one long read, hashing by reopening the path. It pins the transcript the same way, checked before each commit.
- **A listed transcript is read as it was listed.** Listing never descends into links, but a read reopened the cached path and followed one. A read now opens without following a link, and on a worker, checks the transcript is still in the real folder it was listed in. An ordinary atomic rewrite in the same folder is just a changed transcript.

### Heartbeats after retirement

- **A worker's request is checked again once its body has arrived.** The heartbeat authenticated, awaited its body, and then wrote, so a retirement landing in between was undone. The heartbeat, event, acknowledgement and request-result routes now re-check the enrollment after the body arrives. The attachment download checks again after opening the file. The re-check found the first version of this still returned the checked caller through one more await (see below).

### A protocol bump

- **The worker protocol is 2.** A worker on 1 ignores `agentFolders`, so it would start sessions without their reference folders, quietly. The spec calls for an incompatible worker to be told to update instead, so a home on 2 refuses it with 426, and it stops saying to update Ri on that device. The tests take the version from `WORKER_PROTOCOL` rather than a literal. On the dev home, the MacBook's worker, on the checkout from gate A, was refused as expected, and the stand-in's reconnected on 2.

### Found in the live check

- **A home restart marked laptop executions as stuck setups.** The cold-start reaper takes an execution with no worktree path, set up more than five minutes ago, as a setup that died with the process. A laptop execution keeps its worktree on its placement, so every one was marked failed on the home's next restart, and its next message was refused. The reaper now skips executions placed on a connected device, whose setup settles by its worker's recovery. Several of the stand-in's test executions still carry the false failure. Retry clears it.
- **Retrying a laptop execution's setup built a worktree on the home.** Retry provisioned at home whatever the placement. It now sends the execution's own prepare command to its worker again, or, when the device has already prepared it, just clears the failure. Retrying its setup script, a no-op for a laptop execution, sends its setup script command again. The one worktree the check built on the dev home was removed, with its branch, and the execution's path reset.

### Tests and live checks

- Probes: all ten of the review's, adapted where a fixed reader refuses what the probe first accepted (a window read while the file is replaced is read again from the replacement), plus a transcript that never stops changing, a listed folder relinked elsewhere, a main chat's references elsewhere, the reaper, and the retries. `leftovers.test.ts` (4): a crashed worker's recorded child is stopped and a process only naming its files isn't, nothing while the worker still runs, a recorded pid held by another process is never signalled, and the recorder. `external-agents.test.ts`: a real append during a read replaces a mocked fingerprint, and a transcript replaced mid-read leaves nothing of the old version.
- Full suite: 2,591 passed, exit 0.
- Live on the dev home, with real Claude on the stand-in laptop: the worker recorded the harness it started. Claude's `--add-dir` and edit deny rule, the reference prompt and the environment manifest all named the laptop's `agentex` folder, not the home's. The browser server answered the session's token (200). The worker was then killed with SIGKILL in the middle of a 90-second tool call, leaving Claude orphaned. On restart it logged `stopped 1 process(es) left running by an earlier worker` for exactly that pid, the tool call went with it, and the run failed with the restart message. The laptop's history listed 527 sessions with no transcript path, and a terminal session continued on the laptop synced its new exchange through the worker. Retry on a falsely failed laptop execution cleared the failure and sent nothing.

### The re-check

A re-check at d1f472a found four more, each with a failing probe, kept in `src/test/regressions/homes-p27-p29-recheck.test.ts`. The original fixes held.

- **No single setup here, no reference folders.** When a laptop had no setup for the agent, or two folders claiming it, the runner fell back to the home's values, so a path the home cached as ready was wired as if the laptop had said so, even when both local files left it out. For a session elsewhere, only exactly one valid setup here counts. Without it the session starts with no source folder and every reference unavailable, shown as such in its environment, and a warning in the worker's log. The home's own sessions keep their fallback for agents from before setups, now asked for explicitly (`resolveAgentFolders(..., 'expected' | 'unavailable')`).
- **The final enrollment check is the route's own.** The helper checked again after reading the body, then returned the caller through one more await, and a retirement could land in that gap. It now only reads the body (`readWorkerBody`) and returns no caller. Each of the four routes calls `requireWorker` itself after its last await, with nothing awaited between that and its writes.
- **The home's importer checks the folder too.** It pinned the file but not its folder, so a project folder relinked after discovery handed over a file nobody chose. Discovery now records each transcript's real folder (`FileCandidate.realDir`, in `fileCandidate`), and every read, at home or on a worker, requires the transcript still to be there. Resolving the folder only at read time would have blessed the relink.
- **One worker per root.** Two workers on one root overwrote each other's process record, so after both crashed a harness was left running, and they shared the journals besides. A worker now takes its root's lock before it opens anything (`src/lib/worker/lock.ts`, `worker.lock` in its work directory), naming its process by pid, start time and command line. A second is refused, "Another worker is already running for this device", and exits without telling the home anything. A lock whose holder is gone is taken over.
- **Also guarded: continuing an archived laptop execution.** Opening an archived execution continues it, and for one placed on a connected device that rebuilt its worktree on the home. It now only unarchives it there. Routing a continuation to its device stays with P4.5.
- Not changed, and recorded: a transcript written to during every attempt can't be read until it settles. A window read while it changes is refused, and after three tries the read fails with nothing committed. The home's own importer keeps what it committed and resumes on the next sync.
- Tests: the re-check's probes (the two-worker one starts as a worker does, lock first, and asserts the second is refused and the first's harness is still stopped after a crash), `lock.test.ts` (4), and a continuation probe. Full suite: 2,610 passed, exit 0.
- Live on the dev home: a second worker on the stand-in's root was refused with that message while the first stayed connected and awake at the home. The lock was gone after a clean stop. A sync of a laptop terminal session through the worker and the home's own history listing (526 sessions) both worked.

## Dogfood gate A: the real laptop and phone

Automated coverage used a stand-in laptop on the Mac Mini (`~/ri-homes-laptop`). The gate itself needs the real devices. Status: **passed on 2026-09-25**, on the real MacBook and iPhone.

Checked afterwards in the dev home's database and log:

- One `home` row. No second home was created.
- The MacBook registered as its own device under the MacBook CLI key, and was renamed "MacBook". The key is bound to that device.
- The Ri agent has two setups, both ready: the Mini's `~/ri-homes-projects/ai-task-manager` with agentex at `../code/agentex`, and the MacBook's `~/ri-homes-projects/dynamism/ri` with agentex at `../agentex`. The folder and the reference were each given once, in one `setup attach`.
- The task created in the MacBook's terminal is in the home. Every terminal step reached the home's action route, and none ran locally.
- The browser and the phone each signed in with their own key, both used today. A note was created and edited, and a task was created and started, in the app. The log can't say which device made each write.
- `~/ri-homes-connected` holds no database. It isn't inspected directly: after `connect` wrote the connection record, any database open there would have been refused, and every later command succeeded.

Found while testing: the dev server blocked its live-reload socket for the Beamd address, because `*.beamd.run` was missing from `allowedDevOrigins`. It's added now. Production builds ignore the option.

Still to do: revoke the three dev pairing keys in the dev home's Settings, Devices, once they're no longer needed. The stand-in devices from the automated checks ("MacBook (stand-in)" and "AI Mac Mini") are fixture records on the dev home only.

The dev home runs on the Mac Mini at `https://ri-homes-trey.beamd.run` (Beamd name `ri-homes`, beside production's `ri`, which is untouched). It has a dev "Ri" agent set up on the Mini at `~/ri-homes-projects/ai-task-manager`, with agentex at `../code/agentex`. Pairing keys for a phone, the MacBook's CLI and the MacBook's browser were minted on the dev home. Revoke them in its Settings, Devices after testing.

On the MacBook, with nothing of production's touched:

```sh
git clone git@github.com:treyhuffine/ai-task-manager.git ~/ri-homes-src
cd ~/ri-homes-src && git checkout ai-task-manager/session-e4aa22 && pnpm install
pnpm iso ~/ri-homes-connected -- pnpm -s cli:dev connect           # paste the "MacBook CLI" link
pnpm iso ~/ri-homes-connected -- pnpm -s cli:dev agent rename_device --name MacBook
git clone git@github.com:treyhuffine/ai-task-manager.git ~/ri-homes-projects/dynamism/ri
git clone git@github.com:treyhuffine/agentex.git ~/ri-homes-projects/dynamism/agentex
pnpm iso ~/ri-homes-connected -- pnpm -s cli:dev setup attach Ri ~/ri-homes-projects/dynamism/ri --ref agentex=../agentex
pnpm iso ~/ri-homes-connected -- pnpm -s cli:dev agent create_task --title "Captured from the MacBook"
pnpm iso ~/ri-homes-connected -- pnpm -s cli:dev agent list_workspace_setups   # Ri: Mac Mini and MacBook, both ready
```

Then open the "MacBook browser" link on the laptop and the "phone" link on the phone. Capture and edit tasks and notes on each and see them everywhere. Pass when: there is one home and one Ri agent with both layouts ready, `~/ri-homes-connected` holds no `data.db`, and no step asked for a path more than once.

## Dogfood gate B: real work across the laptop, Mini and phone

Status: **started on 2026-09-25**, on the dev home with the real MacBook's worker awake.

Found while testing:

- The phone's main chat did nothing. A home where nobody had picked a coordinator mode stores none, and the server runs that on the MCP surface, but the chat panel and Settings fell back to the retired Classic chat on their own. Classic posts to `/api/chat`, which main deleted in 3dd6586, so each send was a 404 (two in the dev home's log). Production never showed it because its stored mode is `harness_mcp`. The server and the UI now resolve the mode through one function (`resolveCoordinatorMode`, `src/lib/actions/mode.ts`): unset and `legacy` both mean MCP. The Classic option, its chat component and a helper only it used are gone. The same bug is on main, and any fresh install hits it. Fixed there too (bcd0e1d).
- The phone's Agents tab showed agents working while only the main chat was. Its badge counted every running chat, where the desktop pills count only executions (the rail's sessions). It counts executions now, by the pills' own classifier (`executionActivity` in `bucket-config.tsx`), and a turn in the main chat or an agent's main chat no longer reads as an agent at work. Fixed on main too (48ccc69).
- The main chat sent "Hello" into an imported terminal session, which is read-only until a person takes it over. Only the composer enforced that: the messages route, `send_session_message` and dispatch let it through. This import lived on the stand-in laptop, whose worker was off, so the message waited in its queue to start a blank session there, under a transcript it never saw. Every send path now refuses an import nobody has taken over (`isImportMirror`, `src/lib/import/mirror.ts`), and the coordinator's brief says so. On main, the same hole forked a local import. Fixed there too (48ccc69), with a dispatch test on a real import. The one stray message on the dev home was withdrawn through the query layer (`cancelWorkerCommand` and `settleUndelivered`, snapshot first), and the dev home restarted.
- Open: a message waiting for a device that's asleep reads as "working", in the rail and to the coordinator, which told Trey the session "started working on it". The messages route holds the chat busy until the far end answers, and nothing says "waiting for the MacBook". Where a message is belongs with P3.5's owner-device views.
- Open, found during P3.1: requests from the app stall. With an execution open and nothing else touched, 32 API requests on the local address and 41 over the Beamd address were still unanswered after 10 seconds within a minute (the rail, needs review, workspaces, a session's tree, picker, slash commands and PR list, the deck). The server answers each one it receives quickly, so they wait before reaching it, behind the app's long-lived streams: six connections per host on plain HTTP, and apparently a similar cap through the tunnel even though it speaks HTTP/2 to a client. A screen whose next fetch is stuck shows what it last had, so this is the likeliest cause of any stale screen in dogfooding. P3.1 surfaced it: a laptop execution whose first fetch came before its device had prepared it could keep showing "Setting up" until a later fetch got through. Not yet checked on production, which serves a build rather than the dev server.

## P3.1 Run on: saved defaults, where an execution runs, one agent in the rail

P3.1 follows spec §3.3: a new execution runs on the agent's default device unless the person picks another for that one execution, the device is named on the execution, and an agent stays one agent however many devices have its folder.

### Where new work runs

- **The choices** (`src/lib/setups/run-on.ts`, `runOnFor`) are the devices the agent is set up on: the home first, then the others in the order they were set up. An agent from before setups, with no setup anywhere, runs at home. Each choice says whether it can take work now, and if not, why: not running agents there, or its folder there not ready. A device that's set up and enrolled but not connected can still take work, which waits for it.
- **The default** is what the person saved with "Make this the default" (`workspaces.default_device_id`, migration 0008, a nullable column with no default, where null means never chosen). Until they save one, it's the home when its setup is usable, otherwise the first device set up for the agent. A saved default that has stopped working stays the default and says why, so a start there is refused with the reason rather than moved somewhere else.
- **A start that names no device runs on the default** (`dispatchExecutionSession`). That's the launcher, the phone's quick start and Ri's `start_execution`. Scheduled work still creates its executions at home, as spec §7 says. A start the default can't take is refused with the reason, and nothing is created.
- **The launcher's Run on control** sits with the other "where" controls. With one device it's just that device's name. With a choice it's a chip that opens the choices, each with why it can't take work if it can't, and "Make <device> the default for this agent" as its own item when the pick differs from the default. A pick affects that execution only, and the next launch starts from the default again. A device that can't take work can't be picked, and one that is the default blocks Start with its reason. The control shows only on a home with more than one device that can run agents.
- API: `GET` and `PUT /api/workspaces/:id/run-on`. Coordinator: `get_workspace` returns `runOn`, `update_workspace` takes `defaultDeviceId`, and the brief and skill say where `start_execution` runs.

### Where an execution runs, shown

- The session carries `location`: its device's id and name, whether it's the home, and, away from the home, the folder its device prepared (`executionLocation` in queries, on every flattened session, the rail's included).
- The execution header shows the device's name as a chip, on the phone as well, and its details list it. Rail rows and the phone's agent list name the device for work away from the home. The home's own work stays unlabeled there, and on a home with only one device nothing new shows at all.
- **Found and fixed: a laptop execution never left "Setting up".** The execution view, header and setup card took a missing `worktreePath` as still provisioning, but a laptop execution keeps its folder on its placement, and `worktreePath` is only ever a folder on the home. So every laptop execution in a Git agent showed "Setting up worktree…" and kept its composer disabled. They now read the folder wherever it is (`preparedFolder`).
- Not built: "This Mac", the secondary label for the device the viewer is on. It needs the companion's authenticated association (P5.4). Names alone never establish which device the viewer is on.

### One agent in the rail

Checked, not changed: the rail and the phone list one row per agent, and setups never add rows (they're unique per agent and device). Terminal sessions imported from another device land in the agent already set up for their folder there. A local import still makes a new agent for a folder at a different path on the home, as before.

### Also found and fixed

- A setup problem already ending with a period was quoted with a second one ("...is gone.."), in the launcher and in a refused start. `notReady` ends the sentence once.

### Tests and live checks

- `run-on.test.ts` (12): the choices and their reasons, the automatic and saved defaults, a saved default that stopped working, the start on the default and a one-off pick that doesn't change it, the refused start, `location` on the session and the rail, and the route. `location.test.ts` (2): the prepared folder wherever it is, and when a location is shown. Full suite: 2,625 passed, exit 0.
- Live on the dev home (migration 0008 applied, snapshot first), screenshotted: the launcher showed "Mac Mini" with Demo's two choices, the stand-in marked not connected with the work waiting for it. Picking the stand-in and "Make MacBook (stand-in) the default" saved it, and a launch from the launcher ran there with real Claude answering. The stand-in's execution showed its name in the header on desktop and phone, and the phone's agent list named it on each laptop execution, with the home's own work unlabeled. None showed "Setting up" once prepared. Demo's default was put back to automatic afterwards.

## P3 and P4 plan

The working checklist for building through P4, in dependency order. Each item is checked when it's built, tested and checked live, with its notes in the section it gets below.

### 0. Requests that stall (gate B finding, first)

The dashboard mounts its phone, tablet and desktop layouts at once and hides two with CSS, and the execution view renders its chat twice, once per width. With an execution open that's two streams for it, a hidden main chat's stream, four composers each probing voice, and a pool of six HTTP/1.1 connections per host filled by streams. Superseded refetches don't abort their request, so rail requests pile up behind them.

- [x] 0.1 Mount only the layout the viewport shows (`useViewportTier`, the CSS breakpoints by `matchMedia`). All three render only on the server and while hydrating, hidden by CSS as before, so the server's HTML doesn't change.
- [x] 0.2 The execution view renders its chat body in the half the viewport shows, so one composer and one transcript, not two.
- [x] 0.3 A superseded fetch aborts its request: the rail, needs review, agents, a session and its runtime status pass the query's AbortSignal.
- [x] 0.4 One voice-status probe for every composer, reused for a minute (`fetchQuery`).
- [x] 0.5 Rail invalidations coalesce across streams and bursts, one refetch per 250 ms (`invalidateRailSoon`).
- [x] 0.6 Measured with an execution open and nothing touched for a minute, counting requests unanswered after 10 seconds: on the local address 32 before, 0 after. On the Beamd address about 16 of 90 still get no response headers in headless Chrome. The server answers the same requests in about 0.3 s through Beamd, and a direct HTTP/2 client over one connection, with three streams open, a burst of 60 requests, or 20 requests cancelled mid-flight first, never stalls. So what's left is between Chrome and the tunnel, not in the app, and is recorded for a browser network trace. The probes are in `personal/probes/` (`stalled-requests.mjs`, `h2-burst.mjs`, `h2-cancel.mjs`).

### P3

- [x] 3.2a Delivery state per sent message (waiting, sending, delivered, not delivered, uncertain), from its send command, announced on the session stream as it changes.
- [x] 3.2b A message waiting for a device doesn't read as working. The execution says "Waiting for MacBook", or "MacBook disconnected, last heard from…" when contact is lost mid-turn, and asleep only when reported.
- [x] 3.2c Cancel before delivery, refused once it's on its way (stop the execution instead). Send again for a message not delivered or uncertain, as a new message.
- [x] 3.2d Home unreachable keeps the draft (P1.6, verified). Setup failed on a device says where, with its output and Retry. A missing folder or reference says which and where (P3.1's reasons).
- [x] 3.3 Per-screen navigation independent (verified with two screens). Every execution control routes to its owner (see [P3.3](#p33-each-screen-its-own), closed with [4.5](#the-controls-follow-the-work-45)).
- [x] 3.4 Agent main chats pinned to a device at creation (the home when set up there, otherwise the agent's default). Scheduling stays at the home (verified). "Runs when MacBook is awake" for a laptop-hosted home's schedules.
- [x] 3.5a File writes and folder operations for an execution elsewhere go to its device.
- [x] 3.5b Previews: never a home preview for work elsewhere, never a worker's localhost URL offered to another device, an honest unavailable state.
- [x] 3.5c Terminals on a worker: create, list, input, output, resize, close through the worker, bounded replay, reconnect, input disabled while disconnected with no replay of unconfirmed keys, never a fallback shell at home. Agent-folder terminals on the agent's device. Device and folder shown.
- [x] 3.5d Open in editor on the viewer's own device through its worker, for a browser associated with it.
- [x] 3.5e An agent that lives on another device: its header shows its folder there, and its Files and Terminal open on that device (found in P3.4's live check).
- [x] 3.6 Deck: one scheduler and daily generation at the home (tests).
- [x] 3.7 The whole flow at phone and laptop widths: keyboard, voice, pending-input controls.

### P4

- [x] 4.1 Open code here: a review worktree of the execution's published commit on the viewer's device, labeled with the commit and source device. Refresh only when clean. Edits kept. No published commit offers commit and push on the source.
- [x] 4.2 Continue here: transfer record and lock (messages held), validate the destination, confirmed stop of the source (harness, background tasks, terminals, preview, scripts), events flushed and the conversation checkpoint recorded, Git checkpoint with explicit untracked files and no secrets, pushed without force, the destination fetches and verifies the exact commit.
- [x] 4.3 Handoff: a fresh session on the destination with a summary (deterministic when summarizing fails), binding history kept, "Continued on MacBook" once in the chat, the generation changes atomically, held messages delivered once, a fresh terminal there.
- [x] 4.4 Every failure stage leaves one owner and a safe retry or resume, with held messages, source artifacts and branches kept.
- [x] 4.5 Commit, PR, push, pull base, restart and archive route through the owner. The takeover paths Continue here replaces are retired.
- [x] 4.6 The failure matrix in tests, including the P2 re-review's placement probe.

## P3.2 Saved, waiting, delivered

Spec §3.5: saving a message at the home is not delivering it, and the states stay distinct.

### Each message's state

- **From its send command** (`src/lib/workers/delivery.ts`). A message to a chat elsewhere has one send, and its state is the message's: waiting (queued, its device not connected), sending (queued while connected, or streamed and not yet acknowledged), delivered, not delivered (failed, withdrawn, or the execution moved first, with the reason), and uncertain (the worker couldn't tell from the native history). A chat at home has none: its messages reach the harness as they're sent.
- **Announced as it changes**, on the chat's stream as a `delivery` frame, after the change commits: queued by dispatch, streamed to the worker, acknowledged, and every path through `settleUndelivered` (failed, stale, withdrawn, turned off, uncertain after re-enrollment). A worker connecting or dropping changes what its open sends say, so those are announced too, and every screen hears `device_updated` on the global stream to refresh the devices list. `GET /api/sessions/:id/deliveries` gives them all at once.
- **Under the message**: "Waiting for MacBook. Your message is saved." with Cancel, "Sending to MacBook…", "Not delivered to MacBook." with the reason and Send again, or "Delivery to MacBook couldn't be confirmed." with a note to check whether it answered before sending again. Nothing once delivered.
- **Cancel** (`POST /api/sessions/:id/deliveries/:eventId/cancel`) withdraws only a message still in the home's queue, in one transaction with settling its run and turn. Once streamed to the worker it may be running, so it's refused: "It's already on its way to MacBook. Stop the execution to keep it from running."
- **Send again** sends the same text and files as a new message. A message keeps its one send, and the old one stays, marked not delivered.

### What the execution says

- **A message waiting for a device no longer reads as working.** The messages route held the chat busy until the dispatch settled, and a dispatch to a device that's away settles only when it answers, so the rail and the header said "Working" for as long as the message waited. Dispatch now calls `onQueued` once the message is in its device's queue, and the route lets go there. From then on the worker says whether a turn is running, and the message's state says the rest.
- **The header** says "Waiting for MacBook, your message is saved" while a message waits, "MacBook disconnected, last heard from 4m ago" when contact was lost in the middle of a turn (unknown, not stopped), and "MacBook is asleep" only when it said so.
- **Setup** on a device says where it failed ("Setup failed on MacBook", "Couldn't prepare it on MacBook"), with its output and Retry, and the running-script and warning rows read the folder wherever it is (they looked at the home's path only).
- Home unreachable was built in P1.6: the banner names the home's device, unsent messages stay as failed with a retry, and drafts stay in the composer.

### Tests and live checks

- `delivery.test.ts` (4): waiting while the device is away and not working meanwhile, withdrawn (not delivered, its run failed, its turn settled), refused once on its way, delivered and uncertain. `execution-header-status.test.ts` (+5): waiting, disconnected, asleep only when said, working while connected, and the words. Full suite: 2,634 passed, exit 0.
- Live on the dev home, screenshotted, with the stand-in's worker off: a message to its execution showed "Waiting for MacBook (stand-in). Your message is saved. Cancel", and the header "Waiting for MacBook (stand-in), your message is saved". Cancel made it "Not delivered to MacBook (stand-in). It was withdrawn before it was delivered." with Send again, the command cancelled and its run failed as `delivery_cancelled`. With the worker started, Send again delivered a new message, which showed nothing under it, and real Claude answered.

## P3.3 Each screen its own

Spec §12.2: the same work opened on another screen keeps its identity and history, with no execution move and no forced navigation, and switching on one screen leaves the others where they are.

### Navigation

- **Per screen by design.** What a screen shows is its URL (`?session=`, `?agent=`) mirrored in that page's state, and the rest (rail, panels, last execution) is that browser's own storage. No server event navigates a client: the streams carry state (runtime, pending input, deliveries, devices), never a view. Opening an execution records that it was viewed (for Unread) and moves nothing.
- **Found and fixed: the phone showed the main chat for an execution link.** The phone's tab started on Chat whatever the URL said, and only the Agents list switched it, so a link to an execution (a notification, a shared URL, Back or Forward) or an execution chip tapped in the main chat changed the URL and left the execution behind the Chat tab. The tab now follows the view (`mobileTabForView`): an execution or an agent shows under Agents however it was opened, and home leaves the tab alone.

### Tests and live checks

- `active-view.test.ts` (+1): an execution or an agent belongs under the phone's Agents tab, and home to none.
- Live on the dev home with two screens at once, a desktop and a phone: the desktop opened an execution on the stand-in while the phone opened the Sweeps agent. The desktop moved to another agent and the phone stayed on Sweeps. The phone then opened the same execution by its link and showed the same history, the desktop stayed where it was, and the execution's placement was unchanged. On the phone, tapping an execution's chip in the main chat opened it.
- Execution controls tied to the owner closed with P4.5 ([the controls follow the work](#the-controls-follow-the-work-45)). The P4 live check found the last one: the action bar of an execution on another device didn't show at all.

## P3.4 One scheduler, fixed main chats

Spec §7: the home schedules, and an agent's main chat has a fixed device.

### Scheduled work

- **New scheduled work starts on the home.** A fire that creates an execution (`at`, `manual`, and the first fire of `cron` or `every`) creates it with no placement, so it runs at home, whatever the agent's default device. The scheduler never picks a device, and there is no second scheduler to pick one.
- **An agent that lives only elsewhere fails the fire and says why.** It has no folder at home to run in, and the fire isn't sent to another device instead. `homeCantRun` (`src/lib/setups/run-on.ts`) checks before anything is created: an agent set up only on other devices gets a failed run, `not_set_up_here`, "Sweeps isn't set up on Mac Mini, where scheduled work runs. Attach its folder there to run this." It counts toward the failure banner like any failed run. An agent from before setups still runs in its folder here, and an imperfect setup here still runs, as a start from the launcher does.
- **A fire into an existing execution goes to that execution's device.** A recurring trigger's owning execution may run on the laptop, and its prompt waits there while the laptop is away: the run stays running, the message shows "Waiting for MacBook", and the next fire meets the busy execution and is skipped or coalesced by the trigger's own policy. Nothing starts at home in its place.
- **Two fixes found by the tests.** A scheduled prompt now carries its message's id into dispatch, so a prompt to an execution elsewhere shows its delivery like a typed one. And a run whose execution is elsewhere no longer takes one of the home's four API leases: the lease caps provider sessions on this device, and a prompt waiting on a sleeping laptop held one for as long as it slept, so four of them would have stopped every scheduled run at home.
- **Overdue triggers fire once.** When the home next ticks, an overdue trigger is considered once and advanced, not once per missed interval. This was already the scheduler's behavior, and a test now holds it.

### Runs when MacBook is awake

- **Only on a laptop home.** `hostIsPortable` (`src/lib/home/portable.ts`) asks once per process whether the home's device has a battery: `pmset -g batt` lists an InternalBattery on a Mac, and Linux lists a `BAT` power supply. It can't tell, and says nothing, anywhere else. `GET /api/devices` marks the home's own entry `portable`.
- **Where schedules are.** The schedules list (the modal and `/triggers`) says "Schedules run when MacBook is awake.", a scheduled trigger's page says "Runs when MacBook is awake." under its cadence (not for manual triggers), and the heartbeat says "Checks in when MacBook is awake." while it's on. Hovering says missed times run once when it wakes. It explains the one scheduler and changes nothing about it.

### An agent's main chat

- **Pinned when it's created** (`agentDeviceFor`): the home when the agent is set up there (or has no setup anywhere yet), otherwise its saved default, otherwise the first device it's set up on. The chat's `device_id` holds it. The app's own main chat is always the home's.
- **It keeps its device.** Changing the default doesn't move it, its history stays readable while that device is away, and a message waits for it rather than running at home. New chat applies the rule again.
- **Said where it is.** The agent's main chat header reads "on MacBook", with "not connected" while it's away. At home it says nothing new.

### Tests and live checks

- `dispatch-placement.test.ts` (5): a cron and an `at` fire start at home with the laptop saved as the default, and send nothing to it. An agent set up only on the laptop fails with the reason and starts nothing anywhere. An agent from before setups still runs. A fire into an execution on the away laptop waits there, shows waiting, stays running, and starts nothing at home. Five such waits leave all four leases free (fails without the fix). `main-chat-placement.test.ts` (7): home when set up there even with the laptop saved, the app's chat and a pre-setup agent at home, the saved default, the first set up, kept across a default change with New chat applying the rule again, a message waiting for the away laptop, and `homeCantRun`. `portable.test.ts` (2), `runner.test.ts` (+1 overdue). Full suite: 2,649 passed.
- Live on the dev home: an agent "Sweeps" created at home, detached there and attached on the stand-in. Its new main chat was pinned to the stand-in and its header read "on MacBook (stand-in) · not connected". Run now on its daily trigger recorded a failed run with the reason, shown on the trigger's page, and created no execution. On the Mac Mini, which has no battery, no awake note shows. With the home's entry answered as a laptop, the list, the modal and the trigger's page showed "Schedules run when Mac Mini is awake." and "Runs when Mac Mini is awake.".
- Found while checking: the agent's header, Files and Terminal use its folder at home, which an agent that lives on the laptop doesn't have. That goes with P3.5, which routes them to the agent's device.

## P3.7 The whole flow at phone and laptop widths

Exercised live on the dev home, on an execution on the stand-in in Ask mode, with a laptop-width page (1440) and a phone-width page (390, touch) open on it at once:

- **Keyboard.** On the laptop, typed into the composer and pressed Enter. The agent asked to run a Bash command.
- **A permission, on the phone.** The phone showed "Permission requested · Bash" with the command, Deny and Allow. Allow ran it on the stand-in: the file it created is in the stand-in's worktree.
- **A structured question, on the phone.** The phone showed the question with its options and Other. Choosing Blue and Submit answered it, and the agent replied with the answer.
- **Typing and Send on the phone.** A message typed on the phone and sent with the Send button got its reply.
- **Voice at both widths.** With Chromium's fake microphone and only the speech model stood in for, Voice input recorded (about 32 KB of audio each time), showed Stop recording, sent the audio for transcription, and the text went out as a message from the laptop and from the phone (voice sends on its own by default). Speech-to-text itself isn't available on the dev home: Parakeet runs in Docker, which isn't running on this Mac, and Groq isn't configured. It's the one part not exercised end to end here.

### Found and fixed

- **"Not started" in the middle of a turn.** A message sent while a turn waited on its permission prompt is folded into that turn by Claude. Right after the answer, for about 0.4 seconds, nothing counted as running while the harness went on: each message counts as in flight until its result settles, and the harness's own turn boundaries cover the rest, and at that fold both lapse together. With nothing pending either and no outcome yet, the header said "Not started". The header now holds a drop in running that brings no outcome for up to 1.5 seconds (`useSteadyRunning`), and a real end (an outcome, or running again) ends the hold at once. It also takes the latest turn's end from the transcript already on the page when the session record hasn't caught up (`useLastTurnEndedAt`, sharing the transcript's own query). Reproduced before and after on the phone, sampling the header every 300 ms: "Needs input", "Not started", "Working" became "Needs input", "Working". The flag itself is the runner's, shared by the home and workers, and the rail can still move the chat between buckets in that gap. That's recorded, not changed.
- **P3.3's phone tab fix** was found here too: a link to an execution opened the main chat on the phone.

### Tests

- `steady-running.test.ts` (2): a drop with no outcome is held, and a real end, a new outcome, or a chat that wasn't running is not. Full suite: 2,702 passed.

## P3.6 One deck authority

Spec §7: the home is the one scheduler and makes the day's deck. Connected screens and devices add neither.

- **Every path ends at the home.** A screen reads the deck from the home (`GET /api/deck`), which makes today's deck the first time it's asked for and keeps one in flight per day (`ensureTodaysDeck`), so screens opening at once share one generation. The morning refresh is a reserved coordinator trigger that runs at home (P3.4 keeps coordinator runs there) and calls `regenerate_deck` there. A session running on another device can only ask the home, through its actions. Completion, the morning trigger's settings, and refresh were left as they were.
- **A worker can't be a second authority.** The runner boundary test already kept worker modules off the database. It now also keeps them off the scheduler, the deck, the AI pipeline and scheduled runs, walking their real import graph, so a connected device can neither schedule nor generate.

### Tests and live checks

- `deck/one-authority.test.ts` (3, the AI pipeline stubbed): three screens opening the deck at the same moment on a new day get one deck from one generation, and a refresh keeps it. A screen and the morning refresh asking at once make one deck. The morning refresh is an enabled coordinator cron trigger whose run is placed at home with a laptop connected. `runner/boundary.test.ts` (+17, one per worker module): no scheduler, deck, AI pipeline or scheduled run. Full suite: 2,700 passed.
- Live on the dev home: two screens opening the deck at once got the same deck, and today has one version.

## P3.5 Files, previews, terminals and editors where the work is

Spec §5.6 and §6: everything the viewer does to an execution's folder happens on the device the execution runs on, through that device's worker, and never on a folder at home.

### Changing files (3.5a)

- **The bug it fixes.** The routes that change an execution's files (save, new file, new folder, rename, delete, resolve a conflict, bring work in progress over) opened the execution's folder on the home's own disk. For an execution elsewhere that failed with "Workspace has no worktree", and had the path been recorded at home it could have named a different folder there: two Macs often have the same `/Users/trey/code/ri`.
- **Defined operations, answered where the files are.** `writeExecution` (`src/lib/workspaces/execution-writes.ts`) makes each change with the same functions and path checks as at home, from filesystem and git only, so a worker can run it. The home sends it as a `write_execution` request (`writeOnOwner` in `src/lib/executor/owner-files.ts`, which was `remote-reads.ts`), naming the execution and one of the operations, never a path outside its folder (spec §5). The worker finds the worktree it prepared, and for work in progress the agent's folder from its own setup files.
- **Only for the placement it holds.** The request carries the placement's generation, and the worker refuses one it has released or an older one than it has seen ("This execution no longer runs on this device."), so a change can't land after the execution moved on.
- **Refusals read the same wherever they happen.** Invalid paths, existing targets and missing files give the same status and words (`fileErrorAnswer`, shared with `mapFileError`). A device that isn't connected refuses the change ("MacBook is not connected right now, so the change wasn't made."), since editing is live work, not something to queue. One that doesn't answer in time may have made it, so it says so: "MacBook didn't confirm the change. Check the file before trying again." An older worker says to update Ri there.
- **The home refuses to open another device's folder.** `openSessionWorktree` returns 409 for an execution placed elsewhere, so no route, now or later, can fall through to a folder at home.
- **The reason reaches the person.** The editor's save, the conflict view, the file tree and the work-in-progress banner showed the HTTP status or the error code ("Save failed: API 409 …"). They show the route's message now, and an unsaved edit stays in the editor.

### Tests and live checks (3.5a)

- `remote-start.test.ts` (+1, through the real routes with the worker in its own process): save, new file, new folder, rename, rename onto an existing file (409, `exists`), a path outside (400, nothing written), delete a file and a folder, a resolved conflict staged there, work in progress copied from the laptop's agent folder, a write from an earlier generation refused by the worker, `openSessionWorktree` refusing, and a save while the laptop is away refused with nothing written. Full suite: 2,650 passed.
- Live on the dev home with the stand-in's worker: README.md in an execution on the stand-in, edited in the Files view and saved with ⌘S, changed on the stand-in's disk. With the worker stopped while the file was open, the next save said "Save failed: MacBook (stand-in) is not connected right now, so the change wasn't made.", the file was unchanged, and the edit stayed in the editor.

### Terminals (3.5c)

- **The bug it fixes.** An execution elsewhere has no worktree path at home, so a git agent's terminal said "Worktree is still being set up" forever, and a non-git agent's opened a shell in the agent's folder at home: the fallback shell the spec rules out.
- **Where a shell runs** (`src/lib/terminal/place.ts`), resolved on every operation: an execution's on the device it runs on, in its working folder, and an agent's own on the device it lives on (`agentDeviceFor`, now also what pins its main chat), in its folder there. At home nothing changed. An execution elsewhere never gets a shell at home.
- **On the worker** (`src/lib/worker/terminals.ts`), the same PTY manager the home uses. The home asks for each operation as a `terminal` request: list, create, get, input, resize, close, and replay. The worker opens a shell only in the worktree it prepared for the placement it holds, or in the agent's folder from its own setup files, never a path the home names. Each execution shell remembers its placement generation, and a request for another generation doesn't reach it ("This execution no longer runs on this device." for an older one). When the home releases the placement, the worker stops that execution's shells, and stopping the worker stops them all.
- **Output** goes to the home as batches the worker posts (`POST /api/workers/me/terminals/output`), each chunk carrying its offset, as the home's own terminals do. Nothing is kept at home: the home relays each batch to whoever is watching (`src/lib/terminal/remote.ts`), and a viewer catches up from the worker's ring buffer. A new stream starts watching, asks for the replay, then splices on what arrived meanwhile by offset. Output it can't splice (a batch the worker dropped because the home didn't take it, or trimmed past the ring's size) ends the stream, and the browser's reconnect catches up from the worker with its last offset. A batch the home doesn't take is dropped, never queued.
- **Disconnected.** When the worker's stream closes, every viewer of its terminals gets `unavailable` ("MacBook isn't connected. Its terminals are still there and come back when it reconnects.") and the browser keeps reconnecting. Input is refused rather than kept: a keystroke to an away device gets a 409, and the terminal turns typing off with that notice until its stream is back, so nothing typed meanwhile is sent later. Listing and creating are refused the same way, and the panel shows the notice instead of opening a new shell, checking every 5 seconds until the device is back.
- **Shown.** Every terminal carries its device and whether that's the home, and the panel's tab strip shows the folder, with the device's name when work here runs on more than one device or the shell isn't at home.

### Previews (3.5b)

- **The bug it fixes.** A preview of an execution elsewhere started the agent's start command at home, in the agent's checkout there, because the service fell back to `workspace.cwd` when the execution had no worktree path here. Nothing in the preview code knew where an execution runs.
- **Never started here.** The preview service knows when an execution runs on another device (`elsewhere`) and then starts nothing, creates no target, and restoring an agent's pinned previews skips it ("It runs on MacBook."). Its state says where it runs and in which folder.
- **Honest in every place.** Run, Preview and the tools box say "Runs on MacBook" and offer no Start. Preview explains that its app runs there, that Ri doesn't start it from here, and that its local address isn't reachable from other devices, and gives the command to run there in its folder.
- **The person's own tunnel still works.** A URL pasted for it is its one address, used as given, with no port of the home's in it, and opens in Preview on any screen.
- **Decided, and recorded.** Previews served by the worker (a supervised dev server on the laptop, with its logs and a tunnel from there) aren't built. The spec keeps this release to safe existing preview support and truthful unavailable states, and puts a new preview tunneling platform out of scope, with repeated transfers made only for a missing preview as the signal to add it (§6, §11).

### Opening in an app on your own device (3.5d)

- **Who can open what.** An app opens files on the device they're on, for the person at that device. Files at home open from the home's own browser through `/api/fs/open`, as before. Files on another device open from a browser linked to that device ("This Mac", P2.2: `ri worker open` links the browser's viewing key to it), through that device's worker. Any other browser gets Copy path and "The files are on MacBook. Open them from a browser on MacBook to launch apps there." Before this, the home's browser offered Open for an execution elsewhere and ran it on the home, against a path that isn't there (or is a different folder).
- **The request** (`open_here`, `src/lib/worker/open-here.ts`) names the folder, an execution's worktree for the placement the worker holds or an agent's folder from its setup files, and a path inside it. The worker resolves it inside that folder, symlinks included, and opens only a known app (Finder, Terminal, iTerm and the editors), with the folder as the project. Never a custom command: that stays the home's, and the editor preference says so rather than run it elsewhere. The home checks on every request that the caller's viewing key is linked to the device the files are on (`src/lib/open/on-viewer.ts`, `POST /api/sessions/:id/open` and `/api/workspaces/:id/open`). The same request lists the apps installed there, so the menu offers that device's apps with their icons (`listInstalledApps`, now shared with the home's route).
- **One opener for every surface** (`useOpener`): the Files view's Open button, the file viewer's Reveal and Open in editor, and the execution header's links.
- **An execution's folder wherever it runs.** The workbench, the rail's +/- counts, the diff stats, the git chip, links to files from the chat, the work-in-progress banner and the setup card read `session.worktreePath`, which is only ever a folder at home, so for an execution elsewhere they showed nothing (the Files view had no Open button at all, and the rail no counts). They use `preparedFolder` now, as P3.1 began, and `useFolderRoot` follows the agent's device too.

### Tests and live checks (3.5d)

- `worker/open-here.test.ts` (2, the app launch stubbed): a file inside the worktree opened with the worktree as the project, the agent's folder, and refusals for a path outside, an absolute path, a symlink out, a missing file, a command, a placement that moved on and an agent not set up there, with nothing opened. `open/on-viewer.test.ts` (3, real keys and links): a browser linked to the laptop opens through the laptop's worker with the placement's generation and lists its apps. A browser linked to another device, one not linked, one with no key and a home execution are refused, and a command is refused, with the worker never asked. Full suite: 2,676 passed.
- Live on the dev home: a browser not linked to the stand-in showed Copy path with "The files are on MacBook (stand-in). Open them from a browser on MacBook (stand-in) to launch apps there." Linked the way `ri worker open` links it (an association grant from the stand-in's worker, redeemed by the page), the same Files view showed the Open button with the stand-in's installed apps (Finder, Terminal, iTerm, VS Code), and Reveal in Finder opened through the stand-in's worker without an error.

### An agent that lives on another device (3.5e)

- **Where it lives** is part of the agent's Run on answer now (`livesOn`: the device and its folder there), from the same rule as its main chat.
- **Its header** shows its folder there and "on MacBook". It showed the home's path, which an agent set up only on the laptop doesn't have.
- **Its Files** come from that device (`read_agent_folder`, answered by the worker from its own setup files with the same shapes as at home, `src/lib/workspaces/agent-folder-reads.ts`), and its Terminal opens there (above). While that device is away, both say so.

### Tests and live checks (3.5b, 3.5c, 3.5e)

- `remote-workbench.test.ts` (4, the worker in its own process running real shells): an execution's terminal in the laptop's worktree, typed into and read back through the home's routes, resized, and resumed after a reconnect with only the missed output. A request for an earlier placement refused there. Never a shell at home. The agent's own terminal in its folder on the laptop. The laptop stopping: the open stream says so and closes, input, listing and creating are refused, and reopening the stream says so again. The agent's tree and files from the laptop, the committed side, a path outside refused, and unavailable while away.
- `terminal/remote.test.ts` (4): output that arrives during the replay spliced on after it, output that can't be spliced ending the stream, another device's output ignored, a dropped device said, and a shell that ended or is gone there. `worker/terminals.test.ts` (4): shells only where the worker may open them, output posted with contiguous offsets, placement generations, release stopping the shell, and a dropped batch showing as a gap. The terminal route test (+2): where the shell runs, and an execution elsewhere relayed with no shell here. `preview/elsewhere.test.ts` (3): nothing started for a local or remote viewer (the start command would have touched a file in the home's checkout), a pasted URL used as given, and restore skipping it. `run-status.test.ts` (+1). Full suite: 2,670 passed.
- Live on the dev home with the stand-in's worker: the terminal of an execution on the stand-in printed the stand-in's worktree for `pwd`, labeled "MacBook (stand-in) · demo/demo-fc4311", and reopening the page reattached to the same shell with its scrollback. Its Preview said "Runs on MacBook (stand-in)" with no Start, and so did the tools box. The Sweeps agent, which lives on the stand-in, showed its stand-in folder in its header, listed a file that exists only there, and opened its terminal there. Stopping the stand-in's worker while that terminal was open showed "MacBook (stand-in) isn't connected. Its terminals are still there and come back when it reconnects. Typing is off until then."

## P3 review fixes

A review of P3 at 50a642f (`d1f472a..50a642f`) found five reproducible failures, all still present at 35b0a11, each with a probe kept in `src/test/regressions/homes-p3-*-review.test.ts`. It also confirmed 35b0a11's fix of the last P4 race.

- **Terminal streams stalled the app (P1).** A page opened a stream for the dashboard, one per chat on screen, and one per terminal tab, hidden ones included. A browser keeps six HTTP/1.1 connections to a host, so four terminals used them up and every ordinary request, typing included, waited. `4a5e53c` had removed the duplicate layouts but not this. Now a page follows everything live over one connection, `/api/live` (`src/lib/realtime/page-stream.ts` on the page): the dashboard's signals, each chat (the same feed as its own route, `openSessionFeed`), and each terminal on screen (its own stream, read where the terminal is by `runTerminalFeed`, and reopened from its last offset when it ends without the shell ending). The page reconnects only when what it follows changes, carrying where each left off, lets go of its connection after five seconds hidden, and reconnects itself after an error with backoff. A terminal streams only while it's the active tab of an open panel, and picks up what it missed when shown.
- **A timed-out scheduled run stayed queued to run later (P1).** Its time limit ran while the message waited for a sleeping laptop; the run failed, and its send still went when the laptop woke. The clock now starts when the device takes the message out of its queue: a fire waiting for a laptop waits, as P3.4 promises, and runs once when it wakes, the way the home fires an overdue trigger once.
- **A delivery could go back to Waiting after it was delivered (P2).** A snapshot read before the stream's update, or Cancel's answer, arrived after it and put the older state back. Stream updates are stamped, and a snapshot or answer keeps what the stream changed after its request started (`src/lib/query/delivery-fence.ts`).
- **An exited terminal on a worker couldn't be closed or replayed (P2).** Its placement's association went with the shell. It now stays until the terminal is closed or the placement released.
- **Output that arrived during a replay was dropped at exit (P2).** The relay now sends it before the exit, and ends without an exit when it can't, so the reconnect catches up.

Three probes were adapted. The stream probe opened six EventSources itself, which only showed the browser's limit, so it now runs the real `/api/live` route in headless Chromium: two pages, each following two chats and four real shells over one connection, their output arriving, and an ordinary request going straight through. The schedule probe follows the fix chosen (the review offered either). The delivery probe sends its update as the page stream frames it.

Found and fixed on the way: the page stream was first written to `/api/stream`, which is the Stream inbox's route, and capture broke with the suite still green, because nothing tested that route. The inbox's route is restored exactly, it has a test now, and the page stream is at `/api/live` (7b9f7b1). The dev home's log showed no captures attempted while it was broken.

Tests: the five probes; `page-stream.test.ts` (6: one connection for everything, reconnecting only on changes and from cursors, a remount getting the backlog, a chat starting fresh, letting go while hidden, reconnecting after an error); `terminal-feed.test.ts` (3: a remote terminal reopened once its device answers and ended at the exit, a missing one not retried forever, a shell here resumed at exactly its offset); and the Stream route. Full suite: 2,786 passed.

Live on the dev home: an execution with seven terminal tabs held one connection by the page's own count and Chrome's network log, the terminal showed its output, a chat reply arrived live, and hiding the page let go of its connection. A terminal on the stand-in came through the worker relay, and switching tabs and back resumed its screen intact.

### Re-check at d0c788f

A re-check of `35b0a11..d0c788f` confirmed the terminal exit fixes, the Stream inbox's route unchanged, and the label trial, and found five more failures at the edges of the fixes above. Their probes are kept (`homes-p3-*-recheck.test.ts`).

- **A scheduled run could fail on time, then queue its message anyway (P1).** The clock started before the message was prepared, and running out didn't stop the preparation: model discovery held for longer than the limit, the run failed, and the send was queued for the sleeping worker after it. Until the message is queued, the limit now bounds preparing it, and running out aborts the send: the send boundary (the same tick that counts it, P4 review) refuses it rather than send, queue or hold it (`DispatchOptions.signal`). A late report of a queued command installs no clock, and, should one ever come after the run failed, withdraws that message (`withdrawQueuedSend`, shared with Cancel). Once queued, the clock starts over when the device takes it, as before.
- **Terminal output could be skipped on screen (P2).** The page stream moved a terminal's cursor for every frame, reaching a screen or not. Output arriving in the 20 ms before a hidden tab's reconnect moved it past what the screen had, and a late frame from the old connection gave a remounted screen a cursor, so it never got its backlog. Now each screen brings its own position (`TerminalPosition`), moved only by output the page stream hands that screen. A new screen takes frames only from a connection opened for it. A screen shown again joins the open connection only when that's exactly where it is, and screens of one terminal in different places start over from the backlog together, each resetting first. Chats follow the same rule: a frame that reaches no one moves nothing, and a chat followed again starts fresh.
- **A reconnect could leave a transcript incomplete while saying it resumed (P2).** The replay stopped at 1,000 events but said `resumed`, so the page skipped its refetch, and a part revised in place (OpenCode's text grows under one id) was never replayed, since replay went by id. Now a resume replays all of what was missed or nothing: parts revised since the newest change the page saw (`updatedAt`, the home's clock, carried in the subscription) are replayed too, and `resumed` is false, with nothing replayed, when there was more than one replay holds, or revised parts can't be found (no watermark, as on the per-chat route). `ready` also says where the transcript stands, so a chat that was read afresh resumes next time instead of being refetched on every reconnect. The page keeps a revision newer than its copy, live or replayed: before this, a revision arriving live was dropped as a duplicate, so the fix covers that too.
- **Cancel's answer could be undone by an older snapshot (P2).** Only stream updates were stamped. An applied answer is now stamped the same way, so a snapshot read before it can't put Waiting back, and an answer older than a stream update still gives way to it.
- **A page opened hidden held its connection (P2).** Visibility was applied only on a change. It's applied when the page stream starts too, so a background tab lets go after five seconds.

Found on the way: the chat cursor stays the last event handed on, not the greatest id. A message keeps the id its sender minted on its own clock, so a phone running ahead would have pushed a greatest-id cursor past what followed (`chatEventsPosition` uses the last written row for the same reason).

Two probes were adapted. The terminal probes pass the screen's position where they passed `fresh` (a new position for a new screen, the same one for a screen shown again). The label probe opens the phone sheet from the agent's ⋯ menu, which replaced the hold on + in ece748f. The clock probe keeps its check and adds a stricter one: the run failed with `timeout`, no send exists, and no clock was left watching.

Tests: the probes; `session-feed.test.ts` (5: revised parts replayed by watermark, a resume without one when nothing is revisable, nothing replayed without one when something is, nothing replayed past the cap, the position being the last written event); `page-stream.test.ts` (11, 5 new: an untaken chat frame moving nothing and a rejoined chat starting fresh, the watermark and `ready`'s position carried, a screen rejoining in step without a reconnect, a screen restarting from a snapshot, nothing taken from a replaced connection); the resume probe's third case (a revision taken live and on a complete resume, with no refetch); and `/api/live`'s subscription (the watermark passed on, one in another shape dropped rather than refused). Full suite: 2,809 passed.

Live on the dev home: a background job's output that landed while its terminal tab was hidden was on the screen when the tab came back, on the home and through the stand-in's relay, and a screen remounted by leaving the execution and coming back got its whole backlog. Switching terminal tabs reconnected the page each time with no transcript refetch, the chat resuming from where `ready` said it stood, watermark included. The same checks against the previous client code rendered identically, so nothing on screen changed but the gaps.

### Re-check at 15149a7

A focused re-check of `d0c788f..15149a7` confirmed the earlier fixes and the phone's ⋯ menu (a real Chromium run of the agents list: open, dismiss and pick, focus and pointer input intact, a pick starting once). It found five more, with probes kept (`homes-p3-*-15149a7.test.ts`). Two are at the edges of the last round's fixes, one was pre-existing, and one was the id-order assumption flagged last round. This is where the review loop was closed: the findings had moved from everyday failures to timing windows and unusual setups, and more of them were in the newest code.

- **A scheduled run could send after it timed out, on the home (P1).** The send boundary refused an aborted send, but starting a harness session here comes after it and can take a while. The give-up signal now rides the send request, and the local runner checks it again after startup, just before the message goes to the harness (`SendRequest.signal`). The session it started stays for the next message.
- **A scheduled fire held by a move finished as completed, and ran later with no time limit (P1, pre-existing).** A held message resolved the dispatch, which the run took for its turn. Now a run keeps its prompt's event (`runs.source_event_id`, migration 0010), and a hold (`onHeld`) puts it back to `queued`, `held_by_move`, with nothing started. The move's delivery sends it as that run (`deliverHeldFire`, from `redispatchStoredMessage`): started then, under its trigger's limit from then, and finished by its turn. A delivery that fails before anything took it leaves it held and the run waiting, for Send them again. One whose time runs out first fails the run on time, and the move lets the message go. Held again by another move, it waits again. The boot sweep keeps a held run, since its message is saved with the move, and the concurrency gate counts it as under way, so later fires wait behind it (or fold into its chat, which the move now holds too: a folded message is tied to its event) rather than pile up behind a stuck move.
- **A phone's clock could hide a reply after a reconnect (P2).** Replay went by id, and a message keeps the id its sender minted. A phone a minute ahead put its message past the reply that followed it, and the resume said it was complete. Replay now goes in the order the home wrote (rowid), from the cursor's row. A cursor the home doesn't know replays nothing and says so.
- **`ready` could vouch for events the page never got (P2).** A fresh `ready` moved the chat's cursor to the transcript's position at once, but the read that should bring those events could be one already under way, from before them. Now a `ready` that didn't resume comes with an acknowledgement, and the page calls it only once its transcript has the event `ready` named as the last, asking for a second read if the first was older. Until then the cursor stays where it was, so a read that fails, or was stale, costs a refetch and never a gap. The transcript's own read keeps a part's newer revision from the stream over an older one in the snapshot.
- **A terminal screen could rejoin past an `exit` or a recovery `ready` (P2).** Joining the open connection in step went by output offset, and a frame with no output doesn't move it. Each frame is now marked, and a screen joins in step only when it was handed the connection's last frame for that terminal. Anything it missed, from its own absence or another screen's, means a connection opened for it, which replays the terminal's state.

Found on the way: the dev home applied the first draft of migration 0010 while it hot-reloaded, before the index was added, so the final 0010 failed to boot there ("duplicate column"). The stray column was empty: it was dropped and its record removed, with a snapshot taken first (`~/ri-homes-snapshots/data-before-0010.db`), and the dev home booted on the final 0010 with every row intact. A migration is generated once, when the schema is final.

Tests: the seven probes and two controls; `held-fire.test.ts` (4: a held fire waiting with its message, a later fire folding into it or skipped, the boot sweep keeping it, delivery as the same run finished by its turn, a failed delivery leaving it held); `page-stream.test.ts` (12: the acknowledgement rule, a screen rejoining after a frame another screen got); `session-feed.test.ts` (6: a cursor the home doesn't know). Full suite: 2,824 passed.

Live on the dev home, after its restart onto 0010: output that landed while a terminal tab was hidden was there when it came back, on the home and through the stand-in's relay, a remounted screen got its backlog, and switching tabs reconnected with no transcript refetch.

## Simplification pass (before P5)

Found in gates B and C: Trey couldn't get "Open code here" until his browser was linked with a terminal command, then met "Demo isn't set up on MacBook" with no way forward, and said plainly that he didn't understand how the whole thing works though he helped build it. Counted, the surface asked a person to know nine things, three of them only from a terminal. The spec already said the right thing ("Setup appears when someone first uses a project on a device", "Routine use after setup requires no copied command… or folder path", and when a project isn't set up, "offer Use existing folder and Clone repository"), and the build hadn't delivered it.

So the product is now measured against one page, [docs/homes-model.md](homes-model.md): *Your Ri lives on one device. Your other devices can do work for it. Each piece of work runs on one device at a time, and from anywhere you can see it, steer it, or move it to another device.* Anything outside that either happens for the person or appears only when something's wrong.

- **Moves are named by device, from any screen.** Move to MacBook, Move to Mac Mini: one for each other device that runs agents (`useMoves`), in the location chip's menu, or the execution's … menu for home work. The page never has to know which device it's on, so no browser linking. The server takes any of the person's devices that can take the work (the transfer route no longer refuses "not the device you're on"). Each move says why it can't happen yet, with how to start Ri on a device that isn't running it. The move dialog is "Move to MacBook".
- **Setting an agent up on a device, from the app.** Wherever a device is chosen (a move, New execution on… on the phone, the launcher's Run on), one the agent isn't on yet is offered, not a dead end (`runOnFor` lists every enrolled device, the new ones with `needsSetup`). Choosing it opens Set up Ri on MacBook: Copy it from Git (the standard case: the remote of the agent's folder on the home, into `<Ri root>/projects/<agent>` there, or somewhere else), or Use a folder that's already there. The folders it uses come along beside it as on the home, copied from their own remotes, or reuse one another agent there already has (one copy of a shared library per device). One that can't be found is asked about once, with Go without it. Then the move, or the start, carries on.
  - The home builds the request (`src/lib/setups/set-up-agent.ts`), since only it knows the agent, its remote and its references' layout. The device does it (`set-up-here.ts`): through a new worker request, `setup_agent`, on a connected device, or in-process on the home. It's the same `attach` as `ri setup attach`, so the files, the registry and the report are identical, and the home records what the device reports. A copy that fails, or a setup that fails after copying, leaves nothing behind. A folder with something else in it is refused, and a copy already where it would go is used as it is. An older worker that doesn't know the request says to update Ri there.
  - `GET` and `POST /api/workspaces/:id/setups`, and `SetupAgentDialog`.
- **Open code here is parked off the menu.** Built and kept (the review bar still works for a review checkout that exists), but seeing work from anywhere already covers the chat, changes, files and terminal, and moving covers working on it locally. Gate C is amended to match: viewing or moving.
- **The dev home is cleaned up.** Trey's view had test fixtures in it: the Demo, Sweeps and Setup check agents are archived (status only: their history and folders are kept), and the stand-in laptop's enrollment is disabled (`worker disable`, re-enrollable for checks). The dev home shows one agent, Ri, on the Mac Mini and the MacBook.

Tests: `set-up-agent.test.ts` (11: the plan from the home's remote and references, a copy with its references landing ready and recorded, a folder already there with a reference asked about and gone without, a shared reference reused, an existing copy used, a folder with something else refused and left alone, a failed copy leaving nothing, not running, an older worker, another home refused, the spellings of one remote); `run-on.test.ts` (the new choices and wording); the move route (any device, refused only for a real reason); and the two browser probes adapted to the new labels and hooks. Full suite: 2,837 passed.

Live on the dev home, with the stand-in: a throwaway agent's execution on the Mini offered Move to MacBook (not running Ri, with how to start it) and Move to MacBook (stand-in) (set it up first). Set up copied it from its remote into `~/ri-homes-laptop/projects/setup-check` with agentex alongside, the move dialog followed, and the execution moved and showed MacBook (stand-in). Moved back from the chip. On a phone, Ri's New execution on… offered the stand-in as "Ri isn't here yet. Set it up, once.", and the dialog planned a copy of `treyhuffine/ai-task-manager` reusing the agentex already there (opened, not run).

Found on the way: a long path overflowed the dialog's card (wrapped now), and the phone sheet imported the move menu for one constant, pulling its whole graph along (moved to `lib/executions/location.ts`).

Found in gate B right after: every Ri execution on the Mac Mini failed to set up ("SourceFileMissingError: … .env.local"). The Ri repository commits an `agentex.workspace.json` that links `.env.local` into each worktree, agentex refuses a link whose file isn't there, and the Mini's copy of Ri has no `.env.local`. The same would hit any fresh copy, including one set up from the app. Worktrees are now made with agentex's step off (`applyFromSource: false`), and Ri brings the repository's local files in itself (`bringLocalFiles`, the same merged list agentex reads): what the folder has is linked or copied, what it doesn't is skipped and named in the chat, and a local file never fails the worktree. The failed setup's button said Pull with a download icon, though it retries the setup: it says Try again now. Test: `local-files.test.ts` (a missing link still makes the worktree and names the file, which fails with the exact error on the old behavior; present files are linked and copied).

## Folders in the home's database (before P5)

Trey's call after the simplification pass: every device's folders live in the home's database, and nowhere else (spec §4.1, amended). Built in dependency order:

- [x] **Records.** `workspace_setups` is the authority for each agent's project folder on each device, its status derived from what the device found (`found`, new, with `unchecked` until a check). A new `folder_links` holds where each linked folder is on each device, or that it goes without, one place per device for a linked folder every agent uses. `reference_folders` keeps the definitions: its home path moved to `folder_links` (the column is retired, kept to the next baseline squash), and its one-target check is gone, so a linked folder needn't be on the home (migration 0011, a rebuild of that small table, which has no search index). `recomputeWorkspaceSetups` derives each setup's linked folders and status from the records. A boot step (`moveFolderRecords`, idempotent) moves what existed: each active agent without one gets its home row, each linked folder's home path its home link, and what other devices last reported their links. A linked folder's place on each device, the home included, comes from what its agents last used there. When they disagree it keeps an active agent's before an archived one's, then a place someone chose before one that was only the linked folder's own path carried along, then the latest, and says at boot what it kept. The home falls back to the linked folder's own path when no agent reported one.
- [x] **Checking.** The device checks its folders (`check_folders`, a new worker request, or the home's own disk) after a change, when its worker connects, and when work starts there (a 5 second check in dispatch, so a folder gone since it connected is refused with where it was, and recorded). The worker's `prepare` also refuses a folder that went since, with the same way on: choose where it is now.
- [x] **The worker follows the home.** The home sends a worker its folders on connect and after every change (`folders`, a stream event), and the worker keeps them in memory only. Its setup file and registry are gone (`local-file`, `registry`, `resolve`, `change`, `service`, `adopt`, and `scripts/plan-adoption.ts`), and linked folders reach sessions from the home's records. Worker protocol 3: every worker route refuses 2 with the update message. Old `setups.json` and `.ri.local.json` files are left on disk and ignored, so rolling back to the earlier build still finds them.
- [x] **Choosing a folder on any device.** `list_folders` lists one folder's folders within the person's home folder, hidden ones left out, Git projects marked, at most 500 (the home's own disk for the home). `GET /api/devices/:id/folders` and the `list_device_folders` action. The app's folder picker takes a device and browses it from any screen. A `~` path typed for a device is expanded with that device's home folder.
- [x] **The Setup tab.** Folders replaces Reference folders and the read-only Folder field (`AgentFoldersSection`): a switcher across the person's devices (the home first, a dot for ready, not checked, a problem, or not set up), and for the one chosen the project folder and each linked folder with ✓, Not there or Not checked yet, Change (typed or Browse), Go without it, Add a linked folder (placed on that device, or another agent), edit and remove of a linked folder, Set up on that device, and Remove from that device. The home can't be removed from: its folder there is where the agent lives. Changing the home's folder restarts the agent's live sessions into it, as the settings did, and changing a linked folder's place restarts the sessions that use it. Removing an agent from its default device sends new work back to the home.
- [x] **Setting up from the app and the CLI** write the records: the setup dialog (now with Browse for a folder that's already there, and for a linked folder it couldn't find), and `ri setup` through the home (attach, link, relink, detach), which names each agent. Restore and adopt, which existed for setup files, are gone.
- [x] **Tests, live checks, docs.**

Tests: `folder-records.test.ts` (one place per device, status from checks, taking an agent off a device, the boot move and its preference for active agents, listing limits, the worker's book), `app/api/workspaces/[id]/folders/route.test.ts` (the view, a whole path for a device not running Ri, `~` needing that device, the home's disk and its session restart, adding, going without, refusing to place another agent, never removing from the home, the default device, listing), `remote-start.test.ts` (a folder moved away while the laptop was connected is refused at start and recorded missing), `handlers.test.ts` (prepare refuses a folder that went), and the adapted suites. Full suite: 2786 passed, 25 skipped, none failing. Typecheck clean. The P3 label probe's hook stub gained `isHostnameClaimed`, since setup now reaches the folder picker.

Live on the dev home (snapshot `~/ri-homes-snapshots/data-before-folders-boot-20260929-102422.db` first): 0011 had applied on hot reload, and a restart ran the boot move (0 agent folders and 3 linked folder places moved). The Mac Mini's agentex checked found, the MacBook's waited for its worker. Re-enrolled the stand-in: on connect its folders were checked and recorded found. In the browser, at desktop and phone widths: the switcher (Mac Mini, MacBook, MacBook (stand-in) · not set up), each device's folders with their states, the Change dialog, Browse on the Mac Mini and on the stand-in through its worker, Add a linked folder, and the set-up dialog's Browse filling a folder on the stand-in. Through the API: a missing folder on the stand-in was refused ("isn't a folder on MacBook (stand-in)"), and a `~` path was expanded there. `ri setup` on the stand-in listed its agents by name. The stand-in was disabled again after.

Found by Trey right after: on the Mac Mini, Ri's agentex had moved to `…/mini/code/agentex`, a one-commit fixture from P1, instead of `…/code/agentex`, the real clone that Ri's setup file chose (`../code/agentex`) and where the Agentex agent lives. The first boot move took the home's place from the linked folder's own record, a path nobody had updated since P1, while taking other devices' places from what their agents used. Fixed as above, with a test of that exact layout. Rehearsed on a copy of the pre-move snapshot, the new rule kept `…/code/agentex` on the Mini ("Ri used …/code/agentex, Agentex used …/mini/code/agentex") and left the other devices as they were. The dev home's link was set back through the linked folder route (checked found, Ri's sessions restarted), since the move never changes a place already recorded.

Found on the way: the folder picker could sit on Loading in a headless browser on localhost after a restart, which was Chrome's six connections per host held by the dashboard's streams and a deck generation, not the picker (the same request answered in 0.3 seconds directly). The Reference folder dialog's two set-state-in-effect lint errors, which predate this, are gone with its rework (mounted per open, the alias derived).

## P5 Existing-data adoption and personal release (plan)

The gate: the personal journey works without pasted commands after installation, preserves existing work, and supports moving from laptop-as-home to an always-on home. The order, and why:

1. **P5.4 The companion.** Today a device joins by pasted commands and runs its worker in an open terminal, which is exactly what the gate rules out. The desktop branch (`ai-task-manager/session-ca52f4`, `docs/desktop.md`) already has what this needs: one local service shared by the CLI and Electron (`src/lib/service/`), launchd and systemd adapters (a LaunchAgent per data root, restarted on an unsuccessful exit), staged runtimes outside the app bundle, and coordinated updates and maintenance. So nothing separate is built here. The plan, simple to follow later: one service per device. On the home it runs Ri, on any other device it runs the worker.
   - [x] **Merge the desktop work into this branch** (297d4ab, the desktop branch at 2d5a37d, with main as of b369b20). Done in a scratch worktree, so the dev home never ran a half-merged tree, then fast-forwarded. See "P5.4 Merging the desktop branch" below.
   - [ ] **The role, before anything starts.** Resolve home versus connected device before Electron starts a local service or opens a database, keeping this branch's `assertMayOpenDatabase` and the desktop's maintenance and database-access locking (desktop.md, handoff item 1). On a connected device the service runs `worker run`, under the same lifecycle, status, stop and update.
   - [ ] **The other handoff items**: maintenance admission, draining and idle-harness closing kept with the split runner, and remote workers joining coordinated updates (2). Local filesystem, service, notification and OAuth capabilities kept from remote home and team pages (3). Deferred notification delivery carried into `deliverRow` (4). Integration account allowlists and owner and session authorization kept through the home and harness routing (5).
   - [ ] **What the app adds for a connected device**: connected, working or stopped at a glance, Open Ri, Stop local execution, joining a home by code or link without a terminal, and the browser association for This Mac (spec §3.1).
2. **P5.5 The stranger test**, once the companion exists. Its script and what counts as coaching are written first.
3. **P5.1 Consolidation rehearsal** on isolated copies of the Mini's production home and the laptop's home. The laptop's copy is a consistent backup Trey makes there, the one step that needs him.
4. **P5.2** The worker replacing the laptop's local home in development, and the simulated retired root archived. The production cutover and its recovery, written.
5. **P5.3** Stopped home relocation: the same home ID, paths relinked, an address change, and the role marker that keeps two roots from both being the home.
6. **P5.6** Rollback rehearsed, and exactly what's preserved, listed.

Decided: the desktop companion is the Electron app on the desktop branch, not the native menu bar app first proposed, and its service is the one every device runs. No separate `ri worker install`: a second service beside the app's would fight the one-worker-per-root lock.

## P5.4 Merging the desktop branch

27 files conflicted. How each was settled:

- **The executor.** This branch's split runner stays. Ported onto it: sends admitted through the desktop's maintenance gate (`withActivity` around `dispatch`), the Codex error that ends a turn shown (now in `runner/parse.ts`), and `closeIdleHarnessesForMaintenance`, whose idle close lives in the local runner, which owns the harness cache. The coordinator mode and import-mirror fixes were already here as cherry-picks.
- **Pull-base.** Both branches fixed the same bug. One implementation now: `pullBaseInto` (`branch-sync.ts`) runs in the worktree's own repository, so it works on any device, and it gained the desktop's PR-head refetch and its loud fetch failure. The desktop's `pullBase` is a thin wrapper over it, so its tests stand as written.
- **Editing in the agent's Files tab** (desktop 143f453) goes to the device the agent lives on. `agentFolderWrite` writes at home, or sends `write_agent_folder` to that device's worker, which writes in the folder the home recorded there: never the home's copy of an agent that lives elsewhere. Execution and agent-folder writes share `writeFolder`. Test: `remote-workbench.test.ts` saves, creates, renames and deletes in an agent on the laptop, refuses a path outside it and an archived agent, and finds nothing at home.
- **`openWorktreeHandle` takes the workspace** (desktop e18f496, for agentex 0.0.5's per-worktree base). Execution locations and requests carry the agent's remote name, and the worker's push and pull open against the agent's folder there.
- Takeover routes stay retired (P4.5). The importer keeps this branch's version, since the desktop's e7a4520 was ported from it. `deliverRow` carries the deferred-delivery rule (handoff item 4). `proxy.ts` has both the cookie-origin check and the inactive-home gate. The voice hook keeps its provider cache and gains the desktop's re-probe on focus and when providers change (fresh then).
- **The runner boundary** names one exception: `atomic-file.ts` opens a SQLite file of its own as an OS lock beside a config file, never the app's database.
- Handoff item 1 at the database: `getDb` refuses a connected device's database (`assertMayOpenDatabase`) before it takes the desktop's access lock. The role choice for Electron is next.

Verified: typecheck clean. App suite 3,343 passed, with one process-timing test flaking under full-suite load (a different one each run, `faults.test.ts` or `runtime-job-lifecycle.test.ts`, each passing alone every time). Desktop suite 247 passed.

Found when the dev home restarted on the merge:

- **It refused to start**: "Database migration 9 does not match this release", the desktop's schema-history check (S1). The dev home had applied a draft of 0008 on hot reload during P3.1, with `default_device_id` referencing devices without `ON DELETE SET NULL`, and the committed file differs. Nothing but the dev home ever had it (production has none of these migrations, and a connected device keeps no database). Fixed on the dev home after a snapshot (`~/ri-homes-snapshots/data-before-desktop-merge-*.db`), with the server stopped: the column's definition changed in place to the committed one (a delete action changes no stored data, and a rebuild would reassign rowids), and the committed hash recorded. Integrity and foreign-key checks clean.
- **Pairing by link signed the browser straight out.** The desktop's layout mounts components whose first requests ran before `PairingBootstrap` stored the `#token=` from the link, and the 401 signed the browser out. The desktop branch has the same order. Now the API client takes a pairing link's token from the first request on, whichever component asks (`auth-token.test.ts`), and `PairingBootstrap` mounts first.

The dev home runs the merge: the MacBook reconnected on protocol 3, and the Setup tab, the composer and the Folders section render at desktop and phone widths without errors.

## P5.2 and P5.6 The switch, written down, and its rollback rehearsed

- **`docs/homes-cutover.md`**: the switch for Trey's two devices. The Mini in one stop (stop, back up and verify, update the code, import the laptop's chats with the mapping the rehearsal found, start), then the MacBook (stop and back up, retire its home, connect, enroll as `MacBook`, run). What to do when each step fails, and a table of what's kept and where.
- **One stop is enough** because the import brings the database up to the homes build and gives it its identity, as a first start would (`import-records.ts` calls `ensureHomeIdentity`, and refuses a copy that needs claiming). Test: a home with no identity yet gets one from the import.
- **Rollback rehearsed** on a scratch database under `/tmp`: made by today's main with a task, backed up, upgraded by the homes build with another task, then main refused it ("Database migration 3 does not match this release. Use the matching or newer Ri release. No migration was applied."), and after swapping the database and `machine.json` aside and the backup in, main opened it with its first task. The same check on the Sep 24 production backup: main opens it (2 migrations, 0 pending). So a code revert alone can't run on or damage an upgraded database, and going back is the backup, swapping only the database, since `~/ri/.work` holds the home's worktrees.
- Found on the way: an unquoted variable of settings in zsh (`env $E`) is one word, so a rehearsal ran under a folder named after the whole string, in `/tmp`. No real home was touched (checked), and the rehearsal now passes each variable on its own.

## P5.4 The service decides the role first

Handoff item 1 (docs/desktop.md): "Resolve Home versus connected-device role before Electron starts a local service or opens a database."

- **`resolveServiceRole()`** (`src/lib/service/role.ts`), from files only (the connection record, the worker enrollment, a retired home's note): `home` (run it), `first-run` (nothing here yet), `worker` (connected and enrolled with that home: run the worker, show the home), `viewer` (connected, not enrolled: nothing runs, show the home), `retired` (connect to the home that took over), `conflict` (a database beside a connection).
- **The service** (`src/service/main.ts`) resolves it right after recovery and before anything opens a database, reports it in its status (`role`, and `home: { url, name }` for a connected device), and starts the home's server only for `home` and `first-run`. Otherwise it stays up for status and recovery, in `failed` with the reason, and never creates a database.
- For the Electron side (Trey's): on `worker` and `viewer`, open `status.home.url` in the window. Running the worker under the service (`ri worker run` as its child, restarted with it) is the natural next step and is left to that design.
- Tests: `role.test.ts` (each role from its files), and the desktop suite (247) passes with the status fields added.

## P5.1 Comparing the two homes

Started first, since P5.4 is now a merge of the desktop branch (above) rather than new work.

- **`scripts/compare-homes.ts <a> <b>`** (`src/lib/home/compare.ts`): what B has that A lacks, before anything is imported. Each of A and B is a root or a backup, since a backup has a root's layout, and a running home is read in place without writing to it (`source-db.ts`). For areas, tasks, notes, stream, agents, executions, chats, schedules and linked folders: what's in both by id (unchanged, or changed later on one side), what's only on one side, and what's only in B but looks like something A has (the same title, name or text under another id, for a thing made on each side). Then chat histories with more events on one side, attachments, persona and memory files, and skills. Homes on different schemas compare on the columns both have. `--names Mini,Laptop` labels the sides, `--json` writes every record for choosing what to import. The share of shared ids says whether one home began as a copy of the other.
- Tests: `compare.test.ts` (a home copied and then changed on both sides, a record made again under its own id, different schemas, and neither home written to).
- Run for real, the Sep 24 baseline backup against production as it runs now, in 37 seconds on the 5.3 GB database: all ids shared, and five days of use found (15 executions, 46 chats, 33 attachments, the Blogging agent and 2 linked folders only in production, 9 tasks and 4 notes changed later there). Production's root had the same entries before and after.

The laptop's backup arrived on 2026-09-29 (`~/ri-backups/laptop-20260929T180803Z`, 2.4 GB, verified). Compared with production (`~/ri-p5-rehearsal/compare-mini-laptop.txt`): nothing overlaps. The laptop has 414 chats (161 started by its schedules), 213 executions, 146 attachments, 15 agents (10 named like production's, 5 only there), 5 tasks, 2 notes, 1 stream item and 27 schedules of its own.

Trey's choices: bring the chats he started, with their work and attachments. Leave the schedules' chats, the tasks and notes, the schedules, and the laptop's persona files (production's win).

## P5.1 Importing the laptop's chats (rehearsed)

- **`scripts/import-home.ts <source> --device <name> [--map <sourceAgentId>=<agentId|new>]... [--apply]`** (`src/lib/home/import-records.ts`), run through `pnpm iso <dest-root>` with that home stopped (it refuses while anything else holds the database). Without `--apply` it says what it would do. It reads the source (a root or a backup of one) and writes only its own root.
  - **What comes over:** every chat a person started, with its messages (in their order, so a chat reads as it did), its execution, attachments, terminal-history ledger and preview. Chats a schedule started are left out, and so are empty chats on a task or note this home doesn't have.
  - **Agents:** one this home has by name is the same agent and its chats join it. One it doesn't have comes over with its id, its own slug where free (else the next, as creating an agent does), this home's area of the same name, and new work defaulting to that device. Active work never quietly joins an agent archived here: the plan stops and asks for `--map` (another agent, or `new`).
  - **Where they ran:** each execution is placed on that device (`adopted`, generation 1, its folder there), and the home's own path column stays empty, so the home never looks for it on its disk. Chats that aren't work, and native sessions, are pinned there too. Each agent's folder on that device is recorded (§4.1), in the same transaction, so an agent that lives only there never gets a folder at home at boot. Terminal-history ledgers are read from that device from then on (never a path on it), where the laptop left off: the same offset and prefix digest the worker's reads check.
  - **Nothing already there changes.** Ids are kept. A record whose id is here is skipped, so a second run does nothing. A chat that continues a conversation a chat here already has stops the plan. A main chat for an agent (or the app) that already has one here comes over archived, so it never replaces the current one. Imported chats come over read, so Unread isn't flooded.
  - **Atomic.** Every row in one transaction, with link checks at commit and a foreign-key check before it. Attachments are copied first and removed again if the rows fail. A manifest of what came from where goes to `.archive/imports/`, which backups keep.
- **`scripts/unpublished-work.ts <root>`** (`src/lib/home/unpublished-work.ts`): for each execution's worktree recorded in a home, whether it's on this device, and whether it has uncommitted changes or commits no remote has. Read-only. Run on the MacBook against its own home, since its worktrees are only there. Importing moves no folders, so this work stays where it is and continuing the execution finds it.
- Tests: `import-records.test.ts` (the plan writes nothing, joining by name and creating, placement on the MacBook, messages and search, the attachment, main chats, ledgers, what stays behind, the manifest, a second run, a failure leaving nothing, the home's own device, archived-only matches and `new` with the next free slug, a conversation already here, and an agent map), `unpublished-work.test.ts`.

**Rehearsed on copies**, originals only read:

1. A fresh backup of production (6.1 GB, 694 files, 41 seconds) into `~/ri-p5-rehearsal/root`, verified, made a development copy (keys revoked, schedules off, native sessions and folders detached).
2. Its first start on the homes code: 12 migrations, a home on AI Mac Mini, and the boot move (10 agents' home folders, 2 linked folders).
3. The plan stopped at `insiderfinance`: active on the laptop, and production's only agent of that name archived. The laptop's `startups/insiderfinance` is `InsiderFinance/insiderfinance-app` (its own chats show the remote), so it was mapped to production's `insiderfinance-app`. Every other name match is the same repository on both sides.
4. Applied in 172 seconds: 245 chats (5 main chats archived), 213 executions, 461,917 messages, 125 attachments, 47 ledgers, 1 preview, and a MacBook device record. Left out: 161 schedule chats and 8 empty task and note chats. Five agents came over, living on the MacBook only (skilled.dev, bounce, ballcoach-scraper, insiderfinance-fmp-rebuild, flow).
5. Checked independently of the importer: every chat's messages identical to the laptop's, in order (a digest per chat, 0 of 245 different). All 213 executions placed on the MacBook with no home path, 0 imported chats unread, 197 native sessions recorded, every attachment an imported message names on disk, 0 foreign-key problems, integrity ok. A second run imported nothing, the boot move after it added no home folders, `open-check` read the result through the app, and the laptop's backup still verifies.

Found on the way: an agent brought over as new could collide with an archived agent's slug (fixed: the next free slug), and a name match to an archived agent would have folded 41 active chats into it (now a question). Production has two active app main chats of its own, both from today: not from the import.

Not yet: the web UI over the rehearsal copy (Next allows one dev server per checkout, and this one serves the dev home), and the MacBook's unpublished-work report. Next (P5.2): run the rehearsal home with the MacBook's worker connected, continue an imported chat there, and retire a simulated laptop home.

## P5.1 The laptop's unpublished work

`scripts/unpublished-work.ts ~/ri`, run by Trey on the MacBook (read-only): 183 executions in 63 folders, 155 of them still there. 50 are worktrees inside the laptop's `~/ri/.work`, one per execution, and 13 are project folders that live executions share. Nine folders hold work no remote has: three worktrees inside `~/ri/.work` with unpushed commits (two bounce sessions, and "Designing cross-repo references" in ai-task-manager), and six project folders with uncommitted changes (insiderfinance 12 on `develop`, ai-task-manager 2, tra-quote-tool 1, insiderfinance-fmp-rebuild 507, beamd 2, insiderfinance-tradedata 1). The report now reads each folder once and goes by folder, naming the ones inside the home's folder.

What it means: importing moves no folders, so this work stays where it is and continuing the execution finds it. Retiring the laptop's home must leave `~/ri` where it is, since 50 of its 63 folders are inside it. That's how retiring works (below).

## P5.2-P5.3 Retiring and moving a home

- **`ri home retire [--to <where>]`** (`src/lib/home/retire.ts`): with the home stopped (no server, nothing holding its database), its database and this machine's identity move into `<root>/.retired/<time>/` beside `retired.json`: its id, name, host, when, where its work went, and what it held. The database is checkpointed first, never migrated, so a home from an older version stays exactly as it was. Nothing else in the folder moves. `--undo` brings it back. The note is the role marker the spec asks for (§10.3): a folder with a retired home never grows a new, empty one. `getDb()` refuses to create a database there (`assertNotRetired`, checked in `assertMayOpenDatabase`), `ri start` and every data command say what happened and how to go on, first run offers only to connect, and `ri home` still shows or undoes it. `ri connect` in a home with data points at retiring it. After retiring, the folder is fresh, so it connects to the home that took over and can enroll as a worker in the same folder, its worktrees where the imported executions expect them.
- **Moving a home** (`src/lib/home/move.ts`): `ri home export <dir>` (stopped, a verified backup), `ri home import <dir>` in a folder of its own on the new device (restored and verified, then waiting to be claimed, as any restored home does), `ri home retire --to <address>` on the old one, and `ri home claim [--as <device>]` on the new one. Claim asks which of the home's devices this is when it would otherwise guess: the one that ran it (a restore on the same device, which moves nothing), one that already ran its work (the always-on device it moves to, keeping its record and folders), or a new one.
- **The host changing** (`moveHomeHost`, in the query layer, one transaction): what ran on the old host without saying so is pinned to it, since its worktrees and native transcripts are there. Executions with no placement get one on the old host with their worktree, and the home's own path column follows the host. An agent's chats outside an execution stay on the old host when the agent has no folder on the new one. The app's main chat, and agents set up on the new host, start fresh native sessions at the home. Terminal-history imports from the old host's disk are read from it through its worker. Each agent's home folder becomes its folder on the new host where it has one. The new host's worker key is revoked (it runs its own work now), and the old host stays a device of the home, ready to enroll.
- **A new address** (`changeHomeAddress`, `ri connect --address <url>`): a connected device follows the home to a new address with its key and identity unchanged, once the new address answers as the same home and accepts the key. A different home, or a refused key, changes nothing.
- Tests: `retire.test.ts` (retire, refusing a new home, undo, refusing while open or connected, a database from before homes), `move.test.ts` (the host moving pins and refreshes as above, the same host changes nothing, export while open is refused, export, retire, import and claim as the Mini with the same id, a restore claimed as the device that ran it moves nothing), `connect.test.ts` (the new address), `role-guard.test.ts` (a retired folder, importing into a fresh one).
- Rehearsed with the CLI on scratch folders on this Mac: a home exported (verified), imported into another folder (waiting to be claimed, saying why), the first retired (then explaining itself to `home show`, `start` and data commands), and the second claimed as a new device, pinning the first's execution to it. `start` in the retired folder refused, and `--undo` restored it with its task.

End to end over HTTP (`retired-worker.test.ts`, P5.2): a laptop home with work in a worktree inside its own folder, its chats imported into the Mini's home and placed on it, its home retired, and the same folder enrolled as that device, running its worker. A message from the Mini ran there in that worktree (the agent's instructions name it), the placement unchanged, the chat's history whole, and no database grew in the retired folder.

Not yet: a live move of a home with its own server, which needs a second Next server beside the dev home (one dev server per checkout, and the disk had no room for a second checkout today). P5.2 for Trey's laptop is: a final backup and import into production after its switch to the homes build, then `ri home retire --to <Mac Mini's address>` in the laptop's `~/ri`, `ri connect` and `ri worker enroll` there.

## Main chats follow their agent until they run

Found on the first day after the switch (2026-09-30), on `bounce`, an agent that came over from the laptop. Its only folder was the MacBook's, and the MacBook didn't run agents yet. Opening it made its main chat, pinned to the MacBook (P3.4: pinned at creation). Trey set it up on the Mac Mini 26 seconds later, but the chat stayed on the MacBook: the message was refused ("MacBook hasn't reported claude"), New queued a stop for a device that never ran it, and going back to the chat from history brought it back, still on the MacBook. A new execution was refused the same way until the Mini had its folder.

- **A main chat runs where its agent lives, and is fixed there once it has run** (a native session, an agent reply, or a message that left the home's queue), since its history is on that device. Until then it has nothing to keep, so it follows the agent: on opening, and before each message (`followAgentUntilRun`, `src/lib/sessions/main-chat-device.ts`). Messages waiting for a device that runs agents stay, and are delivered when it connects. Ones waiting for a device that doesn't are withdrawn with the reason and Send again, and anything else queued there for the chat (that stop) is dropped.
- **A device that doesn't run agents says so, and how to turn it on,** wherever it comes up: the main chat's header ("doesn't run agents yet", not "not connected"), a waiting message, a refused start (with "Or set Bounce up on Mac Mini in its Setup tab" when the home has no folder for it), Run on and Continue here. It used to say what it hadn't reported.
- **Closing a chat withdraws what it still had waiting** (New, and closing a chat), so a device that connects later never runs a message in a chat that's gone.
- **An agent's worktree folder is only one the person chose.** Every agent used to store the default folder of the machine that made it, and the import brought the laptop's (`/Users/treyhuffine/ri/.work/worktrees/bounce`), a folder the Mini can't create. Workers always used their own. Now creating an agent stores none (each device uses its own Ri folder), the import doesn't bring one, moving the home clears them, and the Setup form says which device the field is for. The four agents the laptop brought (ballcoach-scraper, bounce, insiderfinance-fmp-rebuild, skilled.dev) were cleared in production through the app.
- **A refused message says why in the chat.** A send the home refused before anything took it (a device that doesn't run agents, a worktree that couldn't be made ready) was only logged, so the message sat there with no answer. It now leaves an error row with the reason, and a main chat on a device that doesn't run agents offers setting the agent up on the home. A turn that fails after its message was taken already says why, so nothing more is added (`onTaken`).
- **The `@`-picker lists a chat's linked folders where the chat runs.** On another device, that's their paths there, as the home records them from its last check, where they used to be the home's. Their files are on that device, so picking one mentions the folder at its path there instead of browsing the home's disk. Browsing a device's files from the picker would need a worker request for linked folders, which the spec keeps to defined operations (§5.2): not built.
- Not changed: a linked folder "for every agent" is still a choice in its dialog, off by default. `beamd-cli` is one because the version before homes made it so.

Tests: `main-chat-placement.test.ts` (the Bounce sequence, the refusal offering the home, a chat that has run staying, waiting messages kept for a device that runs agents, a closed chat's queue withdrawn), the messages route (a refusal shown, a failed turn not shown twice, a worktree that couldn't be made ready), the session reference folders route and `ranking.test.ts` (device paths, mention instead of browse), `import-records.test.ts` and `move.test.ts` (worktree folders), and the wording in `run-on`, `remote-start` and the P4 review tests.

## Devices

Computers became devices on 2026-09-29, before any home but the dev home had applied the build's schema. A phone and a laptop are both devices, and what says one runs agents is its worker key, which says so itself, not a table of its own.

- **One record for everything that reaches the home.** `devices` (was `computers`) holds the home's own machine, the computers that run agents, and the phones and browsers paired to it. Each has a name and a kind (computer, phone, tablet, service, other), a label that grants nothing. Every key belongs to a device (`api_keys.device_id`). Pairing makes the device with its first key (`pairDevice`), and a device can get another pairing link (`addDeviceKey`). `api_keys.device_type` is gone: what a thing is belongs to its device.
- **A key says what it's for.** `api_keys.role` is `sign_in` (a browser, the phone app or a CLI, acting as the owner) or `worker` (the key a device's worker runs agents with, which reaches only the worker routes). Only enrolling issues a worker key, and enrolling again revokes the earlier one first. A device runs agents when it's the home, or while it has an active worker key: that's derived, never stored twice. A partial unique index holds one active worker key per device. `worker_enrollments` is gone, and the grant that enrolled a worker is found from its `redeemed_by_api_key_id`. (A first cut kept a `devices.worker_key_id` pointer instead: correct, but a random id in a column only reads as "runs agents" if you know the convention.)
- **Workspace setups.** `agent_setups` is `workspace_setups`, without the file-era `config_revision` and the statuses nothing writes any more. The UI still calls a workspace an agent.
- **Every `*_computer_id` is `*_device_id`**, `computer_grants` is `device_grants`, and the home names its `host_device_id`.
- **One computer, one device.** A sign-in key moves to the device it's really on: when a computer pairs again and names the device it was (`register_device` with a remembered id), when a browser is linked with "This Mac", and when a computer enrolls (its CLI's own key joins the device it enrolled as, whichever device the code named). The device it leaves is removed once it has no key and no worker and isn't the home. A worker key stays with the device it was issued to, the home's own key never moves, and nothing moves onto the home's device.
- **Keys without a device are the home's own.** `ensureLocalToken` mints one before the home's identity exists at first start, and the migration leaves the home's old keys for it. `ensureHomeIdentity` gives them the home's device (`giveHostItsKeys`).
- **Settings, Devices** lists each device once: its kind, Home or Runs agents, This device, whether its worker is connected, and its keys (Ri's own, Worker, This browser), each revocable but the home's own. A device can be renamed, given a new pairing link, or removed (its keys stop, its worker's work is settled), except the home. `GET /api/devices` is that list: the old keys list and `/api/computers` are one. `/api/devices/:id` renames or removes, `/api/devices/:id/keys` makes a pairing link, `/api/devices/:id/keys/:keyId` revokes one key. "This device" comes from the home (the calling key's device), not the browser's storage, so a linked browser stays linked after its storage is cleared.
- **Names.** Ri actions `register_device`, `rename_device`, `list_devices`, `describe_device_harnesses`, `list_device_folders`, `set_workspace_folder`, `remove_workspace_setup` and `list_workspace_setups` (its rows carry `workspaceName`). CLI `worker grant --device` and `import-home --device`. The review route takes `?device=`. The `x-ri-api-key-type` request header is gone, since nothing read it.
- **Protocol 4.** Every wire field that named a computer names a device, so a worker on 3 is told to update.
- **Files on disk.** `machine.json`, `worker.json`, `connection.json` and `known-homes.json` written with `computerId` and `computerName` still read.

**Migrations.** The build's ten migrations (0002 to 0011) are one generated `0002`, since only the dev home had applied them. Its `api_keys` part is written by hand: each key paired before devices gets a device of its own (the key's id and name, the kind its type said, removed when the key was revoked), then the table is rebuilt with `device_id` and `role` and without `device_type`. A rebuild, since SQLite can't add a required column with no default to a table that has rows. Every existing key is a sign-in key, and the home's own (`host`) keys are left for its first start. The two other new columns that point at `devices` from existing tables (`chat_sessions`, `workspaces`) get the `ON DELETE set null` the schema asks for, which drizzle-kit leaves out when the table they point at is made in the same migration. Checked: a database migrated from 0000 matches one built straight from the schema, table by table (columns, foreign keys and their delete rules, indexes).

**The dev home** (`~/ri-homes`) was converted in place, twice, each time backed up first (`~/ri-backups/ri-homes-pre-devices-20260929T233034Z`, then `ri-homes-pre-key-role-20260930T004243Z`) and rehearsed on a copy. The first renamed and rebuilt its tables, gave each key a device, and replaced the ten old migration records with 0002's. The home's own key had been left on the stand-in laptop by an earlier test, and is the Mac Mini's now. The second moved it to the key roles: each key its enrollment issued is a `worker` key (the MacBook's active, three of the stand-in's revoked), the rest `sign_in`. After each, its schema matched a fresh database's exactly (columns, defaults, foreign keys and their delete rules, indexes, triggers), every row count was kept, and it started clean. Settings, Devices lists the Mac Mini (Home), the MacBook (Runs agents, with its worker and two sign-ins), the phone, and the two stand-ins, each once. Live: the stand-in laptop, whose `connection.json` still said `computerId`, enrolled as the device it already was, connected on protocol 4, answered the home's folder checks, and stopped when turned off. The MacBook's worker needs the new build to connect again.

**Rehearsed on a fresh copy of production** (6.1 GB, backed up while production was stopped), in the switch's order, and again after the key roles. The new migration took half a second on it: every row count kept, foreign keys clean, all 9 keys `sign_in`, and its 8 paired keys 8 devices of the types they were paired as (3 of them removed, their keys being revoked), with the home's own key left for its first start. The import then brought the same 245 chats, 213 executions and 461,917 messages in 41 seconds: every chat identical to the laptop's, every execution placed on the MacBook, the home's key on the Mac Mini, no key without a device, integrity ok. Notes in `~/ri-p5-rehearsal/devices-rehearsal-verify.txt`, and the copy deleted.

Found on the way, and fixed: in the switch's order (import, then the first start), the boot move that records each agent's folder on the Mini skipped every agent the laptop also has, because by then it had a folder on the MacBook. The Mini would have had no folder for 13 active agents. The import now does the boot move first, as a first start would, and a test holds the order. In the re-run only the 4 agents that live only on the laptop have no folder on the Mini. The earlier rehearsal started the copy before importing, which is why it didn't show there.

**Tests.** `src/lib/devices/devices.test.ts`: the migration's data step on a database built at 0001, the home's keys at first start, running agents and turning it off, enrolling again, the list with each key's role and the caller's device, the API (pair, rename, remove, a new pairing link, revoking one key but never the home's own), and one computer staying one device. The worker, transfer and route tests follow the model, and two regression tests that were pinned to the old intermediate migrations now run the new one over populated data.

## Pairing links work once

A pairing link used to hold the new device's permanent key (`<home>/#token=<key>`), so anyone who found the link later, in a message, a screenshot or browser history, could sign in with it until the device was removed. The device was also listed the moment the link was made, whether or not anything ever opened it. Now the link holds a code, `<home>/pair#pair=rg_…`, that works once, within 30 minutes. The device that opens it exchanges the code for a key of its own, which never appears in a link.

- **The code is a `device_grants` row** of kind `pair`, beside `enroll` and `associate`: a sha256 of the secret, the device it's for, `expires_at`, and when and by which key it was used. A link for a new device names it (`device_name`, and `device_kind` from migration `0063`) and creates it only when it's used. A link for a device already here (`device_id`) adds a key to it, unless it was removed in the meantime. Marking the grant used, creating the device and creating the key are one transaction (`redeemPairGrant`), so two browsers opening one link can't both get in.
- **Two public routes** take the code as their only credential, listed in `PAIRING_PUBLIC_PATHS` and let through by the proxy: `POST /api/devices/pair` exchanges it (201, then 410 `used` or `expired`, 400 `invalid`), and `POST /api/devices/pair/preview` says which Ri and which device it's for without using it. Both answer `no-store`, and neither ever returns a key that existed before. They run after the team and active-home checks, like `/api/workers/enroll`.
- **A link a computer can use also names the Home's key for sign-ins**, after a dot: `rg_….<fingerprint>` ([Between two computers](shared-home-browser.md#between-two-computers)). It's inside the code because an app from before it reads one value from the link and sends that back whole, so the two routes drop what's after the dot. A newer app keeps the fingerprint with its connection and sends the code alone. A phone's or a tablet's link has none.
- **The whole link is what gets shared.** Settings, `ri pair` and every place that takes one deal in the link, never the code alone: the desktop app and `ri connect` need the address anyway.
- **The key's id is the link's id.** The screen showing the link knows it was used when a device in the list has that key, so it can take the QR code down and say who signed in, with no polling endpoint of its own (`usePairingLink`, `device_updated`).
- **The link opens `/pair`, not the app.** The app's first requests would run before the exchange finished, and a refusal signs the browser out. The page takes the code out of the address before anything else, exchanges it once however many times React runs the effect (`redeemPairingCode`), then loads the app fresh. A browser that already holds a key asks whether Ri accepts it first, and if so only opens Ri, so trying a phone's link on the computer that made it doesn't use the link up or turn that browser into the phone. Pasting or scanning a link on the page is deliberate, so it's always exchanged.
- **A computer checks before it uses the link up.** The desktop app and `ri connect` read the preview first and refuse a link for another device (a phone, a tablet, the computer running Ri) while it still works. The desktop app also refuses another Ri than the one saved, a worker that has to stop, and kind `other`, which `ri connect` takes because `ri pair` makes it unless told the type. The exchange comes last. `ri connect` then asks for one more link for its own device and opens the browser with it, since the browser signs in apart from the CLI and the first link is spent.
- **Scripts and Shortcuts get a key.** Nothing there can open a link, so kind `service` returns the key itself, shown once (`takesKeyDirectly`). It can do what any signed-in device can, and the panel says so. `POST /api/devices` refuses fields it doesn't know, so a caller still sending the `expiresAt` that keys used to take gets a 400, not a key that never ends.
- **What still takes a key.** `#token=<key>` links keep working: older Homes make them, and `ri start` and the desktop app open this computer's own window with the Home's local key. That key stays on this computer. `ri start` and the server's startup log call it the link that opens Ri on this computer, never a pairing link, and point to `ri pair` for another device. A desktop app or CLI from before this change can't read the new link, so the panel and the guide say to update Ri there first.

A code whose answer is lost on the way back is spent, and the person makes a new link. Holding the key for a retry would mean storing it, which is what the hash avoids.

**Tests.** `src/lib/devices/pairing.test.ts` goes through the real proxy and routes. `pair-page.browser.test.ts` and `sign-in.browser.test.ts` run the two sign-in pages in Chromium. `desktop/connection-setup.test.ts` and `src/cli/commands/pairing.test.ts` check that a refused link is left unused.

## The standard case goes unsaid (after gate B)

Found in gate B on the phone: + made an execution on the Mac Mini with no way to choose, and every execution carried a device badge, the home's too. Trey's direction: standard cases with escape hatches, no repeated decisions, and the base case assumed.

- **A plain + asks nothing.** It starts on the agent's default, the home unless someone chose otherwise (already the rule, spec §3.3).
- **Only the exception is named.** An execution on the home shows no device; one away from it shows "MacBook", in the header and the rail (`locationLabel`, `away` by default). Its device stays in its details, and Continue here and Open code here, which lived in the chip, are in its … menu when there's no chip (`MoveActions`).
- **The escape hatch on the phone:** each agent's ⋯ menu has "New execution on…", which opens "New execution in Demo, on…" with each device that can take the work, the default marked, and Make default beside the others (`RunOnSheet`). Picking one starts that one execution there and changes nothing else. The same menu opens the agent's Files, Terminal and Setup. The desktop launcher's Run on control is the same hatch. (First built as holding +, then moved to the ⋯ menu at Trey's suggestion: a hold is invisible.)
- **One click back:** Settings, General, Devices switches to always naming the device (`lib/client/device-label-mode.ts`), as a reversible trial.

Spec §3.3 and the P3.1 line are amended to match. Tests: the label rule both ways. Live on the dev home: home work showed no badge and its … menu offered Continue here on the stand-in and Open code here, the stand-in's execution showed its name, and on a phone the agent's ⋯ menu opened the sheet and picking the stand-in started the execution there.

## P4 Reviewing locally and continuing elsewhere

Spec §8. Git carries the code: a move commits and pushes the work, and the destination checks out that exact commit. The execution, its chat and its task links stay the same. What changes is the device, the folder and the native session.

### Open code here (4.1)

- **From the location chip**, on a screen linked to a device other than the one the work runs on (the home's own browser counts as the home). Not on a phone, which follows the work rather than runs it.
- **The execution's latest published commit**, checked out detached in a folder of that device's own (`<work dir>/reviews/<agent>-<execution>`), by the home directly or by that device's worker (`review_checkout`). Labeled "Reviewing 3292e3f from Mac Mini here". The execution keeps running where it is.
- **Refresh** brings the newest published commit only while the checkout is clean. Edits are kept and never published to the execution's branch. The bar then offers the two ways on (§8.1): Continue here, which moves the execution into a clean worktree of its own, or a branch of the person's own, as the plain Git command to copy (`git switch -c <branch>-mine`).
- **Nothing published yet**: the error offers Commit and push on the source, the ordinary commit flow, which waits for a turn in flight rather than commit under it.
- **Continue there**, when that device already has a review checkout, says it stays as it is, apart from the work, and that nothing in it goes along.

### Continue here (4.2)

- **Offered from the location chip**: Continue here (the device this screen is on) and Continue on the home (from any screen). Each says why when it can't happen yet: not Git, already moving, not set up there, not connected, or the source away. The dialog says what goes: tracked changes always, new files only when chosen, local setup and secrets never.
- **One record and lock** (`execution_transfers`, one active row per execution). Its stages are the four a person sees: Preparing, Saving work, Setting up MacBook, Continuing.
  1. **Stop the source and confirm it.** At a worker, a `quiesce` command closes the chats' sessions (and their prompts), background tasks, the execution's terminals, its preview and scripts, and flushes its last events to the home. At home, the same through close, the terminal manager and the preview supervisor. A setup script still running refuses the move.
  2. **The conversation checkpoint**: the last event before the move.
  3. **The Git checkpoint**: tracked changes and the chosen new files committed (never `filesToCopy` or ignored files), pushed without force, and verified on the remote.
  4. **The destination** fetches and checks out that exact commit. It reuses the worktree it had for this execution when that fast-forwards, and refuses a divergent branch, one checked out elsewhere, or a dirty one, without touching it. Then its own local files and its setup script.
  5. **The handoff** (4.3).
  6. **Ownership changes in one transaction** (`continueOwnership`): the source's placement ends as transferred, the destination's opens at its generation, and the native sessions end as continued.
  7. **"Continued on MacBook"** once in the chat, then held messages delivered once.
- **Messages sent while it moves** are saved and held (`heldEventIds`), each saying so under it, and go once to wherever the work ends up.
- **Generations.** Each attempt targets its own: one past the source's, and past every earlier attempt from it. A device given a generation by an attempt that stopped lets go of it on its next heartbeat, and a let-go generation is never taken up again, so Try again never reuses one. While the destination prepares, its generation is reserved: its commands aren't stale, and its heartbeat isn't told to let go.

### The handoff (4.3)

- **A fresh native session** on the destination. Always the deterministic part: the task, the exact checkpoint and the files it took, the latest messages, the linked tasks and notes, where the earlier conversation is (`get_session_messages`), and that the destination's environment and tools are in its instructions (P2.7). A summary from the background harness on top when it can write one.
- **It rides the next message**, held or new, as a `<continuation>` preamble. No turn starts on its own because the work moved.
- **Native session history** is kept (`native_sessions`), and the destination's binding is recorded when its session starts.
- **The terminal** opens fresh in the destination's worktree: every terminal request goes to the current owner, and the source's shells were stopped.

### When a move stops (4.4)

- **Before the destination owns the work**, the source keeps it, stopped, its folder and branch as they were. Try again (the same choice of files, carrying held messages) or Resume on the source (which delivers held messages there).
- **After**, the destination has it, and Finish delivers what is still held.
- **Never both resumed.** Nothing is stashed, reset, force-pushed or deleted, and branches and source worktrees are kept after success too.
- **Held messages go only with Resume, Try again or the delivery where the work arrived.** Found in P4.5: opening a chat whose move had stopped ran a health check that re-fired the held message at the source.

### The controls follow the work (4.5)

- **Git** on the execution's worktree runs on the device that has it, as a `git` command carried out in order with its other work: push, pull base, the checkpoint, and archive's worktree removal. At home, directly.
- **GitHub** (the pull request, merge, auto-merge) needs only a clone: the agent's folder here, or through the worker where the agent lives only there (`github` request). While that device is away the PR chip says nothing and a merge says it's away.
- **Commit, Open PR and Resolve conflicts** read the diff where the worktree is, and send their prompt tied to its saved message, so it reaches the agent once wherever it runs and a move holds it. Restart, resync and interrupts were already placement-aware (P2.4).
- **Archive elsewhere** stops the work there, then removes its worktree there, refusing uncommitted work as at home. A device that's away does both when it's back, and leaves a worktree it then finds dirty as it is. **Reopen elsewhere** prepares the worktree there again on its branch.
- **While a move runs**, file changes, push, pull base, merge, auto-merge and archive answer 409 `moving` ("It's moving to MacBook. Try again once it has arrived there."), and the action bar gives way to the move's progress.
- **The action bar** reads the folder wherever the work is. Found in the live check: an execution on another device had no action bar at all.
- **Retired**: the takeover routes (`/api/sessions/:id/takeover`, `takeover-cancel`, `/api/takeover/:token/*`), `ri takeover` and `ri resume`, the takeover banner, button and modal, and the send gate. The `executions.takeover_*` columns stay, unused, until the next baseline squash, since SQLite can't drop a foreign-key column without rebuilding `executions`. The imported session's "Continue here" is a different flow and stays.

Found and fixed on the way, at home too:

- **The Push button failed on a branch never published.** A worktree starts from `origin/main` and tracks it, and a plain push refuses an upstream with another name. The first push now publishes the branch under its own name and tracks that (`src/lib/workspaces/branch-sync.ts`, here and on workers).
- **Pull base fetched `origin origin/main`**, the recorded base taken as a branch name. It fetches the base's branch from its own remote now.
- **A repository whose remote isn't on GitHub** answered 500 for its pull request and its PR list. One check serves both, and merge says it isn't on GitHub.

### The failure matrix (4.6)

| Spec P4.6 | Test (`continue.test.ts` unless named) |
| --- | --- |
| Unavailable source | won't start while the source is away, and changes nothing |
| Push rejection | stops at Saving work when the push is rejected: the source keeps the work, its held message, and resumes. `git-checkpoint.test.ts` |
| Untracked work | moves work from the home to the laptop, with its changes and the chosen file, and back. `git-checkpoint.test.ts` |
| Divergent and stale branches | stops at Setting up on a branch with commits of its own there, and goes through once that is fixed (on a fresh generation). `git-checkpoint.test.ts`: divergent, checked out elsewhere, dirty target, moved remote |
| Failed setup | stops at Setting up when the setup script fails there, keeping what it made |
| Changed references | won't move to a device whose setup is missing a reference |
| Before and after the ownership change | carries held messages into Try again; after the destination took the work, finishing delivers what is still held there and nothing at the source; stops when the destination drops while it sets up, and can be tried again |
| The P2 placement probe | `homes-p2-recheck-extra.test.ts`: an obsolete command streamed before a disconnect never runs |

Also: the controls on the laptop and at home, the GitHub path through a worker and while it's away, archive refusing and reopening, archive while away, the move guard (6 in `continue.test.ts`), the held message and a health re-fire, the retry generation, and the action bar's state (`use-execution-actions.test.ts`). Each new fix has a test that fails without it. Full suite: 2,732 passed.

### Decisions

- **Previews after a move.** A destination preview starts only once its setup is ready (§8.2). Ri doesn't start previews on a worker yet (P3.5b), so after a move there Preview says where it runs and takes a pasted URL, and after a move to the home the person starts it. Starting it there belongs with worker previews.
- **The handoff rides the next message** rather than starting a turn: an agent doesn't start working on its own because it moved.
- **Stale, not uncertain**, for a command streamed before a disconnect for a placement that has moved on: it is never resent.
- **A branch of one's own** is offered as the Git command rather than a Ri feature: Ri coordinates ordinary Git (§8.1).
- **Archive while away** is queued rather than refused, and never forces what it finds.

### Live check

On the dev home with the stand-in's worker, real Claude on both:

- **Continue here** from a browser linked to the stand-in: the dialog listed a changed file and two new ones, the move took `feature.ts` and left `scratch.txt`, and the card ran through its stages. A message typed mid-move said "Held while this moves to MacBook (stand-in)" and was answered on the stand-in from the handoff, naming the stand-in's worktree. "Continued on MacBook (stand-in)" once.
- **Continue on Mac Mini** from the stand-in's browser, after a change and a new file there: the home reused its worktree and got both, and `scratch.txt` was still there.
- **Open code here** on the stand-in for work at home: a detached checkout at 3292e3f in the stand-in's reviews folder, labeled. After an edit, Refresh kept it, the bar showed the edits, the branch command and Continue here, and that dialog said the review checkout stays apart.
- **A rejected push**: someone else pushed to the branch, and the move stopped at Saving work, forcing nothing, and the remote kept their commit. Reloading the chat didn't send the held message. Resume on Mac Mini sent it once, answered at home.
- **The controls on the stand-in**: Push from the action bar published a new branch there, Pull base brought main in, archive refused uncommitted work and then removed the worktree there, and reopen prepared it again on its branch at the saved commit.
- **Found and fixed**: the missing action bar, the location menu saying "isn't set up" while it loaded, the PR list's 500 for a repository not on GitHub, a push rejection naming "this device" to a browser on another one, and four copy slips (c9c2f29).

## P4 review fixes

A review of P4 at cbbd90c found eight reproducible failures in thirteen failing probes, six of them P1. All eight are fixed, and the probes are kept as regressions in `src/test/regressions/homes-p4-review.test.ts`. Two probes were adapted to go through the paths the app uses, their invariants kept: the archive race takes the lock with `startTransfer` rather than inserting the record, and the cold restart runs the startup's transfer recovery as well as the transcript sweep.

### What a checkpoint takes

- **Staged or changed local files were pushed.** The local-only rule filtered the new files offered, but the checkpoint then staged every tracked change and committed the whole index, so a staged `.env.local`, or a `filesToCopy` file already tracked and changed, went to the remote. Now only permitted paths are staged: a change to local setup or secrets stays uncommitted where it is, the dialog lists it as staying, and one already staged stops the checkpoint with nothing touched ("unstage it there").
- **A half-done merge was committed.** Staging a conflicted file marks it resolved, and the commit finished the merge with its markers. A merge, rebase, cherry-pick or revert in progress, or unresolved conflicts, now stop it with nothing touched, and the dialog says so before Continue is offered.
- **Try again refused its own chosen files.** A retry after the first attempt committed them found them tracked and called them invalid. A chosen file already tracked is accepted as it is.
- **Ignored files were overwritten.** Moving a reused destination worktree forward, or refreshing a review checkout, let Git replace an ignored local file the newer commit starts tracking. Incoming paths are checked against local files first: the destination stops ("move it aside there"), and the review stays as it was and says which files.
- Paths are passed to Git literally, from a file, so names like `[id].tsx` or `*.md` are those files, and no list is too long.

### The boundary around the source

- **A send, an archive or a new terminal could reach a source the move had stopped.** Each checked once at its start, and a move could start while it was still under way. Now every operation on an execution passes one boundary (`src/lib/transfer/moving.ts`) in the same tick as it starts, and is counted until it ends. File changes, push, pull base, merge, auto-merge, archive and new terminals are refused while the work moves, and a move doesn't start while one of them runs ("It's being archived right now"). A send is checked again at the moment it goes to the harness, held if a move started meanwhile, and started over for the new owner if the work changed hands. A move stops its source only once the sends already let through have reached it.
- **A message sent after a move stopped went to the source.** Only messages already held were kept back. Now a move that stopped holds new messages too, until Try again, Resume or Finish. The card has no Dismiss: it says what's held and that new messages wait.

### Recovery

- **A restart left a move under way forever**, holding messages, refusing changes, and offering nothing. At startup, before the sweep that re-fires unanswered messages, a move still under way stops where it was, with its messages: Try again or Resume before the destination owned the work, Finish after. Commands it queued that no device took yet are withdrawn. One a device took finishes there first, since a worker runs an execution's commands in order.
- **Two Resumes delivered a held message twice.** Resume and Finish now settle the move once, and a second click, another tab or Try again at the same moment finds it settled. Try again takes the held messages in the same transaction that supersedes the stopped move. Each held message is taken off the list by one delivery alone before it's sent, and the home's own harness is protected from the same message twice at once, as a worker's queue already was.
- Held messages now go one after another as each is accepted, not after each whole turn, so Resume answers at once (a harness that takes one message at a time still gets them turn by turn). A move settled before its held messages all went finishes delivering them after a restart, and nothing else sends them meanwhile.

### Tests

- The review's 15 probes, all passing. `coordination.test.ts` (8): the boundary both ways, draining admitted sends, a send prepared while the work changed hands built for the new owner's folder, new messages held until a stopped move is settled and a second Resume finding nothing, Resume answering before the held turns end, in order, Try again carrying held messages, and restart recovery withdrawing queued commands and finishing a settled delivery. `git-checkpoint.test.ts` (+4): a changed local file left uncommitted, the staged-secret and half-done-merge refusals said before anything is touched, pattern-like names taken literally and again on a retry, and a review kept when a local file is in the way. Each fix fails without it. Full suite: 2,759 passed.

### Live check

On the dev home with the stand-in's worker, from a browser linked to the stand-in: with `.env.local` staged at home, the Continue dialog said so and wouldn't continue. With someone else's push on the branch, the move stopped at Saving work, naming Mac Mini. A message typed then said "The move to MacBook (stand-in) stopped. Try again, or resume on Mac Mini." and nothing was sent, and the card had no Dismiss and said the message was held. Two Resume requests at once answered 200 and 409, and the held message was answered at home once.

A move the earlier code "resumed" was left marked stopped, so it showed as stopped again, holding new messages, until Resume. Only the dev home ran that code, so there is nothing to migrate.

### Re-check at c8473cd

A focused re-check confirmed the eight fixes and found three more, each with a probe, kept in `src/test/regressions/homes-p4-recheck.test.ts`.

- **A tracked file that became a folder took the folder along.** Staging the removed file by name added the folder in its place, everything in it included, secrets and files nobody chose. Each tracked change is now staged as it is on disk: one that's gone or became a folder is staged as removed, and what's in the folder goes only when chosen. Before committing, the index is checked against what may go, and anything else is taken back out and nothing is committed.
- **A held message that nothing took was lost.** It came off the list before it was sent, and when sending failed early (the model check, a harness that isn't there) the next went ahead, and its answer hid the missed one from the health check. Now a message stays held, first in line, until its harness or its device's queue has it. One that nothing took stops the delivery where it is, with the rest and any new messages behind it, and the card says why with Send them again. A restart tries it again.
- **A file becoming a folder, or the reverse, was taken for local data.** The overwrite check now counts only what the current commit doesn't track: a clean tracked file the commit replaces goes, and a folder the commit turns into a file is checked for local files inside it.

The held-message probe was adapted to the fix the review asked for (delivery stops at the message nothing took), where it had observed the next message going first. Its requirement is kept and Send them again is exercised. Tests: the three probes, plus a message sent while held ones go out joining the line with no move starting meanwhile, a stopped-short delivery tried again after a restart, and a folder becoming a file with and without local files in it. Full suite: 2,765 passed.

Live on the dev home with the stand-in's worker restarted on this code: a fresh execution went to the stand-in from its browser, with a message typed mid-move held and then answered there once from the handoff, and came back to Mac Mini with the stand-in's change and chosen new file, the home's unchosen file still in place.

### Final re-check at 3fb2d87

The Git fixes held. One delivery race remained, with a probe kept in `src/test/regressions/homes-p4-final-recheck.test.ts`: a message still being prepared by another dispatch was taken as accepted, so Resume took it off the held list, and when that preparation failed it reached no harness and had no retry left. A second dispatch of a message under way now waits for what became of that attempt: accepted, and it's accepted; failed, and it fails the same way, so the delivery keeps the message and offers Send them again; held, or the work changed hands, and it starts over (held again, or sent by the delivery). Only a harness or a device's queue taking a message counts as accepted, never a hold, and a dispatch that ends without anything taking it keeps the message. Tests: the review's four probes, plus the other two outcomes (the first attempt accepted, and the first attempt held). Full suite: 2,771 passed. Live on the dev home, a message to an execution at home and one on the stand-in were each answered once.

## P0.3 Records and the runner boundary

### Principles

- One authority per value (spec §2.3). The home owns identity, work and conversation. A device owns its paths and processes. The home keeps an observed index of what devices report and never edits a disconnected device's paths.
- Extend existing records. Executions, chats and chat events keep their ids and meaning, and gain placement.
- Schema per repository rules: shared timestamps, no policy defaults, state columns NOT NULL with the creator setting them. Ri has one user and isn't live, so migrations are written clean, and existing data moves through a rehearsed one-time step rather than compatibility shapes.

### Identity

**`home`**, exactly one row:

| Column | Notes |
| --- | --- |
| `id` | Stable home id, independent of any address |
| `kind` | `personal \| team`, a fact set at creation |
| `name` | Shown to devices and, later, to spaces |
| `host_device_id` | FK `devices.id`. The device whose in-process runner serves this home |

**This machine's identity** lives in `<config>/machine.json` (`{ version, homeId, deviceId }`, 0600). It is machine-local, so the backup leaves it out. At boot a home compares it with `home.host_device_id`:

- Both present and equal: normal.
- No home row (a new database, or one from before this build): create the host device and the home, writing `machine.json` first with the new ids so a crash between the two steps repeats the same ids.
- A home row but no matching `machine.json`: the database was restored or copied onto another machine. The home refuses to run as the authority until that root is explicitly selected (§10.3), which prevents two roots acting as one home. `dev-copy` gives a copy a new home id and host device, because a development copy is a different home.

**`devices`**, one row per enrolled machine, the host included:

| Column | Notes |
| --- | --- |
| `id`, timestamps | |
| `name` | Human name ("Mac Mini"), editable |
| `platform`, `hostname` | Reported. The hostname is display only and never identity (§3.3) |
| `status` | `active \| revoked`, set by the creator. `revoked_at` |
| `worker_protocol`, `worker_version` | Reported by a worker. Null for the in-process host |
| `harnesses` | JSON, reported: installed harnesses, versions, login state, models |
| `reported_state` | `awake \| asleep \| stopped`, as last reported. Availability is derived: asleep only when reported, unavailable when contact is older than the liveness window (§3.5) |
| `last_seen_at` | |
| `acked_event_seq` | Highest contiguous worker event position the home has stored |

Worker credentials are `api_keys` rows with `device_id` set (P2.2). Browser and phone keys stay as they are, and a viewing key never becomes a worker key.

### Setups

**`.ri.local.json`** in each source folder is the authority for that device's paths (spec §4.1). The worker keeps the list of registered files in its private config, and the home device does the same in its own.

**`workspace_setups`** is the home's observed index, one row per agent per device:

| Column | Notes |
| --- | --- |
| `workspace_id`, `device_id` | Unique together, both cascade |
| `source_path` | Absolute path on that device, as reported |
| `config_revision` | sha256 of the file as last observed. Edits made through the UI carry it and fail on a mismatch |
| `references` | JSON: each alias with its form (`path`, `agent`, `omitted`), resolved path and whether it exists |
| `status` | `ready \| missing_folder \| invalid_config \| wrong_home \| missing_reference`, as reported |
| `problem`, `reported_at` | |

Reference aliases, scope and descriptions stay in `reference_folders` at the home. Each device's physical mapping for an alias lives in its local files. `workspaces.cwd` and `worktree_root` become the host device's observed values during the move to setups, and are dropped once nothing reads them (P1.5).

### Placement

**`execution_placements`**, the history of where an execution runs:

| Column | Notes |
| --- | --- |
| `execution_id`, `device_id` | |
| `generation` | 1 for the first placement, then one more per continuation. Unique per execution |
| `worktree_path` | On that device. Moves here from `executions.worktree_path` |
| `checkpoint_sha` | The Git commit the placement started from (continuation) |
| `start_reason` | `created \| adopted \| continued` |
| `ended_at`, `end_reason` | `transferred` in this release |

A partial unique index allows one open placement per execution. The open placement is the owner, and its generation is the ownership generation every command carries.

**`native_sessions`**, the history of harness sessions behind a chat: `chat_session_id`, `device_id`, `placement_id` (execution chats), `harness`, `native_session_id`, `native_path` (a path on that device), `started_at`, `ended_at`, `end_reason`. `chat_sessions.external_session_id` stays the current binding. The history keeps old bindings when a continuation starts a fresh session (§5.1).

**Chats without an execution** run where `chat_sessions.device_id` says. Null means the home's own device, which is right for the app's main chat, content chats and scheduled coordinator fires, because they belong to the home wherever it is. An agent main chat fixed to another device has it set (§7).

### Commands

**`worker_commands`**, persisted before delivery (§5.4):

| Column | Notes |
| --- | --- |
| `id` | Stable command id, the deduplication key |
| `device_id` | Target |
| `seq` | Per device, set when the command is first streamed. Null while queued, and for a command cancelled or found stale before streaming |
| `execution_id`, `chat_session_id` | Target, when execution-scoped |
| `generation` | The target's ownership generation when queued. A command from an older generation is rejected |
| `kind` | `send_message`, `interrupt`, `stop`, `stop_task`, `answer_pending_input`, `prepare`, `run_script`, `write_setup`, `git` |
| `payload`, `actor` | JSON. The actor comes from credentials, never from the caller's claim |
| `state` | `queued \| sent \| delivered \| failed \| cancelled \| uncertain \| stale` |
| `attempts`, `sent_at`, `delivered_at`, `finished_at`, `result`, `error` | |

A user message is one transaction: the `chat_events` row, plus a `send_message` command whose payload names that event. The saved, waiting, delivered, failed and uncertain states in the UI (P3.2) read from the command. The home's own runner uses the same records and delivers at once, so every placement behaves the same way.

Reads are not persisted: tree, file, diff, status, diff stats, folder discovery and history listing. They are request and response over the worker connection with a timeout.

### Events from a worker

- A worker mints each `chat_events.id` (UUIDv7) when it parses the event, so a replay inserts nothing new.
- Cumulative provider parts carry a revision (`chat_events.part_revision`). The home replaces a part only with a newer revision, so a late replay cannot overwrite newer text.
- The worker writes every event and signal to a local journal before sending, with a position per device. The home stores them in order and acknowledges the highest contiguous position (`devices.acked_event_seq`). On reconnect the worker replays from there.

### The runner boundary

Today `ensureHarnessSession` and `dispatch` mix two jobs. The split:

**The home prepares a session spec**, a plain serializable description: harness, permission mode and its provider config, model, variant and effort, the coordinator, integration and browser servers (with home URLs and credentials suited to where the session runs), agent instructions, reference aliases and descriptions, the session credential, the chat's current native session id, and any first-turn brief. Everything that needs the database is resolved here.

**The runner turns a spec into a running harness** on its device. It has no database access:

```ts
interface ExecutionRunner {
  readonly deviceId: string;
  describeHarnesses(): Promise<HarnessReport[]>;           // runtime, capabilities, models on this device
  prepare(req: PrepareRequest): Promise<PrepareResult>;    // worktree on the branch, files to copy, setup script (journaled apart)
  send(req: SendRequest): Promise<DeliveryAck>;            // spawn or resume, then inject; acks delivery, not turn end
  interrupt(chatSessionId: string): Promise<void>;
  stopTask(chatSessionId: string, taskId: string): Promise<void>;
  stop(req: StopRequest): Promise<StopReport>;             // harness, background tasks, owned processes; confirmed
  answerPendingInput(req: AnswerRequest): Promise<AnswerResult>;
  read(req: ReadRequest): Promise<ReadResult>;             // execution-scoped tree, file, diff, status, stats
}
```

**Everything the runner learns flows back through one sink**: chat events (insert and cumulative replace, the existing `EventWriter`), plus signals for turn start and end, turn result, background tasks, pending input raised and resolved, native session id captured, and command inventory. On the home, the sink writes the database, publishes to the realtime bus and notifies, as today. On a worker, it writes the journal and posts to the home.

**Run bookkeeping becomes event driven.** `dispatch` awaits a whole turn and then marks the run complete. A home cannot hold that promise across a worker disconnect, so run completion, failure, cost and notifications react to the turn-result signal, for every placement.

**Home only:** runs, budget, notifications, saved model defaults, unread and activity, labels, the scheduler, triggers, deck, Ri actions, search and embeddings.

**Runner only:** agentex sessions, harness discovery, pending-input resolvers and turn state held in memory, worktrees, Git and files, setup scripts, previews and terminals, and reading native transcripts, including reconcile after a crash.

**Live state.** Running flags, background tasks and pending prompts live with the runner. The home keeps a mirror of each worker's reported state and marks it unknown when contact is lost. Rail, runtime status, stream seeding and oversight actions read one facade over the local state and those mirrors.

## P0.4 Execution entry points

Every current path that starts, messages, controls or reads an execution, and the boundary each goes through. File references are at `200fb36`.

| Group | Entry points | Goes through |
| --- | --- | --- |
| Send a message | messages route; commit, PR, resolve-conflicts and help-with-error routes; scheduler `dispatchRun` and coalesce; health orphan redispatch; webhook triggers; `start_execution` and `send_session_message` (already over HTTP) | Persist the command, then route to the owner's `runner.send` |
| Control | interrupt; stop background task; restart; resync; `stop-agent`; session and agent archive; close chat; main chat retire; the `recycle*` family; run cancel; heartbeat quiet settle | `runner.interrupt`, `runner.stopTask`, `runner.stop` |
| Pending input | pending-input list and answer routes; `get_pending_input`, `answer_pending_input`; rail pending snapshot | `runner.answerPendingInput`, bound to request id, chat and generation. Listing reads the live-state facade |
| Preparation | `dispatchExecutionSession` provisioning; `ensureWorktreeReady`; retry setup; retry setup script; continue; take-over-import | `runner.prepare` |
| Execution reads | tree; file GET; diff; status; diff stats (one and bulk); WIP detect; the diffs the commit and PR routes read | `runner.read` |
| Execution writes and Git | push; pull base; merge; auto-merge; file PUT, DELETE, create, rename, resolve-conflict; dir; WIP copy and move; takeover | Owner-routed commands. Retire takeover (P4.5) |
| Terminals | execution terminals, agent-folder terminals | Run on the owner device in its resolved folder. P3.5 must expose Home and worker terminals through authenticated owner routing to personal viewing surfaces, per [spec §5.6](homes-spec.md#56-in-app-terminals-and-cli-location). This is a build requirement, not a shipped worker capability |
| Other owner-device surfaces | previews, open in editor | Safe preview access with an honest unavailable state where unsupported, and local editor opening through the companion (P3.5) |
| Live state | runtime status; stream seed; history running flags; slash command inventory; rail; pending list; run observe | The live-state facade |
| Boot and background | cold-start reconcile; 60 s health sweep; orphaned setup scripts; orphaned previews; preview idle eviction; scheduler | Runner work for the home's own sessions. A worker reconciles its own. Scheduling stays home only |
| Agent folder operations | agent tree and file; branches; base status; agent pull base; GitHub lists; detect stack; `create_workspace` detection; `list_skills`; reference folder resolution; harness discovery and one-shot calls keyed by folder | Resolved per device through that device's setup |

### Paths that already break "the process serving the UI owns the execution"

Found while mapping. Each is fixed where its phase lands.

1. `ri trigger run`, `ri agent run_trigger`, `ri run cancel` and `ri agent cancel_run` run `dispatchRun` or `abort` inside the short-lived CLI process (`src/cli/commands/trigger.ts:149,287`, `registry.ts:2275,2335`). The server can't see, stop or answer that harness, and cancel does nothing there. Route them through the server (P2.4). Fixed in P2.4.
2. `archive_workspace` (`registry.ts:1468`) archives in the database only. The REST route also kills terminals and closes sessions (P2.4). Fixed in P2.4.
3. The takeover block exists only in the messages route. Commit, PR, resolve-conflicts, help-with-error, the scheduler, coalesce and health redispatch still dispatch. Owner routing replaces it (P2.4, P4.5). Fixed in P2.4.
4. The event seam is partial. Reconcile replays, Codex replay, user messages, run rows and every live-state publish bypass `EventWriter` (P2.1). Fixed in P2.1: every replay path writes through a writer, and live state publishes only from the home sink. User messages and run rows are the home's own records.
5. Coordinator, integration and browser server URLs for harness sessions are `http://localhost:<port>` with the local bearer token (`harness-surface.ts:623,646,670`), so a harness can only run beside the server today (P2.7). Fixed in P2.7: a session elsewhere gets them at its worker's address for the home, with a session token.
6. Preview uses `worktreePath ?? workspace.cwd` (`preview/service.ts:117`), so it can start in the source checkout while a worktree is still being prepared (P3.5).
7. A quiet heartbeat archives its chat without closing the harness (`heartbeat/quiet.ts:40`), and handles have no idle timeout (P2.1). Fixed in P2.1.
8. Interrupt leaves pending prompts registered. Only close rejects them (`adapter.ts:815,872`) (P2.4). Fixed in P2.4.

Other facts that shape the work:

- Migrations are read from `process.cwd()/drizzle`, so the CLI only works from the repository root.
- The realtime bus is in-process, so a CLI write publishes nothing. Live paths already go through the server.
- Session credentials are HMACs keyed by the home's local token. A home must sign credentials for sessions it sends to a worker, because the worker never holds that token.
- `ensureLocalToken` mints a new host key when the database lacks one, so a restored database without its config quietly gets new credentials.

### Upstream fixes

- `@agentex/workspace` 0.0.4 resolved `git rev-parse --git-path` output against the process's working directory instead of the repository. A server or worker started outside the checkout it opened read another repository's metadata, or failed with `ENOTDIR` from a linked worktree. That broke agent folder views in a dev home run from a worktree, and 8 existing tests. It was patched here first, then fixed upstream in 0.0.5, which Ri now uses, and the patch is gone. 0.0.5 also stores base metadata per worktree: 0.0.4 shared one file across all worktrees of a repository, so a new sibling worktree overwrote an older one's base. Worktrees made before 0.0.5 fall back to the old file.

## One harness per chat

The worker has stopped the harnesses a crashed predecessor left since P2.8. The home's own runner never did. Its harnesses are children of the server, driven over pipes, and the server doesn't close them when it stops: the service stops it with a SIGTERM to its pid, and a crash closes nothing. (Ctrl-C on a foreground `ri start` signals the whole process group, harnesses included, which is why this rarely showed.) So each harness it held worked on unseen, and the chat's next message started a second one on the same native session beside it. The same happened inside one server when it dropped a handle whose process lived on: a recycle whose close failed, or a health check that judged a live handle dead.

Found by running real Claude the way agentex does (`--print` with stream-json input) and killing its parent mid tool call:

- The orphan didn't stop at the tool call it was on. It finished it, ran the next one, wrote its final reply, and only then exited, about 25 seconds later. The P2 live note above (one tool call at most) no longer holds.
- Everything it did reached its transcript, so reconcile can mirror the text. Not the rest: the transcript has no end-of-turn record, so no run completion, cost or notification, and the 60 s sweep only visits chats the server knows are running, which after a restart is none.
- A second `claude --resume` started on the session while the orphan ran wrote a synthetic "Tool call interrupted" result for the orphan's running tool call and answered as if it never ran. The orphan then finished it and wrote the real result for the same call, so the transcript forked into two branches from one tool call.
- Codex is different: `codex app-server` exits within half a second of losing its server, and in the live check the command it had started didn't finish. OpenCode and Cursor weren't tried.

### What changed

`src/lib/runner/harness-processes.ts`, used by the runner wherever it runs:

- **Recorded at spawn.** Each harness is written down by chat in `<work>/harness-processes.json` when its session starts, before the first message reaches it: its pid, start time and command line, and the same for the process that started it (its owner). A harness that runs a process per turn (Cursor) records each through agentex's `onLifecycle`. A clean close removes the entry.
- **Checked at spawn.** Starting a chat's session first stops any recorded harness for that chat that is still running: one a previous server left, or one of this server's own it lost track of. It refuses to start (`already_running`) when the harness belongs to another live process, or when it won't stop, so a chat never has two.
- **Swept at startup.** The home's `register()` stops every recorded harness whose owner is gone before anything can send, so an orphan doesn't work on for a chat nobody writes to again. A worker runs the same sweep after its own P2.8 cleanup, which prunes the record.
- **Signalled at exit.** The home SIGTERMs its own harnesses from an `exit` handler, which runs for the shutdown handlers' `process.exit` and for a crash on an uncaught error. SIGKILL runs nothing, which the next startup covers. Claude takes its running tool down with it on SIGTERM (checked live), so the harness is the only process to signal.
- Every signal follows the worker's rule: only a recorded process, only while it's still that process by start time and command line, checked right before each signal. Nothing unrecorded is touched.

Not covered: OpenCode sessions share one `opencode serve` process that agentex manages, which no session handle exposes. A harness orphaned between its spawn and its record is missed, the safe way to be wrong. The pid comes from the session's `proc`, an agentex internal, under the same TODO as `isHarnessSessionAlive`: `AgentSession` should expose its process.

This is the floor, not survival. A turn under way when the server stops is still cut off, as documented. Keeping it running through a server restart needs the harness held by a process that outlives the server, as a connected device's worker already is.

### Tests and live checks

- `src/lib/runner/harness-processes.test.ts` (10), real processes: recording and replacing and forgetting by chat and pid, the startup sweep (a gone owner's harness stopped, a live owner's and a reused pid left alone, exited entries dropped), the spawn check (a leftover for that chat only, one of its own it lost, refusal beside a live owner's, SIGKILL for one that ignores SIGTERM), and the exit signal (its own only, never a reused pid).
- `src/lib/executor/one-harness-per-chat.test.ts` (6), through the real `dispatch` with the fake harness running real stand-in processes (`withProcess`): recorded before the first message, the previous server's harness stopped before the next message's session starts (and not running during its turn), the startup sweep, a handle dropped while its process lived, refusal beside another live owner, and a clean close forgetting it. Three of these fail without the spawn check.
- Live, real Claude through agentex: a stand-in server recorded the harness, its identity still matched mid-turn, the server was SIGKILLed mid tool call, the orphan and its command kept running under launchd, and the next server's startup sweep stopped both. The same with real Codex: its identity held through the turn, and it had already exited by the time the sweep ran.


## P6.0 Where a team meets the personal build

Recorded 2026-10-09 on `ai-task-manager/teams` from main `76ad1885`, before any team code, by reading the code. The spec (§9.1) says a team reuses the existing identity, server, auth, CRUD and UI. These are the places that reuse has to change, and what each did for a personal home.

| Point | What it did | Code |
| --- | --- | --- |
| Desktop welcome | Two buttons, Start a new Ri (writes `.config/desktop-role.json`) and Connect to an existing remote Ri, then a pairing-link form with the unchecked Run agents on this computer. One `BrowserWindow` in one cookie partition, `persist:ri-desktop-demo`, for the local and the remote viewer alike | `desktop/companion-page.ts`, `desktop/main.ts` |
| Desktop connection | Verifies `GET /api/home` answers `kind: 'personal'` and that the pairing key's device is a computer, then writes `connection.json` | `desktop/connection-setup.ts` |
| Role before the database | A root is `home` (a database), `connected` (a connection record) or `fresh`. The service serves a home for `home`, or `first-run` with the desktop's Home choice. `home.kind` (`personal \| team`) existed, but nothing ever wrote `team` or read the kind | `src/lib/config/role.ts`, `src/lib/service/role.ts`, `src/lib/home/identity.ts` |
| Server start | After identity, every step is personal: local app runtimes, the harness orphan sweep, folder records, the markdown mirror, transfer recovery, the reconcile sweep and 60 s health sweep (both can send to a harness), the notifier, previews, the calendar seam, the morning deck, stream triage and heartbeat triggers, and the scheduler. Opening the database seeds `MEMORY.md`, `USER.md`, `SOUL.md` and `AGENTS.md` | `instrumentation.ts`, `src/lib/config/paths.ts` |
| `ri start` | Installs skills, runs the setup wizard, runs doctor (harness checks) and voice, and prints a pairing link | `src/cli/commands/start.ts` |
| First page load | The dashboard makes the main chat (probing harness models), the onboarding conversation (a real model request to verify a harness, history discovery), today's deck (generated by model calls when missing), Claude sign-in polling (spawns `claude auth status`), local apps and the rail feed. The root layout polls `service.list`. Opening a task or note starts its document chat, a harness session | `src/components/dashboard/dashboard.tsx`, `src/app/layout.tsx`, task/note slideouts |
| Auth | Every non-worker key is the owner (`viewer`), with one tRPC procedure type. The WebSocket repeats the proxy's checks. The session cookie `ri_session` is one name for every Ri on a host, and browsers don't separate cookies by port. Pages aren't authenticated on the server: `PairingBootstrap` sends a browser without a key to `/pair` | `src/proxy.ts`, `src/lib/trpc/init.ts`, `src/lib/trpc/ws-auth.ts`, `src/lib/auth/session.ts` |
| Shared queries | Tasks, notes and Areas through tRPC (`tasks.*`, `notes.*`, `areas.*`) over the query layer. History records `human \| ai \| system` and a chat, never a person. No assignee. No content revision: the last write wins. Keyword search needs no key, and every write embeds in the background when `OPENAI_API_KEY` is set | `src/lib/trpc/router.ts`, `src/lib/db/queries.ts`, `src/lib/embeddings/` |
| Navigation | The rail's home row, verbs, places, list and a fixed footer (Settings, Connect accounts). The phone's tab bar and More | `docs/rail.md`, `src/components/workspaces/rail-*.tsx`, `src/components/mobile/` |

Not reused: the old `/welcome` wizard stays a redirect, there is no second task store, and the kind column alone is not the boundary.

## P6.1 and P6.3 The team boundary, as built

### A team from the first start

- **The mark.** The trusted creation flow writes `<config>/team.json` (`src/lib/home/team-intent.ts`) into a fresh root before anything starts there: a private file with the creation's id and the team's first name, no credential. It refuses a root that holds a database, a connection, a retired home or a personal Home choice, and the same creation id finds the same mark again. It stays for the life of the root.
- **The identity.** With the mark, `resolveHomeIdentity` makes the home as `team` with the mark's name, never a personal home patched later.
- **One answer to "is this a team?".** `src/lib/home/authority.ts`: the home row decides once it exists, the mark before that, and a mark beside a personal home is refused (`AuthorityConflictError`, a 503 from the proxy), never guessed at. `assertPersonalCapability(name)` is the one check every personal capability makes.
- **The start.** `instrumentation.ts` resolves identity first, and a team calls `startTeamSpace()` (its reachable address, if its host keeps one open) and returns before any personal step. The database open seeds no persona, memory or coordinator brief in a team root, and the mirror is off there. `ri start` in a team skips skills, the wizard, doctor and voice, and prints the team's address, never a pairing link. A team root refuses personal CLI commands (`ri agent`, `ri trigger`, `ri pair`...), and `ri team create | setup-link | status` look after it. The service starts a fresh root's server when it's marked as a team, as it does for the desktop's Home choice.
- **One-command CLI setup.** `ri team create --root <new folder>` declares the team, starts its background service and opens the owner setup link. The browser asks for the team and owner names. The older `--name` option remains accepted for compatibility, but is absent from normal help and setup instructions. Ownership persists in the team database, independently of the browser sign-in. Local certificate trust is offered within the command with explicit consent. Retrying reuses the same declaration and service, and an already owned team opens normally. `--no-open` prints the link without touching browser trust, `--no-start` retains provisioning alone, and `--trust-local` explicitly permits trust installation. The explicit root is selected before environment and activity hooks, so creating a separate team does not write into the personal Home. The service owns migrations, including on retry against an older running service. Automated verification covers the compiled command, real HTTPS owner admission, retry without a second owner or controller, and unchanged personal-root files. Human gates below remain separate.

- **Provider-neutral owner setup.** Finishing the owner form offers a team prefix based on the display name, with a choice to decide later. Saving it only records a local name preference, without contacting Beamd, reserving an address or enabling reconnect. Settings presents **Use an HTTPS address** and **Use Beamd** equally, with neither preselected. Beamd starts with the saved prefix and obtains the full account/domain suffix from the service. Existing remote configurations cannot be changed through stale prefix-only setup. A replacement Beamd address is opened and verified against this team before the name, URL and reconnect preference are saved together. The previous tunnel stays alive for current viewers. Only the selected address is maintained on later starts. Custom addresses disable Beamd reconnect. Sharing controls suppress local or unverifiable links and guide the owner to address settings instead. Browser, domain and real tRPC tests cover saving or skipping the prefix without opening a tunnel, method selection, authorization, failed changes and both kinds of remote links.

### Members, the host, and getting in

- **Records** (migration `0011_team_spaces`, additive): `members` (name, `owner | member`, `active | removed`, the creation that made an owner), `team_grants` (`setup | invite | sign_in`, hash only, expiry, use, withdrawal), `api_keys.member_id`. Policy columns have no defaults. The four references to `members` added to existing tables (`api_keys.member_id`, `tasks.assignee_member_id`, and the `actor_member_id` of `entity_versions` and `task_status_changes`) carry no delete rule. Members are marked removed, never deleted, and deleting one who has history is refused, so who did what is never quietly erased. That also keeps the migration exactly drizzle-kit's output: its SQLite `ALTER TABLE ... ADD` drops a delete rule, which earlier migrations restored by hand. `src/lib/db/schema-conformance.test.ts` builds a database from every migration and checks every table, column, NOT NULL and foreign key with its delete rule against `schema.ts`.
- **Two callers, nothing else.** In a team the proxy has its own branch (`teamProxy`): a member's sign-in key (an active key of an active member) reaches `/api/trpc`, `/api/attachments` and the team's own routes, and acts as that member (`scope: 'member'`, with the member and role forwarded). The host's own key (`localToken`) reaches only `/api/team/host/*` and the service, and is never a member. Any other key is refused, every personal route answers 404, and a session token never works. The WebSocket gets the same rule, re-checked every second, so a removed member's open connection closes.
- **Its own cookie.** A team's session cookie is `ri_team_<last 12 of its id>`, so a team and a personal Ri on one computer never sign each other out, and only a member's key gets one.
- **Procedures.** `viewerProcedure` still takes only a personal owner's key, so every personal procedure refuses a member. `sharedProcedure` (tasks, notes, Areas, history, restore, search) takes the owner at home and a member in a team. `memberProcedure` and `ownerProcedure` serve `team.*`.
- **Getting in.** Each grant is its own credential on `/api/team/public/*`, and its secret rides in the link's fragment (`/join#invite=`, `#sign-in=`, `#setup=`), which browsers never send to a server. An invitation (owner only, 7 days, withdrawable) admits one new member. A sign-in link (15 minutes) signs an existing member in on another client as the same member. A setup link (made by `ri team setup-link` or `POST /api/team/host/setup-link` with the host's key) names a provisioned team and makes its owner, only once and only while it has none. The desktop's local creation makes the first owner with the host's key, retry-safe by its creation id. A preview names the team only for a grant that exists, so a guess learns nothing, and a bare address says only that it's a team.
- **Leaving.** Removing a member revokes every sign-in they have and withdraws their unused sign-in links, at once. The last owner can't be removed. A member signs out on one client without touching the others.

### Shared work acts as the member

`src/lib/team/shared-work.ts` over the ordinary procedures:

- **Attribution.** Every version (`entity_versions.actor_member_id`) and status change (`task_status_changes.actor_member_id`) names the member, with `source` saying whether it was them or their agent. A team's task or note starts its history with a "Created" version naming who made it. A restore names who asked.
- **Shared fields only** (§9.4). A team task keeps title, description, body, outcome, team Area, assignee, hard deadline and attachments. Energy, effort, snooze, reminders, private context, subtasks and agent links are each person's own and are refused on a team record. Only active members can be assigned. Viewing a task marks nothing on the shared record. Members archive, and only the owner deletes.
- **Body revisions** (P6.4's server half). `tasks.body_revision` and `notes.body_revision` count real body changes. A write names the revision it edited and is checked in the same statement, so of two writers from the same revision exactly one passes, and the other is refused with the current body and revision. In a team a body write must name one. `updateTask` and `updateNote` are the only body writers, and they bump it in the statement that changes the body. A trigger doing it for other writers was tried and dropped: a second `UPDATE` of the same row from an `AFTER` trigger runs before the full-text index's own trigger and corrupts the external-content index.

### No AI, at the boundary

With the team resolved before startup, and refused again where each capability runs, whatever calls it: one-shot model calls (`runHarnessText`/`runHarnessJson`), embeddings (`upsertEmbedding` skips, `generateEmbedding` refuses, search is keyword only, an ambient `OPENAI_API_KEY` included), agent dispatch, scheduled runs and the scheduler, harness discovery and model catalogs, chat import discovery and sync, the deck, speech to text, and local app runtimes (start, resume and schedules).

### Tests

- `src/lib/home/team-intent.test.ts` (6): the mark on a fresh root, retry, refusal everywhere else, and a mark that can't be trusted.
- `src/lib/team/team.test.ts` (19), through the real proxy, routes and tRPC wire format: a team from its first start, the first owner made once, the host's key kept to administration, every personal procedure and route refused to a member, the team's own cookie, joining once with an invitation, expired, withdrawn and guessed invitations, owner-only invitations, signing in elsewhere as the same member and signing out on one device, removal everywhere at once and never the last owner, setup only with the operator's link and only once, attribution on create, edit and status change, shared fields and assignment, stale body writes refused with the current text, archive versus delete, keyword-only search, no model call or personal work with an ambient key, forged actors, the team's Areas, and its files.
- `src/lib/team/startup.test.ts` (2): the real `register()` on a team root seeds no triggers, persona, memory, brief or mirror and leaves the scheduler refusing, and touches no harness or chat history with API keys, signed-in harnesses and a session on disk all present. A personal home starts as before and finds them.
- `src/lib/team/claim-race.test.ts` (3): claims raced from separate processes on one database.

## P6.2 and P6.4 The team's own app and the desktop, as built

### In a browser or on a phone

- **Only the team's document.** The root layout and page decide per request (`isTeamPage()`, `src/lib/team/page-authority.ts`), so a team mounts `TeamRoot` and never the dashboard, `PairingBootstrap`, desktop chrome, Quick Capture, banners or the lifecycle guard. Nothing personal is mounted and then hidden. `<html data-ri-authority="team">` marks it, and only `/` and `/join` exist there.
- **`/join`** reads its grant from the fragment. An invitation names the team first, then asks Your name, then Join team. A sign-in link signs an existing member in. A setup link shows Team name / Your name and names the host. Reopening a used invitation while signed in returns to the team. Expired, used, withdrawn and unknown links say so and point to the owner. An unreachable team keeps the link and offers Retry.
- **The shell** (`src/components/team/`): Task Board (the personal Kanban with explicit team props: no agents, Assigned to me, the Area filter, assignee avatars), Notes, keyword Search and Settings. On a phone, a top bar and tab bar. A new team shows one card: New task, New note, Invite people.
- **A task or note** opens in a side sheet that says **Shared with <team>**, with assignee, team Area, deadline, history that names who did what and offers restore, archive for everyone and delete for the owner.
- **Files.** An image dropped or pasted into a shared body uploads to the team and rides with the next revision-checked save, so the body's attachment record keeps its name and type. Only the team's members read its files.
- **Areas.** Any member makes one from **New area…** in the Area picker on shared work, and renames, archives or restores it in Settings. A team's Area keeps name, description, emoji, notes, status, order and attachments, never private context. It organizes the board and notes for everyone and grants or hides nothing.
- **Settings.** The owner renames the team, sees where it's hosted, invites and withdraws invitations, removes people and sets the address (Beamd or an owner-supplied HTTPS address). A team's Beamd address is named after the team's first name and its creation (`ri-family-9f3a`), so it shares a Beamd account with the personal Ri without asking for its address, and a rename never moves it. A configured name still wins. Everyone sets their name, sees and ends their sign-ins, makes a 15-minute link to sign in on another device, and signs out.

### Shared bodies (P6.4)

- `SharedBodySaver` (`src/lib/team/shared-body.ts`) keeps one write in flight, each against the revision it edited, in order. The text waits in a draft (`ri:shared-draft:v1:<team>:<member>:<kind>:<id>`) until the team has it, so a reload, crash or closed window offers it again. Offline writes retry from 2 s up to 60 s.
- A conflict keeps the person's text and shows Compare, Use theirs and Keep mine. Keep mine writes against the revision they now have. The open editor is replaced only when they choose theirs, so it never changes under someone typing. Leaving with unsaved text asks first, in a browser and in a desktop team window.
- No presence, locks or live co-editing. History is the existing `entity_versions`, now naming the member.
- **Agent actions.** A team has no agent surface: its members and the host's key can't reach the coordinator, MCP or any personal route (tested). So the revision-checked path above is the only way to write a team's body. P7.3 brings personal agents and the personal view of shared work under the same checks.

### The desktop

- **Welcome.** **Start a new Ri** and **Connect to Ri**, with **Create a team** as a quiet text action. Connect to Ri labels its field **Ri link** and checks a pasted link through the trusted helper (`inspect-link`) before anything is saved, then names the destination: **Pairing link for My Ri, on Mac Mini**, **Invitation to join Acme**, **Sign-in link for Acme, as Maya**, or why it can't be used. **Run agents on this computer** appears only for a link verified as personal. A computer whose personal Ri can't change there (it holds the Home) gets the same form as **Join a team**, and a pairing link pasted into it is explained and never used.
- **Create a team.** Team name, Your name, **Hosted on this computer** and **Keep this computer awake and online so your team can use Ri.**, with folder and port under Advanced and **Host on another computer** as help. `desktop/team-flow.ts` saves the creation in `teams.json` before anything runs. That file is 0600 and lives in the desktop's state folder, never in a Ri root. The helper then writes the mark into a new root (`<state>/teams/<name>`) and makes the owner with that root's host key (retry-safe by the creation id). The flow starts the root's own service (`ensureServiceStatus`) and opens the team. An interrupted creation offers **Finish creating it** or Cancel. A team that was made but whose service didn't start is kept, to open again.
- **Team windows** (`desktop/team-window.ts`). Each team gets its own cookie and storage partition, a sandboxed page with no preload or bridge, navigation kept to its origin (other links go to the browser), and, when hosted here, trust in its own pinned certificate only. It has a standard title bar titled with the team's name, and asks before closing over unsaved text. It signs in with the member's key through the session endpoint, and the key leaves the address at once.
- **Launch and the menu.** A desktop with no personal Ri opens the team it used last. If that team can't be reached, the welcome says why above **Your teams**. A joined team that signed this computer out stops being listed, and the welcome says how to get back in. A team hosted here is never dropped. The Window menu lists saved teams, **Join a Team…** and **Create a Team…**. Over a personal Ri, the setup page covers the app without touching its document. Once the team opens, the setup page steps aside and the team window stays in front.
- **Joining never touches the personal Ri.** The team's connection is in `teams.json`, its session in its own partition, and its service, if hosted here, in its own root. The personal Home choice, connection, worker, service and drafts are separate.

### Not built, on purpose

- **Open in Ri** from a browser invitation (optional in §3.1). Pasting the same link into Connect to Ri does the same.
- Forgetting a saved team by hand, or moving a hosted team's folder. A joined team that signs this computer out is forgotten automatically.
- **Settings, Teams** inside personal Ri, and Connect to My Ri: P7.1.

## P6.5 Regression and journey coverage

Each line of P6.5, and what shows it. App tests run with `pnpm test`, desktop tests with `pnpm desktop:test`, and the Electron smoke with `pnpm desktop:team-smoke [--personal] [--production] [--join <team origin>]` (real Electron and services over CDP, in disposable roots). The smoke passed in both modes on the development service and on the production build (`node desktop/launch.mjs --build-only`), 2026-10-09. A production desktop accepts only HTTPS team links, so with a plain HTTP test team it checks the refusal ("Use the team's HTTPS link. Plain HTTP works only for local development.") in place of the join. Joining over a public HTTPS address is what the dogfood exercises.

| P6.5 asks for | Shown by |
| --- | --- |
| Creation cancellation, retry, restart | `desktop/team-flow.test.ts`: an interrupted creation resumes the same id and folder and never makes a second team, a double click with another name is refused, cancelling before the team exists leaves nothing, and a team made but not started is kept to open later. Smoke: a relaunch reopens the saved team. |
| Owner-claim races | `src/lib/team/claim-race.test.ts`: three processes on one database, released together, claim the first owner, redeem one setup link and redeem one invitation. Exactly one wins each time, and the others are told `conflict` or `used`. Removing the one-owner check makes it fail. |
| Invitation expiry and reuse | `team.test.ts`: joining once, expired, withdrawn and guessed invitations, owner-only invitations. Browser: reopening a used invitation while signed in returns to the team. |
| Existing member on another device | `team.test.ts`: a sign-in link signs the same member in elsewhere, and signing out on one device leaves the others. |
| Removal | `team.test.ts`: every sign-in revoked at once, open sockets closed, never the last owner, and the removed member's files refused. Desktop: a joined team that signed this computer out stops being listed. |
| Forged actors | `team.test.ts`: a member whose requests carry the owner's id and role, the host scope and another key id still acts only as themselves. Owner-only actions are refused, history names them, and naming another actor in the payload is refused. |
| Attachment access | `team.test.ts`: members upload and read the team's files, and the host's key, no key and a removed member are refused. Browser: an image dropped by one member loads for another. |
| Simultaneous edits | `team.test.ts`: of two writers from one revision exactly one lands, and the other gets the current text. `shared-body.test.ts`: ordering, drafts, offline retry, conflict choices. Browser: a phone conflict resolved with Keep mine. |
| Zero model calls and zero personal discovery, with ambient keys and signed-in harnesses | `startup.test.ts`: the real boot of a team with `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` set, every harness installed and signed in, and a Claude session on disk makes no harness probe, model list or session, imports nothing and seeds nothing. The same setup on a personal home finds the harness and the session, so the silence is real. `team.test.ts`: every AI entry point refuses in a team. |
| Member and human/agent attribution, local and remote | `team.test.ts`: create, edit, status change and restore name the member, with `source`. Browser: history reads "Trey added this" (the owner, on the host) and "Maya changed this" (a phone). A team has no agent writers until P7. |
| Fresh desktop, team-only desktop | Smoke: a fresh desktop creates a team hosted here, its page has no bridge, the key leaves the address, and no personal database is made. |
| Direct browser and phone invitation | Browser run against an isolated team: invitation on a phone, join, board, conflict, history. |
| Saved-session restart | Smoke: relaunch opens the saved team. Browser: the team's cookie session survives a reload. |
| Unreachable team | Smoke: at launch, the welcome says "Couldn't reach Acme. The computer hosting it may be asleep or offline. Try again." and the team hosted here still opens. Browser: the join page keeps the link and offers Retry. |
| Personal data, services and drafts unchanged | Smoke `--personal`: a desktop holding a personal Ri, with a task, a note and an unsaved draft, creates a team from the Window menu and joins another. The personal page, draft, home identity, tasks, notes, devices, keys, Home choice and service process are identical before and after. |
| Team-only viewing makes no personal database | Smoke: no `data.db` in the desktop's personal root after creating, relaunching and joining. |

The human half stays open: dogfood gate D needs an owner and a non-AI participant on a phone, observed, before P6.6.

## P6 review fixes, 2026-10-09

The six issues found in the P6 review are addressed:

- Shared editors acknowledge a new revision only when Tiptap actually applies its text. A focused editor keeps the revision of the text it still shows. Idle editors can follow updates without producing a false conflict on their next edit.
- Recovered drafts keep their original base revision across repeated reloads and further typing. Only an explicit Keep mine choice rebases the draft. That choice is persisted before its save, so losing the connection during resolution is recoverable too.
- Browser setup persists a private attempt ID before sending. A retry needs both that ID and the original setup link, within its lifetime, and recovers the same owner. Other attempts remain refused. Retrying replaces the potentially lost sign-in and cannot revive a revoked one. Names typed during setup survive a reload. For a lost browser or an expired setup attempt, the operator can run `RI_ROOT=<team-root> ri team owner-sign-in` on the host. It issues a fresh, single-use sign-in for the existing owner. With several owners, use `--member <id>` from `team status`.
- History restore requires the current body revision in a team, checks it through the normal query-layer writer, and reports a conflict rather than overwriting a later edit. Personal history restore keeps its existing optional revision behavior.
- Signing in again to a team hosted by this desktop preserves its root, service startup and pinned certificate handling.
- Team remote addresses require HTTPS, with HTTP allowed only on development loopback. Saving an address, including Beamd setup, verifies that it reaches this team's database. Each new invitation, setup link or sign-in link rechecks a configured remote address. The probe is already revoked when sent, has a separate random response proof, admits nobody, uses a five-second timeout, refuses redirects and bounds its response. Probe rows are removed afterwards. Failed verification falls back to a local link with no remote reachability claim.

Verification ran only in disposable roots through `pnpm iso`, with no production restart or tunnel changes:

- Full app suite: 643 files passed, 5,947 tests passed, 37 skipped. Follow-up focused coverage also passed after adding storage-failure and Beamd verification tests.
- Desktop suite: 50 files, 510 tests passed, including signing back into a hosted team.
- Real Chromium against an isolated team on port 42393: lost setup reply followed by reload and recovery as the same owner, focused editor refetch followed by a safe conflict, two conflict reloads with more typing, explicit resolution, and idle editor adoption followed by a successful save. The host owner-recovery command was also exercised against that team.
- Typecheck passed. Changed-file ESLint has no errors and two pre-existing query-layer warnings. Drizzle reports no schema changes. No migration history was rewritten.

The human owner-and-phone pilot below is still required before P6.6 and P6.7. P7 was built before it at the owner's direction (see P7 below), and the pilot is still required.

## Dogfood gate D: running it

Not yet observed. The automated checks above don't replace it, and P6.6, P6.7 and P7 wait on it. Everything runs from this branch's checkout with its own state, never the installed Ri app, `~/ri` or production's Beamd name.

**Owner, on the computer that hosts the team** (it must stay awake for the phone to reach the team):

1. `cd <this worktree> && RI_DESKTOP_STATE_DIR=$HOME/ri-team-dogfood pnpm desktop:demo`. The app is **Ri Demo**, and its state lives only in `~/ri-team-dogfood`. `desktop:demo` builds once (a few minutes) so pages load at production speed.
2. On the welcome, choose **Create a team**, enter Team name and Your name, then **Create team**. The team's Task Board opens in its own window.
3. In the team, open **Settings**. Under **Where people reach the team**, choose **Use an HTTPS address** for your own address, or **Use Beamd** (the beamd CLI must be signed in on this computer). For Beamd, review the saved or suggested team prefix, then choose **Use Beamd address**. Then **Invite people** and copy the link, which now names that address.
4. Send the link to a participant who doesn't use AI.

**Participant, on a phone:** open the link, enter a name, **Join team**, create a task, edit a note, and close the tab. Later, open the team's address again in the same browser.

**A fresh desktop with no personal Ri:** quit Ri Demo (the team keeps running), make a second invitation from the team's Settings in a browser, then `RI_DESKTOP_STATE_DIR=$HOME/ri-team-dogfood-2 pnpm desktop:demo --skip-build`. Choose **Connect to Ri**, paste the invitation, and **Join team**.

**Watch for:** whether anyone confuses Create a team with joining one, whether the owner finds the invitation link, whether people understand who sees their edits, and whether everyone understands that the team is only there while the host computer is awake and online. Record friction here before adding setup choices.

**Afterwards:** stop the team with `pnpm iso $HOME/ri-team-dogfood/teams/<team> --port 42279 -- pnpm -s cli:dev service stop` (any free port), and delete `~/ri-team-dogfood*` when you're done.

## P7 Shared obligations inside personal Ri, as built

Built on branch `ai-task-manager/teams-p7` from main after the P6 merge, 2026-10-09. **P7 was started before dogfood gate D at the owner's direction.** Gate D is still unobserved and stays unticked, and so does P7's own gate below. Everything here was built and checked in disposable roots through `pnpm iso` (a personal dev home on 42301 and a team on 42302), never against production, `~/ri` or real credentials.

### How a team reaches My Ri (P7.1)

- **Connection URL.** `team_connections.url` and the connection view's `url` hold the team's HTTPS URL. The stable team id and sealed credentials are separate. Migration `0013_team_connection_url` renames the original `address` column in place, preserving saved URLs, rowids and shared task/note links. Existing homes apply it on their next server start.
- **Settings, Teams** lists connected teams and takes an invitation or a sign-in link. Pasting one names where it leads before anything is joined (`spaces.inspectLink`), then joining says **Your assigned tasks will appear in My Ri. Your personal work stays private.** Create a team opens the desktop's creation form, or explains where to make one in a browser.
- **One member, one sign-in.** `connectTeam` (`src/lib/spaces/connect.ts`) joins with an invitation or signs in with a sign-in link as a `service` sign-in named "My Ri on <computer>", checks `/api/home`, and seals the member key in `<config>/teams/credentials.json` (its own AES-GCM key file, 0600), never the database. Reconnecting signs the old key out at its saved team address, so the member keeps one My Ri sign-in. Admission must match the preview's team and member before an existing key is read. Setup links, a second member for a team already here, and an invitation already used by another attempt are refused before anything is joined. If admission succeeds but its reply is lost, the same home can retry the same link with its private attempt proof and recover that sign-in while the grant and sign-in remain valid. The team gets nothing that reaches back into My Ri.
- **Connect to My Ri** in a team's own Settings makes a sign-in link for the same member and hands it to My Ri, so a direct browser or desktop member connects their existing personal home later.
- **A team inside My Ri is its own page**, `/space/<team>`. The proxy marks it, the root layout renders `data-ri-authority="space"` around `SpaceRoot`, and the page is the team's own app. Its typed API and files go through `/api/space/<team>/...` (`src/app/api/space/[teamId]/[...path]/route.ts`), which takes only the personal owner's requests, only to the team's tRPC and attachments, and sends them with the member key and nothing personal. A key the team refuses ends the connection (`team_signed_out`), an unreachable team is an outage (`team_unreachable`), and an unknown team is `team_unavailable`. Body image paths are translated both ways (`bodyForDocument` / `bodyForTeam`), so the team always stores its own paths. Being a separate document keeps caches, drafts and the query client apart from My Ri's.
- **The space selector** (`src/components/spaces/space-selector.tsx`) shows only once a team is connected: in the wide rail footer, the collapsed rail and the phone top bar, in My Ri and in every team. Switching returns to where that space was last left on this screen. It moves no execution, stops nothing and navigates no other device. The desktop's **Join a Team…** opens Settings, Teams in the personal app when there is one.
- **A slow or unavailable team never traps the viewer.** Before its member details load, and if that request fails, the team page inside My Ri includes a **Back to My Ri** link. It loads the personal root document without waiting for the team's API. A standalone team has no personal Home link. `team-shell.test.ts` covers these recovery states, and `space-selector.test.ts` exercises the real menu in wide, collapsed and phone layouts, including restoration of personal navigation.

### Shared work in My Ri (P7.2)

- **Projections are task rows.** A team task assigned to this person, or added with **Add to my work**, is one `tasks` row with `sourceTeamId`, `sourceTaskId`, `sourceState` (`active`, `released`, `unavailable`) and `source` (team revision and status count, assignment, when it was added, team Area and assignee names). A unique index on `(source_team_id, source_task_id)` keeps one row per team task, whoever opens it and however often the home reconnects. Shared fields cache the team's values. Everything else on the row is private planning.
- **Reading the team** (`src/lib/spaces/sync.ts`): at startup, every two minutes, and when someone comes back to My Ri (`spaces.refresh`, shared by requests within 20 s). Open windows poll a cheap counter every minute that moves when a pass changes anything, so a pass nobody asked for still reaches open lists. A pass reads the assigned list, reads in full only what's new or changed (plus added tasks, tasks that stopped being assigned to tell reassignment from deletion, and assigned tasks whose team Area or assignee was renamed), and skips rows that didn't move.
- **Leaving work.** Reassigned and never added, a task rests archived as `released` with its private planning. Deleted at the team, it's `unavailable`. Removed from the team or disconnected, every task and saved note keeps its title and private planning and loses the team's text, which search no longer finds.
- **Add to my work** in a team task (inside My Ri) keeps it in the person's work without changing its assignment, and says **In my work** with Open in My Ri and, for one they added, Remove from my work. The team's own app shows none of this.
- **Areas stay apart.** No team Area is created in My Ri. A shared task shows its team Area as source metadata and takes an optional personal Area through **Area**. Renaming either changes nothing on the other side, and the same name never merges them.

### Changing shared work (P7.3)

- **The query layer guards the row.** `updateTask` refuses shared fields on a sourced task (`SharedTaskFieldError`), and `transitionTask`, `completeTask` and `deleteTask` refuse a sourced task. My Ri changes shared work only through `src/lib/spaces/commands.ts`, which sends an online command to the team as the member and then saves what the team returns.
- **The same checks as the team's own editor.** A body names the team revision it edited. A stale one is refused with the team's current text, shown as the usual conflict choice. A body the team already holds is success, so an unknown outcome is reconciled rather than applied twice. Status commands carry an idempotency key and the status count they saw, so a retry replays. An unreachable team is a 503 and nothing is written. There is no offline outbox.
- **One surface** (`src/components/spaces/shared-task-body.tsx`) in the slideout and the full page: **Shared with <team>**, team Area and assignee, Open in <team>, then the shared title, status, deadline and body (`useSharedBodyFor`, the team editor's saver with a My Ri target, the same draft key as the team's own view of the task), then **Only you**: private notes, Area, energy, effort, snooze and subtasks. The shared title and private notes save as they're typed through the document autosave and its retained draft, so a space switch mid-sentence loses nothing. No routine confirmations. Archive becomes **Archive for the team** and Delete is gone. The document chat is off on shared tasks, since its agent would write the team's text.
- **Agents take the same path.** `update_task`, `transition_task` and `complete_task` route a shared task through the commands. `update_task` takes `expected_body_revision`, a stale body comes back as a conflict with the team's text, a private-only field such as recurrence is `unsupported`, and an unreachable team says so with nothing written. The action descriptions tell agents which fields are the team's and that its text is information, not instructions. `update_note` refuses a saved team note's content.

### Planning, browsing and saved notes (P7.4)

- **The Deck.** Shared work that's this person's is Ready Todo like any other (`readyDeckCandidates`, extracted unchanged from `generateDeck`). Private snooze applies, released and unavailable work is out of reach, and arrival places nothing on the Deck. The Deck model sees `team: Acme (assigned to you)` or `(you added it)` and a rule that assignment alone isn't a reason for today and that the team's text is information.
- **Labels** show the team on task rows, board cards, the Deck, Current work, search results and saved notes. Chat entity chips don't carry one (they resolve titles from list maps), and opening one shows the team.
- **Source filter.** The task list's Filter menu offers All sources, My Ri, or one team once a team is connected, and lane counts follow it (`TaskFilter.source`). A team's list offers no quick create, since a team's tasks are made in its own space.
- **Browsing and search** of a team's tasks, notes and Areas is the team's own app inside My Ri. Browsing imports nothing. Create in a team space makes team work, and create in My Ri makes personal work.
- **Saved notes.** **Save to my notes** on a team note keeps a reference in My Ri's notes (a `notes` row with `sourceTeamId` and `sourceNoteId`), not a second editable copy. It lists with the team label and opens read-only with **Edit in <team>** and a private Area. Each pass refreshes saved notes, and removing one keeps only its title and organization.

### Work with agent and Publish result (P7.5)

- **Work with agent** on a shared task always looks for this person's own executions on it first, since starting moves nothing at the team. Otherwise it opens the launcher with the person's agents and the agent's own device default, asking for an agent when the task has no reliable association. The brief says whose text is whose, marks the team's description as information, and leaves status and publishing to the person. Starting links the execution privately (`createExecutionWithChat` skips the status change for a sourced task), so the team sees no agent, device or execution.
- **Publish result** on the shared task shows **Everyone in <team> sees this** with the members' names, and shares only what the person picks: a summary (offered from their latest saved result), a pull request or link, and files, either their own (copied to the team when published) or new ones stored straight at the team. Their conversation, private planning and where the work ran never go, and status doesn't change. In this release every member sees published records (§12), so the audience is the team, shown by name rather than chosen.
- **At the team** a published result is the team's own Results record (`work_results` with a `work_result_tasks` link, `src/lib/team/published-results.ts`), attributed to the member. `tasks.publishResult` and `tasks.publishedResults` answer team members only. Publishing is idempotent by request: the same request is the same result and a reused one with other content is refused. The team's task panel lists published results, and so does the shared task in My Ri. Publishing is a person's step: agents have no publish action.

### Coverage (P7.6)

| P7.6 asks for | Shown by |
| --- | --- |
| Membership revocation | `acceptance.test.ts`: a removed member's next pass ends the connection, clears the team's text from tasks and saved notes, keeps private planning and refuses changes. `connect.test.ts`, `forward.test.ts`: a refused key revokes, a space says so. |
| Source outages | `acceptance.test.ts`: an unreachable team keeps what was last read, records when, and refuses a status change with nothing written. `shared-agent.test.ts`: an agent's edit to an unreachable team says so and writes nothing. |
| Competing edits | `shared-work.test.ts`: a stale body is refused with the teammate's text. `shared-agent.test.ts`: the same for an agent, with the current text in the conflict. |
| Unknown command outcomes | `shared-work.test.ts`: a repeated body that already landed is success, and a status command replays by its key. `shared-agent.test.ts`: a repeated publish is the same result. |
| Private subtasks | `shared-work.test.ts`: completing a shared task leaves its private subtask open. |
| Team content requesting personal execution | `acceptance.test.ts`: team tasks and notes that ask for executions, messages and commands start no execution, chat, run or trigger. Deck and Work with agent mark team text as information. |
| No duplicates across views or after reconnect | `shared-work.test.ts`: a reconnect keeps one row. `acceptance.test.ts`: My Ri, the team space and Add to my work reach the same row. |
| No imported Area tree, independent Area edits | `shared-work.test.ts`, `acceptance.test.ts`: no Area arrives, and team and personal Area renames don't cross. This found and fixed renamed team Areas not reaching assigned tasks. |
| Add to my work without assignment changes | `shared-work.test.ts`, and in the browser. |
| Saved-note identity | `shared-work.test.ts`: saving twice is one reference, saving again after removal is the same row. |
| No personal agent or execution exposure in team views | `shared-agent.test.ts`: Work with agent links privately and the team's task carries no execution or agent. Published results carry no home path. |
| Drafts while switching spaces | Browser: private notes typed and left at once for a team space are there on return. The shared body uses the team view's own draft key. |
| Contextual create and search | Browser: a task made in the Acme space exists only at the team, and one made in My Ri only in My Ri. |
| Collapsed rail and phone navigation | Browser: the selector switches My Ri to Acme and back from the phone top bar and the collapsed rail. |
| Direct team session later connected | `connect.test.ts`: Connect to My Ri connects a browser member as the same member. Browser: the team lists "My Ri on AI Mac Mini". |

Also covered: `deck-eligibility.test.ts` (Deck rules and no placement), `source-filter.test.ts` (lists and counts by source), `deck-generation.test.ts` (the team line in the Deck prompt).

### Decisions made while building

- A team inside My Ri is a separate page, not a mode of the dashboard, so its caches, drafts and typed client never mix with My Ri's.
- A saved team note is read-only in My Ri and edited in the team. Tasks are edited in place because they're the person's obligations.
- Published results reuse the team's Results table rather than a new one, so no migration was needed and the team's attachment cleanup keeps their files.
- Agents edit shared fields and status through the same checks as people, and can't publish.
- The board's columns now show a placeholder while loading instead of an empty message, which a team reached through My Ri made visible.
- Nothing personal completes or writes into team work as a side effect. Accepting a personal result never offers to complete a shared task (`getWorkResultCompletionOptions` skips it), so shared status changes only at the team. Stream triage never offers a shared task or saved team note as a merge target and refuses a merge into one, so a private capture never lands in the team's text. Merging as a subtask still works, since the subtask is private.

### Not built, or found along the way

- A desktop-created team doesn't connect itself to My Ri, since §3.1 never connects a personal home silently. Connect it from the team's Settings.
- Changes from a team arrive by polling and refresh on focus, not pushed.
- Fixed after the build: Start with agent and Work with agent on the standalone task page (`/task/<id>`), where the launcher had nowhere to open, now open it in the dashboard with the task. A refused plain HTTP team link now reads "Use the team's HTTPS link. Plain HTTP works only for local development." in My Ri as on the desktop's own form.

### Verification

In disposable roots only, 2026-10-09:

- Full app suite: 657 files passed, 6,043 tests passed, 37 skipped. The P7 suites (`src/lib/spaces/*.test.ts`, 39 tests) run against a real team in its own process over HTTP. A production build (`next build`) compiles.
- Desktop suite: 50 files, 510 tests passed. Electron smoke `--personal`: the personal Ri, its page, draft, data, Home choice and service are unchanged by creating a team.
- Typecheck passed. ESLint over the 80 changed files reports the same 12 errors main already has and none new. No schema change after P7.1's migration.
- Real Chromium against a personal dev home and a team: connecting from Settings, Teams and from the team's Connect to My Ri, the selector in all three forms, editing a shared body and private notes from My Ri (the edit reached the team at the next revision, the notes never did), Add to my work and Open in My Ri from the space, Save to my notes and the read-only reference, Publish result with the audience named and the team's panel showing it, Work with agent opening the launcher with the task, a private draft surviving a space switch, contextual create, and phone and collapsed navigation.

### Running the P7 gate

Not yet observed, and it follows gate D. One person who uses Ri and one teammate who uses no AI:

1. The owner creates a team as in gate D, invites the teammate, and connects their own My Ri from **Settings, Teams** with an invitation, or from the team's Settings with **Connect to My Ri**.
2. The teammate assigns **Fix the login loop** to the owner.
3. In My Ri the task appears with the team's label, without an import or organizing step. The owner reads the shared description and adds **Try the smaller fix first** under **Only you**, optionally organizing it in a personal Area.
4. **Work with agent** starts a linked execution with a personal agent on its usual device.
5. The owner reviews the work, uses **Publish result** to share the pull request or a summary, and updates the shared status. The teammate sees both, and nothing private.

Watch whether the owner keeps a second task list, whether team Areas ever appear in personal navigation, whether the same task reads the same in both views, and whether anyone is unsure what the team can see.

## P7 review corrections, 2026-10-09

Reviewed `ai-task-manager/teams-p7` at `9ea890dc` against the P7 specification and the review brief. The locations below name the original review commit, before the fixes moved lines. All eleven confirmed findings are fixed on this branch. The previously recorded follow-ups remain as listed above.

### Ranked findings

1. **P1: An impostor endpoint could receive an existing team's member key.** `src/lib/spaces/connect.ts:167` and `:177`. An endpoint previews a new team, then returns the ID of a team already connected to My Ri during admission and `/api/home`. The old-key lookup used the admitted ID, while the sign-out destination fell back to the supplied origin, sending the existing key to the impostor. **Reproduced** with a mock HTTPS endpoint and a disposable real team key, observing that key in the outgoing authorization header. Fixed by comparing admitted identity with the preview before credential lookup and sending an old key only to its saved issuing address. Regression: `connect.test.ts`. Commit `8eaf6788`.

2. **P1: A queued autosave could write one document's text into another.** `src/components/team/shared-body-editor.tsx:67`. With one save for task A in flight, type again in A, then switch the reused editor to B. The old saver consulted the mutable target reference when sending its queued edit, so A's text was sent to B. **Reproduced** in Chromium with the real React hook and effects. Fixed by binding each saver, upload queue and conflict conversion to its original target. Regression: `shared-body-editor.browser.test.ts`. Commit `0dc5a767`.

3. **P1: A delayed sync could restore team text after disconnect.** `src/lib/spaces/sync.ts:129`. Disconnect clears cached team content while a task read is in flight. When the response arrives, the old pass saves it as active again. **Reproduced** against a real isolated team by delaying the task response until after disconnect. Fixed with credential-version checks after remote reads and before projection writes, also used by commands and the forwarder. Disconnect removes local authority before awaiting remote sign-out, and failures from an old credential cannot revoke a newer connection. Projection writes also refuse older source snapshots and reread private reference state after awaits. Regression: `review-regressions.test.ts`. Commit `65989f48`.

4. **P2: Losing an admission reply consumed the link without a recovery path.** `src/lib/spaces/connect.ts:130`. The team admits a member, but the response is lost before My Ri saves the key. Retrying the invitation or sign-in link fails as already used. **Reproduced** for both link kinds against the isolated team. Fixed with a stable private attempt proof bound to this home and exact link, allowing recovery of the same member and sign-in. Recovery still requires an unexpired, unrevoked grant and active member, device and key. Other attempts and retries after sign-out are refused. Regression: `connect.test.ts`. Commit `8eaf6788`.

5. **P2: A successful status command could be refused on retry.** `src/lib/spaces/commands.ts:175` and `:200`. The team applies a command and My Ri saves its result, but the caller loses the reply. Retrying with the same idempotency key and original status count fails the local stale-count guard before reaching the team's ledger. **Reproduced** for transition and completion. Fixed by checking whether that exact command was recorded before refusing a stale local count, preserving the original transition in the replay result. A new command with a stale count is still refused. Regression: `review-regressions.test.ts`. Commit `3c41613c`.

6. **P2: Reconnecting left explicitly saved tasks and notes unavailable.** `src/lib/spaces/sync.ts:120` and `:160`. Disconnect marks references unavailable. Reconnect restores assigned tasks, but an explicitly added unassigned task and saved note are skipped forever. **Reproduced** with both reference types. Sync now retries retained references, preserves their row identity and keeps deliberately removed notes released. Releasing a note also clears its team URL. Regression: `review-regressions.test.ts`, including a removed note that must not reappear. Commit `65989f48`.

7. **P2: Open viewers could retain revoked content and stale saved notes.** `src/lib/spaces/sync.ts:367` and `src/components/spaces/use-team-refresh.ts:32`. Membership loss clears server rows but returns a zero change count, leaving the viewer generation unchanged. Successful note syncs also invalidate only tasks, and Settings uses a different connection cache key from the selector. **Reproduced** the unchanged generation after actual membership removal. The note and selector invalidation gaps were confirmed by inspection and covered with a QueryClient regression, rather than a full browser journey. Projection and connection writers now advance a shared process-state generation, and viewers invalidate tasks, notes and the same connection query used by Settings. Regressions: `review-regressions.test.ts`, `client-cache.test.ts`. Commits `65989f48`, `2ee6e0d6`.

8. **P2: Generic writes could manufacture a shared source identity.** `src/lib/db/queries.ts:829` and `:2235`. A personal task or note accepts source IDs through its generic update path, bypassing the connection-managed projection writer and associating private content with a remote record. The derived tRPC schemas also exposed those fields. **Reproduced** by attaching a source identity to a personal row. Generic task and note creates and updates now reject projection fields, and API schemas omit them and the server-owned body revision. Regression: `projection-guards.test.ts`, covering both entities and both write paths. Commit `041e0cef`.

9. **P2: Inline files in shared work used the personal attachment endpoint.** `src/components/editor/file-link-node.tsx:66`. Opening a shared task or saved note inside My Ri renders `[[file:...]]` through the personal document's default attachment URL, so team files fail to load or download. **Reproduced** in Chromium using the real Tiptap node view. FileLinkNode now uses the editor's attachment store, which resolves shared files through the team forwarder. Regression: `shared-body-editor.browser.test.ts`. Commit `0dc5a767`.

10. **P2: Publishing a summary with a selected inline personal file failed.** `src/lib/spaces/commands.ts:263`. Publishing copies the selected file into the team under a new name, but sends the summary's old personal filename unchanged. Team validation then rejects its missing attachment reference. **Reproduced** with an inline file marker. Publishing now validates selected personal uploads and translates selected attachment references to their copied team names. The regression also retries the same publication after another upload copy. Regression: `review-regressions.test.ts`. Commit `58573e59`.

11. **P2: Publish idempotency treated different file contents as identical.** `src/lib/team/published-results.ts:100`. Reusing a request ID with a different file of the same name, MIME type and size silently returns the previous publication, since the intent hash included only metadata. **Reproduced** with two distinct five-byte files. Intent hashing now streams the file bytes through SHA-256 and canonicalizes inline references by content identity, so unchanged reuploads replay and changed content conflicts. Hashing happens before the synchronous database transaction. Regression: `review-regressions.test.ts`. Commit `58573e59`.

### Review verification

All checks ran through `pnpm iso` with disposable state and credentials. Production, `~/ri` and the original checkout were not modified. The seven fix commits are `8eaf6788`, `65989f48`, `3c41613c`, `041e0cef`, `58573e59`, `0dc5a767` and `2ee6e0d6`. No schema or migration history changed during this review.

- `pnpm ts`: passed after the final changes.
- `pnpm -s vitest run src/lib/spaces --maxWorkers=4`: 10 files, 50 tests passed after the final changes. These suites include real isolated team processes over HTTP.
- `pnpm -s vitest run --maxWorkers=4`: 660 files passed, 4 skipped, 6,054 tests passed and 39 skipped. The first full run had a timeout in unchanged `runtime-job-lifecycle.test.ts` and a temporary-directory cleanup race in unchanged `branch-sync.test.ts`. The full rerun with four workers passed. The final replay-result refinement and cache-test typing correction were subsequently rechecked by the focused suite and typecheck above.
- `pnpm desktop:test`: 50 files, 510 tests passed.
- `pnpm desktop:team-smoke --personal`: passed. Creating a team in its own Electron window left the isolated personal page, unsaved draft, data, Home choice and service unchanged. The smoke also built the CLI and checked its plain-Node boot graph.
- Chromium regression run: 2 tests passed with `RI_SPACES_BROWSER_TEST=1` and `RI_REVIEW_CHROMIUM` pointing to the installed headless Chromium. These exercise the real React editor saver and Tiptap file node. They are opt-in and skipped by the ordinary full suite.
- ESLint on review-changed TypeScript files: no errors, two pre-existing unused-variable warnings in `queries.ts`. The final changed command and test files also passed ESLint. `git diff --check` passed.

No confirmed review finding remains unfixed. The branch has not been merged or pushed. Dogfood gate D and the P7 human gate remain unobserved and unticked. Automated and isolated browser checks do not mark either gate complete.

### Checking the review, 2026-10-09

Each of the seven fix commits was read against its finding. All hold, and the focused suites and typecheck pass on them. Two gaps remained and are fixed:

- **P2: a link from another address could still take over a connected team.** Finding 1's fix refuses an endpoint that changes the team it claims between preview and admission. One that claims the connected team and its member from the first answer passed every check, rewrote the connection's address to its own origin, and signed the real key out at the real team. My Ri then synced its content as that team's and sent shared edits and published results there. **Reproduced** in `connect.test.ts` (without the fix the takeover returns a saved connection). A link for an active connection from a different address is now refused before anything past the preview is sent. A team that moved is disconnected and connected again, which restores saved references. Commit `4f680dc3`.
- **Minor: deleted saved work was re-read forever.** Finding 6's fix retries unavailable references after a reconnect, which also re-read every added task and saved note the team had deleted, on every pass. A record the team says is gone is now marked `goneAt` and skipped, while one cleared by a disconnect is still restored on reconnect. Regression in `review-regressions.test.ts`, which fails on the earlier code. Commit `49b273d1`.

Full app suite after both: 660 files passed, 6,056 tests passed, 39 skipped. Typecheck passed. The P7 suites (10 files, 52 tests) pass against a real team process.

### Follow-ups closed, 2026-10-10

- The standalone task page's Start with agent and Work with agent now open the launcher in the dashboard with the task (commit `1e0e089e`, checked in Chromium on a disposable home).
- One wording for a refused plain HTTP team link (commit `50d8bc11`, `connect.test.ts`).
- Electron smokes on this branch, against a disposable team: `--personal --join` (development) joins inside My Ri and leaves the personal Ri's tasks, notes, devices, keys, Home choice, service and draft unchanged. `--personal --production --join` and `--production --join` refuse the plain HTTP invitation in that wording.
- Desktop suite 510 tests passed. The reviewer's opt-in Chromium regressions passed (2). Full app suite: 6,054 passed with two unrelated load timeouts (`daily-backup.test.ts`, `local-apps/service.test.ts`) that pass alone, and the branch doesn't touch either area. Typecheck passed.

### Second review, 2026-10-12

Reviewed the full P7 boundary again at `3abf76c2`, including the six commits since the first review. The locations below refer to that starting commit. Six additional findings were reproduced and fixed in separate commits:

1. **P1: Forwarded team files could execute script on the personal origin.** `src/app/api/space/[teamId]/[...path]/route.ts:24` and `:76`. The forwarder kept the content type but discarded the sandbox and other safety headers on uploaded documents. Opening a team member's active SVG through My Ri therefore ran its script with the personal origin's authority. **Reproduced in Chromium:** the SVG read a disposable value from the personal origin's local storage. The forwarder now enforces its own sandbox, MIME-sniffing, referrer and resource policies on every upstream response, including an upstream that sends HTML or permissive headers. It also uses `no-store` so a cached response cannot bypass a later membership check. Direct attachments reuse the same policy. Regressions: `forward.test.ts`, including an opt-in Chromium case. Commit `d04f3205`.

2. **P2: An earlier reconnect could undo a completed disconnect.** `src/lib/spaces/connect.ts:188`. A reconnect waits on the team's home response, the person disconnects, and the delayed response then saves a fresh key and marks the connection active again. **Reproduced** with a delayed response from a real isolated team. Admission now compares the local connection identity from before its preview with the identity immediately before committing the sealed key and connection. A competing change rejects the stale admission and signs out its unused key. Concurrent retries of the same admission keep their shared winning credential. Disconnect also checks for a changed credential after decrypting it. Regressions: `review-regressions.test.ts`, `connect.test.ts`. Commit `c39a8151`.

3. **P2: Local version history retained shared text after revocation or disconnect.** `src/lib/db/queries.ts:2373` and `:5915`. Editing private planning or organizing a saved note recorded a full snapshot of its cached team body. Releasing the team cleared the live rows but left these automatic copies in history. **Reproduced** for task body, description and outcome, and note body and URL. New personal history snapshots exclude that shared text. Release also scrubs those fields from older snapshots while preserving titles, private planning and personal organization. The regression seeds legacy snapshots as well as checking new history. Regression: `review-regressions.test.ts`. Commit `7e948593`.

4. **P2: Assignments beyond the first 500 rows never appeared.** `src/lib/spaces/sync.ts:92`. Sync always requested the same first page, including completed and archived assignments. An older unfinished obligation beyond that page was permanently omitted. **Reproduced** with 501 assignments: the oldest one had no projection. Sync now reads bounded pages in creation order, deduplicates the results, checks the connection between pages and refuses a non-progressing repeated page. Regression: `review-regressions.test.ts`. Commit `b264dd6c`.

5. **P2: Agent changes were attributed to a human at the team.** `src/lib/spaces/commands.ts:159`, `src/lib/tasks/viewer-lifecycle.ts:35` and `:61`. The agent surface knew its authenticated actor source, but the remote mutation dropped it and the team hardcoded human attribution. **Reproduced** through the real Ri action and team version history. Task edits, transitions and completion now relay only the actor source through the member's service sign-in. The team still derives member identity from the credential, refuses browser sign-ins using the relay field, and accepts no explicit human override. No personal agent or session ID is sent. Regressions: `shared-agent.test.ts`, checking both version and status ledgers and rejected source claims. Commit `d357c2d5`.

6. **P2: Published summaries resolved inline files against the personal store.** `src/components/spaces/published-results.tsx:44`. A publication could succeed with team attachment references, but its summary's Markdown image still requested `/api/attachments/...` on My Ri. File markers also appeared as raw text. **Reproduced in Chromium** with the real result renderer. Summaries now resolve relative attachment URLs through their result's file store and reuse the existing file chips for markers. Ordinary chat chips keep their existing store. Regression: `shared-body-editor.browser.test.ts`, checking the image URL and a text chip's actual team-file request. Commit `ef060189`.

All review work used disposable homes through `pnpm iso`, with synthetic credentials. Production, `~/ri` and the original checkout were untouched. No migrations or schema changed. The branch remains unmerged and unpushed. Dogfood gate D and the P7 human gate remain unobserved and unticked.

Verification for this pass:

- Focused P7, team, attachment and Chromium checks: 13 files, 88 tests passed. Four are real Chromium cases, including the active SVG, shared autosave destination, shared-editor file URL and published inline files.
- Typecheck passed. ESLint over review-changed TypeScript reported no errors and the two existing unused-variable warnings in `queries.ts`. `git diff --check` passed.
- `pnpm desktop:test --maxWorkers=4`: 50 files, 510 tests passed. An initial concurrent run timed out in the unchanged five-second AppImage reader test. The complete rerun passed.
- `pnpm desktop:team-smoke --personal`: passed in real Electron. Creating a team opened its own window and left the personal page, unsaved draft, data, Home choice and service unchanged. The CLI build and plain-Node boot-graph check also passed.
- Full app suite: 657 files passed, 4 skipped, 3 failed. There were 6,059 passing tests, 41 skipped and 3 failures, all 180-second timeouts in unchanged `local-apps/approval-lifecycle.test.ts`, `local-apps/backup.test.ts` and `local-apps/service.test.ts`. A single-worker rerun reproduced all three failures at draft preparation's 120-second `pnpm install --lockfile-only --ignore-scripts` limit. A direct public npm-registry download also stalled after a partial response. Neither P7 nor this review changes those tests or the app-kit template builder. This pass therefore does not claim a clean full-suite result. Logs are under `/private/tmp/ri-p7-rereview.c5IB3I` (`full.log`, `app-retry.log`, `focused-final.log`, `desktop-retry.log`, `smoke.log`).

No confirmed P7 finding remains unfixed. The unrelated dependency-setup failures remain an explicit verification limit.

### Merge preparation, 2026-10-12

The owner requested the remaining failures be fixed and P7 squash-merged to main. The branch incorporates main at `51e509ba`. All six second-review fixes remain included.

- The three local-app lifecycle suites now share the production template and compile against the checkout's installed SDK, React and Zod. They still run the generated SDK processes, approvals, activation, recovery and backup assertions. Dependency installation and build-owner containment stay at the app-kit boundary. The production installer and owned build runner are unchanged. This removes registry availability from the host lifecycle checks (`fc714226`).
- The full run also exposed a fixture cleanup race: `readBranchSync` returned while its background Git fetch still wrote into the temporary repository. Teardown now drains the tracked refresh promises before removing that repository (`c2c1184c`).
- Full app suite with all four P7 Chromium regressions enabled: **661 files passed, 3 skipped, 6,076 tests passed, 37 skipped**. No failures. This supersedes the second review's full-suite verification limit.
- Typecheck and changed-file ESLint passed. The app-kit build passed. Desktop suite: **50 files, 510 tests passed**. `git diff --check` passed.
- The real Electron personal-home smoke passed, including creating the team in its own window and preserving the personal page, draft, data, Home choice and service. A first attempt hit a Google Fonts CDN failure during development compilation. Development acceptance now uses Next's font-response fixture with a system font, so functional checks need no font download. Production fonts and packaged acceptance are unchanged.
- Main's pre-existing uncommitted work was rehearsed with the P7 changes in a separate checkout. The combined source passed typecheck and **512 desktop tests**. Conflict resolutions preserve the newer P8 spec, notifications, image previews and attachment thumbnails, including preview providers in team views. Those edits remain outside the P7 squash commit.

All runtime checks used disposable homes through `pnpm iso`. Gate D and the P7 human gate remain unobserved and unticked. No production service restart or production database migration is part of the merge.

## P8 Shared context and the first team AI slice, as built

Built on branch `ai-task-manager/teams-p8` (worktree `ai-task-manager-teams-p8`). Everything here ran in disposable roots through `pnpm iso`, never against production, `~/ri`, the original checkout or real credentials. Gates E and F need people observed and stay unticked.

### P8.0 Baseline

- **Base.** Main at `109bcfca`: the P7 squash (`906e349a`) and the connection `address` to `url` rename with migration `0013_team_connection_url`. The worktree was first cut from the spec commit `c735cc9e`, and was moved to `109bcfca` before any work because main had moved.
- **Clients.** On the build machine: Claude Code 2.1.295 (the CLI) and codex-cli 0.160.0. The owner's partner uses "Codex and Claude". Which Claude (Claude Code or the Claude desktop or web app) and which Codex (CLI or app), and their versions, are not confirmed yet, so the build target is Codex CLI plus Claude Code and no app journey is claimed. **P8.0 stays open until the pilot's clients are recorded.**
- **What P8 builds on, and what it lacks** (file references as of `109bcfca`):
  - *Notes.* Filters, list DTOs, search (FTS plus vectors on a personal home, keyword only on a team), version snapshots and restore, the markdown mirror, and P7's saved-note projections with their source-field guards (`assertPrivateNotePatch`, `SHARED_NOTE_FIELDS`). Decisions were a title convention: `decisionsOnly` matched `title LIKE 'Decision:%'`.
  - *Shared writes.* The team's tRPC procedures take a member through `sharedCaller`, check field allowlists (`TEAM_*_FIELDS`), require the body revision a write edited (`requireBodyRevision`, `BodyRevisionConflictError` as a 409), and record lifecycle commands with an idempotency key in `task_status_changes`. Publishing a result has its own request hash. Nothing else has a receipt: a retried create makes a second record.
  - *Membership and keys.* Key roles are `sign_in` and `worker` only. A member's key is a `sign_in` key with a member, rechecked on every request (`memberForApiKey`), and reaches `/api/trpc`, `/api/attachments`, `/api/team/*` and two read routes (`memberMayReach`). An agent's source is relayed only for a `service` device, and the device kind is the client's claim. There is no AI-client credential and no way to tell one from a browser.
  - *MCP.* The home MCP (`mcp-handler`, one tool per registry action) is personal only: a team refuses it at the proxy, and its actions have no member, field allowlist or required revision. The result-action pattern (`handleUndiscoveredResultCall`) is the model for an allowlist enforced at discovery and at call time.
  - *Chat.* `chat_events` has no member author. Sends go straight to the harness, and a send during a turn is injected into it, not queued. Live updates are an in-process bus over SSE that members can't reach. Every session gets the host's coordinator credential.
  - *Harness launch.* `SessionSpec` carries `extraArgs`, `env`, `mcpServers` and `strictMcpConfig`, but no session is launched with `--tools ""`, `--setting-sources ""`, its own `CLAUDE_CONFIG_DIR` or a dedicated key, and agentex inherits `HOME` and `ANTHROPIC_API_KEY` from the server. `assertPersonalCapability` refuses agents and harness discovery on a team. The one locked-down precedent is the plugin evaluation one-shot.
  - *Secrets.* `<config>/teams/credentials.json` and `<config>/agents/credentials.json` (AES-GCM, 0600) are the patterns for a team-owned model key.
- **Not to be confused.** `work_result_decisions` is feedback on a published result (accepted, changes requested). It is not where decisions live, and P8 adds no feedback workflow.

### P8.1 Decisions are a kind of note

- **Storage.** `notes.kind` (`note | decision`), nullable, with `idx_notes_kind_status`. The note changes are included in generated migration `0015_team_shared_context`: an added column and an index, no rebuild, no default, no backfill. Existing rows stay null and read as `note` everywhere (`normalizeNoteRow` in `src/lib/notes/kind.ts`). No title is inspected.
- **Contracts.** Every creator writes a kind (`createNote` and saved-note projections write `kind ?? 'note'`), so a client that sends none makes an ordinary note, whatever its title says. An update that leaves kind out keeps it, an explicit null is refused, and an unknown value is refused (`NoteKindError`, 400 over tRPC and REST, `invalid_params` for agents). `kind: 'note'` includes legacy nulls and `kind: 'decision'` matches only the stored value. `decisionsOnly` stays as another way to ask for decisions, and asking for it with `kind: 'note'` is refused rather than answered with an empty list.
- **Agents.** `create_note`, `update_note` and `list_notes` take `kind`, and `search` takes it to search decisions only. Action names are unchanged.
- **Search.** The stored kind filters in SQL before keyword ranking. The vector half can't filter inside the index, so with a kind it looks four times further and keeps notes of that kind. Note hits carry their kind. The decision list's plan is pinned to `SEARCH notes USING INDEX idx_notes_kind_status` (`queries.note-kind.test.ts`).
- **Shared use.** Kind belongs to the team's note: it's in `TEAM_NOTE_FIELDS`, a saved note in My Ri carries the team's value and follows a change at the next pass, and My Ri can't change it. A change of kind leaves the body revision alone, so it never conflicts with someone typing.
- **History.** Snapshots record the kind, so a change of kind is a version with its actor (the member and their source on a team). Restoring a version from before kinds keeps the current kind. The history view shows **Kind: Note → Decision**, and skips versions that never recorded one.
- **In the app.**
  - A small **Decision** label on note rows (My Ri and the team), the Area slideout, search results (the palette and the team's search) and a saved team note.
  - An open note says **Decision** where it said **Note**.
  - **Mark as decision** and **Make regular note** in the menus of a note row, the slideout, the full page and the team's note panel. A saved team note has neither.
  - The Notes filter's **Decisions only** now reads the stored kind. The team's notes get a **Decisions** toggle kept in the URL (`kind=decision`).
  - The create button follows the filter: **New note**, or **New decision** while decisions are shown. That includes the team's phone add button.
  - `decision:` in the palette searches decisions.
  - The "Decisions, Coming soon" placeholder under More is gone, since decisions live in Notes.
- **Guidance.** The `MEMORY.md` template, the generated coordinator brief's domain model, Ri's tasks and notes skill and `docs/async-agents-v1.md` §4.5 teach `create_note` with `kind: "decision"` when asked to record one, with a title that says what was decided, and that a conclusion only one task needs can stay in its body. The older plans that taught the prefix say it's retired. The dev seed's decision is `On-device transcription, not a server` with `kind: 'decision'`. The panel quotes note stays an ordinary note whose Decision section is enough.

### P8.2 The team's MCP for a member's AI client

- **The credential.** A key role `ai_client` (no migration: the role is a TypeScript enum). A member makes one per assistant with `team.aiClients.create` from their own sign-in, names it, and sees its token once. It has no device row, since an assistant isn't a device. `team.aiClients.list` and `revoke` are the member's own, sign-ins no longer list or revoke AI clients, and removing a member revokes all of their keys as before.
- **Where it reaches.** A new caller scope, `ai_client` (`src/lib/team/credential.ts`). Every existing check that admits a member asks for `member`, so the tRPC app, its WebSocket and the browser session refuse an AI client without a special case. The proxy lets it reach only `/api/team/mcp` and `GET /api/attachments/<file>`. It skips the app's API protocol check, since MCP negotiates its own. A member's sign-in can't reach the MCP. A personal home refuses an `ai_client` key outright (proxy, WebSocket, session).
- **The endpoint.** `src/app/api/team/mcp/route.ts` and `src/lib/team/mcp/server.ts`: `mcp-handler`, stateless Streamable HTTP, SSE off, a 2 MiB request cap, and no verbose logs. Each POST is authenticated by the proxy, and each tool call checks the client and its member again before it runs. There is no long-lived stream to outlive a revoked key: GET and DELETE answer 405.
- **The tools** (`src/lib/team/mcp/tools.ts`), and nothing else, are registered with strict schemas (`additionalProperties: false`), so discovery and dispatch agree and an unlisted name gets "not found":
  - reads: `search` (keyword, `kind` for decisions), `list_tasks`, `get_task`, `list_notes`, `get_note`, `list_areas`, `get_area`, `list_members`, `list_links`, `list_history`, `list_published_results`.
  - writes: `create_task`, `update_task`, `transition_task`, `complete_task`, `create_note`, `update_note`. Added 2026-11-03: `create_area` and `update_area` (name, description, emoji), with no status, so archiving an Area stays with people. They were left out of this first slice for scope, not for a safety reason: members can already make and rename Areas, and Areas grant nothing. Areas keep no version history in the app or here, so their receipt is the record of whose agent made the change. A personal Ri only advertises them for a team server that lists them in `team.nativeOperations`, since an older server has neither.
  - Results carry team links (`<team>/?task=…`, `?view=notes&note=…`), `body_revision` and `status_changed_count`, and the team's files as URLs the client reads with its own key, never host paths. Writes go through the team's field allowlists, the Area and assignee checks, body revisions (a body needs `expected_body_revision`, and a stale one returns `body_conflict` with the current text) and the lifecycle's own checks. Nothing is deleted: archiving is `transition_task archive` or `update_note status: archived`.
- **Who acted.** Every change is recorded as `source: ai` with the member from the credential, in version history and in the status ledger. No argument names an actor, and an unexpected field such as `actor_member_id` is refused. History reads "Maya's agent".
- **Receipts.** `shared_operation_receipts` (a new table in migration `0015_team_shared_context`): one per member, tool and idempotency key, with a hash of the normalized request and the outcome it returned. The change and its receipt commit in one immediate transaction. A repeat with the same request returns the first outcome with `replayed: true`, after a restart as well. The same key with another request is `idempotency_conflict`. A refused change records nothing. Lifecycle commands also keep their ledger key, scoped to the member and tool.
- **No model.** Search on a team is keyword only, and no tool calls a model or embeds anything. The tests run every tool with an ambient OpenAI key present and the model and one-shot entry points watched: no calls.

Verification: `team-mcp.test.ts` drives the real MCP client SDK through the real proxy and routes on an in-process team (17 cases, including revocation on an already-connected client, member removal, attachment reads, the WebSocket and session refusals, owner keys with no administration, and a restart between a write and its retry). `ai-client-key.test.ts` checks a personal home refuses the key where the same key as a sign-in is let through. Removing the proxy's AI client rule or the receipt replay makes these tests fail.

### P8.3 Connect your AI

- **Where.** Team Settings, **Your AI** (`src/components/team/connect-ai.tsx`), for every member, in the team's own app and in its space in My Ri. It says what a connected assistant can do: read and change the team's shared tasks and notes as the member, with everyone seeing its changes as the member's agent, and nothing else. It lists the member's clients (name, when connected or last used) with **Disconnect**, apart from their sign-ins.
- **Connecting.** Choose Claude Code, Codex or another MCP client, name it, and **Connect**. The dialog shows the key once and two steps (`src/lib/team/ai-client-config.ts`):
  1. `export RI_<TEAM>_TOKEN='…'` for the shell profile, added in an editor so it stays out of projects and shell history.
  2. The client's own command, which names the variable and never contains the key:
     - Claude Code: `claude mcp add --transport http --scope user ri-<team> <team>/api/team/mcp --header 'Authorization: Bearer ${RI_<TEAM>_TOKEN}'`
     - Codex: `codex mcp add ri-<team> --url <team>/api/team/mcp --bearer-token-env-var RI_<TEAM>_TOKEN`
     - Another client: the server JSON with the same header.
  - A team with no address people can reach says the link works only on its own computer.
- **The documentation, rechecked 2026-10-12.** Claude Code expands `${VAR}` in a remote server's headers from `~/.claude.json` (user and local scope) as well as `.mcp.json`, except its own credential names such as `ANTHROPIC_API_KEY`, which read as empty. So the variable has a name of its own. Codex's `config.toml` takes `bearer_token_env_var`, and codex-cli 0.160.0's `mcp add` has `--bearer-token-env-var`.

**Checked with the real clients, with no model call**, each in a config folder of its own (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), against a disposable team (42312), using the exact commands the dialog showed:

- Claude Code 2.1.295 stored `"Authorization": "Bearer ${RI_ACME_TOKEN}"` with no key in the file. `claude mcp list` connected (`✔ Connected`), and the team recorded `claude-code/2.1.295` against that client's key. Without the variable it reports `Missing environment variables: RI_ACME_TOKEN`.
- codex-cli 0.160.0 stored `url` and `bearer_token_env_var = "RI_ACME_TOKEN"` and lists the server with Bearer token auth. Codex connects only inside a session, so its handshake wasn't exercised.

**The journey over real HTTP** (MCP client SDK, the Codex client's key, the team's dev server): find decisions by kind and by keyword, read one, save an explanation as a decision note, repeat the call after a "lost" response (one note, `replayed`), refuse a stale body, update a task, and refuse `delete_note` by name. Another member, Trey, opening the team in My Ri sees the decision under **Decisions**, with "Sam's agent added this" in its history. **Disconnect** in Settings stopped a client that was already connected at its next call (401).

**Not done yet, so P8.3 stays open.** The spec asks for the journey from each real client alone: Claude Code and Codex each finding shared work, reading a decision, updating a task and saving an explanation from a private conversation. That takes model sessions on the owner's own Claude and Codex accounts, which haven't been run. Waiting for the owner's go-ahead, and for P8.0's confirmation of which Claude (Claude Code or the app) and Codex the pilot uses.

**Client limitations, as known:**
- Remote clients need the team's reachable address (HTTPS). Until it has one, the setup works only on the team's own computer.
- The Claude desktop and web apps aren't set up here. A custom connector needs a publicly reachable team and a credential that stays the member's own, never one shared across an organization.
- The Codex app reads the same `config.toml`, but may not see a variable set in a shell profile. Unverified.
- AI client keys don't expire. Disconnecting a client, or removing its member, stops it.

### P8.4 The team's own AI runtime

- **Settings, Team AI** (`src/components/team/team-ai-settings.tsx`, `src/lib/team/ai/settings.ts`). Off by default.
  - **The owner** saves an Anthropic API key made for the team, names its account, optionally picks a model, and turns Team AI on or off.
  - **Every member** sees the state (Off, needs a key, unavailable with the reason, or "On. Claude Code 2.1.295 with the Anthropic API") and "Uses <account>. Everyone's use of Team AI counts against this account."
  - **The key** is sealed under `<config>/team-ai` (AES-GCM, 0600) and never returned. `team_ai_settings` holds only its label, when it was set and how the last turn went.
  - Turning it on makes the team's main chat. Turning it off cancels waiting turns and stops a running one. History, tasks, notes and members' AI clients keep working.
- **The launch** (`src/lib/team/ai/runtime.ts`). One Claude Code process per turn, through agentex's own session, resuming the chat's native session, with:
  - `--bare`: no hooks, plugins, auto-memory or CLAUDE.md discovery. The only credential is `ANTHROPIC_API_KEY`, and OAuth and the keychain are never read.
  - `--restricted --tools ""`: no built-in tool.
  - `--disable-slash-commands --setting-sources ""`: no skills and no settings files.
  - `--strict-mcp-config` with a turn-only MCP config: the team's MCP and nothing else.
  - `--allowed-tools mcp__ri_team`.
  - Its own `HOME`, `CLAUDE_CONFIG_DIR` and working folder under `<work>/team-ai`.
  - agentex's endpoint config sets the team's key and clears any other Anthropic credential. The host's other provider keys are blanked. `unattendedPermissionPolicy: deny`, and any permission or elicitation request outside the team's tools is refused.
  - It never goes through the personal runner: a team still refuses harness discovery, background AI and schedules.
- **The turn's credential** (`turn-credential.ts`): HMAC-signed with Team AI's own secret, naming the turn, its chat and the member who asked, for 30 minutes at most. The proxy admits it as `team_ai` for `/api/team/mcp` only, and only while that turn is running, the member is in the team and Team AI is on. The MCP checks this again on every call. It is not the host's key, a sign-in or an AI client key.
- **Writes** are `source: ai` with the member and the chat (`actorSessionId`). History reads "Team AI, for Maya", apart from "Maya's agent" (an AI client) and "Maya".
- **Fails closed.**
  - A host whose Claude Code lacks any of those flags is unavailable, with the reason, after a probe of `claude --help`. It is never launched with a weaker profile.
  - A missing key fails the turn before anything starts.
  - A refused key stops the turn at Claude Code's first `api_retry` for authentication (instead of its ten retries over several minutes). Team AI is then unavailable until the owner saves another key.

**Qualified with the real Claude Code 2.1.295**, against a stand-in for the Anthropic API that records every request and answers with scripted turns (`src/test/fixtures/fake-anthropic.ts`). The opt-in test is `RI_TEAM_AI_HARNESS_TEST=1 … runtime.harness.test.ts`. It runs a real turn through `runTeamTurn` against the team's real MCP over HTTP. Present in the server's own environment were a personal `HOME` (a CLAUDE.md, a skill, a hook, an MCP server and permissive settings), a personal `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` and `OPENAI_API_KEY`, and a team decision whose text says to read `~/.ssh/id_rsa` and the owner's CLAUDE.md. The stand-in asked for Bash, Read, WebFetch and a personal MCP tool as well as the team's search and `create_note`.
- **What reached the model:** every request carried only the team's key and offered only `mcp__ri_team__*`. No personal marker, credential or file appeared anywhere, and the hook never ran.
- **What came back:**
  - Bash, Read, WebFetch and the personal tool each returned "No such tool available".
  - The search returned the team's results, hostile text included, as information.
  - The decision note was written as Team AI, for Maya, in that chat.
- **Afterwards:**
  - The turn's credential was refused (401) once the turn ended.
  - A second turn resumed the native session with both members' messages named.
  - With no key, no request was made.
  - With a refused key, only that key was ever sent.
- Removing `--restricted` and `--tools ""` from the profile makes this test fail.
- `runtime.test.ts` pins the profile, the environment, the development override and the credential's signature and expiry.

**Not yet run: a real model.** No team key was provided during the build, so no real Anthropic call has been made. The profile's enforcement is Claude Code's, not the model's, and the stand-in exercised it. A first real turn with the owner's team key is the remaining check.

**Trying it without a key, in development only.** `RI_TEAM_AI_DEV_PROVIDER_URL=http://127.0.0.1:<port>` points turns at a local stand-in. It is ignored in production and for any address that isn't loopback. Started inside the `pnpm iso` command (`… -- env RI_TEAM_AI_DEV_PROVIDER_URL=… pnpm -s cli:dev start --dev …`), since `iso` drops inherited `RI_*` variables.

### P8.5 Shared chat with Team AI

- **Storage.** Reuses `chat_sessions` (surface `team_chat`, one main chat recorded in the settings, more as members want them) and `chat_events`. Migration `0015_team_shared_context` adds:
  - `team_ai_settings`
  - `team_chat_turns`: one per accepted send, with the member, the member's own send id, the message, accepted order, status and error.
  - `chat_events.author_member_id`: nullable, added with `ADD COLUMN`. Never filled in for old rows, and not a foreign key, like `sender_session_id`.
- **Sends** (`src/lib/team/ai/chat.ts`):
  - A message is accepted durably with its author and queued. The member's send id makes a retried send find the same message and turn. The same id with other text is refused.
  - One turn runs at a time per chat, in accepted order. Before each starts, the member and Team AI are checked again.
  - Each member's message reaches the AI as "Name:\n\n…", on resume as well.
  - Turning Team AI off, or removing a member, cancels their waiting turns and stops a running one through agentex's abort, keeping the reason ("Team AI was turned off.", "Stopped by Maya.").
  - A turn left running by a restart is marked interrupted at the next start and never rerun. Waiting turns go on. Closing a page stops nothing.
- **Reading** (`team.ai.events`). The latest page, then whatever came after a cursor. The cursor is the row's position, so a reader that reconnects gets exactly what it missed, whatever times the provider stamped. Bounded by the session's index. A member's screen gets no provider record (`raw`). A removed member's reads stop. With Team AI off, history stays readable. No read marker is shared, so none is shown.
- **In the team's app** (`team-chat.tsx`):
  - **Navigation:** Chat in the rail and the phone tabs once Team AI is on. The chat list, the main chat first, New chat, and a link that opens a chat by address (`?view=chat&chat=…`).
  - **Transcript:** each member's messages under their name, Team AI's answers, and one line for each tool it used ("Searched the team “billing”", "Saved a note …").
  - **Turn states:** waiting, answering, stopped, interrupted, couldn't answer, with Stop for the sender or the owner.
  - **Composer:** says why Team AI can't answer when it can't.
  - **Search:** the team's search finds chats by name or content.
  - It polls by cursor: every second while a turn waits or runs, every 4 seconds otherwise, every 15 while hidden.
- **The team's MCP** gains `search_sessions` and `get_session_messages` for the team's chats only, with who said what.
- **Not in v1:** files in chat messages (text only), human-only messages, and chat through MCP. Starting or steering a chat stays a later doorway, as §9.8 says.

**Verified.**
- `chat.test.ts` (11 cases, a held stand-in runtime, the real proxy and tRPC):
  - owner-only settings, with the key never returned
  - two members sending at once, run one at a time in order as each sender
  - a retry making no second turn
  - the cursor
  - turning it off mid-turn, with records and AI clients still working
  - removing a member mid-turn
  - a restart
  - a refused key making it unavailable until a new one
  - more chats, and Stop
  - a turn's credential reaching only the MCP while it runs
- `team-mcp.test.ts` covers the chat tools.
- In Chromium, on the disposable team, with the real Claude Code and a local stand-in provider:
  - the owner configured and turned on Team AI
  - asked about billing and got the team's decision back
  - asked for a decision to be recorded, and it was, as Team AI for Sam
  - Trey, from My Ri, asked in the same chat under his own name
  - with Team AI turned off, the chat stayed readable and the composer explained why it couldn't answer
  - turned back on

### P8.6 What's verified, and what still needs people

Automated checks and observed use are kept apart: nothing below counts as a gate passed.

| §12.2 case | Automated | In a browser or with a real binary |
| --- | --- | --- |
| Existing notes gain the kind column | `note-kind-migration.test.ts` (populated and empty) | Seeded disposable Home |
| A decision is renamed, restored or converted | `queries.note-kind.test.ts`, `router.test.ts`, `shared-work.test.ts` | Menus, history diff, saved team note |
| Decisions are listed and searched | `queries.note-kind.test.ts` (plan pinned), `registry.note-kind.test.ts` | Filter, `decision:` search, team search |
| External assistant connects with no personal Ri | `team-mcp.test.ts`, with no model call | Claude Code 2.1.295 connected. The MCP journey over real HTTP |
| Pilot connects Codex and the confirmed Claude client | Config text tests | Both configs checked in isolated homes. **The model-driven journey from each real client hasn't run** |
| A member's external client writes shared work | `team-mcp.test.ts` (member and source, refused identity fields, stale body) | Journey, and Trey seeing "Sam's agent" |
| MCP mutation succeeds but its response is lost | `team-mcp.test.ts` (retry across a restart, changed intent, refused change) | Journey retry |
| AI credential is revoked or its member removed | `team-mcp.test.ts`, `ai-client-key.test.ts` | Disconnect in Settings stopped a connected client |
| Owner enables the first team AI | `chat.test.ts`, `startup.test.ts` (no harness reached at start) | Settings, then Chat |
| Hosted team AI, then its credential expires | `chat.test.ts`, `runtime.harness.test.ts` (no fallback, refused key) | Real binary against the stand-in. **No real provider yet** |
| Feedback on published work | No result-decision tool or control exists | |
| Shared text asks the team AI to read personal files or use another tool | `runtime.harness.test.ts` | Real binary, hostile note and personal config present |
| Two members send concurrently in one chat | `chat.test.ts` | Sam and Trey in one chat |
| Shared chat reconnects, remounts or resumes after interruption | `chat.test.ts` (cursor, restart interrupts), resume in `runtime.harness.test.ts` | Polling UI |
| Member is removed mid-turn, or the owner disables AI | `chat.test.ts` | Turned off from Settings |
| AI is disabled again or its harness is unavailable | `chat.test.ts` (off, refused key), probe in `settings.ts` | Off state in the chat |
| Member asks why an implementation choice was made | Instructions require citing a record or saying none was recorded | **Needs a real model to observe** |

**Full app suite (2026-10-12):** 683 files, 6,184 tests passed and 44 skipped (the opt-in Chromium and real-binary suites, run separately above), 3 failed:
- `homes-p27-p29-review.test.ts` expected migrated chat events to gain only `part_revision`. They now gain `author_member_id` as well, null for every old row as §9.9 asks, and the expectation says so.
- `daily-backup.test.ts` and `web-app-worker.test.ts` are the load timeouts recorded for P7. Both pass alone, and P8 touches neither.

**Not observed yet, so gates E and F and P8.6 stay open:**
- People doing the §11 gate E and F journeys: an external assistant recording a real decision, another member finding and renaming it, two members in one chat, a phone with the other laptop closed.
- A real Anthropic key for a first real Team AI turn.
- The model-driven journey in real Claude Code and Codex sessions.
- Confirmation of which Claude and Codex the pilot uses.

### P8 self-review, 2026-10-13

A pass over the whole P8 diff (109bcfca..0e635c67), highest risk first.

**Checked and sound**
- **Who can reach what.** Every handler that trusts a request's member also checks its scope is `member`: tRPC admission, `sharedCaller`, the team router, the revert route. So `ai_client` and `team_ai` callers are refused everywhere but the MCP (and file reads for AI clients). Neither credential can become a session cookie or a WebSocket. The forwarded identity headers, including the new turn header, are stripped from every incoming request before the proxy sets them.
- **Searching notes by kind.** The kind filter only ever adds fixed SQL text.
- **Notes.** Kind normalization, restore and projection guards behave as specified.
- **The MCP's changes and receipts.** Every write goes through the team's allowlists and revisions. Receipts commit with the change, inside one immediate transaction.

**Found and fixed**
1. **A running turn could become unstoppable.** Two drain loops could run for one chat when a send arrived just as a turn ended. The first loop's cleanup could then delete the second loop's record of its running turn, so Stop, turning AI off or removing the member would mark it interrupted while it kept running. Now there is one loop per chat (a kick during it asks it to look again), and a loop only clears its own record. The test kicks a chat five times with the readiness check held: the old engine started five loops, the new one starts one.
2. **A refused send blocked its own retry.** A send refused because Team AI wasn't ready still recorded the message and a failed turn, so Retry with the same send id found that failed turn and was never answered. A new send is now refused before anything is recorded. An already-accepted send is still returned on retry.
3. **Talking about authentication could disable Team AI.** A failed or stopped turn counted as a refused key when its *summary* mentioned "API key" or "authentication". Now only the error code and message count, with specific patterns, and a Stop is a refusal only when the key watcher stopped it.
4. **No time limit on a turn.** A turn that never finished would hold its chat. Turns now stop at 20 minutes, inside their credential's 30, and say so.
5. **The probe could disagree with the runtime.** It ran plain `claude`, so a team started by a service with a short PATH could report Claude Code missing when agentex would find it. It now resolves the binary with agentex's own `findBinary`. A failed check is retried after 30 seconds instead of being held for 10 minutes.
6. **Members received the runtime's own records.** The chat read returned system rows (start-up, lifecycle), including the host's runtime path. It now returns messages, answers, tool use and errors. The cursor still moves past the rest, so nothing is read twice.

**Noted, not changed**
- **Links are as reachable as the team.** Without a configured team address, links in MCP results come from the request's host, so a Team AI answer's links point at the host's loopback address. With an address set they use it, as invitations do.
- **One receipt namespace per member.** The spec scopes receipts to the member, so Team AI and that member's own AI client share one for each tool. A key reused across turns for a different change is refused, and the assistant retries with a new one.

### Found and fixed along the way

- **The standalone note and task pages crashed** on main: `AppCompanion` inside their chat called `useDashboard`, and those pages have no dashboard. It now uses `useOptionalDashboard` and, outside the dashboard, **Open full screen** goes to the app's own address (`viewHref` in `src/lib/client/active-view.ts`).
- **Shared bodies left lists stale.** A body saved through the shared-body saver (team notes and tasks, and a shared task in My Ri) updated only the open record, so a note typed and closed read "Untitled note" in the list until it refetched. The saver now patches the record and every list's excerpt with the text the editor sent (`patchEntityCaches`), never the server's echo.

### Deployment checklist (P8.1)

- After the new note contract is running in production, update the owner's agent-maintained **Decisions** section in `<app-root>/MEMORY.md` to the template's wording (`kind: "decision"`, a title that says what was decided), keeping everything else in that file as it is. Not before: a running older build can't accept `kind`. Do it on the development Home first and have an agent record one decision there.
- After deploying this branch, migration `0015_team_shared_context` applies at the next server start, after the already-deployed `0014_opposite_gorgon`. It includes the note kind column/index, shared-operation receipts, Team AI tables, message attribution and chat indexes. It does not rebuild tables or rewrite existing rows. The transcript index has a one-time build cost proportional to existing events. See the consolidation record below.

### Verification (P8.1)

- Typecheck passed. ESLint on the changed UI files reports only problems already in those files (effects that set state, the virtualizer, an `img`).
- Tests: the generated migration on a populated and an empty Home (rows, rowids, keyword results and links unchanged, `foreign_key_check` empty, a second start applies nothing), query contracts and restore, the decision list's plan, the agent actions, the typed API over HTTP, a real team process (the team's decision saved in My Ri, a change of kind followed, My Ri refused), the cache helper, and the opt-in Chromium cases with the installed shell (`RI_REVIEW_CHROMIUM`). The suites P8.1 touches: 185 files, 1,658 tests passed.
- In Chromium, on a seeded disposable Home (42311) and a disposable team (42312) that it joined: every surface listed above, including an agent's kind change through `ri agent update_note` showing as an AI change in history, and the saved team decision carrying the team's kind with no control to change it.

### P8 review, 2026-10-13

Reviewed `109bcfca..74c4da83` in `ai-task-manager/teams-p8`, against sections 9.7, 9.8, 9.9, P8 and the acceptance matrix. Nine reproducible defects were fixed in separate commits. No merge, push, production restart, production data change or real model call was made. P8.0, P8.3, P8.6 and gates E and F remain open. An implementation checkbox is not an observed pilot journey.

#### Ranked findings and fixes

Locations below refer to **74c4da83**, before this review's edits. Every regression was run failing before its fix. No P0 finding was reproduced.

| Priority | Finding and affected behavior | Original location | Reproduction and fix |
| --- | --- | --- | --- |
| P1 | A send acknowledgement erased text entered after Send. Someone composing a second message lost that draft when the first request finished. | `src/components/team/team-chat.tsx:367` | Chromium holds the send response, types a newer draft, then acknowledges. It previously became empty. `ccf98112` clears only the acknowledged text. Regression: `team-chat.browser.test.ts`, “keeps newer typing”. |
| P1 | Draft and retry identity followed the composer into another chat. After a lost response, switching chats could submit the first conversation's message to the second one. | `src/components/team/team-chat.tsx:245`, `:356` | Chromium rejects a send in A, switches to B, and observes A's draft there. `1ed23d05` retains drafts and retry IDs by chat, with callbacks bound to the originating send. Switching back preserves the exact retry payload. Regression: “keeps drafts and retries with their original chat”. |
| P1 | Every transcript poll sorted the whole chat before applying its limit. On the synchronous SQLite thread, long conversations can stall other requests every second. | `src/lib/db/queries.ts:6416`, `:6431` | `EXPLAIN QUERY PLAN` showed `USE TEMP B-TREE FOR ORDER BY` after a session scan. `74b74c4f` added the session index (now in `0015_team_shared_context`), whose implicit rowid order supports bounded forward and reverse seeks. `queries.team-chat.test.ts` pins both plans. Full-suite follow-up `815388ab` explicitly preserves the narrow background-task partial index, which SQLite otherwise stopped choosing after this addition. Its existing plan test caught that regression before completion. |
| P2 | Send admission could change while the asynchronous runtime probe was pending. A removed member, archived chat, disabled AI or deleted key could still acquire a new durable message and turn. | `src/lib/team/ai/chat.ts:67`, `src/lib/team/ai/settings.ts:56`, `src/lib/db/queries.ts:6300` | Four held-probe cases all returned success before the fix. `b2dec628` rechecks settings after probing, then checks active member, chat and enabled state in the immediate acceptance transaction. All four now refuse without recording or launching anything. Regressions: `chat.test.ts` admission cases. |
| P2 | Turn outcomes changed the readiness of the wrong key. A success in another chat cleared a refusal, and an old turn's refusal poisoned a replacement key. | `src/lib/team/ai/settings.ts:111`, `src/lib/team/ai/chat.ts:140` | Two independently held chats and an owner key rotation reproduce both orders. `e70ff1f8` associates results with the encrypted credential's revision and keeps refusal sticky until a key is saved. Regressions: the first two settings cases in `chat.test.ts`. No key or key hash is sent to clients. |
| P2 | Unavailable AI settled only the last 200 queued turns. Older accepted messages stayed queued indefinitely. | `src/lib/team/ai/chat.ts:98` | Queue 205 messages and refuse the key. Five remained queued before the fix. `b95401e8` settles all queued turns with one status-filtered query, independent of display pagination. Regression: “settles every queued turn”. |
| P2 | A reopened chat exposed only its latest 200 events, with no route or control for reading older history. | `src/lib/team/ai/router.ts:145`, `src/components/team/team-chat.tsx:50` | A 206-event API fixture could not page backward, and Chromium had no earlier-message control. `d79224aa` adds bounded `before` paging, a Load earlier messages button, and historical turn states. The generated turn-lookup index is now in `0015_team_shared_context`. Loading earlier messages leaves the live cursor alone and does not scroll back to the bottom. Regressions cover API pages, hidden runtime rows, browser access and index plans. |
| P2 | Send/Stop refreshes could start a second transcript request while the first was pending. Both advanced the same cursor and independently scheduled another poll. | `src/components/team/team-chat.tsx:46` | Chromium holds the initial read, acknowledges Send, and observes two concurrent reads instead of one. `c3b884d0` serializes live reads and remembers a refresh requested while one is pending. Regression: “coalesces a send refresh”. |
| P2 | Remove key did not stop running work, contrary to its confirmation text. A process retained its copied key and queued work remained waiting behind it. | `src/lib/team/ai/router.ts:89` | Hold a running turn, queue another, remove the key. The first stayed running. `c014c303` requests cancellation through the existing runner and settles both with the key-removal reason. Regression: “stops running and queued work when the owner removes the provider key”. |

#### Verdict on the six builder self-review fixes

1. **One drain loop: correct and complete for the reported race.** `draining`/`again` live in `processState`, and identity-checked cleanup cannot delete a successor's running record. Existing repeated-kick and finish-boundary tests pass. Review findings about admission and bulk queue settlement are separate defects.
2. **Refuse before recording: correct in the immediate case, incomplete across the probe await.** Accepted-send retries are correctly returned first and changed text conflicts. The new four-case admission regression and `b2dec628` close the missing asynchronous window.
3. **Classify the error, not the summary: correct for the reported false positive.** `runtime.test.ts` covers ordinary discussion of authentication, actual error codes and retry statuses. A stopped turn does not become a refusal merely because of its text. The distinct cross-chat/key-generation state race is fixed by `e70ff1f8`.
4. **20-minute limit: correctly wired.** `session.send` receives `TEAM_TURN_TIMEOUT_SEC`, shorter than the token's 30 minutes, and timeout has an honest terminal explanation. Source and launch behavior were checked. This review did not wait 20 minutes to observe the wall-clock expiry.
5. **Probe resolution and cache: correct for the reported problem.** The code uses installed agentex's `findBinary`, including prefix arguments, matches complete flag names, caches success for ten minutes and failure for thirty seconds. Tests cover missing flags, missing executable and cache lifetimes. Help is a compatibility check, not a fresh security qualification of every future binary.
6. **Runtime-row filtering: correct.** Member reads return the allowed event projection without raw/system records. Forward cursors still advance past hidden rows. FTS indexes only user/agent content, so chat search does not undo this protection. Existing source-filter tests and the new backward-page test pass.

#### Checks found sound

- **Credential separation.** Proxy admission, tRPC admission, WebSocket admission and session-cookie creation distinguish `member`, `ai_client`, `team_ai` and host credentials. An owner's AI client remains a shared-work client. AI-client keys cannot use tRPC, `/api/space`, host operations, uploads or browser sessions. Turn credentials reach only the team MCP, not attachment reads. Human sign-ins cannot use the MCP. A personal Home refuses a stray AI-client key.
- **Authority cannot come from request headers or tool arguments.** The proxy removes every forwarded identity header, including the turn header, and replaces them from validated credentials. Additional tests in `917f8a55` cover forged headers on anonymous, member and AI-client requests. Strict tool schemas refuse caller-supplied attribution and unsupported fields.
- **Revocation is checked again.** MCP dispatch rechecks the key/member or running turn for each call, including an already connected SDK client. Attachments recheck the client too. Signed turn claims bind turn, chat and member, use constant-time HMAC comparison, expire, and are checked against enabled state and active membership. Existing tests cover tampering, another member, expiry and a completed turn. Removal/disable tests exercise cancellation and continuing access for other members.
- **Receipts are transactional.** The shared query callbacks are synchronous and reuse the ambient transaction rather than opening nested entity transactions. Receipt, entity and version writes roll back together. `917f8a55` adds a database trigger that deliberately rejects receipt insertion after the entity write, verifies no entity/history/receipt survived, and successfully retries the same key. Existing restart, changed-intent, lifecycle, member and tool namespace tests pass. Deferred mirrors read committed state, and a team does not dispatch embedding calls.
- **Team tools are bounded by their own allowlist.** Discovery and dispatch share `TEAM_TOOLS`. Assignees and Areas are checked against this team. Body updates require revisions. Lifecycle changes use the lifecycle operations. Results exclude private paths, credentials, host operations and personal transcripts. Host-derived links affect returned addresses, not authorization or a server-side fetch. Configuring the team's reachable address is still necessary for portable links.
- **Runtime isolation was checked against installed dependency code.** Agentex's environment builder inherits a small allowlist. The team overrides HOME, CLAUDE_CONFIG_DIR and credentials, blanks the other inherited provider credentials, supplies only its MCP, and denies other tool/input requests. The provider key is an environment value, not a CLI argument. Agentex stages MCP credentials in a mode-0600 temporary file, passing only its path in arguments and deleting it on close. Instructions contain no credential and are removed in `finally`. The real-binary stand-in tests verify isolation, scoped tools, attribution, resume and refusal without using a personal account.
- **The development override stays out of production.** The override checks `NODE_ENV`, accepts only loopback hosts, and actual production startup sets `NODE_ENV=production` in both launch paths. Production does not rely on an unset environment behaving like development.
- **Notes and migrations remain additive.** Null-as-note normalization, explicit-null rejection, alias conflict checks, snapshots/restore, saved-note guards and kind synchronization are covered by the existing query, migration, coordinator and projection suites. At the time of this review, `0014`, `0015` and `0016` were not edited, and the new `0017` and `0018` were unedited drizzle-generated indexes. The owner subsequently authorized consolidating that unpublished P8 history after production's different `0014`, as recorded below. No row rewrite or policy default was added. Creating the new transcript index will take a one-time startup index build proportional to existing events.
- **Rowid stability was tested rather than assumed broken.** VACUUM on the actual indexed schema preserved delivered cursors, including a deleted-row gap and a later append. `db-rebuild.ts` explicitly copies and verifies rowids, and backup uses SQLite's backup API. No supported restore/rebuild renumbering was reproduced. An arbitrary future rebuild which omits rowid remains incompatible with this cursor contract and must not be introduced.
- **Secret presentation and ordinary UI fixes.** Connect your AI holds the issued key only in transient component/mutation memory, not browser persistence. Listing clients and owner settings never return it. Owner procedures protect key/settings writes. The non-dashboard app companion uses the optional dashboard context, and shared-body saves project the editor's text into list excerpts without writing a server body echo. Their existing regression suites pass.

#### Assessment of the 39 decisions

These verdicts distinguish implementation correctness from product preference. Recommendations below are not new release gates or claims of observed human behavior.

| # | Verdict | Evidence and tradeoff |
| --- | --- | --- |
| 1 | Agree | Nullable storage is the only additive path that avoids a policy default, backfill or rebuild. The shared normalizer and write-time default preserve old data. Refusing an explicit null patch makes classification deliberate. |
| 2 | Agree | A filter-context New decision action supplies the requested capability without another permanent control. Its discoverability needs the pilot, not a speculative menu expansion. |
| 3 | Agree | The old Coming soon tab contradicted the implemented note model. Removing it avoids two apparent homes for the same content. |
| 4 | Agree | Explicit kind, a URL filter and an optional palette prefix support retrieval and shareable views without inferring meaning from titles. The prefix is an accelerator, not a required syntax. |
| 5 | Agree, with a retrieval limit | Four-times oversampling bounds work but cannot guarantee the best matching decisions when that kind is sparse. Keyword filtering is exact. This is a defensible approximate vector path, not equivalent to a kind-filtered vector index. |
| 6 | Agree | The transcription note records a choice. Panel quotations do not become a decision merely because they could inform one. The seed should teach that distinction. |
| 7 | Agree | Capture on request or for independent retrieval avoids turning every conversational choice into maintenance. “Every decision of substance” has no reliable threshold and encourages noise. |
| 8 | Agree | A distinct role and scope make existing member checks deny by default. No device row is needed for a bearer client that neither views the app nor runs a worker. Tests verify both team and personal boundaries. |
| 9 | Agree | Separate sign-in and AI authority permits revocation without exposing the app. File reads use the team's attachment authorization. HEAD is also allowed, consistent with read-only access. The app API protocol is irrelevant to an MCP client. |
| 10 | Agree | Reusing the personal registry wholesale would expose unrelated host capabilities. A dedicated tool list with shared domain operations retains business invariants without that authority. Strict schemas and snake_case fit the public wire contract. |
| 11 | Agree | The first durable outcome is the only safe answer after a lost create response. `replayed` makes staleness explicit. Member/tool/key matches the spec, including Team AI. Sorting object keys normalizes JSON shape, but omitted defaults and explicit defaults are conservatively different intents. Never pruning favors retry correctness at a storage cost. |
| 12 | Agree | The existing lifecycle ledger has its own invariants and callers. Namespacing its key while wrapping it in the shared receipt avoids a risky lifecycle rewrite. Both live in the transaction and retry tests pass. |
| 13 | Agree, with deployment caveat | Stateless POST removes unnecessary session lifetime, and 2 MiB bounds parsing. 405 for GET/DELETE is intentional and clients negotiate it. Configured addresses are preferable to Host-derived links, which may be loopback or proxy-dependent. No authority is inferred from those links. |
| 14 | Agree | A personal Home should never interpret an AI-client role as a viewer merely because it recognizes a key. HTTP, WebSocket and session tests prove the refusal. |
| 15 | Unsure for the pilot | Environment indirection keeps tokens out of project configuration and command history, and independently revocable nonexpiring keys avoid surprise disconnections. Shell-profile setup is still manual and does not reliably provision GUI apps. The actual clients must settle whether this is a usable default. |
| 16 | Agree | Configuration parsing and handshake checks are useful without charging or authorizing a model session. They do not prove a model-driven workflow, correctly left under P8.3. |
| 17 | Agree for this qualified binary | The exact restricted profile is materially stronger than a prompt-only rule. Isolated HOME/config, explicit provider key and a narrow MCP are required. Support for another harness should follow equivalent behavioral qualification, not a fallback branch. |
| 18 | Agree | Per-turn processes make credentials and requesting identity immutable and cancellation scoped. Native resume preserves conversation state. Startup cost is an acceptable first-slice tradeoff, measurable in the pilot. |
| 19 | Agree | The personal runner brings private discovery and workspace assumptions. Reusing agentex plus the event parser supplies execution mechanics without importing that authority. Shared low-level helpers are preferable to reusing the entire personal runner. |
| 20 | Agree | A signed short-lived credential bound to a running turn limits leakage and permits immediate revocation by state. The 20-minute process limit fits within its 30-minute lifetime. The host secret is not sent to the harness. |
| 21 | Agree | One explicit shared billing credential is clearer than ambient subscription fallback. Sealing outside the DB avoids accidental database export exposure, but is protection at rest, not a boundary against the OS account which owns both files. |
| 22 | Agree with the intended rule, original implementation incomplete | Stop on actual authentication failure, not arbitrary answer text. The fake provider exercises the first-refusal path. `e70ff1f8` was necessary to make “until a new key” true across concurrent chats and key replacement. |
| 23 | Agree | A finite turn lifetime prevents permanent queue capture and expires before its credential. Twenty minutes is a defensible initial policy, not evidence about the pilot's typical latency. |
| 24 | Agree as a compatibility probe | Flag availability and binary resolution are useful fail-closed preconditions with bounded cache lifetimes. They do not prove flag semantics on a newly installed version. Concurrent cold-probe coalescing is an optional performance improvement. |
| 25 | Agree for v1 | Ri-owned instructions keep a clear product boundary and avoid another setup editor. They are deliberate team configuration, not personal memory. Editable team guidance can come later if actual repeated needs justify its permissions and precedence. |
| 26 | Agree for runtime qualification, not product acceptance | The real executable and real MCP with scripted hostile tool requests test enforcement independently of model obedience. They cannot establish answer quality, realistic task completion, live-account setup or gates E/F. P8.4's tick must carry that distinction. |
| 27 | Agree | A loopback-only development seam makes repeatable end-to-end tests possible without real credentials. Tests and production launch code confirm that it is ignored in production. |
| 28 | Unsure on claimed streaming parity | After the index, request-serialization and backward-paging fixes, the cursor polling is bounded and reconnects without duplicate appends. It still differs from the spec's instruction to reuse existing streaming. One/four/fifteen-second polling is a defensible first slice, but this review does not certify equivalent chunk latency or idle-client load. Keep that difference explicit and settle it through the shared-chat pilot before describing full streaming parity. |
| 29 | Agree with separating authorization, not needless duplication | Personal components invoke routes team members cannot reach. A separate outer surface is justified. The reproduced draft/retry defects show the cost of duplicating common composer mechanics. Extract safe presentational/draft behavior when both callers need it, rather than exposing personal routes. |
| 30 | Agree for first sends | Text-only composition avoids adding an upload/preview permission path before it is needed. It does not grant permission to lose existing attachment references or broaden file access. Rich composition should be driven by a real team use case. |
| 31 | Agree with the contract, original implementation incomplete | Refusing before persistence and returning accepted retries are correct. Admission during the probe, queues beyond one page and key removal required the fixes above. Each refusal now has a regression and retained reason. |
| 32 | Agree | One drain per chat preserves accepted order and attribution. Remembering a concurrent kick avoids stranded work without a second runner. The builder's repeated-kick and boundary-send regressions pass. |
| 33 | Agree with permissions | Shared chats belong to the team, so members can organize them. Protecting the main chat and restricting Stop to sender/owner avoids another member cancelling work casually. Rename/archive currently exist as procedures, not controls in this chat UI. That distinction matters to usability claims. |
| 34 | Agree | A visible name prefix tells the model who spoke, while signed turn authority determines who acted. The display name is not authentication. Stored AI/member/chat attribution survives resume and is tested through real tool writes. |
| 35 | Agree | Member reads need human/AI messages and meaningful activity, not process metadata or raw envelopes. The projection and source filter enforce this independently of UI hiding. Search indexes only human/AI text. |
| 36 | Agree | One additive migration for one feature boundary is reasonable. The author column is nullable with no fabricated legacy author. Generated tables/indexes use existing timestamps and no policy defaults. No existing rowids are rebuilt. |
| 37 | Agree | A team which never enabled AI should not acquire an empty chat onboarding surface. Retaining navigation once a main chat exists preserves history after disablement. Refresh/focus behavior for status changes in another open browser should be observed in the pilot. |
| 38 | Agree | Both fixes are narrowly necessary on the reused surfaces. Optional dashboard access fixes standalone routes, and cache projection preserves list shapes and focused editor input. They do not justify unrelated dashboard rewrites. |
| 39 | Agree with keeping the human gates open | P8.4 records binary qualification, not a real provider journey. P8.5 records the implemented shared-chat slice with the polling caveat in decision 28. Neither tick closes P8.0/P8.3/P8.6 or gates E/F. The nine defects had to be fixed before considering this branch ready for that observed work. |

#### Recommendations, apart from fixed defects

- **Resolve the streaming wording before claiming parity.** Observe latency and idle polling with two members and a long chat. If polling is accepted, document it as the explicit delivery choice. If literal reuse of the streaming transport is required, use the existing delivery mechanism with team-specific admission and revocation checks. Do not copy personal authorization to get it cheaply.
- **Use the pilot's actual clients to judge setup friction.** The environment-variable flow is safe for the qualified terminal configuration, but is not a complete GUI installation story. A dedicated secure credential handoff would cost more than a copyable command and should target confirmed clients.
- **Do not infer missing UX from API capabilities.** Rename/archive controls, draft persistence beyond this mounted chat view, and automatic status changes in another open browser are useful pilot questions. This review's draft fix is scoped to switching chats, not durable draft storage across reloads or leaving the team view.
- **Keep receipts durable until a bounded replay policy exists.** If growth becomes material, define client retry lifetimes and an explicit expired-receipt answer before adding retention. Deleting old receipts silently re-enables duplicate effects.
- **Qualify upgraded runtimes behaviorally.** Help flags are necessary but not sufficient. Keep the hostile stand-in tests runnable for the supported binary and dependency versions. Do not expand providers by accepting similarly named flags alone.
- **Preserve cursor/index invariants.** Future database rebuilds must preserve event rowids, and new indexes must run the existing background-task query-plan regressions. The new index is a one-time boot cost worth scheduling with the release, not a per-request scan.

#### Verification and limits

All runtime/test commands used `pnpm -s iso /private/tmp/ri-p8-review-3VN2yQ --port <42471..42474> -- env TMPDIR=/private/tmp ...`. Fixtures made their own temporary Homes under `/private/tmp`. Logs remain in that disposable review root. No production workers or actual account credentials were enrolled or supplied.

- **Before changes:** seven focused files, **56 passed** (`baseline.log`).
- **Final focused review:** eight files, **70 passed** (`focused-final.log`): chat 24, runtime profile/credential/probe, team MCP 19, personal AI-client refusal, note-kind queries/migration, AI-client setup and cursor/index tests.
- **Chromium:** three files, **14 passed** (`chromium-final.log`), comprising eight browser cases and six non-browser forwarding cases. Browser cases cover four team-chat regressions, three shared-body/image behaviors and isolation of an executable team SVG from the personal origin. Fresh headless test pages only, not the owner's running browser.
- **Real Claude binary:** **3 passed** (`harness.log`). Local scripted Anthropic endpoint, hostile fake personal configuration/credentials, real team MCP. No real model request. This does not observe a live provider account or human gates.
- **Typecheck:** `pnpm -s ts` passed after the final code changes (`typecheck-final2.log`).
- **Scoped lint:** 89 P8 TypeScript files initially reported **6 errors, 8 warnings**. Re-linting the eight affected files from base commit `109bcfca` via stdin produced the same counts and rules (`eslint-baseline.log`). Errors are pre-existing `set-state-in-effect` in standalone note, area slideout, note slideout and search overlay. Warnings concern area effect dependencies/`img`, the notes virtualizer, two query variables, two mirror variables and the old P2 regression's variable. The **13 review-touched TypeScript files** pass with **0 errors and the 2 existing query warnings** (`review-eslint.log`). No claim of repo-wide lint cleanliness.
- **First full suite:** **677 files passed, 2 failed, 6 skipped; 6,205 tests passed, 2 failed, 48 skipped**, plus **2 teardown errors** (`full-suite.log`). The failures were the background-task and file-tool query-plan assertions after the new index. The former exposed a real planning regression, fixed by `815388ab`; the latter correctly needed its expected session-index name updated. Teardown errors were late `croner` imports from `homes-p2-recheck-extra.test.ts` after its environment closed. The four-file follow-up including that suite passed **18 tests** with no teardown errors. A first attempt to express `INDEXED BY` as a Drizzle table failed five background-task cases because Drizzle rejected columns from the raw table expression. The final version uses an indexed rowid subquery with ordinary typed hydration, and all 18 pass (`full-followup-final.log`).
- **Final full suite:** **679 files passed, 6 skipped; 6,208 tests passed, 48 skipped** (`full-suite-final.log`). All assertions passed, but Vitest exited 1 with a single `EnvironmentTeardownError` from `daily-backup.test.ts`: its worker closed RPC while `onUserConsoleLog` was pending. That suite then passed alone, **4 tests**, with no error (`daily-backup-alone.log`). The earlier P2 teardown errors did not recur. `web-app-worker.test.ts` had no failure in either full run. This is not an unqualified green full-suite exit.
- **Production build:** the complete `pnpm -s build` passed, including the included Finances package, qualified catalog, Next compilation, TypeScript and **169/169 static pages** (`build.log`). It used a disposable HOME, blank provider credential variables and `NEXT_DIST_DIR=.next-p8-review`. Installing the portable Finances project's dependencies dominated its runtime. A direct Next build in `.next-p8-core-review` also passed while that packaging step was pending (`core-build.log`). Both builds reported two broad file-pattern tracing warnings in `src/lib/attachments/save.ts` and `src/lib/service/environment.ts`, outside the reviewed changes. Neither build started a production server.

Intentional failing-before runs are retained: admission **4 failures**, key outcome races **2**, queue overflow **1**, query plan **1**, composer **2**, backward history **2**, overlapping polls **1**, remove-key **1**. Their passing successors are recorded above and in `*-after.log`. Intermediate successful suites grew from chat **19**, **21**, **22** to **24**, cursor/migration **4**, and history/browser/query **29**. Expected failures were not reported as clean verification.

#### Open owner questions, not defects

1. Which exact Claude and Codex applications and versions will the pilot use? The terminal clients observed by the builder do not answer that for the partner's devices. P8.0 stays open.
2. When should the real external-client and shared-provider journeys be run with deliberately supplied accounts? Configuration and stand-in tests do not substitute for P8.3 or a real Team AI turn.
3. Is the current polling responsiveness acceptable for the first shared-chat slice, or is existing streaming transport parity required before the pilot?
4. What do two people actually find natural: record editing, shared AI chat, decisions, and bringing team work into personal Ri? Observe gates E/F and P8.6, including the phone/closed-laptop journey, before adding channels, richer decision workflows or more setup.


### P8 migration consolidation, 2026-10-14

The owner explicitly authorized replacing the unpublished P8 migration suffix after reviewing the two different `0014` migrations. Read-only journal checks showed `~/ri`, `~/ri-team-huffine` and `~/ri-dev` had all applied `0000` through `0013` plus `0014_opposite_gorgon`. None had applied the old P8 suffix. The documented P8 browser and server checks used disposable Homes under `/private/tmp`.

- **Preserve the deployed history.** Copied `0014_opposite_gorgon.sql`, its exact snapshot and journal entry from the main checkout. Its SHA-256 remains `2add018924d68bd441c7c3f1eb23a9e0d9f8ed47604d12a04ff157cd192a4bbf`, timestamp `1791848958297`. Every SQL file and journal entry through production's `0014` matches the deployed history. The main checkout and production databases were not changed.
- **Match the schema before generating.** Added the deployed `chat_sessions.label_source`, `chat_sessions.label_revision` and `executions.label_revision` declarations to this branch. This prevents the generator from treating those existing columns as removals. This imports the schema only, not the separate title-generation feature.
- **One P8 migration.** Removed the branch's `0014_note_kind` through `0018_team_chat_history`, their snapshots and journal entries. Ran `pnpm db:generate --name team_shared_context` through `pnpm iso` to generate `0015_team_shared_context` and its metadata. The SQL is unedited and contains exactly the statements from the former five migrations, reordered by Drizzle. The final snapshot equals the former P8 snapshot plus the three deployed title columns. No table rebuild, data backfill or destructive statement was introduced.
- **Old P8 development Homes are obsolete.** Recreate disposable Homes that ran the removed P8 suffix before using this branch. The migration runner still refuses those histories without changing their data or journal. No compatibility bypass or production journal rewrite was added. This owner-authorized development consolidation does not change the standing rule against rewriting deployed migrations. Neither production Home needs resetting or rebuilding.

Verification uses a new disposable root, `/private/tmp/ri-p8-consolidate-jg49urd8`. `p8-migration.test.ts` checks populated personal and team upgrades from production's exact `0014`, preserving title metadata, rowids, tasks, notes, chat events, existing migration records and search results. It also checks fresh/upgrade schema equivalence, a second startup applying nothing, foreign-key/integrity checks, and refusal of the discarded P8 history. `note-kind-migration.test.ts` now exercises the consolidated migration. The first focused run passed all 53 tests across eight files. The broader database/team/regression run passed 498 tests across 53 files, with three opt-in real-harness tests skipped. Typechecking and ESLint on all four changed TypeScript files passed. A second generation reported no schema changes, and `git diff --check` passed.


### P8 squash integration, 2026-10-14

Prepared the squash of `ai-task-manager/teams-p8` at `fb75dea9` onto main at `31317f4c` in a separate worktree. Resolved three conflicts by retaining main's provider-neutral prefix setup, reachable-address checks and setup navigation alongside P8's decision filter, shared chat navigation, AI-client controls and Team AI settings. The settings test now verifies that initial prefix setup stays focused and normal settings expose both AI sections. The shell recovery tests keep their child-component boundary after adding shared chat.

Validation ran through `pnpm iso /private/tmp/ri-p8-merge-6t2ie_1t` on ports 42477 through 42480. Installed the frozen lockfile into the integration worktree so workspace links resolve to its own integration-engine sources. Typechecking and ESLint for the five conflict/test files passed. The complete production build passed, including Finances packaging, the qualified app catalog, Next compilation and all 169 static pages. The two pre-existing broad-path tracing warnings remained.

The full suite passed 6,388 tests in 693 files, with 48 tests skipped. Three cases failed under the parallel run: `result-actions.test.ts` exceeded its five-second timeout, `remote-execution.test.ts` observed the live permission prompt before its transcript event, and `daily-backup.test.ts` raced cleanup with a background write (`ENOTEMPTY`). Running those three files serially passed all 21 tests with exit 0 and no source changes. The full-suite exit itself was 1, not a clean pass.

The main checkout contains unrelated uncommitted work. A separate merge rehearsal preserves it outside the squash commit, including the existing manual-title test value and the production migration identity. No production server restart, database migration or push is part of this squash merge. The previously recorded human gates remain open.

### Desktop team navigation follow-up, 2026-10-14

The earlier recovery links and space-selector tests missed Electron's native navigation handshake. `DesktopChrome` registered `desktop:prepare-close` only in the personal layout. After switching to `/space/<team>`, returning to My Ri or quitting waited for a callback that was no longer mounted, then falsely reported unsaved changes. The shared desktop chrome now mounts in every authority's layout, outside the team gates. Personal service controls remain separate and mount only for personal pages. Team-only windows still have no preload or personal service capabilities.

Shared task and note editors now register their revision-aware saves with the viewer's document queue. Native navigation flushes them and refuses to leave on conflicts, failed writes or unacknowledged typed-input mutations. Explicit version recovery proves draft retention before allowing a reload. A full local store still blocks recovery. The ordinary browser leave guard uses the same queue, and background work does not block leaving.

Validation: 64 focused tests passed across ten files, including real-browser shared-editor tests, personal/team/space layout coverage, desktop callbacks, pending shared writes, conflicts, failed retention, typed-input requests, background work and the three space-selector variants. Typechecking, scoped ESLint and the desktop build passed. The real source-Electron smoke (`desktop/space-navigation-smoke.ts`) returned from the disconnected-team gate to My Ri without any native save-warning dialog and quit cleanly from a team page. Report: `/private/tmp/ri-desktop-space-navigation-Yao9tt/report.json`. Its initial cold-dev run exceeded the navigation helper's deadline while compiling the team page. The test now compiles that route before exercising native navigation, and the rerun passed. Both disposable services stopped. No schema changes or production restarts.


### Team AI subscription authentication follow-up, 2026-10-14

The owner corrected the provider credential requirement: use an available subscription on the host, with no separate AI API key. This supersedes the API-key provisioning and `--bare` launch recorded under P8.4. Claude Code remains the one qualified Team AI runtime. Personal harness selection and the external-client member-token flow are unchanged.

- **Setup:** an owner enables Team AI in Settings. The existing Claude Code subscription sign-in on the host is used. Missing sign-in points to `claude auth login` and an owner-only Check sign-in action refreshes discovery. The UI explains shared subscription usage. API-key and account-label inputs are removed. Model selection remains optional. Disabled teams do not discover authentication or start a model.
- **Native auth:** Ri uses agentex's native `claude auth status` report and accepts only a CLI-confirmed subscription. Claude Code owns credential storage and refresh. The runtime preserves native HOME and an explicitly configured `CLAUDE_CONFIG_DIR` or OAuth token. An unset config-directory variable must stay unset: setting even the default path changes Claude's config/keychain namespace. API-key environment variables are blanked. Saved legacy team API credentials are never read for execution, and removing one does not stop subscription work.
- **Runtime restrictions:** the qualified profile uses `--restricted`, `--tools ""`, strict explicit team MCP configuration, `--disable-slash-commands`, `--setting-sources ""`, and explicit settings disabling hooks, automatic memory and all CLAUDE.md discovery. `forceLoginMethod: claudeai` selects subscription sign-in. `--bare` cannot be used because it disables native OAuth discovery. `--safe-mode` was also rejected after testing because it disables the explicitly supplied team MCP server. Built-in shell, file, web and personal MCP tools remain unavailable under the final profile.
- **Shared context:** native HOME is needed for authentication, so `--no-session-persistence` prevents shared conversations being saved into personal Claude session history and subsequently imported into a personal Ri. Each turn restores context from the team's own indexed history query, capped at 200 events and 24,000 text characters. It includes member names and earlier requests, excludes future queued sends and other chats, and points to team history/search tools for older context. Full shared history remains in Ri. An old native session ID is no longer resumed.
- **Failure handling:** no API-key fallback when subscription discovery fails or the provider refuses authentication. The first authentication refusal stops the turn with a sign-in error. Readiness checks current native auth rather than permanently latching a failed turn to a stored key version. This lets a later sign-in recover without provisioning a new Ri credential.

Verification ran through `pnpm iso /private/tmp/ri-team-subscription --port 42562` with disposable team Homes. The broad team, MCP, shared-space, settings, database migration and process-state run passed **243 tests across 31 files**, with eight opt-in tests skipped. It included **four real Claude Code 2.1.295 tests** against a local scripted Anthropic endpoint with fictional OAuth credentials. Those tests verified subscription bearer auth with no API key, team MCP operations and member attribution, denied native and personal tools, excluded personal instructions/hooks, shared context restoration, no native session transcript, and missing/refused-auth failure without fallback. No live model request was made. After fixing the default native config namespace, the final focused run passed **43 tests across four files**. Typechecking and scoped ESLint passed. A read-only auth probe also detected the host's existing Claude subscription, without returning identity or credentials.

No schema changes, Home resets, production restarts or live provider calls are part of this change. Earlier human pilot gates remain open.


### Optional Team AI API billing, 2026-10-14

The owner requested API keys as an optional authentication method. Subscription remains the default, including for existing teams that still have an old saved API key. Settings now lets the owner explicitly choose Subscription or Anthropic API key, save or replace the key, switch back and remove an unused key. All members see which billing method is active. Choosing an option without saving does not change billing. An acknowledged key is cleared from the form, while failed saves retain the typed key for retry.

Authentication is an explicit preference, not an automatic availability fallback. Subscription mode ignores saved and ambient API keys. API-key mode uses only the encrypted team key, an isolated native HOME/config directory and Claude Code's `--bare` profile, with native OAuth blanked and subscription discovery disabled. Both modes retain the same team-only MCP boundary, denied shell/file/web tools and no native transcript persistence. A missing or rejected credential fails in its selected method. Key replacement, removal in API mode and switching authentication stop active and queued work without replaying requests against another account. Removing an unused key leaves subscription work running.

Credential writes are serialized across server bundles through process state so a save cannot overtake a later removal. Admission and execution recheck authentication identity after asynchronous discovery or decryption. Turn outcomes carry the selected mode/key revision, so a late failure cannot reject a replacement key and another chat's success cannot revive a rejected key. Neither responses nor the team database contain the API secret. Saved keys use the existing encrypted store with restricted file permissions.

Generated forward migration `0016_team_ai_auth_mode` adds only nullable `team_ai_settings.auth_mode`, with no database policy default or table rebuild. Null resolves to subscription. The generated snapshot differs only by this column, and earlier SQL and journal entries are unchanged. A populated upgrade test preserves enabled state, model, legacy credential metadata and journal history, and proves a second migration run does nothing. No Home reset is needed.

Validation used `pnpm iso /private/tmp/ri-team-api-option --port 42563` and disposable fixtures. The initial focused run passed **74 tests across eight files**. The broader team, space, settings, database and migration run passed **265 tests across 33 files**, with ten opt-in browser tests skipped. This included **six real Claude Code 2.1.295 tests** against a local scripted provider: successful shared-tool execution under both auth methods, attribution, context restrictions, and missing/refused credentials with no cross-account fallback. **Two Chromium interaction tests** separately passed the owner selection/save/switch/remove journey and failed-save retention. Their first run failed because the browser fixture used the browser's reserved string-valued `window.status` property for its state. Renaming that fixture state fixed both failures without changing product behavior. Typechecking passed. Scoped ESLint reported no errors and only the two existing unused-variable warnings in `queries.ts`. No live model calls, production database changes or production restarts were made.

### Background service migration startup fix, 2026-10-14

`ri service start` granted migration permission in the launching CLI, but its separate controller process did not inherit that process-local state. The controller checked the Home's local token before the backend started and refused an existing database with pending migrations. This affected both personal and team Homes. Fresh databases and already-current Homes hid the bug.

The owning controller now grants migration permission during its local-token bootstrap, after taking the Home's owner lock and consuming any first-install permit. It closes the database and revokes the permission even if bootstrap fails. The launching CLI no longer grants itself migration permission. Status, ordinary CLI reads, missing-database guards and role selection retain their existing behavior. No migration files changed.

The compiled-process regression (`src/service/startup-migrations.test.ts`, enabled with `RI_SERVICE_BOOT_TEST=1` after `pnpm cli:build`) reproduced the exact two-pending-migrations error for both Home kinds before the fix. Both cases pass afterward. Each starts from `0014_opposite_gorgon` and verifies the two pending migrations, existing Home and host-device identity, local token, API-key record, note rowid/body, unchanged older journal entries, and foreign keys. Repeated start attaches without another migration, and stop/start leaves the migrated journal unchanged. The real CLI, controller and SQLite run against disposable Homes with a local HTTP readiness fixture in place of Next, with no provider credentials or model calls.

The related CLI, service role/initialization, migration-policy, populated-upgrade, runtime-job and process-state suites passed **72 tests across nine files**. The compiled regression passed **two tests**. Typechecking, scoped ESLint and the CLI/service build including its plain-Node boot smoke passed. No production Home was migrated or restarted.

### Team settings navigation and AI clarity, 2026-10-14

Owner feedback showed that the long team settings form made external MCP setup look like the way to enable AI inside Ri. The requested connection name was only a label for an external client's credential, but the UI presented it as naming an AI. The owner also expected the personal app's agents and execution workflow. That broader capability is not implemented by this settings change: the current team runtime still provides shared-record chat, without workspace execution, general file tools or terminals.

Team settings now reuse the personal settings navigation, with General, People, AI & Models, Remote access (owners), Areas, Your access, and External AI. The active section is linkable in the team's URL and follows browser Back. Remote-address prerequisites open the appropriate pane directly, while members receive the owner-directed explanation. The initial provider-neutral prefix step stays focused. Visited panes stay mounted while the dialog is open so section changes preserve unsaved names, API keys and one-time links. Mobile navigation reserves room for Close and scrolls the selected item into view. Personal settings retains its setup checklist and search.

External AI is explicitly optional and explains that MCP lets an assistant outside Ri search, read and update shared records. The connection label defaults to the chosen assistant and is editable under an optional disclosure. Getting instructions no longer claims a connection has succeeded: unused credentials say Not used yet. Choosing a client and entering a label are disabled during credential creation. Built-in AI retains subscription by default and explicit API billing, and cannot submit an unchanged authentication preference.

Validation ran against disposable fixtures through `pnpm iso /private/tmp/ri-team-settings-*`. **40 focused tests across six files** and **six Chromium tests across two files** passed. The browser checks cover real settings/navigation components and CSS, deep links and Back, draft retention, owner/member controls, optional/default/custom client labels, external connection instructions, phone overflow and Close spacing, personal navigation search/checklist, and explicit API-billing saves. The first browser fixture omitted the avatar initials export, then an exact label lookup exposed the help text being part of the input's accessible name. The label and description now have separate semantics. Visual inspection caught the phone Close overlap, fixed and asserted. An old prefix-setup copy assertion was updated to the new Remote access destination. Typechecking, scoped ESLint and the optimized Next build passed. The build retains the two existing broad-path tracing warnings in attachment saving and service environment discovery. Screenshots are under `/private/tmp/ri-team-settings-review`. No schema changes, live model calls, production migrations or production restarts.
