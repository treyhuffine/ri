/**
 * Execution session lifecycle: create + archive.
 *
 * Two responsibilities, both spanning DB and filesystem:
 *
 *   1. dispatchExecutionSession — when the user "starts" an execution in a
 *      workspace, we want one atomic outcome: a chat_sessions row that
 *      either reflects a real worktree on disk or doesn't exist. We
 *      generate the id up front so the worktree path can be computed,
 *      attempt the worktree, then insert the row. If the worktree fails
 *      we never insert — the user sees the error and the DB stays clean.
 *
 *   2. archiveExecutionSession — flip status='archived' on the row and,
 *      for git workspaces, tear down the worktree via @agentex/workspace.
 *      DirtyWorktreeError surfaces upward so the API can return 409 and
 *      the client can prompt for force confirmation.
 *
 * The DB layer (queries.ts) stays sync + pure-DB. This module is the
 * async orchestration layer that combines DB writes with filesystem ops.
 */

import { ActionError } from '@/lib/actions/types';
import { forgetChat } from '@/lib/browser/control';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { uuidv7 } from 'uuidv7';
import {
  getWorkspace,
  getExecution,
  archiveChatSession,
  unarchiveChatSession,
  getChatSessionWithExecution,
  listChatSessions,
  createExecutionWithChat,
  getTask,
  markExecutionSetupStarted,
  markExecutionSetupComplete,
  recordExecutionSetupError,
  setExecutionSetupScript,
  resetExecutionForReprovision,
  archiveExecution,
  unarchiveExecution,
  getHome,
  getDevice,
  listEnrolledDeviceIds,
  getWorkspaceSetup,
  createPlacement,
  queueWorkerCommand,
  clearExecutionSetupError,
  getOpenPlacement,
  listWorkerCommands,
  clearPlacementWorktree,
} from '@/lib/db/queries';
import type { CreateWorktreeForSessionResult } from '@/lib/workspaces';
import type { UncommittedList } from '@/lib/workspaces/uncommitted-files';
import {
  createWorktreeForSession,
  gitHasWorktree,
  resumeWorktreeForSession,
  WorktreeResumeError,
  archiveSessionWorktree,
  preflightArchiveSessionWorktree,
  runWorktreeScript,
  tailLines,
  fetchPrHead,
} from '@/lib/workspaces';
import { copyFilesToWorktree } from '@/lib/workspaces/files-to-copy';
import { onStopWorktreeSetup } from '@/lib/workspaces/worktree-scripts';
import { killAllForOwner } from '@/lib/terminal/pty-manager';
import { terminalOwnerId } from '@/lib/terminal/owner';
import { invalidateHarnessSession, close as closeHarnessSession } from '@/lib/executor/adapter';
import type { ChatSessionWithExecution, EffortLevel, PermissionMode, WorkspaceRecord, WorkerCommandActor } from '@/db/types';
import type { PreparePayload } from '@/lib/worker/handlers';
import { isDeviceConnected, wakeDevice } from '@/lib/workers/hub';
import { cantRunAgentThere, runOnFor, setupProblem, setupUsable } from '@/lib/setups/run-on';
import { checkDeviceFolders } from '@/lib/setups/folders';
import { executionStartPolicy, executionLifecyclePolicy, verifyLaunchReplay } from './home-policy';
import { closeExecutionAdmission } from './lifecycle-admission';
import { admitChange } from '@/lib/transfer/moving';
import { assertSupportedPermissionMode } from '@/lib/executor/permission-map';
import { WorktreesFolderError, worktreeOutOfReach, worktreeRootForAgent } from '@/lib/workspaces/worktrees-folder';

const execFileAsync = promisify(execFile);

/**
 * Snapshot the current branch + HEAD of a workspace's checked-out
 * directory. Used by Live mode (`liveMode: true` dispatch) to record
 * what state the agent inherited. Best-effort — null fields surface
 * to the UI as "(unknown)" but don't block session creation.
 */
async function snapshotLiveBranchAndSha(cwd: string): Promise<{ branch: string | null; sha: string | null }> {
  try {
    const branchResult = await execFileAsync('git', ['branch', '--show-current'], { cwd });
    const shaResult = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd });
    return {
      branch: branchResult.stdout.trim() || null,
      sha: shaResult.stdout.trim() || null,
    };
  } catch (err) {
    console.warn('[dispatch] snapshotLiveBranchAndSha failed:', err);
    return { branch: null, sha: null };
  }
}

export interface DispatchExecutionSessionArgs {
  workspaceId: string;
  /**
   * The device to run on (docs/homes-spec.md §3.3, "Run on"). Omitted: the
   * agent's default device (`runOnFor`, P3.1). A connected device
   * prepares the execution in its own copy of the agent's folder. One that
   * can't take it is refused with the reason, never swapped for another.
   */
  deviceId?: string | null;
  /** Who is starting it, from the caller's credentials, for the command a connected device gets (P2.6). */
  actor?: WorkerCommandActor;
  /** Server-owned approved delegation, never accepted from an agent launch body. */
  coordinationDeliveryId?: string;
  /**
   * The task this execution is doing, when launched via "Start with agent".
   * Ownership is recorded and, if the task is Consider/Todo, it is atomically
   * Started (moved to In progress) as part of dispatch — before the agent runs.
   */
  taskId?: string | null;
  /**
   * Pre-allocated session id. The launcher generates one up front so it can
   * close and route immediately, then create in the background — see
   * `lib/executions/pending-launch.ts`. Must be a fresh UUID; reusing an
   * existing id fails the insert rather than overwriting anything.
   */
  sessionId?: string | null;
  /** Internal native launch receipt, never accepted from app request bodies. */
  nativeLaunchIntentHash?: string;
  /** Optional. If null/empty, the row is created with `label = null` and
   *  the branch falls back to `<workspace>/session-<short-id>`. The
   *  label is later derived from the first user message. */
  label?: string | null;
  harness?: string;
  /**
   * Explicit agent selection from the launcher's model control. When
   * omitted, the saved global default tuple is used (the historical
   * behavior). `model` is only meaningful alongside a matching `harness`
   * — the launcher always sends the pair, and `resolveStartSelection`
   * repairs a mismatch rather than dispatching an invalid model.
   */
  model?: string | null;
  modelVariant?: string | null;
  effort?: EffortLevel | null;
  serviceTier?: string | null;
  ultracode?: boolean | null;
  permissionMode?: PermissionMode;
  /** Override the workspace's default base branch. Used when the launcher
   *  has a `base` chip attached from a branch pick (e.g. `origin/feat-foo`).
   *  Falls back to `workspace.baseBranch` when null/empty. Ignored when
   *  `prNumber` is set — that path resolves the base via a deterministic
   *  PR head fetch. */
  baseBranch?: string | null;
  /** Links this session to a GitHub PR. For a new worktree, also fetches
   *  `refs/pull/<N>/head` from the workspace remote as the fork point.
   *  Live mode keeps the link and leaves the checkout as it stands. */
  prNumber?: number | null;
  /** "Live mode" — skip worktree creation entirely. The agent runs in
   *  `workspace.cwd` on whatever branch is currently checked out. No
   *  isolation; the user is opting into shooting themselves in the foot
   *  for speed. Ignored for non-git workspaces (they already work this
   *  way by default). */
  liveMode?: boolean;
}

