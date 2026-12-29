/**
 * A scriptable harness for runner, delivery and ownership tests.
 *
 * `installFakeHarness('claude')` replaces the agentex provider behind a Ri
 * harness with one that spawns no process. The provider keeps the real
 * module's static capabilities, reports itself installed and logged in,
 * lists one model, and creates `FakeSession`s that follow the real event
 * order: `system` init on the first turn, then `turn_start`, whatever the
 * turn script emits, `result`, and `turn_end`.
 *
 * Each turn runs the current script. It can say things, raise a permission
 * prompt or question and wait for the host's answer, emit raw events, and
 * return a result. Tests can also interrupt, crash, or close a session to
 * exercise recovery. `restore()` puts the real provider back.
 *
 * With `withProcess` set, each session also runs a real stand-in process,
 * exposed as `proc` as agentex's sessions expose their harness, which close
 * ends. It outlives the host's state like a real harness outlives its server.
 *
 * Goals work as each harness does them (docs/goals.md). A turn settles its
 * goal with `turn.goal('met')`. A harness with `more_turns` starts another
 * turn itself while the goal is on, with an empty message. A goal is saved
 * with its conversation, so a session that resumes one comes back with it.
 * `unconfirmedGoals` has the harness not answer a pause or a clear, and go on.
 * `silentAboutGoals` has one that reopened a conversation never say whether it
 * has a goal, and `refusesStop` one that turns a stop down.
 */

import { spawn, type ChildProcess } from 'node:child_process';

import { getProvider, registerProvider } from '@agentex/agent';
import type {
  AgentSession,
  GoalOptions,
  GoalState,
  ProviderModule,
  ProviderRuntimeReport,
  SendHandle,
  SessionContext,
  SessionState,
  SetGoalResult,
  StreamEvent,
  TurnResult,
  UserInputRequest,
  UserInputResponse,
} from '@agentex/agent';
import { uuidv7 } from 'uuidv7';
import { HARNESS_REGISTRY, type HarnessId } from '@/lib/harness/registry';
import { clearHarnessRuntimeCache } from '@/lib/harness/runtime';
import { clearHarnessModelCache } from '@/lib/harness/model-discovery';
import { APP_GUIDANCE_OPEN, USER_MESSAGE_FOLLOWS } from '@/lib/work-results/guidance-markers';

export const FAKE_MODEL_ID = 'fake-model';

/**
 * What the person wrote, without the guidance the app puts before it on an
 * execution's messages (`withWorkResultSessionInstructions`), as a harness reads it.
 */
export function userMessageOf(message: string): string {
  if (!message.startsWith(`${APP_GUIDANCE_OPEN}\n`)) return message;
  const follows = message.indexOf(`\n${USER_MESSAGE_FOLLOWS}\n`);
  return follows === -1 ? message : message.slice(follows + USER_MESSAGE_FOLLOWS.length + 2);
}

export interface FakeTurn {
  session: FakeSession;
  /** What the person wrote (`userMessageOf`). */
  message: string;
  /** Exactly what the harness was sent, the app's guidance included. */
  received: string;
  /** Aborted when the host interrupts the turn or the session crashes. */
  signal: AbortSignal;
  say(text: string): Promise<void>;
  /** Raise a prompt through the host's `onUserInputRequest` and wait for its answer. */
  ask(req: Partial<UserInputRequest> & { toolName: string }): Promise<UserInputResponse>;
  /** Emit any stream event. Base fields are filled in. */
  emit(event: { type: StreamEvent['type'] } & Record<string, unknown>): Promise<void>;
  /** Say how the chat's goal stands now. */
  goal(status: GoalState['status'], more?: Pick<Partial<GoalState>, 'reason' | 'blockedReason'>): Promise<void>;
}

export type FakeTurnScript = (turn: FakeTurn) => Promise<Partial<TurnResult> | void> | Partial<TurnResult> | void;

const defaultScript: FakeTurnScript = async (turn) => {
  await turn.say(`ok: ${turn.message}`);
};

export class FakeSession implements AgentSession {
  sessionId: string;
  state: SessionState = 'idle';
  readonly ctx: SessionContext;
  /** What the person wrote in each message sent (`userMessageOf`). */
  readonly messages: string[] = [];
  /** Exactly what each send carried, the app's guidance included. */
  readonly received: string[] = [];
  readonly resumed: boolean;
  private turnChain: Promise<unknown> = Promise.resolve();
  /** The turn running now, for a message folded into it. */
  private running: Promise<TurnResult> | null = null;
  private currentAbort: AbortController | null = null;
  private initialized = false;
  private turnCount = 0;
  private get savedGoal(): GoalState | null { return this.harness.goals.get(this.sessionId) ?? null; }
  /** The stand-in harness process, when the harness runs `withProcess`. */
  readonly proc: ChildProcess | null;

