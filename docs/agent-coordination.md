# Agent coordination

Status: implemented in this checkout. Production rollout remains owner-controlled.

The [specification](agent-coordination-controls-proposal.md) defines the contract. The [implementation checklist](agent-coordination-implementation.md) records acceptance evidence and rollout requirements.

Sending to a chat wakes it when permission, availability and Hold permit. Asking for an outcome adds a durable obligation. The agent chooses useful communication and writes its answer. Ri code handles delivery, approval state, run ownership, retries and automatic return. It does not classify prose to decide whether a message is a question or an acknowledgment.

## Records and ownership

| Record | Responsibility |
| --- | --- |
| `chat_events` | Visible received text, source links, outgoing receipts, approval decisions and control history |
| `agent_coordination_deliveries` | One symmetric send, its immutable payload, exact destination, delivery state and first accepting run |
| `agent_coordination_requests` | An optional owed outcome, parent assignment, work state and assigned run |

A one-way message and a human forward have a delivery without a new request. A tracked question or delegation has an initial delivery and a request. Answers, failures, cancellations and blocked updates are deliveries in the reverse direction. This needs no chat-pair or collaboration table.

Run identity comes from the producing harness turn, including verified signals and heartbeat recovery from a connected device. A chat ID or its latest run is insufficient. Human input folded into an assigned turn keeps that assignment and records human direction. A separate human turn can read pending work without claiming or completing it.

When an assigned run finishes, Ri captures its saved root assistant output. Outstanding child work keeps the assignment waiting. Otherwise completion or failure settles the obligation and queues one terminal outcome in the same transaction. A stable outcome identity prevents an explicit reply and normal completion from returning two answers. Ordinary reply-processing turns do not create another return obligation.

## Addresses and tools

Stable addresses are `coordinator`, `agent` for the caller's own agent, and `agent:<workspace id>`. `session:<chat id>` identifies an exact chat. `requester` means the exact originating chat of the verified current assignment. Scheduled chats also use exact return addresses. A stable address may resolve a replacement main chat before delivery is attempted. Once pinned, the destination is retained through retries and uncertain acknowledgments.

| Tool | Purpose |
| --- | --- |
| `get_session_context` | Identity, stable addresses, current producing run and assignment, effective coordination policy and actual harness capabilities |
| `message_agent` | Send to an existing chat with explicit `response: "none"` or `"required"` |
| `delegate_work` | Start a new chat for an assignment with an automatic returned outcome |
| `get_agent_delivery` | Inspect approval, pinned destination, delivery and native acceptance, including one-way sends |
| `get_agent_request` | Inspect owed work, its assigned run, outcome and deliveries |
| `list_agent_requests` | This chat's incoming or outgoing obligations |
| `reply_agent_request` | Explicitly answer from the verified assigned producing run |
| `cancel_agent_request` | Cancel an outgoing obligation and descendants, stopping delegated work |
| `get_session_events` | Bounded, indexed history pages |
| `get_chat_event` | One exact message or tool input in bounded text slices |
| `create_trigger`, `list_triggers`, `get_trigger`, `update_trigger`, `delete_trigger` | Schedules, so a chat can book its own check-ins (see Scheduled jobs) |

`message_agent` requires `target`, `content`, `response` and `request_id`. The last field is a caller retry key for unchanged intent. Receipts identify the server delivery and optional request separately. A changed operation under the same retry key conflicts.

- `response: "none"` delivers and wakes when eligible, with no automatic returned final answer.
- `response: "required"` adds an obligation whose answer, failure, cancellation or blocked update returns automatically.
- Optional `related_request_id` associates one-way steering with participating work. It is a server request ID. It creates no new obligation and cannot reopen completed work. Related steering cannot enter an unrelated producing assignment.

`delegate_work` requires `workspace_id`, `request_id` and `prompt`. It retains provider, model, effort, permission mode, task, device and label options. Approval precedes creation. Retries reuse reserved chat, execution and input identities. An unavailable device is refused instead of replaced.