export class WorkspaceNotFoundForDispatch extends Error {
  constructor(public workspaceId: string) {
    super(`Workspace not found: ${workspaceId}`);
    this.name = 'WorkspaceNotFoundForDispatch';
  }
}

/** The chosen device can't take this execution now. Never silently replaced (spec §3.3). */
export class DeviceUnavailableForDispatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeviceUnavailableForDispatch';
  }
}

/** A Start-with-agent dispatch named a task that cannot be started (missing, or
 * already Done/Archived). Raised BEFORE the execution is minted so a dispatch
 * never leaves an agent running against a terminal task. */
export class TaskNotStartableForDispatch extends Error {
  constructor(public taskId: string, public taskStatus: string) {
    super(
      taskStatus === 'not_found'
        ? `Task not found: ${taskId}`
        : taskStatus === 'conflict'
          ? `Task ${taskId} changed before the agent could start. Reload and try again.`
          : `Cannot start an agent on a ${taskStatus} task. Only Consider, Todo, or In progress tasks can be started.`,
    );
    this.name = 'TaskNotStartableForDispatch';
  }
}

/**
 * Create an execution session. The row is inserted immediately so the
 * client can navigate into the new ExecutionView and render its
 * SetupCard right away. For git workspaces, the worktree is created in
 * the background; the row's `worktreePath`, `branchName`, and
 * `baseSha` start null and update once `git worktree add` completes.
 * The UI polls the session and renders a "setting up" state until those
 * fields populate (~2-5s for fast machines, longer for big repos).
 *
 * For non-git workspaces, no worktree is provisioned — the agent runs
 * in `workspace.cwd` directly. The row is "ready" immediately.
 *
 * Failure mode: if worktree provisioning throws, we log and leave the
 * row in its pending state. The user can archive and retry. (We could
 * persist a setupError column for richer UX; deferred until this
 * actually bites.)
 */