  constructor(
    private readonly harness: FakeHarness,
    ctx: SessionContext,
  ) {
    this.ctx = ctx;
    const resumeId = ctx.sessionParams?.sessionId;
    this.resumed = typeof resumeId === 'string';
    // As Claude Code does: what it resumes is copied, and goes on under an id of its own.
    const copied = !!ctx.config?.extraArgs?.includes('--fork-session');
    this.sessionId = this.resumed && !copied ? (resumeId as string) : `fake-${uuidv7()}`;
    this.proc = harness.withProcess
      ? spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', 'ri-fake-harness'], { stdio: 'ignore' })
      : null;
    if (this.proc) harness.processes.push(this.proc);
  }

  private base() {
    return {
      timestamp: new Date().toISOString(),
      providerType: this.harness.providerType,
      sessionId: this.sessionId,
      messageId: null,
      eventId: uuidv7(),
      parentToolCallId: null,
      raw: {},
    };
  }

  async emit(event: { type: StreamEvent['type'] } & Record<string, unknown>): Promise<void> {
    await this.ctx.onEvent?.({ ...this.base(), ...event } as unknown as StreamEvent);
  }

  async send(message: string): Promise<SendHandle> {
    if (this.state === 'closed') throw new Error('Session is closed');
    this.received.push(message);
    this.messages.push(userMessageOf(message));
    const uuid = uuidv7();
    if (this.harness.coalesce && this.running) return { uuid, result: this.running };
    const result = (this.turnChain = this.turnChain.then(() => this.runTurn(message, uuid))) as Promise<TurnResult>;
    this.running = result;
    void result.finally(() => {
      if (this.running === result) this.running = null;
      this.carryOnWithGoal();
    }).catch(() => {});
    return { uuid, result };
  }

  /** Codex goes back to work by itself while the goal is on, and at once when it opens a conversation that has one. */
  carryOnWithGoal(): void {
    if (HARNESS_REGISTRY[this.harness.harness].goals !== 'more_turns') return;
    // A turn that ends with the goal stopped plans nothing more, even if it's on again a moment later.
    if (this.savedGoal?.status !== 'active') return;
    this.turnChain = this.turnChain.then(async () => {
      await new Promise((resolve) => setTimeout(resolve, this.harness.goalGapMs));
      if (this.savedGoal?.status !== 'active' || this.isClosed()) return;
      try { await this.runTurn('', null); }
      finally { this.carryOnWithGoal(); }
    });
  }

  private async runTurn(message: string, commandUuid: string | null): Promise<TurnResult> {
    const trigger = commandUuid ? 'send' : 'resume';
    if (this.state === 'closed') return this.finish('failed', 'session_closed', 'Session is closed');
    const abort = new AbortController();
    this.currentAbort = abort;
    const turnId = `turn-${++this.turnCount}`;
    if (!this.initialized) {
      this.initialized = true;
      await this.emit({
        type: 'system',
        subtype: 'init',
        model: this.harness.modelId,
        cwd: this.ctx.cwd ?? null,
        tools: [],
        permissionMode: null,
      });
    }
    this.state = 'thinking';
    // As agentex does: the turn names the message that opened it.
    await this.emit({ type: 'turn_start', turnId, trigger, raw: commandUuid ? { command_uuid: commandUuid } : {} });
    const turn: FakeTurn = {
      session: this,
      message: userMessageOf(message),
      received: message,
      signal: abort.signal,
      say: (text) => this.emit({ type: 'assistant', text }),
      ask: async (req) => {
        if (!this.ctx.onUserInputRequest) throw new Error('Host did not register onUserInputRequest');
        this.state = 'waiting_for_approval';
        const response = await this.ctx.onUserInputRequest({
          input: {},
          toolUseId: `toolu_${uuidv7()}`,
          ...req,
        });
        this.state = 'thinking';
        return response;
      },
      emit: (event) => this.emit(event),
      goal: (status, more) => this.changeGoal(status, more),
    };
    let outcome: Partial<TurnResult> | void;
    try {
      outcome = await Promise.race([
        Promise.resolve(this.harness.script(turn)),
        new Promise<never>((_, reject) => {
          abort.signal.addEventListener('abort', () => reject(abort.signal.reason), { once: true });
        }),
      ]);
    } catch (err) {
      const aborted = abort.signal.aborted;
      const status = aborted && !this.isClosed() ? 'aborted' : 'failed';
      const text = err instanceof Error ? err.message : String(err);
      await this.emit({
        type: 'result',
        text,
        costUsd: null,
        isError: status === 'failed',
        stopReason: null,
        terminalReason: status,
        numTurns: 1,
        durationMs: 0,
      }).catch(() => {});
      await this.emit({ type: 'turn_end', turnId, trigger, reason: aborted && commandUuid ? 'cancelled' : 'result' }).catch(
        () => {},
      );
      if (!this.isClosed()) this.state = 'idle';
      return this.finish(status, status, text);
    } finally {
      this.currentAbort = null;
    }
    const summary = outcome?.summary ?? 'done';
    await this.emit({
      type: 'result',
      text: summary,
      costUsd: outcome?.costUsd ?? 0,
      isError: false,
      stopReason: 'end_turn',
      terminalReason: null,
      numTurns: 1,
      durationMs: 0,
    });
    await this.emit({ type: 'turn_end', turnId, trigger, reason: 'result' });
    this.state = 'idle';
    return { summary, costUsd: 0, status: 'completed', errorCode: null, errorMessage: null, ...outcome };
  }

