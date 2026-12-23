/**
 * Who is at the browser, the person or an agent.
 *
 * The Home owns every agent browser while it runs (`ri agent browser_*` goes
 * through it, src/cli/lib/browser-dispatch.ts), so this is one record per
 * profile in its memory. There is nothing to renew and nothing left on disk
 * to clean up after a crash.
 *
 * - The person's clicks and keys just work while no agent is using the page.
 * - Agent calls run one at a time. Taking over stops the running one at its
 *   next safe point (`turn.signal`), never in the middle of an action.
 * - Someone who takes over keeps the page until they hand it back, send the
 *   agent a message, or stop for `HOLD_IDLE_MS`. Agents can neither see nor
 *   change it meanwhile. A chat that was refused, or that asked for them, is
 *   told when the page is free.
 */
import { ActionError } from '@/lib/actions/types';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { isBrowserEnabled, resolveProfile } from './config';

/** Someone just clicking around has moved on after this long without a click or key. */
export const PERSON_QUIET_MS = 10_000;
/** Someone who took over and stopped, without handing back. */
export const HOLD_IDLE_MS = 3 * 60_000;
/** An agent thinks between steps. It's still using the page for this long after one. */
export const AGENT_ACTIVE_MS = 45_000;
/** How long an agent call waits its turn. Harnesses give up on a tool call at 60 seconds. */
export const TURN_WAIT_MS = 25_000;
/** An action that's under way gets this long to end once the person takes over. Then it's left behind. */
export const TAKE_OVER_MS = 12_000;
/** Long enough for a script that does a big job. A step that never ends doesn't keep the browser from everyone. */
export const STEP_LIMIT_MS = 10 * 60_000;

export interface BrowserCaller {
  /** The chat calling, when the transport knew it. */
  chat: string | null;
  /** What the person calls it: the agent's name. */
  name: string;
  /** When the person last wrote to that chat. Writing to an agent hands it the page. */
  lastMessageAt?: () => number | null;
  /** Aborted when whoever called stops waiting, such as a chat that was stopped. */
  signal?: AbortSignal;
}

/** An agent asking the person to do something in the browser themselves. */
export interface BrowserRequest {
  id: string;
  chat: string;
  name: string;
  /** What they're needed for, in the agent's words: "Sign in to Northwind". */
  reason: string;
}

export interface BrowserControl {
  /**
   * `free`: nobody else is here, so input just works.
   * `agent`: an agent is using the page, so this is watching.
   * `asked`: an agent is waiting for the person to do something here.
   * `taking`: the person took over and the agent's current step is finishing.
   * `person`: the person took over.
   */
  state: 'free' | 'agent' | 'asked' | 'taking' | 'person';
  /** The agent using the page, or waiting for it. */
  name: string | null;
  /** What the agent asked for, while that's open. */
  reason: string | null;
  /** That request, for answering it without going to the page. */
  requestId: string | null;
  /** An agent carries on once the page is handed back. */
  waiting: boolean;
}

/** `lent`: they let the agent use their own sign-in instead of going to the page. */
export type HandBack = 'done' | 'idle' | 'lent';
type HandBackListener = (chat: string, how: HandBack, request: BrowserRequest | null) => void;

export interface AgentTurn {
  /** Aborted when the person takes over. Check it between steps, and race waits against it. */
  signal: AbortSignal;
  /** Aborted once nobody waits for this step any more. Whatever is left of it must not reach the page. */
  over: AbortSignal;
  /**
   * The error for a turn that ends because the person took over. The chat is
   * told when they hand the page back. `done` says what had already happened.
   */
  stopped: (done?: string, details?: unknown) => ActionError;
}

