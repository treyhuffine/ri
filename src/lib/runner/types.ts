/**
 * The runner boundary (docs/homes-build.md, "P2.1 The runner split").
 *
 * A runner turns a session spec into a running harness on its device and
 * reports everything it learns through a sink. It never reads the database:
 * the home decides what a session needs and sends it as a `SessionSpec`,
 * and applies what comes back. The home's own device runs the local runner
 * in process. A connected device runs the same code in its worker.
 *
 * Type-only imports from the database schema are fine here. They describe
 * shapes and are erased at runtime.
 */

import type { McpServerConfig, RateLimitUpdate, RuntimeCommandInventory, UserInputResponse } from '@agentex/agent';
import type { ChatSessionRecord, CreateChatEventInput, EffortLevel, PermissionMode, WorkerCommandActor } from '@/db/types';
import type { BackgroundTaskFacts } from '@/lib/executor/background-task-event';
import type { HarnessId } from '@/lib/harness/registry';
import type { ChatGoal, GoalReport } from '@/lib/goals/goal';
import type { ExecutionEnvironment, ExpectedAgentFolders } from './environment';
import type { PendingInput } from './pending';
import type { TurnWindowReport } from '@/lib/turn-snapshots/types';
import type { NativeForkPoint } from '@/lib/forks/types';

/** Everything a runner needs to start or resume one chat's harness session. Plain JSON. */
export interface SessionSpec {
  /** Ri-owned name to sync when a native session starts or resumes. */
  title?: { label: ChatSessionRecord['label']; revision: ChatSessionRecord['labelRevision']; source?: ChatSessionRecord['labelSource'] };
  chatSessionId: string;
  harness: HarnessId;
  /** The folder the harness runs in, on the runner's device. */
  cwd: string;
  /**
   * Set instead of `cwd` when the execution is still being prepared on the
   * runner's device: run in the worktree it prepares for this execution.
   * The worker carries out an execution's commands in order, so the prepare
   * finishes before this send starts.
   */
  preparedWorktreeOf?: string | null;
  sessionType: 'coordinator' | 'content' | 'execution';
  /** The harness's own session id to resume, when the chat has one. */
  nativeSessionId: string | null;
  /**
   * Another conversation to go on from, in a copy, when the chat has none of
   * its own yet: a fork's first message (docs/forking-chats.md). Sent only to
   * a runner that says it can, since an older one would start an empty chat.
   */
  fork?: NativeForkPoint | null;
  permissionMode: PermissionMode;
  /** The mode to return to when the agent leaves plan mode itself. */
  prePlanMode: PermissionMode | null;
  model: string | null;
  modelVariant: string | null;
  effort: EffortLevel | null;
  /** Optional for compatibility with a home running an older worker protocol. */
  serviceTier?: ChatSessionRecord['serviceTier'];
  /** Claude Code's Ultracode. Absent from a home that still sends it as an effort. */
  ultracode?: boolean;
  /** Provider config the home decided: servers, tool filters and flags. */
  mcpServers: McpServerConfig[];
  strictMcpConfig: boolean;
  disallowedTools: string[];
  /** Harness arguments, after the ones the permission mode adds. */
  extraArgs: string[];
  /** Session instructions, already planned for this harness. The runner writes them where the harness reads them. */
  instructions: string | null;
  /** Complete home-resolved general agent preferences, including unset. */
  standingInstructions?: string;
  /** Role and scope fallback delivered on every submitted turn when native instructions are unavailable. */
  messagePreamble?: string | null;
  /** External conversation audience and reply format, delivered on every turn on all harnesses. */
  conversationInstructions?: string | null;
  /** Immutable home-assigned reviewer request. Runners may submit only this run and text. */
  readOnlyReview?: { runId: string; message: string } | null;
  /** A brief to put before the first message of a fresh session, for harnesses that drop session instructions. */
  firstTurnPreamble: string | null;
  /** Extra environment for the harness, such as the session's caller credential. */
  env: Record<string, string>;
  /**
   * For an execution: its environment as the home expects it. The runner
   * resolves it on its device when the session starts, writes it beside the
   * session instructions and adds it to them (P2.7).
   */
  environment?: ExecutionEnvironment | null;
  /**
   * For a session elsewhere: the agent's folder and reference folders as the
   * home expects them. The runner resolves them on its device when the
   * session starts, and wires the reference folders from that one
   * resolution: the prompt block, the read scope and the edit deny rules, the
   * same paths the environment shows (P2.7 to P2.9 review fixes). Unset at
   * home, where they're wired as the spec is built, on the device running it.
   */
  agentFolders?: ExpectedAgentFolders | null;
  /** Whether the user's skill folders are attached. */
  attachUserSkills: boolean;
  /**
   * Ri skills (by name) this chat must not get: the one a builder chat is
   * writing. The home decides (src/lib/skills/exclusions.ts).
   */
  excludeSkills?: string[];
  /** Skill folders to attach on top of the usual ones: the project skill a try chat tries. */
  extraSkillDirs?: string[];
  /** Remove skill links a past build left in the working folder. */
  cleanLegacySkillLinks: boolean;
}