  /** A method, so a check after `state = 'thinking'` isn't narrowed away. */
  isClosed(): boolean {
    return this.state === 'closed';
  }

  private finish(status: TurnResult['status'], errorCode: string, errorMessage: string): TurnResult {
    return { summary: null, costUsd: null, status, errorCode, errorMessage };
  }

  /** The harness process died: the turn in flight fails and the session is gone. */
  crash(): void {
    this.state = 'closed';
    this.currentAbort?.abort(new Error('harness process exited'));
  }

  async interrupt(): Promise<void> {
    if (this.harness.refusesStop) throw new Error('The turn could not be stopped');
    this.currentAbort?.abort(new Error('interrupted'));
  }

  async close(): Promise<void> {
    this.state = 'closed';
    this.currentAbort?.abort(new Error('session closed'));
    const proc = this.proc;
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const exited = new Promise((resolve) => proc.once('exit', resolve));
      proc.kill('SIGTERM');
      await exited;
    }
  }

  async drain(): Promise<void> {
    await this.turnChain;
  }

  async cancel(): Promise<{ cancelled: boolean }> {
    return { cancelled: false };
  }

  async stopTask(): Promise<{ stopped: boolean }> {
    return { stopped: false };
  }

  /** Change the goal and say so. Clearing forgets it, as every harness does. */
  private async changeGoal(status: GoalState['status'], more: Partial<GoalState> = {}): Promise<void> {
    const goal = this.savedGoal;
    if (!goal) return;
    const next: GoalState = {
      objective: goal.objective, enforced: goal.enforced, source: 'host',
      status, met: status === 'met', updatedAt: new Date().toISOString(), ...more,
    };
    if (status === 'cleared') this.harness.goals.delete(this.sessionId);
    else this.harness.goals.set(this.sessionId, next);
    await this.emit({ type: 'goal_status', ...next });
  }

  async setGoal(objective: string, options: GoalOptions = {}): Promise<SetGoalResult> {
    if (this.savedGoal?.status === 'active' && this.savedGoal.objective !== objective.trim()) {
      if (this.harness.unconfirmedGoals.has('clear')) throw new Error("setGoal: the provider didn't confirm it let go of the goal it has, so the new one wasn't set");
      await this.changeGoal('cleared');
    }
    this.harness.goals.set(this.sessionId, {
      objective: objective.trim(), status: 'active', met: false, enforced: true, source: 'host', updatedAt: new Date().toISOString(),
    });
    await this.changeGoal('active');
    const turn = await this.send(typeof options.message === 'string' ? options.message : objective);
    return { armed: true, mechanism: this.harness.goalMechanism, turn };
  }

  private get silent(): boolean { return this.resumed && this.harness.silentAboutGoals; }

  async pauseGoal(): Promise<{ paused: boolean }> {
    if (this.silent) throw new Error("It didn't say whether this conversation has a goal");
    if (this.savedGoal?.status !== 'active' || this.harness.unconfirmedGoals.has('pause')) return { paused: false };
    await this.changeGoal('paused');
    return { paused: true };
  }

  async resumeGoal(): Promise<SetGoalResult> {
    const goal = this.savedGoal;
    if (goal?.status !== 'paused' && goal?.status !== 'blocked') return { armed: false, mechanism: this.harness.goalMechanism };
    await this.changeGoal('active');
    return { armed: true, mechanism: this.harness.goalMechanism, turn: await this.send('Continue.') };
  }

  async clearGoal(): Promise<{ cleared: boolean }> {
    if (this.silent) throw new Error("It didn't say whether this conversation has a goal");
    if (!this.savedGoal || this.harness.unconfirmedGoals.has('clear')) return { cleared: false };
    await this.changeGoal('cleared');
    return { cleared: true };
  }

  getGoal(): GoalState | null {
    return this.silent ? null : this.savedGoal;
  }

  describe() {
    return null;
  }
}

