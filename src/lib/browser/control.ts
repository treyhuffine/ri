/**
 * Who is at a tab, the person or an agent.
 *
 * The Home owns every agent browser while it runs (`ri agent browser_*` goes
 * through it, src/cli/lib/browser-dispatch.ts), so this is one record per tab
 * in its memory. There is nothing to renew and nothing left on disk to clean
 * up after a crash.
 *
 * - The person's clicks and keys just work while no agent is using the tab.
 * - A chat's calls run one at a time, and so do all of them in one tab. Chats
 *   in different tabs work at once. A call that goes on in a tab it opened has
 *   that one too. Taking over stops the call running in that tab at its next
 *   safe point (`turn.signal`), never in the middle of an action.
 * - Someone who takes over a tab keeps it, and whatever they open from it,
 *   until they hand it back, write to a chat that works there, or stop for
 *   `HOLD_IDLE_MS`. Agents can neither see nor change it meanwhile, and go on
 *   in their other tabs. A chat that was refused, or that asked for them, is
 *   told when the tab is free.
 */
import { ActionError } from '@/lib/actions/types';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { isBrowserEnabled } from './config';

/** Someone just clicking around has moved on after this long without a click or key. */
export const PERSON_QUIET_MS = 10_000;
/** Someone who took over and stopped, without handing back. */
export const HOLD_IDLE_MS = 3 * 60_000;
/** An agent thinks between steps. It's still using the tab for this long after one. */
export const AGENT_ACTIVE_MS = 45_000;
/** How long an agent call waits its turn. Harnesses give up on a tool call at 60 seconds. */
export const TURN_WAIT_MS = 25_000;
/** An action that's under way gets this long to end once the person takes over. Then it's left behind. */
export const TAKE_OVER_MS = 12_000;
/** Long enough for a script that does a big job. A step that never ends doesn't keep the tab from everyone. */
export const STEP_LIMIT_MS = 10 * 60_000;

/** A tab, by whose it is and DevTools' id for it. */
export interface TabRef { profile: string; id: string }