export interface SendRequest {
  chatSessionId: string;
  /** The text as the harness should receive it, labels already applied. */
  message: string;
  /** Explicit selections from the original input, before any quoted source expansion. */
  selectedSkillNames?: string[];
  /** Live home-resolved snapshot for a cached local handle. Remote sends use their spec. */
  standingInstructions?: string;
  /** Local-only live preference read after startup awaits. */
  currentStandingInstructions?: () => string;
  /** Local-only admission callback, rechecked after runtime and spawn awaits. */
  admission?: () => boolean | Promise<boolean>;
  /** Journal the final submitted text immediately before the native send, after every admission await. */
  beforeSend?: (message: string) => void;
  /** Result operations require a failed outcome on Stop. Ordinary turns retain Stop's completion semantics. */
  stopIsFailure?: boolean;
  /**
   * Set this goal and start on it with the message (docs/goals.md), instead
   * of only sending the message.
   */
  goal?: { objective: string } | null;
  /**
   * Where the home has the chat's goal, for a session started for this send:
   * one that reopens with a goal the person paused or cleared meanwhile
   * would go back to work on it.
   */
  goalStatus?: ChatGoal['status'] | null;
  /** Names this turn in `turn_result`. */
  turnId: string;
  runId: string | null;
  /** Required when the runner has no live session for the chat. A remote runner always gets one. */
  spec: SessionSpec | null;
  /** The user's chat event this sends, so one message is sent once however many paths try. */
  sourceEventId?: string | null;
  /** Recheck live coordination authorization immediately before native acceptance. */
  coordinationAdmission?: boolean;
  coordinationDeliveryIds?: string[];
  /** Who is sending, from the caller's credentials. */
  actor?: WorkerCommandActor;
  /**
   * For a chat on a connected device: the files the message's markers
   * name, which its worker fetches and places (P2.5). The home's own runner
   * gets their paths in the message instead.
   */
  files?: InputFile[];
  /**
   * The sender gave up (a scheduled run out of time): checked again at the
   * moment the message goes to the harness, after any session startup, so
   * a send whose run already failed never reaches it (P3 re-check).
   * Never crosses to a device elsewhere: its message is queued at once.
   */
  signal?: AbortSignal;
}

/** A file sent with a message to a device elsewhere, as the home has it. */
export interface InputFile {
  fileName: string;
  originalName: string;
  mimeType: string;
  size: number;
  /** Hex sha256 of the bytes, which the receiving device checks. */
  sha256: string;
}

export type SendResult =
  /** The harness accepted the message. The turn's end arrives as `turn_result`. */
  | { status: 'delivered' }
  /**
   * Saved at home as a command for the device that runs the chat. Its
   * worker delivers it when it has it, and the turn's end arrives as
   * `turn_result` like any other.
   */
  | { status: 'queued'; commandId: string }
  /** No live session, and no spec to start one: send again with a spec. */
  | { status: 'needs_spec' };

/** App policy supplied to the runner. Agentex owns only native-first orchestration. */
export interface TitleRequest {
  harness: HarnessId;
  description: string;
  fallbackPrompt: string;
  fallbackModel: string | null;
  expectedRevision: number;
  reuseExisting: boolean;
  truncateOnFailure: boolean;
}

