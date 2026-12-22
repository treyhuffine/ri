/**
 * Watches pull requests for the person until what they asked for is true
 * (docs/pull-request-watch.md). `decide.ts` says what to do. This reads
 * GitHub, writes the decision and whatever it sends in one transaction, and
 * hands messages to the same durable delivery other messages between chats
 * use (src/lib/coordination/service.ts).
 */
import { uuidv7 } from 'uuidv7';
import type { AgentDeliveryRecord, ChatEventRecord, PullRequestWatchRecord } from '@/db/types';
import * as q from '@/lib/db/queries';
import { ActionError } from '@/lib/actions/types';
import { stableCoordinationId } from '@/lib/coordination/ids';
import { inputIsPreparing } from '@/lib/coordination/input-reservations';
import { inTransaction, type AfterCommit } from '@/lib/effects/after-commit';
import { isRunning } from '@/lib/executor/live-state';
import type { PrRef } from '@/lib/executions/pr-link';
import { isTeamAuthority } from '@/lib/home/authority';
import { queuePullWatchNote } from '@/lib/notifications/emit';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { publishChatEvent, publishSessionLifecycle } from '@/lib/realtime/bus';
import { backgroundWork } from '@/lib/sessions/background-work';
import { limitWaitUntil } from '@/lib/sessions/chat-limit';
import { limitResumeAt } from '@/lib/sessions/queue-view';
import { isDeviceConnected } from '@/lib/workers/hub';
import { GithubError } from '../review/github';
import type { Pull } from '../review/types';
import { decide, FRESH_MS, given, leftWithPerson, missRead, nextRead, SETTLE_MS, stopped, withdraw, type Facts, type WatchGoal } from './decide';
import { askingMessage, personMessage } from './queries';
import { lostTouch, pullName, standing, tellPerson, wakeAgent } from './words';

type Ref = Pick<PrRef, 'repo' | 'number'>;
type Miss = GithubError['kind'];

const TICK_MS = 5_000;
/** Pull requests read at the same time. */
const READS = 4;

const state = processState('github.pull-watches', () => ({ timer: null as ReturnType<typeof setInterval> | null, sweeping: null as Promise<void> | null }));

/** Whether the chat can't take a message right now: it's in a turn, waiting on a subagent or a usage limit, on Hold, or its computer is away. */
function busy(sessionId: string): boolean {
  if (isRunning(sessionId) || backgroundWork(sessionId).subagents > 0 || q.hasPendingCoordinationSend(sessionId)) return true;
  if (q.getChatSession(sessionId)?.coordinationHeldAt) return true;
  // The reset itself, since the person can move the message that waits for it. Without one, the time they picked is all there is.
  const limit = q.getChatLimitState(sessionId);
  const resumes = limit && (limitResumeAt(limit) ?? limitWaitUntil(sessionId));
  if (resumes && Date.parse(resumes) > Date.now()) return true;
  const placement = q.chatPlacement(sessionId);
  return !!placement && !placement.isHome && !isDeviceConnected(placement.deviceId);
}

const waiting = (delivery: AgentDeliveryRecord | null) => !!delivery && ['queued', 'delivered'].includes(delivery.status);

function facts(watch: PullRequestWatchRecord): Pick<Facts, 'chat' | 'wake'> {
  const has = watch.state.wake;
  const delivery = has?.deliveryId ? q.getAgentDelivery(has.deliveryId) : null;
  const run = delivery?.acceptedByRunId ? q.getRun(delivery.acceptedByRunId) : null;
  const wake = waiting(delivery) ? 'queued' : 'taken';
  if (busy(watch.sessionId) || run && ['queued', 'running'].includes(run.status)) return { chat: 'busy', wake };
  // What it asked before it had this one is about something else.
  const status = q.getChatSession(watch.sessionId)?.turnStatus;
  if (has && status?.needsYou && !status.watchId && status.at >= has.at) return { chat: 'asked_person', wake };
  return { chat: backgroundWork(watch.sessionId).commands > 0 ? 'left_running' : 'idle', wake };
}

function kickDelivery(after: AfterCommit) {
  after.tasks.push(() => { void import('@/lib/coordination/service').then(({ drainAgentCoordination }) => drainAgentCoordination()); });
}

/** Take back a message the agent hasn't got. Its status is checked again right before it's sent, so this holds however far it went. */
function cancelMessage(id: string, reason: string, after: AfterCommit) {
  const delivery = q.getAgentDelivery(id);
  if (!waiting(delivery)) return;
  q.updateAgentDelivery(id, { status: 'cancelled', error: reason, nextAttemptAt: null });
  // For a chat on another computer it can still be here, waiting for that computer to take it.
  const send = q.getSendForEvent(delivery!.eventId);
  const withdrawn = send && q.cancelWorkerCommand(send.id, reason);
  if (withdrawn) {
    after.tasks.push(() => { void import('@/lib/workers/undelivered').then(({ settleUndelivered }) => inTransaction(settled => settleUndelivered(withdrawn, settled))); });
  }
  const run = q.getRunForSourceEvent(delivery!.eventId);
  if (run && (withdrawn || run.status === 'queued')) q.markRunCancelled(run.id, reason);
}