Optional `execution_id` adds the new chat to an existing active execution in the named agent. `get_session_context` returns the caller's execution as `session.executionId`. The execution keeps its worktree, branch, tasks and device placement. `task_id` and `device_id` cannot be combined with `execution_id`. Approval, permission ceilings, child coordination policy and automatic returned outcomes still apply. The destination is checked before proposing work and again at launch, and launch retries reuse the reserved chat ID without creating an execution. Omitting `execution_id` retains the separate-execution behavior.

Receipts expose `delivery_id`, optional `request_id`, delivery `status`, `request_status`, logical target, exact target when resolved and `return_delivery`. Acceptance is separate from completed work. Agents may finish their current turn while waiting, and tracked outcomes resume them without transcript polling.

### Consolidated interface

| Previous tool | Replacement |
| --- | --- |
| `ask_agent` | `message_agent`, `response: "required"` |
| `send_agent_message` | `message_agent`, `response: "none"` |
| `send_session_message` | `message_agent`, `target: "session:<id>"`, explicit response policy |
| `start_execution` | `delegate_work` |
| `submit_memory_finding` | `message_agent`, target coordinator, `response: "none"` |

Removed tools have no MCP or CLI aliases. The action registry generates both surfaces. Qualified personal chats receive the focused native coordination server, with a signed CLI fallback. Team chats and internal reviewers retain their restricted surfaces. The coordinator and agent main chats are encouraged to consult and delegate proactively within the user's intent and permission. An agent's main chat delegates research and wide reading as well as building, keeping its own context for coordination (`docs/coordinator-harness.md`, Agent main chats).

## Permission and Hold

Ri's main coordinator chat and each agent's main chat are unrestricted for coordination. The server identifies them as personal coordinator chats without an execution or creating run, on a main or unset surface. Their new messages and delegations queue without approval even when saved preferences say Ask first. The chat menu states this authority instead of showing ineffective Ask/Allow choices. Incoming pause, tool permissions and restricted team/reviewer boundaries remain unchanged. Earlier sends awaiting approval still need the person's decision.

The policy below applies to execution and other chats. `get_session_context` and the coordination state expose manager authority as `unrestricted`, separately from saved preferences. This exemption is not inherited by delegated execution chats. Their existing policy initialization remains unchanged.

Nullable `agent_coordination_policy` preferences live on `chat_sessions`, `executions`, `workspaces` and `user_state`. Resolve in that order. All unset means Ask first in code, with no database policy default. UI controls display the effective setting and its source.

Under Ask first, a send is durably saved as awaiting approval in its source chat. The human can Allow once, Always allow in this chat, or Deny. The broader choice allows arbitrary destinations and new chats from that chat. Denial starts no target work. Policy changes govern future sends, while previously approved sends keep their authorization.

Automatic outcomes need no new approval. Once an authorized message reaches a chat, that chat can reply to the exact sender without another approval, including in later turns. This covers required requests, one-way messages and human forwards, using existing delivered or accepted records rather than changing standing policy. A received answer also permits a follow-up to its sender. Pending, denied, failed or cancelled deliveries and system notices grant no reply permission. One-way messages still create no automatic return.

Creating a new delegated chat never receives this exemption, even in the sender’s agent. A stable address is covered only when its current main chat is the exact sender, and exempt replies pin that chat before delivery. A replacement main chat and unrelated third chats follow normal policy. Incoming Hold remains effective. Agent-created chats initialize from the creator's effective policy while respecting an explicit destination ask restriction. Initialization is audited and idempotent. Only human controls can edit standing policy or Hold. Policy, Hold, approval and human-forward mutations reject signed agents even when the request also carries the Home's viewer key.

Delegation cannot increase tool authority. The shared launch boundary caps requested or omitted permission to the less autonomous of source and destination mode, in the order plan, ask, auto_edits, auto_all. Unsupported capped modes fail clearly. A retry or harness switch cannot grant broader authority. Signed agents cannot bypass this boundary through ordinary new-chat endpoints or generic permission-mode updates.