export type RunnerSignal =
  | { type: 'producing_run'; runId: string | null }
  | { type: 'input_accepted'; runId: string; producingRunId?: string | null; deliveryIds?: string[] }
  | { type: 'native_title'; title: string }
  | { type: 'title_suggestion'; title: string | null; source: Exclude<NonNullable<ChatSessionRecord['labelSource']>, 'manual'> | null; expectedRevision: number; syncNative?: boolean }
  | { type: 'running'; running: boolean }
  /** A live provider turn opened without a message to clear the last status. */
  | { type: 'own_turn_started' }
  | { type: 'background_tasks'; active: boolean; taskIds: string[]; facts?: Record<string, BackgroundTaskFacts> }
  | { type: 'inventory'; inventory: RuntimeCommandInventory }
  | { type: 'native_session'; nativeSessionId: string }
  | { type: 'pending_input'; pending: PendingInput }
  | { type: 'pending_resolved'; pending: PendingInput; response: UserInputResponse }
  | { type: 'pending_changed'; pending: PendingInput[] }
  /** `stopped`: a person stopped the turn. It ends normally (`ok`), but the work it was doing is unfinished. */
  | { type: 'turn_result'; turnId: string; runId: string | null; ok: boolean; error: string | null; summary?: string | null; stopped?: boolean }
  /**
   * A turn the harness started on its own ended: Claude, woken when a
   * background task it started finished. No message opened it, so it has no
   * run and no `turn_result`. `reason` is agentex's (`result` is a normal end,
   * `session_closed` means the harness went away mid-turn). `startedAt` is
   * when it opened, on the runner's clock: it tells what the agent said in
   * this turn from what it said before, and two turns with the same harness
   * `turnId` apart across harness restarts.
   */
  | { type: 'own_turn_ended'; turnId: string; startedAt: string; reason: string }
  /**
   * What the chat's folders looked like around a turn, as far as this device
   * knows by now (docs/turn-changes-and-restore.md). Always the whole window.
   */
  | { type: 'turn_window'; window: TurnWindowReport }
  /** The chat's goal changed (docs/goals.md). `eventId`: the message that set it, when one just did. */
  | { type: 'goal'; goal: GoalReport; eventId?: string | null };

/** Where chat events go: inserted, or replacing a cumulative provider part. */
export interface EventWriter {
  /** Resolves true when the event was new: inserted at home, or journaled on a worker. */
  write(event: CreateChatEventInput): Promise<boolean>;
  /** Replace one cumulative provider part when the same stable part id advances. */
  replacePart?(event: CreateChatEventInput): Promise<void>;
}

/** Everything a runner reports. The home's sink writes the database; a worker's journals and posts. */
export interface RunnerSink {
  writer: EventWriter;
  signal(chatSessionId: string, signal: RunnerSignal): void;
  /** Optional local account observer. Device journals do not forward another account's limits. */
  rateLimits?(harness: HarnessId, update: RateLimitUpdate): void;
}

export interface StopReport {
  closed: boolean;
  error?: string;
  /** Sent as a command to the device that runs the chat, which stops it when it receives it. */
  queued?: boolean;
}

/** `refused` says why the answer wasn't given. Without it, the prompt is no longer waiting. */
export type AnswerResult = { ok: true; pending: PendingInput } | { ok: false; refused?: string };

/** A person's permission-card choice, applied before the waiting tool resumes. */
export interface PermissionApprovalOptions {
  enableAutoMode?: boolean;
}

/**
 * Each call names who is acting, from their credentials (P2.6). A connected
 * device's command carries it. Absent means the system itself.
 */
export interface ExecutionRunner {
  generateTitle?(chatSessionId: string, request: TitleRequest): Promise<void>;
  setTitle?(chatSessionId: string, title: string | null, revision: number): Promise<void>;
  send(req: SendRequest): Promise<SendResult>;
  /** Retire an idle handle before later sends, preserving earlier work. */
  recycle(chatSessionId: string): Promise<void>;
  interrupt(chatSessionId: string, actor?: WorkerCommandActor): Promise<void>;
  stopTask(chatSessionId: string, taskId: string, actor?: WorkerCommandActor): Promise<{ stopped: boolean; queued?: boolean }>;
  /** Take the chat's goal away. The turn under way finishes, and no other follows it. */
  clearGoal(chatSessionId: string, actor?: WorkerCommandActor): Promise<void>;
  /** Close the harness and clear its live state. */
  stop(chatSessionId: string, actor?: WorkerCommandActor): Promise<StopReport>;
  /** Refused for an agent approving a permission (`answerRefusal`). */
  answerPendingInput(
    chatSessionId: string,
    requestId: string,
    response: UserInputResponse,
    actor: WorkerCommandActor,
    options?: PermissionApprovalOptions,
  ): AnswerResult;
}