export async function dispatchExecutionSession(
  args: DispatchExecutionSessionArgs,
): Promise<ChatSessionWithExecution> {
  const ws = getWorkspace(args.workspaceId);
  if (!ws) throw new WorkspaceNotFoundForDispatch(args.workspaceId);
  if (ws.status !== 'active') throw new ActionError('conflict', 'This agent is archived. Restore it before starting a chat.');

  // Idempotent retry: a dispatch replayed with the same caller-provided session
  // converges on the existing durable execution instead of creating a second
  // one (or a taskless duplicate).
  if (args.sessionId?.trim()) {
    const existing = getChatSessionWithExecution(args.sessionId.trim());
    if (existing) {
      verifyLaunchReplay(ws.id, existing, args.actor, args);
      return existing;
    }
  }

  const policy = await executionStartPolicy(ws, args);
  const selection = policy.selection;
  const providerId = selection.providerId;
  if (args.permissionMode !== undefined) {
    assertSupportedPermissionMode(args.permissionMode, providerId);
    // The actual runner validates live capabilities on the execution device.
    // The home's binary cannot decide whether a connected device supports plan.
  }
  // Explicit args (the launcher's model control) win. The rest comes from the
  // named harness's own default, or the global default when none is named.
  // The launcher's remembered pick can outlive a model, so it's repaired too.
  // The launcher supplies this so it can navigate before the create resolves;
  // everything else lets us mint one. Same value either way — it just decides
  // who learns the id first.
  const sessionId = args.sessionId?.trim() || uuidv7();
  const label = args.label?.trim() || null;
  const prNumber = normalizePrNumber(args.prNumber);
  const liveMode = !!args.liveMode && ws.isGit;

  // Where it runs: the device the start names, or else the agent's default
  // (P3.1). A connected device must be enrolled and have this agent set up,
  // or the person hears why, rather than getting another device.
  const host = getHome()?.hostDeviceId ?? null;
  const target = (policy.memberId ? host : args.deviceId || runOnFor(ws.id)?.defaultId || host);
  const elsewhere = target && target !== host ? target : null;
  if (elsewhere) {
    const device = getDevice(elsewhere);
    if (!device || device.status !== 'active') throw new DeviceUnavailableForDispatch('That device is no longer connected to this Ri.');
    if (!listEnrolledDeviceIds().has(elsewhere)) {
      throw new DeviceUnavailableForDispatch(cantRunAgentThere(ws.id, device.name));
    }
    // Its folders there, as that device finds them now: one gone since it
    // connected says so here, rather than failing the work there.
    await checkDeviceFolders(elsewhere, { timeoutMs: 5_000 });
    const setup = getWorkspaceSetup(ws.id, elsewhere);
    if (!setup || !setupUsable(setup.status)) {
      throw new DeviceUnavailableForDispatch(
        setup ? setupProblem(`${ws.name}'s folder on ${device.name}`, setup) : `${ws.name} isn't on ${device.name} yet. Set it up there first.`,
      );
    }
  }

  // Live mode: snapshot the current branch + HEAD of the workspace's
  // actual folder, set worktreePath = ws.cwd, skip provisioning. The
  // session lands fully populated; no SetupCard, no async wait.
  let liveBranch: string | null = null;
  let liveBaseSha: string | null = null;
  if (liveMode && !elsewhere) {
    const snap = await snapshotLiveBranchAndSha(ws.cwd);
    liveBranch = snap.branch;
    liveBaseSha = snap.sha;
  }

  // Start with agent: validate the task BEFORE minting the execution, so we fail
  // fast (and cheaply) rather than create an execution we then roll back.
  // Startable = Consider/Todo (Started -> In progress once the execution exists)
  // or already In progress (the agent joins existing work). The authoritative
  // check is re-run atomically inside createExecutionWithChat's transaction.
  if (args.taskId) {
    const task = getTask(args.taskId);
    if (!task) throw new TaskNotStartableForDispatch(args.taskId, 'not_found');
    if (task.status !== 'consider' && task.status !== 'todo' && task.status !== 'in_progress') {
      throw new TaskNotStartableForDispatch(args.taskId, task.status);
    }
  }

  // Create the execution artifact + its first chat atomically. For
  // worktree dispatches the execution starts with null worktree fields
  // and the background provisioner populates them ~2-5s later. For Live
  // mode the path/branch/sha are populated up front. A non-git workspace
  // stores none: it works in the agent's folder, which the read bridge
  // reports as its path (`agentFolderHere` in queries.ts). The durable
  // state lives on the execution; the chat just points at it via executionId.
  // Create the execution + chat AND (for Start-with-agent) associate + Start the
  // task, all in ONE transaction. If a lifecycle race (the task moved to terminal
  // since the pre-check) makes Start illegal, the whole thing rolls back — no
  // orphan execution, no taskless launch — and we surface a conflict.
  let execution: ReturnType<typeof createExecutionWithChat>['execution'];
  policy.verify();
  try {
    ({ execution } = createExecutionWithChat({
      workspaceId: args.workspaceId,
      createdByMemberId: policy.memberId,
      surfaceKind: policy.surfaceKind,
      harness: providerId,
      chatSessionId: sessionId,
      launchIntentHash: args.nativeLaunchIntentHash,
      // The three saved values are one tuple. Reuse model + effort only when
      // their saved provider matches this execution's provider.
      model: selection.model,
      modelVariant: selection.variant,
      effort: selection.effort,
      permissionMode: policy.permissionMode ?? args.permissionMode,
      prePlanMode: policy.prePlanMode,
      serviceTier: selection.serviceTier,
      ultracode: selection.ultracode,
      label,
      worktreePath: liveMode && !elsewhere ? ws.cwd : null,
      branchName: liveBranch,
      baseSha: liveBaseSha,
      prNumber: prNumber,
      // Elsewhere, even a folder that isn't a repository is prepared there.
      setupStartedAt: (ws.isGit && !liveMode) || elsewhere ? new Date().toISOString() : null,
      startTask: args.taskId ? { taskId: args.taskId, idempotencyKey: `start-with-agent:${sessionId}` } : undefined,
    }));
  } catch (err) {
    if (args.taskId) {
      console.error('[dispatch] start-with-agent raced to a conflict; rolled back:', err);
      throw new TaskNotStartableForDispatch(args.taskId, 'conflict');
    }
    throw err;
  }

  if (elsewhere) {
    // The execution is placed on that device from the start, and its worker
    // prepares it there. The first message waits for that (ensureWorktreeReady).
    const placement = createPlacement({ executionId: execution.id, deviceId: elsewhere, startReason: 'created' });
    const prepare: PreparePayload = {
      workspace: ws,
      chatSessionId: sessionId,
      label,
      baseBranch: args.baseBranch ?? null,
      prNumber,
      live: liveMode,
    };
    queueWorkerCommand({
      deviceId: elsewhere,
      kind: 'prepare',
      payload: prepare,
      actor: args.actor ?? { source: 'system' },
      executionId: execution.id,
      chatSessionId: sessionId,
      generation: placement.generation,
    });
    wakeDevice(elsewhere);
  } else if (ws.isGit && !liveMode) {
    // Fire-and-forget. The promise resolves into the void; we record
    // setupError on the execution when it fails so the UI can surface a
    // retry affordance instead of spinning forever.
    void provisionWorktreeForSession({
      ws,
      executionId: execution.id,
      sessionId,
      label,
      baseBranchOverride: args.baseBranch ?? null,
      prNumber,
    });
  }

  // Return the flattened session so the POST response carries the
  // execution's worktree/branch/PR state — matters for live mode, where
  // those are populated up front and the client renders the running state
  // immediately instead of waiting for a refetch.
  policy.initialize(sessionId);
  return getChatSessionWithExecution(sessionId)!;
}

/**
 * Re-run worktree provisioning for an existing pending session — used by
 * `POST /api/sessions/:id/retry-setup` after the user fixes the cause of a
 * prior failure (e.g. authenticated gh, brought the network back).
 *
 * Clears `setupError` up front so the UI flips out of the failed chip the
 * moment the user clicks Pull; the column is repopulated if the retry
 * itself fails.
 */
export async function retryProvisionWorktree(
  sessionId: string,
  actor?: WorkerCommandActor,
): Promise<ChatSessionWithExecution | null> {
  const session = getChatSessionWithExecution(sessionId);
  if (!session) return null;
  const policy = executionLifecyclePolicy(session, 'prepare', actor);
  if (session.executionId && retryElsewhere(session.executionId, 'prepare', policy.remoteRequired ? policy.actor : actor)) {
    return getChatSessionWithExecution(sessionId);
  }
  if (session.worktreePath) return session;
  if (!session.workspaceId || !session.executionId) return session;
  const ws = getWorkspace(session.workspaceId);
  if (!ws) return session;
  if (!ws.isGit) return session;

  // Reset the per-attempt timer (and clear any prior error) so the UI's
  // "creating worktree… Ns" anchors to this retry instead of the original
  // creation timestamp.
  markExecutionSetupStarted(session.executionId);
  await provisionWorktreeForSession({
    ws,
    executionId: session.executionId,
    sessionId,
    label: session.label,
    baseBranchOverride: null,
    prNumber: session.prNumber ?? null,
  });
  return getChatSessionWithExecution(sessionId);
}