interface Slot {
  tail: Promise<unknown>;
  queued: number;
  running: AbortController | null;
  agent: { chat: string | null; name: string; at: number } | null;
  lastInputAt: number;
  /** When an agent last did something on the page. */
  lastStepAt: number;
  held: boolean;
  /** Chats refused while the person had the page, by the name to show. */
  waiting: Map<string, string>;
  /** What agents asked the person for and is still open, one per chat. The newest is last, and the one shown. */
  requests: BrowserRequest[];
  timer: ReturnType<typeof setTimeout> | null;
  listeners: Set<() => void>;
  /** The view gives the page back at the agent's size before an agent uses it. */
  prepare: (() => Promise<void>) | null;
}

const slots = processState('browser.control', () => new Map<string, Slot>());
/** Why a step was stopped, when it wasn't the person taking over. */
const CLOSED = 'closed';
/** Loaded only when a chat has to be told, so the CLI and tests don't carry the chat runtime. */
const handBack = processState<{ tell: HandBackListener }>('browser.hand-back', () => ({
  tell: (chat, how, request) => {
    void import('./hand-back').then(({ browserIsBack }) => browserIsBack(chat, how, request))
      .catch(error => console.error(`[browser] telling ${chat} the browser is free failed:`, error));
  },
}));

function slotFor(profile: string): Slot {
  let slot = slots.get(profile);
  if (!slot) {
    slot = {
      tail: Promise.resolve(), queued: 0, running: null, agent: null, lastInputAt: 0, lastStepAt: 0, held: false,
      waiting: new Map(), requests: [], timer: null, listeners: new Set(), prepare: null,
    };
    slots.set(profile, slot);
  }
  return slot;
}

function requireEnabled(): void {
  if (!isBrowserEnabled()) throw new ActionError('unsupported', 'The agent browser is disabled.');
}

const agentActive = (slot: Slot, now: number) => slot.queued > 0 || (!!slot.agent && now - slot.agent.at < AGENT_ACTIVE_MS);
const personActive = (slot: Slot, now: number) => now - slot.lastInputAt < PERSON_QUIET_MS;

function changed(slot: Slot): void {
  schedule(slot);
  for (const listener of [...slot.listeners]) listener();
}

/** The next moment the answer changes with nobody doing anything. */
function schedule(slot: Slot): void {
  if (slot.timer) clearTimeout(slot.timer);
  slot.timer = null;
  const now = Date.now();
  const next = [
    slot.agent ? slot.agent.at + AGENT_ACTIVE_MS : 0,
    slot.agent ? slot.lastInputAt + PERSON_QUIET_MS : 0,
  ].filter(at => at > now);
  // Even when it's past, as after the computer slept: someone has to be told.
  if (slot.held) next.push(Math.max(now, slot.lastInputAt + HOLD_IDLE_MS));
  if (!next.length) return;
  slot.timer = setTimeout(() => void perfScope('timer:browser-control', async () => {
    slot.timer = null;
    if (slot.held && Date.now() - slot.lastInputAt >= HOLD_IDLE_MS) release(slot, 'idle');
    else changed(slot);
  }), Math.min(...next) - now + 5);
  slot.timer.unref?.();
}

const shownRequest = (slot: Slot) => slot.requests.at(-1) ?? null;

/** `request`: the one that's done. What other chats asked for is still to do, so it's shown next. */
function release(slot: Slot, how: HandBack, { request = null, except = null }: { request?: BrowserRequest | null; except?: string | null } = {}): void {
  slot.held = false;
  slot.lastInputAt = 0;
  const told = new Set(slot.waiting.keys());
  slot.waiting.clear();
  if (request) {
    slot.requests = slot.requests.filter(open => open !== request);
    told.add(request.chat);
  }
  if (except) told.delete(except);
  changed(slot);
  for (const chat of told) handBack.tell(chat, how, request?.chat === chat ? request : null);
}

/** Writing to an agent after last touching the page hands it over, the way it would across a desk. */
function askedByMessage(slot: Slot, caller: BrowserCaller): boolean {
  if (!caller.chat || (!slot.held && !personActive(slot, Date.now()))) return false;
  const at = caller.lastMessageAt?.() ?? null;
  return at !== null && at > slot.lastInputAt;
}

