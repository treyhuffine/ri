/**
 * What a pull request watch does next (docs/pull-request-watch.md). Pure: it
 * takes the watch, a fresh read of the pull request and what the chat is
 * doing, and answers with the new state and at most one act.
 *
 * It works from where the pull request stands now, not from a queue of things
 * that happened. So a restart, a missed read or events in any order all end in
 * the same place, and what is owed is owed until it's true.
 *
 * The rules for required checks, late checks and approval holds are borrowed
 * from T3 Code's pull request watch (MIT), rewritten for this shape.
 */
import { createHash } from 'node:crypto';
import type { Pull } from '../review/types';
import type { GithubError } from '../review/github';

/** What the person is waiting for: to hear that it's ready, or for it to be merged. */
export type WatchGoal = 'ready' | 'merged';

export type Stage =
  /** GitHub is still working on it. Nothing to say yet. */
  | 'waiting'
  // Something to fix.
  | 'failed' | 'conflict' | 'behind'
  // Something only a person can settle.
  | 'approval' | 'review' | 'changes' | 'draft' | 'blocked' | 'no_checks'
  | 'ready' | 'merged' | 'closed';

export interface Reading {
  stage: Stage;
  /** The stage on this commit. For failures, also which runs failed, so a check that runs again and fails again is news. */
  key: string;
  /** The failed checks, or the workflows waiting for approval. */
  names: string[];
  /** Only the repository's required checks decided this. */
  required: boolean;
}

export interface WatchState {
  head: string;
  /** When this commit was first seen. */
  headAt: string;
  /** When a check first failed while others were still running. */
  failedAt: string | null;
  reading: Reading;
  /** When `reading` last changed, which sets how often to look. */
  readingAt: string;
  /** Since when GitHub has been at each thing it hasn't finished, or null once the person knows it's slow. By run, so a check that runs again starts over. */
  since: Record<string, string | null>;
  /** Readings of this commit the person already knows about. */
  told: string[];
  /** Readings of this commit the agent was given, and how many times. */
  asked: Record<string, number>;
  /** Messages the agent got from this watch, over its whole life. */
  wakes: number;
  /** What the agent has now, and since when. No `deliveryId`: it heard in the answer to the action that started the watch. */
  wake: { key: string; deliveryId: string | null; at: string } | null;
  /** The agent is due a message, as soon as its chat is free to take it. */
  owed: boolean;
  /**
   * What the agent had, or was due, when a person pressed Stop. It isn't started on that again, and the person hears where it stands.
   * While a failure still waits for the other checks it has no key yet, so this is its `failedAt`.
   */
  stopped: string | null;
  /** Since when the chat has been free with this still to do. GitHub gets a moment to show what the turn before did. */
  idleAt: string | null;
  /** Reads that failed in a row, and what the person was told about them. */
  missed: { kind: GithubError['kind']; count: number; since: string; told: GithubError['kind'][] } | null;
}

export interface Facts {
  pull: Pull;
  /**
   * `left_running`: no turn, but a command the agent started still runs. It
   * could be its tests, or a server it never stops.
   * `asked_person`: since it got this one, it asked the person something they haven't answered.
   */
  chat: 'busy' | 'idle' | 'left_running' | 'asked_person';
  /** Whether the message in `state.wake` is still on its way, or the agent has it. */
  wake: 'queued' | 'taken';
  now: number;
  /** The id a new message gets. */
  id: string;
}

export type Act =
  | { do: 'wake'; again: boolean }
  /** `person`: theirs to settle. `stopped`: they pressed Stop. `stuck`: the agent had it twice. `limit`: the agent has had enough messages. */
  | { do: 'tell'; why: 'person' | 'stopped' | 'stuck' | 'limit' }
  /** GitHub still isn't done with these checks, or with no names, still hasn't said where it stands. */
  | { do: 'tell'; why: 'slow'; names: string[] }
  | { do: 'end'; outcome: 'ready' | 'merged' | 'closed' };

export interface Decision {
  state: WatchState;
  /** The message on its way is about something that's no longer true. */
  drop: string | null;
  act: Act | null;
}