export interface ProvisionArgs {
  ws: WorkspaceRecord;
  /** The execution whose worktree state these results are written to. */
  executionId: string;
  /** The initiating chat's id — still used to derive the worktree leaf /
   *  branch suffix. Cosmetic; the artifact is recorded on the execution. */
  sessionId: string;
  label: string | null;
  baseBranchOverride: string | null;
  prNumber: number | null;
  /**
   * Resume context. When present and the original branch still exists, we
   * recreate the worktree at the *original* path with the *original*
   * branch checked out — preserves git state and keeps Claude's
   * cwd-derived transcript dir valid so `--resume <sid>` finds the
   * existing JSONL. Falls through to fresh `createWorktreeForSession` only
   * if the branch was deleted out-of-band.
   */
  resume?: {
    /** Null when it's out of reach, and the branch goes where new worktrees do. */
    worktreePath: string | null;
    branch: string;
  };
}

/** Provisions running now, by execution id. On globalThis so every route bundle sees the same map. */
const PROVISIONS_KEY = Symbol.for('ri.worktreeProvisions.inflight');
const inflightProvisions: Map<string, Promise<void>> =
  ((globalThis as Record<symbol, unknown>)[PROVISIONS_KEY] as Map<string, Promise<void>> | undefined)
  ?? ((globalThis as Record<symbol, unknown>)[PROVISIONS_KEY] = new Map());

/**
 * Background worktree creation for an execution. Two modes:
 *
 * 1. Fresh (default): `createWorktreeForSession` provisions a new worktree
 *    off `ws.baseBranch` with a new branch. Used by initial dispatch and
 *    `retryProvisionWorktree`.
 *
 * 2. Resume (`args.resume` set): `resumeWorktreeForSession` checks out
 *    the original branch at the original path. Used by
 *    `continueExecutionSession`. If the branch was deleted out-of-band,
 *    falls through to fresh-create automatically.
 *
 * Either way, writes the worktree's path / branch / baseSha onto the
 * execution when finished (via `markExecutionSetupComplete`). On failure,
 * records the message on the execution's `setupError` so the UI can
 * render the failure and offer a Pull/retry button.
 *
 * When `prNumber` is set (fresh mode only), fetches `refs/pull/<N>/head`
 * first and passes that ref as the base — works for same-repo and fork
 * PRs alike. Resume mode ignores `prNumber` since we're checking out an
 * existing branch.
 *
 * One provision per execution at a time: a call while one is running joins
 * it, whatever its own args say. Creating a session (or continuing one)
 * starts a provision in the background, and the first message's self-heal
 * (`ensureWorktreeReady`) sees no worktree yet and asks for one too. Before
 * this, both built a worktree and a branch, the later one was recorded, and
 * the other was left on disk with nothing pointing at it.
 */
export function provisionWorktreeForSession(args: ProvisionArgs): Promise<void> {
  const pending = inflightProvisions.get(args.executionId);
  if (pending) return pending;
  const run = provisionOnce(args).finally(() => inflightProvisions.delete(args.executionId));
  inflightProvisions.set(args.executionId, run);
  return run;
}

async function provisionOnce(args: ProvisionArgs): Promise<void> {
  const { ws, executionId, sessionId, label, baseBranchOverride, prNumber } = args;
  // A branch on a row with no worktree is one a reopen kept when it couldn't
  // finish (`resetExecutionForReprovision`). Retrying picks it up again.
  const row = getExecution(executionId);
  const kept = row?.branchName && row.baseSha && !row.worktreePath ? { worktreePath: null, branch: row.branchName } : undefined;
  const resume = args.resume ?? kept;
  try {
    let worktree: CreateWorktreeForSessionResult | null = null;

    if (resume) {
      worktree = await resumeWorktreeForSession({
        ws,
        worktreePath: resume.worktreePath,
        branch: resume.branch,
        sessionId,
      });
      // `resumeWorktreeForSession` returns null when the branch was deleted
      // and its path can't be had either. In that case we fall through to
      // the fresh-create path below — the user still gets a working
      // worktree, just not at the original path / branch. Claude's
      // transcript will be invisible to the fresh CLI session in that case
      // (different cwd → different project dir).
    }

    if (!worktree) {
      let baseRef = baseBranchOverride;
      if (prNumber !== null) {
        const fetched = await fetchPrHead({ ws, prNumber });
        baseRef = fetched.ref;
      }
      worktree = await createWorktreeForSession({
        ws,
        sessionId,
        sessionLabel: label,
        baseBranchOverride: baseRef,
      });
    }

    markExecutionSetupComplete(executionId, {
      worktreePath: worktree.path,
      branchName: worktree.branch,
      baseSha: worktree.baseSha,
      // Non-fatal: set when the remote was unreachable and the worktree was
      // rooted at the local ref. The SetupCard surfaces it so "started from
      // possibly-stale code" is visible rather than silent.
      warning: worktree.warning,
    });

    // Worktree is ready → chat + file tree are usable NOW. Copy the ignored
    // files (.env etc.) and run the setup script (deps install) in the
    // BACKGROUND so neither blocks — they appear lazily as they land. Only for
    // real worktrees; live-mode runs in the source cwd and must not be mutated.
    if (worktree.path !== ws.cwd) {
      void runBackgroundProvisioning(executionId, ws, worktree.path, worktree.branch);
    }
  } catch (err) {
    // These are written for the person, so they show as they are.
    const msg = err instanceof WorktreesFolderError || err instanceof WorktreeResumeError ? err.message : err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.error(`[dispatch] worktree provisioning failed for execution ${executionId}:`, msg);
    recordExecutionSetupError(executionId, msg);
  }
}