/** What this watch put on the chat's line no longer holds. */
function takeBackLine(watch: PullRequestWatchRecord, after: AfterCommit) {
  if (q.getChatSession(watch.sessionId)?.turnStatus?.watchId !== watch.id) return;
  q.clearChatTurnStatus(watch.sessionId);
  after.tasks.push(() => publishSessionLifecycle(watch.sessionId));
}

/** Say it on the chat's line. A turn under way ends with its own, and one that asks the person something stays until they answer. */
function setLine({ id, sessionId }: PullRequestWatchRecord, text: string, needsYou: boolean) {
  const now = q.getChatSession(sessionId)?.turnStatus;
  if (!q.chatStatusLinesEnabled() || isRunning(sessionId) || now?.needsYou && !now.watchId) return;
  q.setChatTurnStatus(sessionId, { line: text.length > 160 ? `${text.slice(0, 159)}…` : text, needsYou, effort: null, unblocks: null, at: new Date().toISOString(), watchId: id });
}

/**
 * Tell the person in the chat and through their notifications, without
 * starting the agent. The agent reads it beside their next message.
 */
function tell(watch: PullRequestWatchRecord, note: { text: string; key: string; done?: boolean; quiet?: boolean }, after: AfterCommit) {
  const { sessionId } = watch;
  // What an earlier note said no longer holds, so the agent only gets the newest.
  for (const old of q.pendingAgentDeliveries(sessionId)) {
    if (old.payload.contextOnly && old.payload.pullWatch?.watchId === watch.id) q.updateAgentDelivery(old.id, { status: 'cancelled', nextAttemptAt: null });
  }
  const id = uuidv7();
  const eventId = stableCoordinationId('event', id);
  q.createAgentDelivery({
    id, kind: 'message', senderKind: 'system', targetAddress: `session:${sessionId}`, targetSessionId: sessionId, eventId, status: 'delivered',
    payload: { version: 1, content: note.text, attachments: [], contextOnly: true, pullWatch: { watchId: watch.id },
      prompt: `[Ri pull request watch. Ri told the person this on ${new Date().toISOString()}.]\n${note.text}` },
  });
  const events: ChatEventRecord[] = [];
  q.insertChatEvent({ id: eventId, sessionId, role: 'system', source: 'error', content: note.text,
    raw: { agentCoordination: { deliveryId: id, kind: 'message', senderKind: 'system', content: note.text, pullWatch: { watchId: watch.id, note: true } } } }, events);
  after.tasks.push(() => { for (const event of events) publishChatEvent(event); publishSessionLifecycle(sessionId); });
  q.markSessionUnread(sessionId);
  setLine(watch, note.text, !note.done);
  if (note.quiet) return;
  const queued = queuePullWatchNote({ sessionId, key: `${watch.id}:${note.key}`, text: note.text, done: !!note.done });
  if (queued) after.notifications.push(queued);
}