function refusal(slot: Slot, caller: BrowserCaller, done?: string, details?: unknown): ActionError {
  if (caller.chat) slot.waiting.set(caller.chat, caller.name);
  changed(slot);
  return new ActionError(
    'conflict',
    done ? `A person took over the browser. ${done}` : 'A person is using this browser, so it was left alone.',
    caller.chat
      ? 'Do not retry. This chat gets a message when they hand it back. Do other work, or end your turn and say you are waiting for the browser.'
      : 'Try again after they hand it back.',
    details,
  );
}

async function unless<T>(signal: AbortSignal, work: Promise<T>, error: () => ActionError): Promise<T> {
  let stop!: () => void;
  const stopped = new Promise<never>((_, reject) => { stop = () => reject(error()); });
  work.catch(() => {});
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  try { return await Promise.race([stopped, work]); }
  finally { signal.removeEventListener('abort', stop); }
}

/** Give up on a wait the moment the person takes over. Only for work that goes on harmlessly without it. */
export async function untilTaken<T>(turn: AgentTurn | undefined, work: Promise<T>, done?: string): Promise<T> {
  return turn ? unless(turn.signal, work, () => turn.stopped(done)) : work;
}

/** Wait for something that acts on the page by itself. The person has the page once it ends, or once it has had its time. */
export async function untilOver<T>(turn: AgentTurn | undefined, work: Promise<T>): Promise<T> {
  return turn ? unless(turn.over, work, () => turn.stopped()) : work;
}

function refuseWhileHeld(slot: Slot, caller: BrowserCaller): void {
  if (!slot.held) return;
  // What another chat asked for is still to do.
  if (askedByMessage(slot, caller)) return release(slot, 'done', { request: slot.requests.find(({ chat }) => chat === caller.chat), except: caller.chat });
  throw refusal(slot, caller);
}

/** Looking at the page. Free alongside other work, except while the person has it to themselves. */
export function assertAgentMayRead(name: string, caller: BrowserCaller): void {
  requireEnabled();
  refuseWhileHeld(slotFor(resolveProfile(name)), caller);
}

/** One agent call that uses the page. Waits for the one before it and for the person to pause. */
export async function withAgentTurn<T>(name: string, caller: BrowserCaller, work: (turn: AgentTurn) => Promise<T>): Promise<T> {
  const profile = resolveProfile(name);
  requireEnabled();
  const slot = slotFor(profile);
  refuseWhileHeld(slot, caller);
  const deadline = Date.now() + TURN_WAIT_MS;
  slot.queued++;
  slot.agent = { chat: caller.chat, name: caller.name, at: Date.now() };
  changed(slot);

  const previous = slot.tail;
  let finish!: () => void;
  const mine = new Promise<void>(resolve => { finish = resolve; });
  // A call that gives up waiting must not let the next one pass the one still running.
  slot.tail = Promise.all([previous, mine]);
  try {
    if (!await settledBy(previous, deadline)) {
      throw new ActionError('conflict', 'The browser is still busy with another step. Try again shortly.');
    }
    while (!askedByMessage(slot, caller)) {
      refuseWhileHeld(slot, caller);
      const quietAt = slot.lastInputAt + PERSON_QUIET_MS;
      if (quietAt <= Date.now()) break;
      // They're busy here, not passing through, so treat it as theirs.
      if (quietAt > deadline) { slot.held = true; continue; }
      await new Promise(resolve => setTimeout(resolve, Math.min(quietAt - Date.now(), 500)));
    }
    refuseWhileHeld(slot, caller);
    // The asking chat is back at work, so what it asked for is settled.
    if (caller.chat) slot.requests = slot.requests.filter(({ chat }) => chat !== caller.chat);
    requireEnabled();
    if (caller.signal?.aborted) throw cancelled();
    const running = new AbortController();
    slot.running = running;
    slot.agent = { chat: caller.chat, name: caller.name, at: Date.now() };
    changed(slot);
    const over = new AbortController();
    const turn: AgentTurn = {
      signal: running.signal, over: over.signal,
      // A step left behind can still find out later. By then its chat has been answered, so it isn't waiting.
      stopped: (done, details) => over.signal.aborted || running.signal.reason === CLOSED
        ? new ActionError('conflict', `The browser was closed. ${done ?? ''}`.trim(), 'Read a page to open it again.', details)
        : refusal(slot, caller, done, details),
    };
    try {
      return await beforeItDrags(turn, caller.signal, (async () => { await slot.prepare?.(); return work(turn); })());
    } finally {
      // One left behind stops here, rather than typing or clicking under whoever is next.
      over.abort();
      running.abort(CLOSED);
      if (slot.running === running) slot.running = null;
      slot.lastStepAt = Date.now();
      if (slot.agent?.chat === caller.chat) slot.agent = { ...slot.agent, at: Date.now() };
    }
  } finally {
    slot.queued--;
    finish();
    changed(slot);
  }
}