Hold is `chat_sessions.coordination_held_at`. It persists through reload and restart. Incoming traffic stays visible but cannot start or inject an automatic turn. Hold does not interrupt already admitted work. Stop remains independent.

Human composer sends and forwards can run a held chat with eligible pending material. Inputs already reserved for a native command stay with that command instead of being supplied twice. Human input into an active assignment includes only its related steering and child updates. Hold stays on. Reading a required assignment this way leaves its owed work queued. Reading a child answer leaves the parent waiting. Release reserves the appropriate assignment continuation once, with instructions to inspect current state and prior human work instead of repeating side effects blindly. Release wakes the connected device stream. Commands already deferred inside the worker retry within their bounded backoff, at most thirty seconds.

`accepted_by_run_id` records the first run supplied a delivery. `continuation_run_id` separately records a reserved parent continuation. This preserves a child answer read during a human turn without losing its still-owed parent continuation or replaying it as another ordinary reply.

## Delivery and recovery

Delivery states are awaiting_approval, queued, delivered, accepted, denied, failed and cancelled. Delivered means the receiving event is saved. Accepted means the native harness received the input. A queued device command alone is not acceptance. Request states are queued, working, waiting, completed, failed and cancelled.

Receiving text, an outgoing receipt and delivered state commit together, with realtime publication after commit. Delivery payloads retain exact accepted text and attachments. Retries do not reconstruct text from updated templates or edited source messages. Long material stays fully available through attachments or explicitly paged source retrieval.

Before dispatching a coordination turn into an execution, wait for the shared worktree readiness guard. This joins any background provisioning already in progress, including the first message of a new delegation. Failed setup returns a failed outcome without starting the destination harness. Connected-device preparation stays on that device's ordered command queue.

Distinct required assignments receive separate producing turns. An offline device’s pending command and an existing reservation count as occupied work even when its live mirror says idle. Ordinary messages batch in persisted order. Related steering may join a supported active assignment. Late one-way follow-ups wake normally without reopening terminal work or editing an earlier outcome.

Hold and cancellation are checked during local preparation and immediately before native acceptance on a connected device. A held reserved command remains reserved and can be retried without another run. Deferred device sends do not block interrupt/control commands. A human Stop produces a failed outcome for the interrupted assignment rather than returning partial work as success. Unaccepted reservations for other work remain queued. Busy, budget and known transport failures preserve reservations and retry with backoff. Ordinary human device sends do not depend on coordination admission. Admission network failures defer rather than permanently fail the send.

Queued work, approvals and unsent outcomes survive restart. Unaccepted coordination reservations use the `coordination_wait` run reason, including Hold and retry waits. Boot preserves those queued reservations for their own scheduler. They do not take the scheduled execution concurrency gate until started. Move-held scheduled fires retain their separate `held_by_move` behavior. Local work interrupted after acceptance is reported as interrupted rather than repeated. Connected-device work remains owned by its journal. Generic orphan-message recovery hands coordination back to its own scheduler instead of dispatching unbound work.

Archive preserves exact history. Hard deletion settles unaccepted coordination before clearing nullable provenance. Referenced assignment requests and continuation runs are protected by restrictive foreign keys. Soft event references can become unavailable without replaying delivery or deleting another chat's transcript. The scheduler and active-exchange queries use coordination indexes, never whole-transcript scans.

## Scheduled jobs

Enabling an automation authorizes communication and delegation needed for its assignment. The dispatcher initializes each trigger-fired chat with the existing chat-level Allow automatically preference. This includes first-time execution creation, later recurring execution chats, coordinator jobs, one-time jobs, interval jobs, webhooks and Run now. Ordinary interactive chat defaults remain unchanged. There are no new permission tables, recipient grants or trigger preference columns. Future fires of existing schedules use the new default without a migration or historical replay.

### Check-ins on an existing chat

A trigger with `target_kind: "session"` sends each fire into one existing chat instead of starting a chat. `target_session_id` names it. Called from a chat with no id, it is the calling chat, so a chat can schedule its own check-ins ("look at the backfill every 15 minutes", "resume at 9 tomorrow"). Execution chats have the trigger tools on their coordination surface for this. The signed CLI already reached the same actions (`ri trigger create --target session`), so the tools grant nothing new. They give the agent typed parameters and guidance in place of discovering the CLI through `--help`.