const MINUTE = 60_000;
/** A failure waits this long for the other checks, so the agent gets them together. */
export const FAILURE_WAIT_MS = 5 * MINUTE;
/** How long a commit can miss its checks before the person hears that. */
export const OVERDUE_MS = 15 * MINUTE;
/** How long one check can run before the person hears that. */
export const SLOW_MS = 120 * MINUTE;
/** After the agent's turn ends, how long GitHub gets to show what it did. */
export const SETTLE_MS = 30_000;
/** The same, while a command the agent started still runs. */
export const LEFT_RUNNING_MS = 15 * MINUTE;
/** A message goes to the agent this soon after the read behind it, or not at all. */
export const FRESH_MS = MINUTE;
/** The agent hears the same thing at most twice. */
export const MAX_ASKS = 2;
/** All messages to the agent from one watch, so nothing can loop. */
export const MAX_WAKES = 6;

const iso = (ms: number) => new Date(ms).toISOString();

/** GitHub is working out again whether this merges, as it does each time the base branch moves. */
const rechecking = (pull: Pull) => pull.gate?.mergeState === 'UNKNOWN';

/** The checks that decide: the required ones if there are any, otherwise all of them. */
function deciding(pull: Pull) {
  const checks = pull.gate?.checks ?? [];
  const required = checks.filter(check => check.required);
  return required.length ? required : checks;
}

/**
 * Where a pull request stands. Anything unread or unfinished is `waiting`,
 * never a pass. `last` is the reading before this one of the same commit: it
 * stands while GitHub works out again whether that commit merges.
 */
export function readStage(pull: Pull, state: Pick<WatchState, 'headAt' | 'failedAt'>, last: Reading | null, now: number): Reading & { failedAt: string | null } {
  const gate = pull.gate;
  const stood = rechecking(pull) ? last?.stage : undefined;
  const checks = deciding(pull);
  const required = checks.some(check => check.required);
  const failed = checks.filter(check => check.state === 'failed');
  const pending = checks.some(check => check.state === 'pending');
  const failedAt = failed.length ? state.failedAt ?? iso(now) : null;
  const as = (stage: Stage, names: string[] = [], id = '') => ({ stage, key: `${stage}:${pull.headSha}${id}`, names, required, failedAt });

  if (pull.state !== 'OPEN') return as(pull.state === 'MERGED' ? 'merged' : 'closed');
  if (!gate) return as('waiting');
  // Before the checks: GitHub doesn't run workflows on a pull request that conflicts.
  if (gate.mergeState === 'DIRTY' || pull.mergeable === 'CONFLICTING' || stood === 'conflict') return as('conflict');
  if (failed.length) {
    if (pending && now - Date.parse(failedAt!) < FAILURE_WAIT_MS) return as('waiting');
    const runs = createHash('sha256').update(failed.map(check => check.id).sort().join('\n')).digest('hex').slice(0, 16);
    return as('failed', failed.map(check => check.name), `:${runs}`);
  }
  // Workflows outside the required checks only matter while GitHub still blocks the merge.
  const blocked = gate.mergeState === 'BLOCKED';
  if (gate.holds.length && (!required || blocked || stood === 'approval')) return as('approval', gate.holds);
  if (pending || gate.unlisted) return as('waiting');
  if (gate.running && (!required || (blocked && pull.decision !== 'review_required'))) return as('waiting');
  // A check can take a while to report at all, so its absence is only news after that.
  const overdue = now - Date.parse(state.headAt) >= OVERDUE_MS;
  if (!checks.length) return as(stood === 'no_checks' || overdue && !rechecking(pull) ? 'no_checks' : 'waiting');

  // Checks passed. That alone doesn't make it approved or mergeable.
  if (pull.draft) return as('draft');
  if (pull.decision === 'changes_requested') return as('changes');
  if (blocked) return as(pull.decision === 'review_required' ? 'review' : overdue ? 'blocked' : 'waiting');
  if (gate.mergeState === 'BEHIND') return as('behind');
  if (stood === 'ready' || stood === 'behind' || stood === 'blocked' || stood === 'review' && pull.decision === 'review_required') return as(stood);
  // The agent or the person already asked GitHub to merge it.
  if (gate.autoMerge) return as('waiting');
  return as(['CLEAN', 'UNSTABLE', 'HAS_HOOKS'].includes(gate.mergeState) ? 'ready' : 'waiting');
}