function cancelled(): ActionError {
  return new ActionError('conflict', 'The call was cancelled.', 'Part of it may have happened. Read the page before going on.');
}

/**
 * Wait for a step, unless it can't end: a frozen page answers nothing, and the
 * person is waiting. Nor for one nobody wants any more.
 */
async function beforeItDrags<T>(turn: AgentTurn, call: AbortSignal | undefined, work: Promise<T>): Promise<T> {
  let give!: (error: ActionError) => void;
  const givenUp = new Promise<never>((_, reject) => { give = reject; });
  work.catch(() => {});
  const timers = [setTimeout(() => give(new ActionError('conflict', `This step didn't finish in ${STEP_LIMIT_MS / 60_000} minutes, so it was left behind.`, 'Part of it may have happened. Read the page, and open the address again if it\'s stuck. Split a long script into calls that each do a part.')), STEP_LIMIT_MS)];
  const stopping = () => {
    if (turn.signal.reason === CLOSED) return give(turn.stopped());
    timers.push(setTimeout(() => give(turn.stopped('A step was still running, so check whether it happened.')), TAKE_OVER_MS));
  };
  const cancel = () => give(cancelled());
  turn.signal.addEventListener('abort', stopping, { once: true });
  call?.addEventListener('abort', cancel, { once: true });
  try { return await Promise.race([givenUp, work]); }
  finally {
    for (const timer of timers) clearTimeout(timer);
    turn.signal.removeEventListener('abort', stopping);
    call?.removeEventListener('abort', cancel);
  }
}