The fire is the trigger's prompt behind a `[from trigger <name> (<id>)]` marker, sent as its own run in that chat. The chat keeps its own engine, model, folder and coordination policy, so a chat target refuses provider, model, effort and service tier. Its agent and engine come from the chat. Nothing is created: no execution and no chat, and the chat's `created_by_run_id` stays as it was.

- A fire while incoming messages are paused (Hold) is skipped as `chat_paused`, since a trigger is automatic input.
- A fire while the chat is busy is skipped as `chat_busy`. Busy is a turn in flight here or on its device, background tasks, a send not yet taken, or the trigger's own earlier fire, the same reading coordination uses before delivering. Chat targets default to `skip_if_running`, because a busy chat is already awake. With `coalesce_if_active` the prompt joins the turn under way. One chat runs one turn at a time, so `allow_concurrent` skips too.
- A chat that has been archived or deleted fails the fire with `target_chat_unavailable` and pauses the trigger. `target_session_id` is a plain id, not a foreign key: every fire looks the chat up.

This replaces the relay pattern, where a workspace or coordinator trigger started a fresh chat on every fire only to message the chat that owned the work. The trade-off is the one docs/executions-spec.md §6 names: the target chat's conversation grows with every fire. The creator chooses that by naming a chat.

A person may change that run chat's preference, pause incoming messages or stop the run. If the turn ends with its own send still awaiting approval, the run fails with `coordination_approval_required` and an actionable message. Its normal terminal notification route is used, with the existing needs-input route as fallback. There is one notification route per failure and no duplicate on repeated result callbacks. Already authorized queued messages remain delivery state. A run's completed turn is distinct from an accepted delivery or a finished delegated assignment.

Schedule creation and enabling retain their existing authorizing operations. Agent instructions require user intent and prohibit using a schedule to bypass a denial. No new setup approval workflow is introduced.

## Human sharing and navigation

Send to chat appears beside message actions. The picker orders chats by recent activity, searches their metadata and filters by agent. It shows title, agent and activity time. Existing destinations keep their settings. A new chat uses normal defaults with optional model and supported effort controls, and retrying creates one destination.

A note's and a task's menus have Send to chat too, in the same window (`send-record-to-chat.tsx`). It isn't a coordination send: no chat is its source, so there's no delivery, card or receipt. It's the person's own message with the record's link in it, sent the way that chat's message box would send it. It goes at once to an idle chat, waits in the queue of one that's working or waiting out a usage limit, and joins the turn of one that works for hours. A new chat starts through `startExecution`, and with no words of its own takes the record's title. A team's view leaves it out, since the person's chats aren't there.

Untitled execution and content chats request an automatic title when a coordination send is taken by the dispatcher, just as a typed message does. Naming runs on the chat's assigned device and uses the directions and shared content without delivery instructions or sender labels. The generated name also seeds an unnamed execution header. Existing titles and manual clears are preserved, and live main chats stay unnamed. Naming runs in the background and falls back to a content snippet when generation fails.

The receiving card says Shared by you, separates directions from quoted material and links to the exact source message. Agent traffic uses protocol labels such as Request from, Message from and Answer from. System failures retain truthful Ri authorship. An answer or failure that an execution chat returned carries Archive chat beside that chat's link, showing its live state (Archived with Reopen once archived from anywhere). Blocked updates and cancellations don't, and the requesting chat never archives on its own. Long cards have a bounded preview and explicit expansion.

The sending chat receives a compact linked receipt. A human forward that fails before acceptance creates a durable failure card there with its destination and reason. Receipts, approval history and Hold audits are system events that start zero agent turns. Instructions discourage acknowledgment-only chatter without a runtime prose classifier. Hold remains the dependable way to get the human back in control.

A chat `delegate_work` started is marked in every list, grouped under its starter in Recent, stacked with its siblings in status lists, listed in its starter's Started chats, and kept out of Unread once its answer has gone back ([started-chats.md](started-chats.md)).