/** Act on one read of GitHub, or on a failed one. */
function apply(id: string, result: Pull | Miss): void {
  inTransaction(after => {
    const watch = q.getPullWatch(id);
    if (!watch || watch.outcome) return;
    const now = Date.now();
    if (typeof result === 'string') {
      const { state: next, act } = missRead(watch.state, result, now);
      const lost = act === 'lost';
      if (lost && next.wake?.deliveryId) cancelMessage(next.wake.deliveryId, 'The pull request can’t be read any more.', after);
      q.updatePullWatch(id, { state: next, nextReadAt: nextRead(next, now), ...(lost ? { outcome: 'lost' } : {}) });
      if (act) tell(watch, { text: lostTouch(watch, next, lost), key: `${act}:${next.missed!.kind}:${next.missed!.since}` }, after);
      return;
    }
    const messageId = uuidv7();
    const { state: next, drop, act } = decide(watch, watch.state, { pull: result, now, id: messageId, ...facts(watch) });
    if (drop) cancelMessage(drop, 'The pull request moved on before this was sent.', after);
    if (next.reading.key !== watch.state.reading.key || watch.state.missed?.told.length) {
      takeBackLine(watch, after);
      // They know this one already, and it's with them again.
      if (!act && next.reading.stage !== 'waiting' && next.told.includes(next.reading.key)) {
        setLine(watch, `${pullName(watch)}: ${standing(next.reading, result)}`, true);
        after.tasks.push(() => publishSessionLifecycle(watch.sessionId));
      }
    }
    q.updatePullWatch(id, { state: next, nextReadAt: nextRead(next, now), checkedAt: new Date(now).toISOString(), ...(act?.do === 'end' ? { outcome: act.outcome } : {}) });
    if (act?.do === 'wake') {
      q.createAgentDelivery({
        id: messageId, kind: 'message', senderKind: 'system', targetAddress: `session:${watch.sessionId}`, targetSessionId: watch.sessionId,
        eventId: stableCoordinationId('event', messageId), status: 'queued', nextAttemptAt: new Date(now).toISOString(),
        payload: { version: 1, attachments: [], pullWatch: { watchId: watch.id }, ...wakeAgent(watch, personMessage(watch.askedEventId), next.reading, result, act.again) },
      });
      kickDelivery(after);
    } else if (act) {
      tell(watch, {
        text: tellPerson(watch, act, next.reading, result), key: `${next.reading.key}:${now}`, done: act.do === 'end' && act.outcome === 'merged',
        // They wanted to hear when it's ready. If it's merged already, someone acted on it. And whoever just pressed Stop is here.
        quiet: act.do === 'end' ? act.outcome === 'merged' && watch.goal === 'ready' : act.why === 'stopped',
      }, after);
    }
  });
}

/**
 * The last look at a watch's message before it goes to the agent, called by
 * the delivery. It goes right away or not at all: one that can't is taken
 * back, and the watch reads GitHub again once the chat is free. So nothing
 * old waits in a busy chat, across a restart or behind a Hold.
 */
export function pullWatchMessageGoes(delivery: AgentDeliveryRecord): boolean {
  // Already on its way to the harness, which asks for its status once more.
  if (inputIsPreparing(delivery.id) || q.getSendForEvent(delivery.eventId)) return true;
  return inTransaction(after => {
    const watch = q.getPullWatch(delivery.payload.pullWatch!.watchId);
    const current = !!watch && !watch.outcome && watch.state.wake?.deliveryId === delivery.id;
    if (current && Date.now() - Date.parse(watch.checkedAt) <= FRESH_MS && !busy(watch.sessionId)) return true;
    cancelMessage(delivery.id, 'The chat was busy. Ri checks the pull request again when it’s free.', after);
    if (current) q.updatePullWatch(watch.id, { state: withdraw(watch.state, delivery.status === 'delivered'), nextReadAt: new Date().toISOString() });
    return false;
  });
}

/** Read what's due and act on it. Each pull request is read once, however many chats watch it. */
export function sweepPullWatches(): Promise<void> {
  return state.sweeping ??= perfScope('timer:pull-watches', async () => {
    const now = new Date().toISOString();
    const pulls = new Map<string, { ref: Ref; ids: string[]; due: boolean }>();
    for (const watch of q.activePullWatches()) {
      if (q.getChatSession(watch.sessionId)?.status !== 'active') { inTransaction(after => end(watch, 'chat_closed', after)); continue; }
      const key = pullName(watch);
      const group = pulls.get(key) ?? { ref: watch, ids: [], due: false };
      group.ids.push(watch.id);
      group.due ||= watch.nextReadAt <= now || freeAgain(watch);
      pulls.set(key, group);
    }
    const due = [...pulls.values()].filter(group => group.due);
    const next = async () => {
      for (let group = due.shift(); group; group = due.shift()) {
        const result = await look(group.ref);
        for (const id of group.ids) {
          try { apply(id, result); } catch (error) { console.warn('[pull watch] could not act on a read', error); }
        }
      }
    };
    await Promise.all(Array.from({ length: READS }, next));
  }).catch(error => { console.warn('[pull watch] sweep failed', error); }).finally(() => { state.sweeping = null; });
}

/** The agent's turn is over, or the chat it was waiting for is free. Worth a look before the next one is due. */
function freeAgain(watch: PullRequestWatchRecord): boolean {
  const { reading, wake, owed, idleAt, missed } = watch.state;
  if (missed || idleAt || !(owed || wake) || reading.stage === 'waiting') return false;
  const now = facts(watch);
  return now.chat !== 'busy' && now.chat !== 'asked_person' && now.wake === 'taken';
}

async function look(ref: Ref): Promise<Pull | Miss> {
  try {
    const { live } = await import('@/lib/server/operations/code-review');
    return await live(ref);
  } catch (error) {
    return error instanceof GithubError ? error.kind : 'other';
  }
}