async function settledBy(work: Promise<unknown>, deadline: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(() => true, () => true),
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Whether an agent call is using the page this moment. Its own dialogs are its to answer. */
export function agentIsRunning(name: string): boolean {
  return !!slots.get(resolveProfile(name))?.running;
}

/** Whether the person used the page after any agent did, so what it does now is their doing. */
export function personWasLast(name: string): boolean {
  const slot = slots.get(resolveProfile(name));
  return !!slot && !slot.running && slot.lastInputAt > slot.lastStepAt;
}

/** The kill switch drops whatever was queued or stuck, so the next call starts clean. */
export function endAgentTurns(name: string): void {
  const slot = slots.get(resolveProfile(name));
  if (!slot) return;
  slot.running?.abort(CLOSED);
  slot.running = null;
  slot.tail = Promise.resolve();
  slot.agent = null;
  changed(slot);
}

// ── The person ──────────────────────────────────────────────────────────────

/** A click or key from the person. False while an agent is using the page: they're watching. */
export function personInput(name: string): boolean {
  const slot = slotFor(resolveProfile(name));
  if (!isBrowserEnabled() || slot.running) return false;
  const now = Date.now();
  const first = !personActive(slot, now);
  let took = false;
  if (!slot.held) {
    // Doing what the agent asked for is private until they say they're done.
    if (slot.requests.length) { slot.held = true; took = true; }
    else if (first && agentActive(slot, now)) return false;
  }
  slot.lastInputAt = now;
  if (first || took) changed(slot);
  return true;
}

/** Take over. The agent's current step finishes first, which the state reports as `taking`. */
export function takeBrowser(name: string): void {
  requireEnabled();
  const slot = slotFor(resolveProfile(name));
  slot.held = true;
  slot.lastInputAt = Date.now();
  slot.running?.abort();
  changed(slot);
}

/** `requestId`: what they were asked for when they said so. Something else asked since isn't done. */
export function handBackBrowser(name: string, requestId: string | null): void {
  const slot = slotFor(resolveProfile(name));
  const request = slot.requests.find(({ id }) => id === requestId) ?? null;
  if (!slot.held && !request) return;
  // They said they're finished, so whoever was using it doesn't wait to see if they are.
  slot.lastInputAt = 0;
  release(slot, 'done', { request });
}

/** What the agent asked for is done, and nobody had to come to the page for it. */
export function answerBrowserRequest(name: string, request: BrowserRequest): void {
  const slot = slotFor(resolveProfile(name));
  // Asked again, since a restart forgets what was open.
  putRequest(slot, request);
  release(slot, 'lent', { request });
}

/** An agent needs the person here. The newest is shown, and the ones before it come back once it's done. */
export function askPerson(name: string, request: BrowserRequest): void {
  const slot = slotFor(resolveProfile(name));
  putRequest(slot, request);
  changed(slot);
}

/** A chat waits for one thing at a time, so what it asks now replaces what it asked before. */
function putRequest(slot: Slot, request: BrowserRequest): void {
  slot.requests = [...slot.requests.filter(({ chat }) => chat !== request.chat), request];
}

/** A chat that's archived doesn't wait for the browser, or for what it asked for. */
export function forgetChat(chat: string): void {
  for (const slot of slots.values()) {
    slot.waiting.delete(chat);
    if (!slot.requests.some(request => request.chat === chat)) continue;
    slot.requests = slot.requests.filter(request => request.chat !== chat);
    changed(slot);
  }
}

/** The person said no, or it no longer matters. The agent isn't told: it asked in its chat. */
export function dismissBrowserRequest(name: string, requestId: string): void {
  const slot = slotFor(resolveProfile(name));
  slot.requests = slot.requests.filter(({ id }) => id !== requestId);
  changed(slot);
}

export function browserControl(name: string): BrowserControl {
  const slot = slotFor(resolveProfile(name));
  const now = Date.now();
  const request = shownRequest(slot);
  if (slot.held) {
    const waiting = request?.name ?? [...slot.waiting.values()][0] ?? null;
    return { state: slot.running ? 'taking' : 'person', name: waiting ?? slot.agent?.name ?? null, reason: request?.reason ?? null, requestId: request?.id ?? null, waiting: waiting !== null };
  }
  if (request && !slot.running) return { state: 'asked', name: request.name, reason: request.reason, requestId: request.id, waiting: true };
  if (slot.running || (agentActive(slot, now) && !personActive(slot, now))) return { state: 'agent', name: slot.agent?.name ?? null, reason: null, requestId: null, waiting: false };
  return { state: 'free', name: null, reason: null, requestId: null, waiting: false };
}

// ── Listening ───────────────────────────────────────────────────────────────

/** The live view: told of every change, and asked to let go of the page before an agent uses it. */
export function watchBrowserControl(name: string, view: { changed: () => void; prepare: () => Promise<void> }): () => void {
  const slot = slotFor(resolveProfile(name));
  slot.listeners.add(view.changed);
  slot.prepare = view.prepare;
  return () => {
    slot.listeners.delete(view.changed);
    if (slot.prepare === view.prepare) slot.prepare = null;
  };
}

/** Replace how chats are told the page is free. For tests. */
export function setBrowserHandBack(tell: HandBackListener): void {
  handBack.tell = tell;
}