export function decide(watch: { goal: WatchGoal; fix: boolean }, before: WatchState | null, facts: Facts): Decision {
  const { pull, now } = facts;
  const same = before?.head === pull.headSha;
  // A push starts over: what was said and asked was about the commit before it.
  const state: WatchState = {
    head: pull.headSha, headAt: iso(now), failedAt: null, told: [], asked: {}, stopped: null, readingAt: iso(now), since: {},
    ...(same ? { headAt: before.headAt, failedAt: before.failedAt, told: [...before.told], asked: { ...before.asked }, stopped: before.stopped } : {}),
    wakes: before?.wakes ?? 0, wake: before?.wake ?? null, owed: false, idleAt: null, missed: null,
    reading: { stage: 'waiting', key: '', names: [], required: false },
  };
  const { failedAt, ...reading } = readStage(pull, state, same ? before.reading : null, now);
  state.failedAt = failedAt;
  state.reading = reading;
  const { key, stage } = reading;
  if (before?.reading.key === key) { state.readingAt = before.readingAt; state.idleAt = before.idleAt; }
  // Whether it merges is GitHub's to say. Until it has, nothing is done about it.
  const unsure = rechecking(pull) && stage !== 'failed';
  const running = deciding(pull).filter(check => check.state === 'pending');
  const open = running.length || !(unsure || stage === 'waiting') ? running : [{ id: `github:${pull.headSha}`, name: '' }];
  for (const { id } of open) state.since[id] = before && id in before.since ? before.since[id] : iso(now);

  let drop: string | null = null;
  if (state.wake && state.wake.key !== key) {
    if (facts.wake === 'queued') { drop = state.wake.deliveryId; uncount(state); }
    // A check that starts late or runs again changes nothing about what the agent has. The next reading says if it's still to do.
    if (facts.wake === 'queued' || !same || stage !== 'waiting') state.wake = null;
  }
  const slow = stage === 'waiting' || unsure ? open.filter(({ id }) => state.since[id] && now - Date.parse(state.since[id]) >= SLOW_MS) : [];
  const answer = (act: Act | null): Decision => {
    // With nothing else to do, a wait this long is news. It changes nothing about what's still due.
    if (act || !slow.length || state.told.includes(key)) return { state, drop, act };
    for (const { id } of slow) state.since[id] = null;
    return { state, drop, act: { do: 'tell', why: 'slow', names: slow.map(({ name }) => name).filter(Boolean) } };
  };
  const tell = (why: Exclude<Extract<Act, { do: 'tell' }>['why'], 'slow'>) => { state.told.push(key); state.idleAt = null; return answer({ do: 'tell', why }); };

  if (stage === 'merged' || stage === 'closed') return answer({ do: 'end', outcome: stage });
  if (stage === 'waiting' || state.told.includes(key)) return answer(null);
  if (stage === 'ready' && watch.goal === 'ready') return answer({ do: 'end', outcome: 'ready' });
  const agents = stage === 'ready' || (watch.fix && (stage === 'failed' || stage === 'conflict' || stage === 'behind'));
  if (!agents) return tell('person');
  if (stage === 'failed' && state.stopped === failedAt) state.stopped = key;
  if (state.stopped === key) return tell('stopped');

  const has = !!state.wake;
  // The agent has this one, and either it's still at it or the person owes it an answer.
  if (has && (facts.wake === 'queued' || facts.chat === 'busy' || facts.chat === 'asked_person')) { state.idleAt = null; return answer(null); }
  // A turn just ended, and it may have dealt with this.
  if (has || before?.owed && facts.chat !== 'busy') {
    state.idleAt ??= iso(now);
    if (unsure || now - Date.parse(state.idleAt) < (has && facts.chat === 'left_running' ? LEFT_RUNNING_MS : SETTLE_MS)) { state.owed = !has; return answer(null); }
    state.wake = null;
  }
  // Never left waiting in a busy chat, where it could go stale: the next read
  // after the chat is free decides again. The agent may be on it right now.
  if (facts.chat === 'busy') { state.owed = true; state.idleAt = null; return answer(null); }
  const asked = state.asked[key] ?? 0;
  if (asked >= MAX_ASKS) return tell('stuck');
  if (state.wakes >= MAX_WAKES) return tell('limit');
  state.asked[key] = asked + 1;
  state.wakes++;
  state.wake = { key, deliveryId: facts.id, at: iso(now) };
  state.idleAt = null;
  return answer({ do: 'wake', again: asked > 0 });
}