function end(watch: PullRequestWatchRecord, outcome: 'stopped' | 'replaced' | 'chat_closed', after: AfterCommit) {
  if (watch.state.wake?.deliveryId) cancelMessage(watch.state.wake.deliveryId, 'Ri stopped watching this pull request.', after);
  takeBackLine(watch, after);
  q.updatePullWatch(watch.id, { outcome });
}

export interface StartWatch { ref: Ref; goal: WatchGoal; fix: boolean; messageId?: string; runId: string | null }

/**
 * Start watching, or say why there's nothing to watch. Asking again for the
 * same thing answers with the watch that's already there, or starts over when
 * that one had left it with the person. The first read
 * happens here, so the agent hears where it stands and can act in the turn
 * it's in. Whatever is still owed when that turn ends is a message.
 */
export async function startPullWatch(sessionId: string, { ref, goal, fix, messageId, runId }: StartWatch) {
  const asked = askingMessage(sessionId, runId, messageId);
  if (!asked) {
    throw new ActionError('invalid_params', messageId
      ? 'That isn’t a message the person wrote in this chat, or in the chat that handed you this work.'
      : 'Ri can’t find a message from the person behind this. A watch starts from their own words, so ask them.');
  }
  const { live } = await import('@/lib/server/operations/code-review');
  const pull = await live(ref);
  return inTransaction(after => {
    const now = Date.now();
    const last = q.latestPullWatch(sessionId, ref);
    const current = last && !last.outcome ? last : null;
    const sameWords = current?.askedEventId === asked.id;
    // Newer words only count when the agent points to them, or when they came after a Stop. Otherwise they could be a thank you.
    const halted = current?.state.stopped && !current.state.wake;
    if (current && !leftWithPerson(current.state) && current.goal === goal && current.fix === fix && (sameWords || !messageId && !halted)) {
      return { watching: true, watch: describe(current), asked: personMessage(current.askedEventId)?.text ?? asked.text };
    }
    // What they asked for before gives way to this, even when there's nothing left to watch.
    if (current) end(current, 'replaced', after);
    const { state, act } = decide({ goal, fix }, null, { pull, now, id: '', chat: 'busy', wake: 'taken' });
    const first = given(state, now);
    const stands = standing(first.reading, pull);
    if (act?.do === 'end') return { watching: false, standing: stands, asked: asked.text };
    // The same request can't get more messages by starting over.
    if (last?.askedEventId === asked.id) first.wakes = last.state.wakes;
    const watch = q.createPullWatch({ id: uuidv7(), sessionId, ...ref, goal, fix, askedEventId: asked.id, state: first, nextReadAt: nextRead(first, now), checkedAt: new Date(now).toISOString() });
    return { watching: true, watch: describe(watch), standing: stands, asked: asked.text };
  });
}

/** Stop one watch, or every watch a chat has. Safe to repeat. */
export function stopPullWatches(sessionId: string, ref?: Ref) {
  return inTransaction(after => {
    const watches = q.chatPullWatches(sessionId).filter(watch => !ref || watch.repo === ref.repo.toLowerCase() && watch.number === ref.number);
    for (const watch of watches) end(watch, 'stopped', after);
    return watches.map(watch => describe(q.getPullWatch(watch.id)!));
  });
}

/** A person pressed Stop. A message on its way doesn't start the agent again, and the read that tells them where it stands comes soon after. */
export function pullWatchesStoppedBy(sessionId: string): void {
  inTransaction(after => {
    for (const watch of q.chatPullWatches(sessionId)) {
      const next = stopped(watch.state);
      if (next === watch.state) continue;
      if (watch.state.wake?.deliveryId) cancelMessage(watch.state.wake.deliveryId, 'You stopped the agent.', after);
      q.updatePullWatch(watch.id, { state: next, nextReadAt: new Date(Date.now() + SETTLE_MS).toISOString() });
    }
  });
}

export function describe(watch: PullRequestWatchRecord) {
  const { reading, missed } = watch.state;
  return {
    id: watch.id, repo: watch.repo, number: watch.number, url: `https://github.com/${watch.repo}/pull/${watch.number}`,
    goal: watch.goal, fix: watch.fix, outcome: watch.outcome, stage: reading.stage, names: reading.names,
    askedMessageId: watch.askedEventId, checkedAt: watch.checkedAt, nextReadAt: watch.nextReadAt, unreadable: missed?.kind ?? null,
  };
}
export type PullWatchView = ReturnType<typeof describe>;

/** What a chat is watching now, for the chat's own screen. */
export function watchedPulls(sessionId: string): PullWatchView[] {
  return isTeamAuthority() ? [] : q.chatPullWatches(sessionId).map(describe);
}

export function startPullWatches(): void {
  if (isTeamAuthority() || state.timer) return;
  state.timer = setInterval(() => { void sweepPullWatches(); }, TICK_MS);
  state.timer.unref?.();
}