const SETUP_STOPPED = 'Setup was stopped because this chat was being archived. Retry to run it again.';

/**
 * Background worktree provisioning, run after the worktree is already usable:
 *   1. Copy the workspace's ignored files (.env etc.) — fast, best-effort.
 *   2. Run the setup script (deps install) — slow, status-tracked so the UI
 *      can show "Running setup script…".
 * Both stream in lazily; neither blocks chat or the file tree. Never throws —
 * a setup failure surfaces as `setupScriptStatus = 'failed'`, not a dead session.
 */
async function runBackgroundProvisioning(
  executionId: string,
  ws: WorkspaceRecord,
  worktreePath: string,
  branch: string,
): Promise<void> {
  // 1. Ignored files — copy first so a setup script can rely on them (.env).
  // Archiving waits for the copy, which would put the folder back, and then
  // there's no setup to run.
  let archiving = false;
  const copying = copyFilesToWorktree(ws.cwd, worktreePath, ws.filesToCopy ?? []).catch((err) => {
    console.warn(`[dispatch] file copy failed for execution ${executionId}:`, err);
  });
  const copied = onStopWorktreeSetup(worktreePath, async () => {
    archiving = true;
    await copying;
  });
  await copying;
  copied();

  // 2. Setup script.
  if (!ws.setupCommand?.trim()) return;
  if (archiving) {
    setExecutionSetupScript(executionId, 'failed', SETUP_STOPPED);
    return;
  }
  setExecutionSetupScript(executionId, 'running', null);
  try {
    const res = await runWorktreeScript({
      command: ws.setupCommand,
      worktreePath,
      sourceCheckoutPath: ws.cwd,
      branch,
    });
    setExecutionSetupScript(
      executionId,
      res.ok ? 'done' : 'failed',
      res.ok ? null : res.stopped ? SETUP_STOPPED : tailLines(res.output),
    );
  } catch (err) {
    setExecutionSetupScript(executionId, 'failed', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Re-run a workspace's setup script for an execution (retry after failure).
 * Fires in the background and returns immediately — the status flips to
 * 'running' synchronously, so the UI reflects it on the next refetch.
 */
export function retrySetupScript(executionId: string, actor?: WorkerCommandActor, chatId?: string): boolean {
  const chat = chatId ? getChatSessionWithExecution(chatId) : listChatSessions({ executionId }).map(row => getChatSessionWithExecution(row.id)).find(row => row?.status === 'active');
  if (!chat) return false;
  const policy = executionLifecyclePolicy(chat, 'prepare', actor);
  if (getPlacementElsewhere(executionId)) return retryElsewhere(executionId, 'run_script', policy.remoteRequired ? policy.actor : actor);
  const exec = getExecution(executionId);
  if (!exec?.worktreePath || !exec.workspaceId) return false;
  const ws = getWorkspace(exec.workspaceId);
  if (!ws?.setupCommand?.trim() || exec.worktreePath === ws.cwd) return false;
  void runBackgroundProvisioning(executionId, ws, exec.worktreePath, exec.branchName ?? '');
  return true;
}

/** An execution's open placement when it's on a connected device, not the home's. */
function getPlacementElsewhere(executionId: string) {
  const open = getOpenPlacement(executionId);
  return open && open.deviceId !== getHome()?.hostDeviceId ? open : null;
}

/**
 * Retry a setup step of an execution placed on a connected device (P2.4):
 * the command it was given, sent to its worker again. Never the home's own
 * provisioning, which built a worktree on the home for work that runs
 * elsewhere, nor a no-op for a script that only exists there (found in the
 * P2.7 to P2.9 review's live check). False when the execution runs at home,
 * or when it has no setup script to run.
 */
function retryElsewhere(executionId: string, kind: 'prepare' | 'run_script', actor?: WorkerCommandActor): boolean {
  const placement = getPlacementElsewhere(executionId);
  if (!placement) return false;
  if (kind === 'prepare' && placement.worktreePath) {
    // Prepared there already: the failure was recorded against a setup that
    // had finished. Nothing to redo.
    clearExecutionSetupError(executionId);
    return true;
  }
  const previous = listWorkerCommands(placement.deviceId)
    .filter((c) => c.executionId === executionId && c.kind === kind)
    .at(-1);
  if (!previous) {
    if (kind === 'run_script') return false;
    recordExecutionSetupError(executionId, "There's no setup to retry on that device. Start a new execution there.");
    return true;
  }
  // The agent as it is now, if its settings changed since.
  const prepared = previous.payload as PreparePayload;
  const payload = kind === 'prepare' ? { ...prepared, workspace: getWorkspace(prepared.workspace.id) ?? prepared.workspace } : previous.payload;
  if (kind === 'prepare') markExecutionSetupStarted(executionId);
  else setExecutionSetupScript(executionId, 'running', null);
  queueWorkerCommand({
    deviceId: placement.deviceId,
    kind,
    payload,
    actor: actor ?? { source: 'system' },
    executionId,
    chatSessionId: previous.chatSessionId,
    generation: placement.generation,
  });
  wakeDevice(placement.deviceId);
  return true;
}

function normalizePrNumber(raw: number | null | undefined): number | null {
  if (raw == null) return null;
  if (!Number.isInteger(raw) || raw <= 0) return null;
  return raw;
}

export interface ArchiveExecutionSessionArgs {
  sessionId: string;
  actor?: WorkerCommandActor;
  /**
   * If `false` (default), a worktree with work that isn't committed
   * (untracked or changed files) makes `DirtyWorktreeError` propagate so
   * the caller can show the person what would be lost. Commits that
   * aren't pushed don't: the branch keeps them. If `true`, force-archive:
   * `git worktree remove --force` runs regardless and that work is lost.
   */
  force?: boolean;
}

/**
 * Archive an execution session: flip status='archived' on the row and
 * tear down its worktree (git workspaces only).
 *
 * Important: we tear down the worktree BEFORE flipping status. If the
 * worktree teardown fails (e.g. dirty), the row stays active and the
 * user can resolve. Flipping first would leave a stale "archived" row
 * with a live worktree on disk, which is confusing to recover from.
 */
export async function archiveExecutionSession(
  args: ArchiveExecutionSessionArgs,
): Promise<ChatSessionWithExecution | null> {
  const session = getChatSessionWithExecution(args.sessionId);
  if (!session) return null;
  const policy = executionLifecyclePolicy(session, 'archive', args.actor);
  // Counted for as long as it runs: it can't start while the work moves
  // (ExecutionMovingError), and no move starts while it's removing the
  // worktree a move would save (P4 review).
  const release = admitChange(session.executionId, 'being archived');
  try {
    const reopen = closeExecutionAdmission(session.executionId);
    try { return await archiveAdmitted(args, session, policy); }
    finally { reopen(); }
  } finally {
    release();
    const { wakeHomeChatQueues } = await import('./home-policy');
    await wakeHomeChatQueues(session.executionId ? listChatSessions({ executionId: session.executionId }).map(chat => chat.id) : [session.id]);
  }
}

async function archiveAdmitted(
  args: ArchiveExecutionSessionArgs,
  session: ChatSessionWithExecution,
  policy: ReturnType<typeof executionLifecyclePolicy>,
): Promise<ChatSessionWithExecution | null> {

  // On another device (P4.5): stop it there (its sessions and terminals),
  // then remove its worktree there, refused when it has work that isn't
  // committed, as here. A device that's away does both when it's back,
  // and a worktree it finds dirty then is left as it is.
  const elsewhere = session.executionId ? getPlacementElsewhere(session.executionId) : null;
  if (elsewhere && session.executionId && session.workspaceId) {
    await archiveOnOwner(session, elsewhere, args.force ?? false, policy.actor, policy.remoteRequired);
  }
  policy.verify();
  const reapSessionIds = session.executionId
    ? listChatSessions({ executionId: session.executionId }).map(s => s.id)
    : [args.sessionId];
  if (!elsewhere) {
    const ws = session.workspaceId ? getWorkspace(session.workspaceId) : null;
    // Only a folder archiving removes has files to ask about.
    if (removesWorktreeOnArchive(session, ws)) await preflightArchiveSessionWorktree({ session, sourceCheckoutPath: ws?.cwd, force: args.force });
    policy.verify();
    const settleStops = await policy.beforeClose();
    const closed = new Set<string>();
    let reports: Awaited<ReturnType<typeof closeHarnessSession>>[];
    try { reports = await Promise.all(reapSessionIds.map(async id => {
      const report = await closeHarnessSession(id, policy.actor);
      if (report.closed) closed.add(id);
      return report;
    })); } finally { settleStops(closed); }
    const failed = reports.find(report => !report.closed);
    if (failed) throw new (await import('@/lib/db/queries')).TeamChatError('unavailable', failed.error ?? 'The harness could not stop. This execution remains active so you can retry.');
    // A final tool write can finish while the process closes. Preserve queued
    // work if that edit makes archive refuse after the initial clean check.
    if (removesWorktreeOnArchive(session, ws)) await preflightArchiveSessionWorktree({ session, sourceCheckoutPath: ws?.cwd, force: args.force });
    policy.verify();
  }
  // Stop execution-owned terminals before teardown can make its final clean
  // check. A terminal outside this execution remains outside this operation.
  if (!elsewhere) killAllForOwner(terminalOwnerId(session));
  // Only a worktree Ri made is torn down. Every other folder an execution
  // works in is the person's, so archive just flips status.
  if (!elsewhere) {
    const ws = session.workspaceId ? getWorkspace(session.workspaceId) : null;
    if (removesWorktreeOnArchive(session, ws)) {
      await archiveSessionWorktree({
        session,
        teardownCommand: ws?.teardownCommand ?? null,
        sourceCheckoutPath: ws?.cwd,
        force: args.force ?? false,
      });
    }
  }

  // Teardown and the library's final dirty check can still refuse. Only a
  // successful removal may cancel the members' queued requests as archived.
  await policy.stop();
  for (const id of reapSessionIds) (await import('@/lib/workers/undelivered')).withdrawChatQueue(id, 'This execution was archived before delivery.');
  for (const id of reapSessionIds) forgetChat(id);

  // Archiving the execution cascades to all its chats (docs/executions-spec
  // §5). The worktree lives on the execution, so this is the right unit to
  // archive. Orphaned chats (execution hard-deleted by a workspace delete)
  // have no execution to archive — fall back to archiving the chat itself.
  if (session.executionId) {
    archiveExecution(session.executionId);
  } else {
    archiveChatSession(args.sessionId);
  }
  // The chat is archived by now, so a reviewer that won't stop only runs on.
  await (await import('@/lib/work-results/runtime')).cancelReviewsOfArchivedChats(reapSessionIds)
    .catch((error) => console.warn('[archive] could not stop the reviews of its work', error));

  return getChatSessionWithExecution(args.sessionId);
}

/**
 * Whether archiving an execution here removes its folder: only when it is a
 * worktree Ri made, which is only ever for a git agent and never its
 * checkout. Live and imported chats work in the agent's checkout, and a
 * non-git agent's chats in its folder. An import can also be in a worktree
 * the person made. Those are the person's, and agentex removes a plain folder
 * recursively, so a path that used to be the agent's folder (an import's,
 * kept after the agent's folder moved) must not reach it either, including
 * once that agent's folder has become a git repository. An agent that can't
 * be found removes nothing: what isn't known to be Ri's is left on disk.
 *
 * `setupStartedAt` is the proof, and it's the execution's: Ri sets it when it
 * starts making a worktree, and an import never has one. The chat's own kind
 * isn't enough, since a second tab beside an imported chat isn't an import
 * and works in the same folder.
 */
function removesWorktreeOnArchive(session: ChatSessionWithExecution, ws: WorkspaceRecord | null | undefined): boolean {
  return !!session.worktreePath && !!session.setupStartedAt && !!ws?.isGit && session.worktreePath !== ws.cwd && session.surfaceKind !== 'imported_agent';
}

/** A worktree with work that isn't committed, on another device (P4.5): archiving it would lose that. */
export class RemoteDirtyWorktreeError extends Error {
  constructor(
    message: string,
    /** What it would lose, as the device listed it. Null from a worker too old to list it. */
    readonly list: UncommittedList | null,
  ) {
    super(message);
    this.name = 'DirtyWorktreeError';
  }
}

async function archiveOnOwner(
  session: ChatSessionWithExecution,
  placement: NonNullable<ReturnType<typeof getPlacementElsewhere>>,
  force: boolean,
  actor: WorkerCommandActor,
  strict: boolean,
): Promise<void> {
  if (strict && !isDeviceConnected(placement.deviceId)) throw new DeviceUnavailableForDispatch('Connect its device before archiving this execution.');
  const executionId = session.executionId!;
  const ws = getWorkspace(session.workspaceId!);
  const chats = listChatSessions({ executionId }).map((s) => s.id);
  const base = { deviceId: placement.deviceId, actor, executionId, chatSessionId: session.id, generation: placement.generation };
  const quiesce = queueWorkerCommand({ ...base, kind: 'quiesce', payload: { chatSessionIds: chats, transferId: '' } });
  const remove = queueWorkerCommand({
    ...base,
    kind: 'git',
    payload: { op: 'archive_worktree', force, teardownCommand: ws?.teardownCommand ?? null, workspaceId: session.workspaceId!, branchName: session.branchName },
  });
  wakeDevice(placement.deviceId);
  if (!isDeviceConnected(placement.deviceId)) return;
  const { awaitWorkerCommand, CommandFailedError } = await import('@/lib/workers/await-command');
  try {
    await awaitWorkerCommand(quiesce.id, 60_000, 'Stopping it');
    await awaitWorkerCommand(remove.id, 120_000, 'Removing its worktree');
  } catch (err) {
    const result = err instanceof CommandFailedError ? (err.result as ({ code?: string } & Partial<UncommittedList>) | null) : null;
    if (result?.code === 'dirty_worktree') {
      const list = Array.isArray(result.files) ? { files: result.files, omitted: typeof result.omitted === 'number' ? result.omitted : 0 } : null;
      throw new RemoteDirtyWorktreeError(err instanceof Error ? err.message : String(err), list);
    }
    if (strict) throw err;
    // Anything else leaves the worktree where it is. The record is archived all the same.
    console.warn(`[archive] ${executionId} on ${getDevice(placement.deviceId)?.name}:`, err instanceof Error ? err.message : err);
  }
}

export interface ContinueExecutionSessionArgs {
  sessionId: string;
  actor?: WorkerCommandActor;
  /**
   * Override the base for the fresh worktree. Defaults to `ws.baseBranch`
   * — i.e. branch off the current workspace base (usually `main`), which
   * is the right behavior for the "PR was merged, original branch was
   * deleted" case. Pass an explicit ref to resurrect a different starting
   * point (e.g. an unmerged feature branch the user is still iterating on).
   */
  baseBranchOverride?: string | null;
}

/**
 * Re-engage an archived execution on disk: unarchive the row and recreate
 * the worktree at the *original* path with the *original* branch checked
 * out. Fire-and-forget on the worktree side; the UI's existing setting-up
 * state covers the wait until provisioning finishes.
 *
 * Why same-path + same-branch: Claude Code's transcript dir is
 * `~/.claude/projects/<escape(cwd)>/<sid>.jsonl`. If the new worktree
 * lands at a different path (because the branch ref survived archive and
 * collided with the create-fresh attempt), Claude's resume looks in the
 * wrong project dir and the existing JSONL is invisible. Reusing the
 * branch in-place keeps everything coherent: same cwd → same project dir
 * → `claude --resume <sid>` finds the existing transcript → conversation
 * continues without loss.
 *
 * When that path can't be had, the branch is checked out in the folder new
 * worktrees go in, so the chat never loses its commits. A worktree that's
 * only out of reach, on a drive that isn't connected, is left alone and
 * reopening fails until it's back.
 *
 * If the original branch was deleted out-of-band (manual `git branch -D`
 * or similar), `resumeWorktreeForSession` returns null and we fall back
 * to creating a fresh worktree off `ws.baseBranch`. The chat history is
 * preserved in the DB transcript either way; only Claude's working memory
 * is lost in the fallback case.
 */
export async function continueExecutionSession(
  args: ContinueExecutionSessionArgs,
): Promise<ChatSessionWithExecution | null> {
  const session = getChatSessionWithExecution(args.sessionId);
  if (!session) return null;
  const policy = executionLifecyclePolicy(session, 'continue', args.actor);
  // No execution = chat-only (coordinator/content) — nothing to provision.
  if (!session.executionId) return session;
  const ws = session.workspaceId ? getWorkspace(session.workspaceId) : null;
  // Non-git workspaces never had a worktree to recreate; just unarchive.
  //
  // Imported chats join them. The agent ran in the user's own folder, and that
  // cwd is what the provider derives its transcript directory from — cutting a
  // worktree here would move it and make the imported session unresumable,
  // which is exactly how an imported chat once ended up answering from a blank
  // context under a transcript showing hundreds of prior turns. Imports run in
  // place or not at all. `createImportSkeleton` sets `worktreePath` to the
  // workspace cwd so this is normally moot; the explicit test covers rows
  // imported before that was true.
  //
  // And so do executions placed on a connected device: their worktree is
  // there, and only its worker prepares one. Rebuilding it on the home would
  // put work that runs elsewhere in a folder here (P2.7 to P2.9 re-check).
  // Routing a continuation to its device is P4.5.
  // An execution on another device comes back there (P4.5): reopened, its
  // device rebuilds its worktree on its own branch, as the home would.
  const elsewhere = getPlacementElsewhere(session.executionId);
  if (elsewhere && session.execution?.status === 'active' && elsewhere.worktreePath) {
    policy.verify();
    if (session.status === 'archived') unarchiveChatSession(session.id);
    return getChatSessionWithExecution(session.id);
  }
  if (elsewhere && ws?.isGit && session.worktreePath !== ws.cwd && session.surfaceKind !== 'imported_agent' && session.status === 'archived' && session.branchName) {
    policy.verify();
    unarchiveExecution(session.executionId);
    clearPlacementWorktree(elsewhere.id);
    markExecutionSetupStarted(session.executionId);
    queueWorkerCommand({
      deviceId: elsewhere.deviceId,
      kind: 'prepare',
      payload: {
        workspace: ws,
        chatSessionId: session.id,
        label: session.label ?? null,
        baseBranch: ws.baseBranch,
        prNumber: null,
        live: false,
        resume: { branch: session.branchName, baseSha: session.baseSha ?? null },
        folder: elsewhere.worktreePath,
      } satisfies PreparePayload,
      actor: policy.actor,
      executionId: session.executionId,
      chatSessionId: session.id,
      generation: elsewhere.generation,
    });
    wakeDevice(elsewhere.deviceId);
    return getChatSessionWithExecution(args.sessionId);
  }
  if (!ws || !ws.isGit || session.surfaceKind === 'imported_agent' || elsewhere) {
    if (session.status === 'archived') unarchiveExecution(session.executionId);
    return getChatSessionWithExecution(args.sessionId);
  }
  // Live-mode sessions never tore down their "worktree" (it's ws.cwd) so
  // there's nothing to re-provision. Treat Continue as a plain unarchive.
  const isLive = session.worktreePath != null && session.worktreePath === ws.cwd;

  // Sibling-chat resume: the execution is still active and its worktree is
  // right there on disk — the user just navigated to an archived chat of a
  // live execution (chat tab strip, history dropdown). Only the chat row
  // needs reactivating, and only that one row. Falling through to the
  // reprovision path here would be destructive: `resetExecutionForReprovision`
  // nulls the live worktree pointer, and `resumeWorktreeForSession` refuses
  // a path that already exists, so the fallthrough would mint a fresh
  // worktree off base and abandon whatever in-flight work the live worktree
  // holds. The `unarchiveExecution` cascade is also wrong for this case —
  // it would resurrect every archived sibling, not just the one opened.
  const worktreeAlive =
    session.worktreePath != null && (isLive || existsSync(session.worktreePath));
  if (session.execution?.status === 'active' && worktreeAlive) {
    if (session.status === 'archived') {
      unarchiveChatSession(args.sessionId);
      // The chat's harness process was torn down when it was archived.
      // Dropping any stale in-memory handle guarantees the next dispatch
      // fresh-spawns (and resumes off the persisted external session id).
      invalidateHarnessSession(args.sessionId);
    }
    return getChatSessionWithExecution(args.sessionId);
  }

  // Before anything changes: work on a drive that isn't connected is out of
  // reach, not gone. Reprovisioning would forget the worktree and its branch,
  // and the chat would start over once the drive is back.
  let outOfReach: string | null = null;
  if (!isLive && session.worktreePath) {
    outOfReach = await worktreeOutOfReach(session.worktreePath, ws.worktreeRoot);
    // Archived while its drive was away, so its worktree was never removed.
    const left = session.execution?.status === 'archived' && (worktreeAlive || !!outOfReach) && await gitHasWorktree(ws, session.worktreePath);
    if (outOfReach && (left || session.execution?.status === 'active')) throw new WorktreesFolderError('unavailable', outOfReach);
    // Archiving removed this one's worktree as usual, so none of its work is
    // there. Its branch reopens in the folder new chats use now, unless that's
    // the one out of reach.
    if (outOfReach && session.worktreePath.startsWith(path.join(/* turbopackIgnore: true */ await worktreeRootForAgent(ws), path.sep))) {
      throw new WorktreesFolderError('unavailable', outOfReach);
    }
    // Looking can take a while on a slow drive, and opening this chat somewhere
    // else may have reopened it meanwhile.
    const current = getExecution(session.executionId);
    if (current?.status !== session.execution?.status || current?.worktreePath !== session.worktreePath) {
      return getChatSessionWithExecution(args.sessionId);
    }
    // The drive is back, and the chat's work is where it left it.
    if (left) {
      unarchiveExecution(session.executionId);
      invalidateHarnessSession(args.sessionId);
      return getChatSessionWithExecution(args.sessionId);
    }
  }

  if (session.status === 'archived') {
    unarchiveExecution(session.executionId);
  }

  if (!isLive) {
    // Capture the worktree identity BEFORE we null it on the row — the
    // provisioner uses this to recreate at the same path with the same
    // branch (same-path resume is what makes Claude's `--resume` work).
    const resumeContext =
      session.worktreePath && session.branchName && session.baseSha
        ? {
            worktreePath: outOfReach ? null : session.worktreePath,
            branch: session.branchName,
          }
        : undefined;

    // Stale `worktreePath` survives archive (we deleted the directory but
    // kept the column for the archived view to show "this session was on
    // branch X"). Null it now so the row reads as "setting up" and the
    // background provisioner doesn't early-return thinking it's already
    // done. The branch stays: it's the one the chat reopens on.
    resetExecutionForReprovision(session.executionId, { keepBranch: true });
    // Drop any in-process executor handle for this chat. The cached
    // `AgentSession` is keyed by chat id and may still hold a reference to
    // a subprocess that died (or worse, is hanging) when its worktree was
    // pulled out from under it. `invalidateHarnessSession` is cheap and
    // guarantees the next dispatch goes through the fresh-spawn path.
    invalidateHarnessSession(args.sessionId);

    void provisionWorktreeForSession({
      ws,
      executionId: session.executionId,
      sessionId: args.sessionId,
      label: session.label,
      baseBranchOverride: args.baseBranchOverride ?? null,
      // `prNumber` intentionally null — Continue defaults to a fresh base.
      // Resurrecting the original PR head is a future-option toggle.
      prNumber: null,
      resume: resumeContext,
    });
  }

  return getChatSessionWithExecution(args.sessionId);
}