export class FakeHarness {
  readonly sessions: FakeSession[] = [];
  script: FakeTurnScript = defaultScript;
  /**
   * Fold a message sent while a turn runs into that turn, as Claude does
   * with a message it drains mid-turn: no turn of its own, and it resolves
   * with the running turn's result. Off by default: each message is its own
   * turn, in order.
   */
  coalesce = false;
  modelId = FAKE_MODEL_ID;
  /** Goals by conversation, kept as a harness keeps them in its own files. */
  readonly goals = new Map<string, GoalState>();
  /** `emulated` is agentex judging the goal itself, where the harness's own goals are off. */
  goalMechanism: SetGoalResult['mechanism'] = 'sentinel';
  /** Goal changes it doesn't confirm: it keeps the goal on, as Codex may when it doesn't answer. */
  readonly unconfirmedGoals = new Set<'pause' | 'clear'>();
  /** A session that resumes a conversation never says whether it has a goal. */
  silentAboutGoals = false;
  /** `interrupt()` fails, and the turn goes on. */
  refusesStop = false;
  /** How long Codex takes to start its next turn toward a goal. */
  goalGapMs = 0;
  /** A session that resumes a conversation with its goal on is at work before the host can say anything, as Codex is. */
  worksOnResume = false;
  /** Give each session a real stand-in process (see the header). */
  withProcess = false;
  /** Every stand-in process started, for cleanup. */
  readonly processes: ChildProcess[] = [];
  readonly providerType: string;
  private readonly original: ProviderModule;

  constructor(readonly harness: HarnessId) {
    this.providerType = HARNESS_REGISTRY[harness].agentexProviderId;
    this.original = getProvider(this.providerType);
    const report: ProviderRuntimeReport = {
      binary: { status: 'supported', command: 'fake', version: harness === 'codex' ? '0.160.0' : '2.1.295', protocolProfile: null },
      capabilities: {},
    };
    const fake: ProviderModule = {
      ...this.original,
      resolveAuth: async () => ({ providerType: this.providerType, binary: { installed: true, resolvedPath: 'fake', version: harness === 'codex' ? '0.160.0' : '2.1.295' }, source: 'cli', options: [{ method: 'subscription', source: { kind: 'cli', command: 'fixture-only' }, present: true }] }),
      probeCapabilities: async () => report,
      listModels: async () => [{ id: this.modelId, name: 'Fake model' }],
      createSession: async (ctx: SessionContext) => {
        const session = new FakeSession(this, ctx);
        this.sessions.push(session);
        if (this.worksOnResume && session.resumed && session.getGoal()?.status === 'active') {
          session.carryOnWithGoal();
          while (session.state === 'idle') await new Promise((resolve) => setTimeout(resolve, 1));
        }
        return session;
      },
    };
    registerProvider(fake);
    clearHarnessRuntimeCache(harness);
    clearHarnessModelCache(harness);
  }

  /** Use `script` for every turn from now on. */
  onTurn(script: FakeTurnScript): void {
    this.script = script;
  }

  latest(): FakeSession {
    const s = this.sessions.at(-1);
    if (!s) throw new Error('No fake session has been created');
    return s;
  }

  restore(): void {
    for (const proc of this.processes.splice(0)) {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    }
    registerProvider(this.original);
    clearHarnessRuntimeCache(this.harness);
    clearHarnessModelCache(this.harness);
  }
}

export function installFakeHarness(harness: HarnessId = 'claude'): FakeHarness {
  return new FakeHarness(harness);
}