export interface BrowserCaller {
  /** The chat calling, when the transport knew it. */
  chat: string | null;
  /** What the person calls it: the agent's name. */
  name: string;
  /** When the person last wrote to that chat. Writing to an agent hands it the tab. */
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

export interface TabControl {
  /**
   * `free`: nobody else is here, so input just works.
   * `agent`: an agent is using the tab, so this is watching.
   * `asked`: an agent is waiting for the person to do something here.
   * `taking`: the person took over and the agent's current step is finishing.
   * `person`: the person took over.
   */
  state: 'free' | 'agent' | 'asked' | 'taking' | 'person';
  /** The agent using the tab, or waiting for it. */
  name: string | null;
  /** What the agent asked for, while that's open. */
  reason: string | null;
  /** That request, for answering it without going to the page. */
  requestId: string | null;
  /** An agent carries on once the tab is handed back. */
  waiting: boolean;
}

export type HandBack = 'done' | 'idle';
/** `tab`: the one the chat was refused, or had asked about. */
type HandBackListener = (chat: string, how: HandBack, request: BrowserRequest | null, tab: TabRef) => void;

export interface AgentTurn {
  /** Aborted when the person takes over. Check it between steps, and race waits against it. */
  signal: AbortSignal;
  /** Aborted once nobody waits for this step any more. Whatever is left of it must not reach the page. */
  over: AbortSignal;
  /**
   * The error for a turn that ends because the person took over. The chat is
   * told when they hand the tab back. `done` says what had already happened.
   */
  stopped: (done?: string, details?: unknown) => ActionError;
  /**
   * The step goes on in this tab too, such as a window its click opened. From
   * here on it can be taken over there as well. Refused while the person has it.
   */
  join: (tab: TabRef) => Promise<void>;
}

/** What the person has taken: a tab, and the ones they opened from it, such as a sign-in's own window. */
interface Hold {
  slots: Set<Slot>;
  /** Who worked in those tabs before, also in one that has closed since. */
  chats: Set<string>;
  lastInputAt: number;
  /** Chats refused meanwhile: the name to show, when they were told, and where. */
  waiting: Map<string, { name: string; at: number; slot: Slot }>;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Calls that run one at a time, in the order they came. `closings`: how often the browser was closed. Whoever waited through one doesn't go on. */
interface Line { tail: Promise<unknown>; closings: number }

interface Slot extends Line {
  tab: TabRef;
  queued: number;
  running: AbortController | null;
  agent: { chat: string | null; name: string; at: number } | null;
  lastInputAt: number;
  /** When an agent last did something in the tab. */
  lastStepAt: number;
  /** When the person last filled something in on the page that's there now. Zero when they didn't, or gave it to the agent. */
  filledAt: number;
  hold: Hold | null;
  /** What agents asked the person for and is still open, one per chat. The newest is last, and the one shown. */
  requests: BrowserRequest[];
  timer: ReturnType<typeof setTimeout> | null;
  /** The view gives the page back at the agent's size before an agent uses it. */
  prepare: (() => Promise<void>) | null;
}

const slots = processState('browser.control', () => new Map<string, Slot>());
/** One per chat and profile. What a chat does next can depend on the tab its last call ended in. */
const chatLines = processState('browser.chat-lines', () => new Map<string, Line>());
/** Chats about to be told, once each. */
const soon = processState('browser.tell-soon', () => new Set<string>());
const listeners = processState('browser.control-listeners', () => new Map<string, Set<() => void>>());
/** Why a step was stopped, when it wasn't the person taking over. */
const CLOSED = 'closed';
/** Loaded only when a chat has to be told, so the CLI and tests don't carry the chat runtime. */
const handBack = processState<{ tell: HandBackListener }>('browser.hand-back', () => ({
  tell: (chat, how, request, tab) => {
    void import('./hand-back').then(({ browserIsBack }) => browserIsBack(chat, how, request, tab))
      .catch(error => console.error(`[browser] telling ${chat} the browser is free failed:`, error));
  },
}));

const keyOf = ({ profile, id }: TabRef) => `${profile}/${id}`;
const slotsOf = (profile: string) => [...slots.values()].filter(({ tab }) => tab.profile === profile);

function slotFor(tab: TabRef): Slot {
  let slot = slots.get(keyOf(tab));
  if (!slot) {
    slot = { tab, tail: Promise.resolve(), closings: 0, queued: 0, running: null, agent: null, lastInputAt: 0, lastStepAt: 0, filledAt: 0, hold: null, requests: [], timer: null, prepare: null };
    slots.set(keyOf(tab), slot);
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
  // Timers stop while the computer sleeps, and clocks don't.
  if (slot.hold) endWhenIdle(slot.hold);
  for (const listener of [...listeners.get(slot.tab.profile) ?? []]) listener();
}

/** The next moment the answer changes with nobody doing anything. */
function schedule(slot: Slot): void {
  if (slot.timer) clearTimeout(slot.timer);
  slot.timer = null;
  if (!slot.agent) return;
  const now = Date.now();
  const next = [slot.agent.at + AGENT_ACTIVE_MS, slot.lastInputAt + PERSON_QUIET_MS].filter(at => at > now);
  if (!next.length) return;
  slot.timer = setTimeout(() => void perfScope('timer:browser-control', async () => { slot.timer = null; changed(slot); }), Math.min(...next) - now + 5);
  slot.timer.unref?.();
}

// ── What the person has ─────────────────────────────────────────────────────

function hold(slot: Slot, now: number): Hold {
  if (!slot.hold) {
    slot.hold = { slots: new Set([slot]), chats: new Set(slot.agent?.chat ? [slot.agent.chat] : []), lastInputAt: now, waiting: new Map(), timer: null };
    endWhenIdle(slot.hold);
  }
  return slot.hold;
}

/** Someone who took over and stopped, without handing back. */
function endWhenIdle(held: Hold): void {
  if (held.timer) clearTimeout(held.timer);
  // At once when it's past, as after the computer slept: someone has to be told.
  held.timer = setTimeout(() => void perfScope('timer:browser-control', async () => {
    if (Date.now() - held.lastInputAt >= HOLD_IDLE_MS) release(held, 'idle');
    else endWhenIdle(held);
  }), Math.max(0, held.lastInputAt + HOLD_IDLE_MS - Date.now()) + 5);
  held.timer.unref?.();
}

const requestsOf = (slot: Slot) => (slot.hold ? [...slot.hold.slots].flatMap(({ requests }) => requests) : slot.requests);

/** `done`: what's been seen to. What else was asked for is still to do, so it's shown next. */
function release(held: Hold, how: HandBack, { done = [], except = null }: { done?: BrowserRequest[]; except?: string | null } = {}): void {
  if (held.timer) clearTimeout(held.timer);
  const told = new Map([...held.waiting].map(([chat, { slot }]) => [chat, slot]));
  for (const slot of held.slots) for (const { chat } of slot.requests.filter(open => done.includes(open))) told.set(chat, slot);
  if (except) told.delete(except);
  for (const slot of held.slots) {
    slot.hold = null;
    slot.lastInputAt = 0;
    slot.requests = slot.requests.filter(open => !done.includes(open));
  }
  for (const slot of held.slots) changed(slot);
  for (const [chat, { tab }] of told) handBack.tell(chat, how, done.find(request => request.chat === chat) ?? null, tab);
}

/**
 * Writing to an agent after last touching the tab hands it over, the way it
 * would across a desk.
 */
function askedByMessage(slot: Slot, caller: BrowserCaller): boolean {
  if (!caller.chat || (!slot.hold && !personActive(slot, Date.now()))) return false;
  const at = caller.lastMessageAt?.() ?? null;
  if (at === null || at <= Math.max(slot.lastInputAt, slot.hold?.lastInputAt ?? 0)) return false;
  return !slot.hold || isAbout(slot.hold, caller.chat, at);
}

/**
 * Whether what they wrote to a chat is about what they have. It is when that
 * chat worked there, asked them for something, or had said it's waiting. To any
 * other, it's about something else as long as there is such a chat.
 */
function isAbout({ slots, chats, waiting }: Hold, chat: string, at: number): boolean {
  const told = waiting.get(chat);
  if (told && at > told.at) return true;
  const about = [...chats, ...[...slots].flatMap(({ requests }) => requests.map(request => request.chat))];
  return about.length ? about.includes(chat) : !waiting.size;
}

function refusal(slot: Slot, caller: BrowserCaller, done?: string, details?: unknown): ActionError {
  const { chat } = caller;
  if (chat && slot.hold) slot.hold.waiting.set(chat, { name: caller.name, at: Date.now(), slot });
  else if (chat) tellSoon(chat, slot);
  changed(slot);
  return new ActionError(
    'conflict',
    done ? `A person took over this tab. ${done}` : 'A person is using this tab, so it was left alone.',
    chat
      ? 'Do not retry, and leave what you were doing there to them. This chat gets a message when they hand it back. Do other work, in another tab if you need one (browser_tabs, action=new), or end your turn and say you are waiting for the browser.'
      : 'Try again after they hand it back.',
    details,
  );
}

/** They gave it back before the chat even heard that they had it. */
function tellSoon(chat: string, slot: Slot): void {
  if (soon.has(chat)) return;
  soon.add(chat);
  setTimeout(() => { soon.delete(chat); handBack.tell(chat, 'done', null, slot.tab); }, 0);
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

/** Wait for something that acts on the page by itself. The person has the tab once it ends, or once it has had its time. */
export async function untilOver<T>(turn: AgentTurn | undefined, work: Promise<T>): Promise<T> {
  return turn ? unless(turn.over, work, () => turn.stopped()) : work;
}

function refuseWhileHeld(slot: Slot, caller: BrowserCaller): void {
  if (!slot.hold) return;
  // What another chat asked for is still to do.
  if (askedByMessage(slot, caller)) return release(slot.hold, 'done', { done: requestsOf(slot).filter(({ chat }) => chat === caller.chat), except: caller.chat });
  throw refusal(slot, caller);
}

/** Looking at a tab. Free alongside other work, except while the person has it to themselves. */
export function assertAgentMayRead(tab: TabRef, caller: BrowserCaller): void {
  requireEnabled();
  refuseWhileHeld(slotFor(tab), caller);
}

// ── An agent's turn ─────────────────────────────────────────────────────────

const browserClosed = (done = '', details?: unknown) => new ActionError('conflict', `The browser was closed. ${done}`.trim(), 'Read a page to open it again.', details);
const stillBusy = () => new ActionError('conflict', 'The browser is still busy with another step. Try again shortly.');

/** Throws once the browser is closed after this. Going on would open it again. */
function whileOpen(line: Line): () => void {
  const { closings } = line;
  return () => { if (line.closings !== closings) throw browserClosed(); };
}

/** Do it once everything before it in the line is done. */
async function inLine<T>(line: Line, deadline: number, work: () => Promise<T>): Promise<T> {
  const previous = line.tail;
  const assertOpen = whileOpen(line);
  let finish!: () => void;
  const mine = new Promise<void>(resolve => { finish = resolve; });
  // A call that gives up waiting must not let the next one pass the one still running.
  line.tail = Promise.all([previous, mine]);
  try {
    if (!await settledBy(previous, deadline)) throw stillBusy();
    assertOpen();
    return await work();
  } finally { finish(); }
}

/** A chat's calls go one after another. Which tab one is about depends on where the one before ended. */
export function inChatLine<T>(profile: string, caller: BrowserCaller, work: () => Promise<T>, deadline = Date.now() + TURN_WAIT_MS): Promise<T> {
  const key = `${profile}/${caller.chat ?? ''}`;
  const line = chatLines.get(key) ?? { tail: Promise.resolve(), closings: 0 };
  chatLines.set(key, line);
  return inLine(line, deadline, async () => {
    if (caller.signal?.aborted) throw cancelled();
    return work();
  });
}

/**
 * One agent call that uses a tab: the one `pick` finds, once it's this call's
 * turn in its chat. Then it waits for whoever else is in that tab, and for the
 * person to pause.
 */
export async function withAgentTurn<P extends { tab: TabRef }, T>(profile: string, caller: BrowserCaller, pick: () => Promise<P>, work: (turn: AgentTurn, picked: P) => Promise<T>): Promise<T> {
  requireEnabled();
  const deadline = Date.now() + TURN_WAIT_MS;
  return inChatLine(profile, caller, async () => {
    const picked = await pick();
    return inTab(slotFor(picked.tab), caller, Math.max(deadline, Date.now() + PERSON_QUIET_MS), turn => work(turn, picked));
  }, deadline);
}

async function inTab<T>(slot: Slot, caller: BrowserCaller, deadline: number, work: (turn: AgentTurn) => Promise<T>): Promise<T> {
  refuseWhileHeld(slot, caller);
  const assertOpen = whileOpen(slot);
  slot.queued++;
  slot.agent = { chat: caller.chat, name: caller.name, at: Date.now() };
  changed(slot);
  try {
    return await inLine(slot, deadline, async () => {
      while (!askedByMessage(slot, caller)) {
        refuseWhileHeld(slot, caller);
        const quietAt = slot.lastInputAt + PERSON_QUIET_MS;
        if (quietAt <= Date.now()) break;
        // They're busy here, not passing through, so treat it as theirs.
        if (quietAt > deadline) { hold(slot, slot.lastInputAt); continue; }
        await new Promise(resolve => setTimeout(resolve, Math.min(quietAt - Date.now(), 500)));
      }
      assertOpen();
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
      const joined = [slot];
      const ended = new Promise<void>(resolve => { over.signal.addEventListener('abort', () => resolve(), { once: true }); });
      const turn: AgentTurn = {
        signal: running.signal, over: over.signal,
        // A step left behind can still find out later. By then its chat has been answered, so it isn't waiting.
        stopped: (done, details) => over.signal.aborted || running.signal.reason === CLOSED
          ? browserClosed(done, details)
          : refusal(joined.find(({ hold }) => hold) ?? slot, caller, done, details),
        join: async tab => {
          const next = slotFor(tab);
          if (joined.includes(next)) return;
          if (over.signal.aborted) throw turn.stopped();
          refuseWhileHeld(next, caller);
          if (next.running) throw stillBusy();
          joined.push(next);
          next.tail = Promise.all([next.tail, ended]);
          next.running = running;
          next.agent = { chat: caller.chat, name: caller.name, at: Date.now() };
          changed(next);
          await next.prepare?.();
        },
      };
      try {
        return await beforeItDrags(turn, caller.signal, (async () => { await slot.prepare?.(); return work(turn); })());
      } finally {
        // One left behind stops here, rather than typing or clicking under whoever is next.
        over.abort();
        running.abort(CLOSED);
        for (const each of joined) {
          if (each.running === running) each.running = null;
          each.lastStepAt = Date.now();
          if (each.agent?.chat === caller.chat) each.agent = { ...each.agent, at: Date.now() };
          if (each !== slot) changed(each);
        }
      }
    });
  } finally {
    slot.queued--;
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

/** Whether an agent call is using the tab this moment. Its own dialogs are its to answer. */
export function agentIsRunning(tab: TabRef): boolean {
  return !!slots.get(keyOf(tab))?.running;
}

/** Whether one is, in any of the profile's tabs. */
export function agentRunsIn(profile: string): boolean {
  return slotsOf(profile).some(({ running }) => running);
}

/** Whether another chat is busy in the tab, was a moment ago, or asked the person for something there. */
export function usedByAnotherChat(tab: TabRef, chat: string | null): boolean {
  const slot = slots.get(keyOf(tab));
  if (!slot) return false;
  return (!!slot.agent && slot.agent.chat !== chat && agentActive(slot, Date.now())) || requestsOf(slot).some(request => request.chat !== chat);
}

/** Whether the person used the tab after any agent did, so what it does now is their doing. */
export function personWasLast(tab: TabRef): boolean {
  const slot = slots.get(keyOf(tab));
  return !!slot && !slot.running && slot.lastInputAt > slot.lastStepAt;
}

/** Whether the person is at the tab: they have it, or used it a moment ago. */
export function personIsAt(tab: TabRef): boolean {
  const slot = slots.get(keyOf(tab));
  return !!slot && (!!slot.hold || personActive(slot, Date.now()));
}

/** Whether they used it after `at`, or have it. */
export function personUsedSince(tab: TabRef, at: number): boolean {
  const slot = slots.get(keyOf(tab));
  return !!slot && (!!slot.hold || slot.lastInputAt > at);
}

/** Whether something they filled in is still there, such as half a form. */
export const personFilledIn = (tab: TabRef): boolean => !!slots.get(keyOf(tab))?.filledAt;

/** They put something in the page. */
export function personFills(tab: TabRef): void {
  slotFor(tab).filledAt = Date.now();
}

/** The tab shows another page, since `at`. What was filled in on the one before went with it. True when there was something. */
export function pageIsNew(tab: TabRef, at: number): boolean {
  const slot = slots.get(keyOf(tab));
  if (!slot?.filledAt || slot.filledAt >= at) return false;
  slot.filledAt = 0;
  return true;
}

export const personHolds = (tab: TabRef): boolean => !!slots.get(keyOf(tab))?.hold;

/** The kill switch drops whatever was queued or stuck in any of the profile's tabs, so the next call starts clean. */
export function endAgentTurns(profile: string): void {
  for (const [key, line] of chatLines) if (key.startsWith(`${profile}/`)) { line.closings++; chatLines.delete(key); }
  for (const slot of slotsOf(profile)) {
    slot.running?.abort(CLOSED);
    slot.running = null;
    slot.tail = Promise.resolve();
    slot.closings++;
    slot.agent = null;
    changed(slot);
  }
}

// ── The person ──────────────────────────────────────────────────────────────

/** A click or key from the person. False while an agent is using the tab: they're watching. */
export function personInput(tab: TabRef): boolean {
  const slot = slotFor(tab);
  if (!isBrowserEnabled() || slot.running) return false;
  const now = Date.now();
  const first = !personActive(slot, now);
  let took = false;
  if (!slot.hold) {
    // Doing what the agent asked for is private until they say they're done.
    if (slot.requests.length) { hold(slot, now); took = true; }
    else if (first && agentActive(slot, now)) return false;
  }
  slot.lastInputAt = now;
  if (slot.hold) slot.hold.lastInputAt = now;
  if (first || took) changed(slot);
  return true;
}

/** Take over. The agent's current step finishes first, which the state reports as `taking`. */
export function takeTab(tab: TabRef): void {
  requireEnabled();
  const slot = slotFor(tab);
  slot.lastInputAt = Date.now();
  hold(slot, slot.lastInputAt).lastInputAt = slot.lastInputAt;
  slot.running?.abort();
  changed(slot);
}

/** One they opened from a tab they have is theirs too: a sign-in's own window, or a mailbox with its code. */
export function takeAlong(from: TabRef, tab: TabRef): void {
  const held = slots.get(keyOf(from))?.hold;
  const slot = slotFor(tab);
  if (!held || slot.hold) return;
  slot.hold = held;
  held.slots.add(slot);
  if (slot.agent?.chat) held.chats.add(slot.agent.chat);
  changed(slot);
}

/** `requestId`: what they were asked for when they said so. Something else asked since isn't done. */
export function handBackTab(tab: TabRef, requestId: string | null): void {
  const slot = slotFor(tab);
  const done = requestsOf(slot).filter(({ id }) => id === requestId);
  if (!slot.hold && !done.length) return;
  // They said they're finished, so whoever was using it doesn't wait to see if they are, and what's on the page is the agent's to go on from.
  const held = hold(slot, Date.now());
  for (const each of held.slots) each.filledAt = 0;
  release(held, 'done', { done });
}

/** An agent needs the person here. The newest is shown, and the ones before it come back once it's done. */
export function askPerson(tab: TabRef, request: BrowserRequest): void {
  // A chat waits for one thing at a time, so what it asks now replaces what it asked before.
  dropRequests(({ chat }) => chat === request.chat);
  const slot = slotFor(tab);
  slot.requests = [...slot.requests, request];
  changed(slot);
}

function dropRequests(which: (request: BrowserRequest) => boolean): void {
  for (const slot of slots.values()) {
    if (!slot.requests.some(which)) continue;
    slot.requests = slot.requests.filter(request => !which(request));
    changed(slot);
  }
}

/** A chat that's archived doesn't wait for the browser, or for what it asked for. */
export function forgetChat(chat: string): void {
  for (const slot of slots.values()) slot.hold?.waiting.delete(chat);
  for (const key of chatLines.keys()) if (key.endsWith(`/${chat}`)) chatLines.delete(key);
  dropRequests(request => request.chat === chat);
}

/** The person said no, or it no longer matters. The agent isn't told: it asked in its chat. */
export function dismissRequest(requestId: string): void {
  dropRequests(({ id }) => id === requestId);
}

/**
 * The tab closed. Someone who had it and closes it is done with it, unless they
 * still have one that goes with it. So is whoever was asked for something
 * there: a sign-in's window closes by itself once it's approved on a phone.
 */
export function forgetTab(tab: TabRef): void {
  const slot = slots.get(keyOf(tab));
  if (!slot) return;
  slots.delete(keyOf(tab));
  if (slot.timer) clearTimeout(slot.timer);
  const held = slot.hold;
  if (!held) { for (const request of slot.requests) handBack.tell(request.chat, 'done', request, slot.tab); return; }
  if (held.slots.size === 1) return release(held, 'done', { done: slot.requests });
  held.slots.delete(slot);
  // What it was asked for goes on in the one that's left.
  const left = [...held.slots].at(-1)!;
  left.requests = [...left.requests, ...slot.requests];
  changed(left);
}

/** It's open again under another id, as when a browser starts again with its tabs. What was asked there still is. */
export function tabIsNow(tab: TabRef, id: string): void {
  const slot = slots.get(keyOf(tab));
  if (!slot || id === tab.id) return;
  slots.delete(keyOf(tab));
  slot.tab = { profile: tab.profile, id };
  slots.set(keyOf(slot.tab), slot);
  changed(slot);
}

export function tabControl(tab: TabRef): TabControl {
  const slot = slots.get(keyOf(tab));
  if (!slot) return FREE;
  const now = Date.now();
  const request = requestsOf(slot).at(-1) ?? null;
  if (slot.hold) {
    const waiting = request?.name ?? [...slot.hold.waiting.values()][0]?.name ?? null;
    return { state: slot.running ? 'taking' : 'person', name: waiting ?? slot.agent?.name ?? null, reason: request?.reason ?? null, requestId: request?.id ?? null, waiting: waiting !== null };
  }
  if (request && !slot.running) return { state: 'asked', name: request.name, reason: request.reason, requestId: request.id, waiting: true };
  if (slot.running || (agentActive(slot, now) && !personActive(slot, now))) return { ...FREE, state: 'agent', name: slot.agent?.name ?? null };
  return FREE;
}
const FREE: TabControl = { state: 'free', name: null, reason: null, requestId: null, waiting: false };

// ── Listening ───────────────────────────────────────────────────────────────

/** Told of every change in a profile's tabs. */
export function watchTabControl(profile: string, listener: () => void): () => void {
  const watching = listeners.get(profile) ?? new Set();
  listeners.set(profile, watching.add(listener));
  return () => { watching.delete(listener); };
}

/** The live view lets go of the page before an agent uses it. */
export function beforeAgentUses(tab: TabRef, prepare: () => Promise<void>): () => void {
  const slot = slotFor(tab);
  slot.prepare = prepare;
  return () => { if (slot.prepare === prepare) slot.prepare = null; };
}

/** Replace how chats are told the tab is free. For tests. */
export function setBrowserHandBack(tell: HandBackListener): void {
  handBack.tell = tell;
}