/** The answer that starts a watch says where it stands, so the agent already has what's owed, for as long as the turn it's in. */
export function given(state: WatchState, now: number): WatchState {
  if (!state.owed) return state;
  const { key } = state.reading;
  return { ...state, owed: false, wake: { key, deliveryId: null, at: iso(now) }, asked: { ...state.asked, [key]: 1 } };
}

/** A message the agent never got doesn't count as one. */
function uncount(state: WatchState) {
  state.wakes--;
  const { key } = state.wake!;
  if (state.asked[key]) state.asked[key]--;
}

/** The chat couldn't take the message after all. `seen`: it's already in the chat, so it counts, and this can't go on forever. */
export function withdraw(before: WatchState, seen: boolean): WatchState {
  const state = { ...before, asked: { ...before.asked } };
  if (!seen) uncount(state);
  return { ...state, wake: null, owed: true, idleAt: null };
}

/**
 * A person stopped the agent's turn. Ri doesn't start it on the same thing
 * again, since that could be what they stopped. But the turn may have been
 * about something else, with this still to come, so the next read tells them.
 * An agent doesn't wait for the last check before it fixes one that failed,
 * so a failure counts from when it shows, not from when Ri would send it.
 */
export function stopped(before: WatchState): WatchState {
  const { wake, owed, reading, failedAt } = before;
  const early = reading.stage === 'waiting' ? failedAt : null;
  if (!wake && !owed && !early) return before;
  return { ...before, stopped: wake?.key ?? early ?? reading.key, wake: null, owed: false, idleAt: null };
}

/** Ri left this with the person, so the watch does nothing more about it until something changes or they ask again. */
export function leftWithPerson({ reading, told, stopped }: WatchState): boolean {
  // A Stop stands while checks run again. A new failure after it is the agent's.
  return told.includes(reading.key) || !!stopped && (reading.stage === 'waiting' || stopped === reading.key);
}

/**
 * GitHub couldn't be read. That says nothing about the pull request, so
 * nothing about it changes. Losing access lasts until someone does something:
 * the person hears about a sign-in at once and Ri keeps trying, and a pull
 * request that can't be found ends the watch. Anything else passes on its
 * own, and the person hears only once it has gone on for an hour.
 */
export function missRead(before: WatchState, kind: GithubError['kind'], now: number): { state: WatchState; act: 'tell' | 'lost' | null } {
  const last = before.missed;
  const missed = { kind, count: last?.kind === kind ? last.count + 1 : 1, since: last?.since ?? iso(now), told: last?.told ?? [] };
  const state = { ...before, missed };
  if (kind === 'missing' && missed.count >= 3) return { state, act: 'lost' };
  // Only the person can sign in, so they hear that even after they heard it couldn't be reached.
  if (kind === 'signed_out' ? missed.count >= 2 && !missed.told.includes(kind) : !missed.told.length && now - Date.parse(missed.since) >= 60 * MINUTE) {
    missed.told = [...missed.told, kind];
    return { state, act: 'tell' };
  }
  return { state, act: null };
}

/**
 * When to look again. The longer nothing has changed, the longer it waits:
 * every 30 seconds at first, and every 10 minutes for a review that takes days.
 * The next check of a long pipeline starting is a change.
 */
export function nextRead(state: WatchState, now: number): string {
  if (state.missed) {
    const wait = Math.min(MINUTE * 2 ** (state.missed.count - 1), 15 * MINUTE);
    return iso(now + (state.missed.kind === 'rate_limit' ? Math.max(wait, 10 * MINUTE) : wait));
  }
  if (state.idleAt) return iso(now + SETTLE_MS);
  const changed = Math.max(...[state.readingAt, ...Object.values(state.since)].map(at => at ? Date.parse(at) : 0));
  return iso(now + Math.min(Math.max((now - changed) / 10, MINUTE / 2), 10 * MINUTE));
}