Links preserve exact chat and event IDs. A direct message lookup works outside the currently loaded transcript page. Archived links open history without resuming the chat or replacing its current main chat. The composer shows linked participating chats and Pause incoming only while approved work or delivery is active. Completed history does not keep controls visible. An enabled pause stays visible with a waiting count and Resume. Standing preferences and pause controls live in the chat menu. The Send to chat dialog centers within viewport margins without horizontal scrolling, including when choosing a new chat model.

## Mentioning an agent

Typing `@` in a personal chat's composer, or in the new-chat launcher, offers the home's active agents (`agent:` narrows to them). A mention is saved in the message as `[[agent:<workspace id>]]` and reaches the chat's agent as that agent's name, purpose and stable address: `<agent id="…" name="…" address="agent:…">purpose</agent>`, with `status="archived"` when it can no longer be reached. The folder is left out. Another agent is reached through its address, where its own scope applies.

A mention says who to involve. It authorizes nothing by itself. The chat's agent decides whether to consult (`message_agent`) or delegate (`delegate_work`), and those sends follow the chat's effective policy, so Ask first shows the usual approval card. Mentions add no `chat_refs` rows, since Notes & tasks and backlinks hold what a chat carries, not who it should involve. Team chats have no coordination and offer no agent mentions.

## Migration and rollout

Forward migration `0022_agent_coordination_controls.sql` evolves the two old coordination tables and adds nullable preferences and Hold. It does not rebuild `chat_events`, chats or runs. Existing FYIs become deliveries without retained obligations. Request, delivery, event and retry identities and exact saved message bytes are preserved. Historical accepted work is not re-run to fill missing metadata. No manual database cleanup script is needed.

Appended migration `0023_coordination_system_authorship.sql` corrects historical failure provenance without changing saved text or rowids. The migrations include explicit custom data-conversion SQL. Review that SQL as part of rollout.

Apply through the normal safe migration runner on the owner-controlled server start. This work did not restart or migrate production. Start fresh harness chats where necessary to refresh learned tool descriptions.

Home and connected workers must advertise `coordination.admission.v1`. The existing compatibility system requires an update for peers without that guard, preventing an older worker from bypassing Hold. Worker protocol 4 and journal format 1 remain unchanged. Update both peers as part of rollout.

Verification includes disposable-home lifecycle tests, real local and remote runner flows with scripted harnesses, indexed query plans, a copied-data migration rehearsal, typechecking, CLI and gallery builds, and interactive gallery checks on desktop and phone in both themes. See the [acceptance evidence](agent-coordination-implementation.md) for results and reproduction commands.


### Pending approvals and transcript timestamps

Every app-owned chat-event insertion supplies an ISO `createdAt` at the shared
`insertChatEvent` boundary. Coordination audits, delivered messages, forwards,
explicit answers and sent receipts therefore sort with harness events and stay
in the latest transcript page. Explicit caller timestamps retain their meaning.
The other direct event writers (native launch intent, handoffs and import
batches) already supply timestamps. No table rebuild or timestamp-default
migration is needed.

Pending outgoing sends also appear above the composer, independently of the
loaded transcript page, and inside the chat's coordination settings. Both
surfaces show the destination, intent and the same Approve, Always and Decline
controls. Always grants automatic coordination for this chat. Decisions use the
existing human-only tRPC procedure. The pending row disappears optimistically,
returns if the decision fails, and is refreshed from the server. Incoming pause
remains separate and unapproved sends do not count as active collaboration.

Historical timestamp repair is a separate human-approved data operation. Run
`pnpm exec tsx scripts/audit-coordination-timestamps.ts <report.json>` for a
read-only report covering the production and default dev homes. It identifies
coordination rows through delivery/outcome pointers, coordination audit markers,
sent receipts and authenticated senders, using bounded per-chat metadata pages
and event primary-key lookups. It opens read-only connections, applies no
migrations, and never changes a timestamp. Existing rows are not repaired at
boot or when an approval is displayed.
