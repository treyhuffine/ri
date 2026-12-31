/** Home's Board (docs/home-tabs.md): which column a chat is in, the order of what needs you, and going through a column. */
import { describe, expect, it } from 'vitest';
import type { RailSession } from '@/lib/api/sessions';
import { combineActivityBuckets } from './activity-buckets';
import { bucketChats } from './chat-rollup';
import type { ChatTurnStatus } from './turn-status';
import { agentsOnBoard, answeredCard, askSize, boardColumns, finishInRun, hasMovedOn, holdAnswered, holdOpenCard, lineOf, ofAgent, runPlace, startRun, visitRun, workColumns, type WorkColumnId, type WorkColumns, type WorkItem } from './work-board';

const READ = '2026-12-01T10:00:00Z';
const LATER = '2026-12-01T11:00:00Z';
const status = (line: string, extra: Partial<ChatTurnStatus> = {}): ChatTurnStatus => ({ line, needsYou: false, effort: null, unblocks: null, at: READ, ...extra });
const ask = (line: string, extra: Partial<ChatTurnStatus> = {}) => status(line, { needsYou: true, effort: 'quick', ...extra });
const session = (id: string, extra: Partial<RailSession> = {}): RailSession => ({
  id, executionId: `work-${id}`, status: 'active', surfaceKind: null, startedAt: READ, lastActivityAt: READ, lastOutcomeEventAt: null, unreadMarkerAt: null, lastViewedAt: READ,
  turnStatus: null, ...extra,
} as RailSession);
const unread = { lastOutcomeEventAt: LATER, lastActivityAt: LATER };

const buckets = (sessions: RailSession[], { pending = [], running = [] }: { pending?: string[]; running?: string[] } = {}) =>
  combineActivityBuckets(bucketChats(sessions, new Set(pending), new Set(running)), []);
const board = (...args: Parameters<typeof buckets>): WorkColumns => workColumns(buckets(...args));
const ids = (columns: WorkColumns) => Object.fromEntries(Object.entries(columns).map(([id, items]) => [id, items.map((item) => item.chatId)]));

describe('the columns', () => {
  it('sort chats by what they want from you, whether or not you have read them', () => {
    const columns = board([
      session('asks-unread', { ...unread, turnStatus: ask('Merge #41') }),
      session('asks-read', { turnStatus: ask('Pick A or B') }),
      session('done', { ...unread, turnStatus: status('Merged, nothing needed') }),
      session('plain-reply', unread),
      session('busy'),
      session('stopped'),
      session('read'),
    ], { pending: ['stopped'], running: ['busy'] });
    expect(ids(columns)).toEqual({
      needsYou: ['stopped', 'asks-unread', 'asks-read'],
      finished: ['done', 'plain-reply'],
      working: ['busy'],
      quiet: ['read'],
    });
  });

  it("leaves a settled ask where its chat would be without it, and doesn't count one from a turn still running", () => {
    const columns = board([
      session('settled', { turnStatus: status('Merge #41', { settledAt: LATER }) }),
      session('running', { turnStatus: ask('Pick A or B') }),
    ], { running: ['running'] });
    expect(ids(columns)).toMatchObject({ needsYou: [], working: ['running'], quiet: ['settled'] });
  });

  it('folds away what has gone quiet for long, but never an ask', () => {
    const [old, news, asked] = [session('old', unread), session('news', unread), session('asked', { turnStatus: ask('Pick A or B') })];
    expect(ids(boardColumns(buckets([news]), buckets([old, news, asked])))).toMatchObject({ needsYou: ['asked'], finished: ['news'] });
  });

  it('puts a chat in Needs you for whichever of its tabs asks, and replies go to that tab', () => {
    const launch = session('launch', { ...unread, turnStatus: status('Copy is drafted'), otherTabs: [session('art', { turnStatus: ask('Choose a cover') })] as never });
    const busy = session('busy', { otherTabs: [session('review', { turnStatus: ask('Read the plan') })] as never });
    const columns = board([launch, busy], { running: ['busy'] });
    expect(columns.needsYou.map(({ key, chatId }) => [key, chatId])).toEqual([['work-launch', 'art'], ['work-busy', 'review']]);
    expect(columns.finished).toEqual([]);
    expect(columns.working).toEqual([]);
    // With another of its tabs open, the line is that one's.
    expect(['launch', 'art', 'elsewhere'].map((id) => lineOf(columns.needsYou[0], id))).toEqual(['Copy is drafted', 'Choose a cover', null]);
  });

  it("doesn't bring back a chat whose answer went to the chat that asked", () => {
    const columns = board([session('helper', { answerReturnedAt: LATER, turnStatus: ask('Merge #41') } as never)]);
    expect(ids(columns)).toEqual({ needsYou: [], finished: [], working: [], quiet: [] });
  });
});

describe('Needs you, by how much of you it takes', () => {
  it('puts what an agent is stopped on first, then the quick ones, newest first in each', () => {
    const columns = board([
      session('long', { turnStatus: ask('Read the plan', { effort: 'block', at: '2026-12-05T10:00:00Z' }) }),
      session('quick-old', { turnStatus: ask('Merge #1', { at: '2026-12-01T10:00:00Z' }) }),
      session('quick-new', { turnStatus: ask('Merge #2', { at: '2026-12-02T10:00:00Z' }) }),
      session('unsized', { turnStatus: ask('Tell me', { effort: null }) }),
      session('some', { turnStatus: ask('Try the preview', { effort: 'minutes' }) }),
      session('stopped'),
    ], { pending: ['stopped'] });
    expect(ids(columns).needsYou).toEqual(['stopped', 'quick-new', 'quick-old', 'some', 'long', 'unsized']);
    expect(columns.needsYou.map(askSize)).toEqual(['blocked', 'quick', 'quick', 'minutes', 'block', 'unsized']);
  });
});

describe('one agent', () => {
  const columns = board([
    session('a', { workspaceId: 'shop', turnStatus: ask('Merge #41') }), session('b', { workspaceId: 'garden', turnStatus: ask('Cedar or pine?') }),
    session('c', { workspaceId: 'garden', turnStatus: ask('Send it?') }), session('d', { workspaceId: 'lab', ...unread }), session('e', { workspaceId: 'shop' }), session('f', { workspaceId: 'quiet' }),
  ], { running: ['e'] });

  it('leaves its chats in the columns they were in, and everyone\'s without one', () => {
    expect(ids(ofAgent(columns, 'shop'))).toEqual({ needsYou: ['a'], finished: [], working: ['e'], quiet: [] });
    expect(ofAgent(columns, null)).toBe(columns);
  });

  it('lists the agents with a card, the ones waiting on you most first', () => {
    expect(agentsOnBoard(columns)).toEqual([{ id: 'garden', needsYou: 2 }, { id: 'shop', needsYou: 1 }, { id: 'lab', needsYou: 0 }]);
  });
});

describe('going through a column', () => {
  const asks = (...names: string[]) => names.map((name, i) => session(name, { turnStatus: ask(name, { at: `2026-12-${String(20 - i).padStart(2, '0')}T10:00:00Z` }) }));
  const key = (id: string) => `work-${id}`;
  const start = (columns: WorkColumns, column: WorkColumnId, id: string) => startRun(columns, column, key(id));

  it('goes on to the next one still waiting, then back to one passed over, then ends', () => {
    let columns = board(asks('a', 'b', 'c'));
    let run = start(columns, 'needsYou', 'b');
    expect(runPlace(run, columns)).toMatchObject({ position: 2, total: 3, previous: key('a'), next: key('c'), afterDone: key('c') });

    // b answered: it's working now, and c comes up.
    columns = board([...asks('a', 'b', 'c')], { running: ['b'] });
    run = visitRun(finishInRun(run, key('b')), key('c'));
    expect(runPlace(run, columns)).toMatchObject({ position: 3, afterDone: key('a') });
    run = visitRun(finishInRun(run, key('c')), key('a'));
    columns = board([...asks('a', 'b', 'c')], { running: ['b', 'c'] });
    expect(runPlace(run, columns).afterDone).toBeNull();
  });

  it("skips one answered somewhere else, which the arrows can still reach", () => {
    let columns = board(asks('a', 'b', 'c'));
    const run = start(columns, 'needsYou', 'a');
    // b was answered on its card, or on a phone.
    columns = board(asks('a', 'b', 'c'), { running: ['b'] });
    expect(runPlace(run, columns)).toMatchObject({ next: key('b'), afterDone: key('c') });
  });

  it('keeps its order while the list changes under it, and adds what arrives at the end', () => {
    let columns = board(asks('a', 'b'));
    const run = start(columns, 'needsYou', 'a');
    columns = board([session('new', { turnStatus: ask('new', { at: '2026-12-28T10:00:00Z' }) }), ...asks('a', 'b')]);
    expect(columns.needsYou[0].chatId).toBe('new');
    expect(runPlace(run, columns)).toMatchObject({ position: 1, total: 3, next: key('b') });
    expect(runPlace(visitRun(run, key('b')), columns).next).toBe(key('new'));
  });

  it('gives a chat you go back to another turn', () => {
    const columns = board(asks('a', 'b'));
    const run = visitRun(finishInRun(start(columns, 'needsYou', 'a'), key('a')), key('a'));
    expect(run.done).toEqual([]);
  });

  it('drops an archived chat from the count', () => {
    const run = start(board(asks('a', 'b', 'c')), 'needsYou', 'a');
    expect(runPlace(run, board(asks('a', 'c')))).toMatchObject({ position: 1, total: 2, next: key('c') });
  });

  it('keeps the place of one hidden for its age', () => {
    const everything = board(asks('a', 'old', 'b'));
    const run = start(everything, 'needsYou', 'a');
    expect(runPlace(run, board(asks('a', 'b')), everything)).toMatchObject({ total: 3, next: key('old'), afterDone: key('old') });
  });
});

describe('the open card', () => {
  const finished = (id: string, day: number) => session(id, { lastActivityAt: `2026-12-${day}T10:00:00Z`, lastOutcomeEventAt: `2026-12-${day}T10:00:00Z` });
  const itemOf = (columns: WorkColumns, id: string): WorkItem => Object.values(columns).flat().find((item) => item.chatId === id)!;
  const readNow = (s: RailSession) => ({ ...s, lastViewedAt: '2026-12-29T10:00:00Z' });

  it('stays where it was clicked while you read it, and leaves once you go on', () => {
    const [a, b, c] = [finished('a', 14), finished('b', 13), finished('c', 12)];
    const run = startRun(board([a, b, c]), 'finished', 'work-b');
    const read = board([a, readNow(b), c]);
    expect(ids(read)).toMatchObject({ finished: ['a', 'c'], quiet: ['b'] });
    expect(ids(holdOpenCard(read, run, itemOf(read, 'b')))).toMatchObject({ finished: ['a', 'b', 'c'], quiet: [] });
    expect(ids(holdOpenCard(read, visitRun(run, 'work-c'), itemOf(read, 'c')))).toMatchObject({ finished: ['a', 'c'], quiet: ['b'] });
    expect(holdOpenCard(read, null, null)).toBe(read);
    // An agent's main chat is in no list at all once it's read, so the card is the one you clicked.
    const gone = board([a, c]);
    expect(ids(holdOpenCard(gone, run, itemOf(board([a, b, c]), 'b')))).toMatchObject({ finished: ['a', 'b', 'c'] });
  });

  it('goes to Working when its chat does', () => {
    const [a, b] = [finished('a', 14), finished('b', 13)];
    const run = startRun(board([a, b]), 'finished', 'work-a');
    const now = board([readNow(a), b], { running: ['a'] });
    expect(ids(holdOpenCard(now, run, itemOf(now, 'a')))).toMatchObject({ finished: ['b'], working: ['a'] });
  });
});

describe('a card just answered', () => {
  const chats = () => [session('a', { turnStatus: ask('First') }), session('b', { turnStatus: ask('Second', { effort: 'minutes' }) }), session('c', { turnStatus: ask('Third', { effort: 'block' }) })];
  const answer = (id: string) => chats().map((chat) => (chat.id === id ? session(id) : chat));
  const held = (id: string) => new Map([[`work-${id}`, answeredCard(board(chats()), `work-${id}`)!]]);

  it('stays in its place, as it was, until its agent starts', () => {
    const between = board(answer('b'));
    expect(ids(between)).toMatchObject({ needsYou: ['a', 'c'], quiet: ['b'] });
    const drawn = holdAnswered(between, held('b'));
    expect(ids(drawn)).toMatchObject({ needsYou: ['a', 'b', 'c'], quiet: [] });
    expect(drawn.needsYou[1].turnStatus?.line).toBe('Second');
    const working = board(answer('b'), { running: ['b'] });
    expect(ids(holdAnswered(working, held('b')))).toMatchObject({ needsYou: ['a', 'c'], working: ['b'] });
  });

  it('has moved on once it is working, or asks something new, and not before', () => {
    const [[key, card]] = held('b');
    expect(hasMovedOn(board(chats()), key, card)).toBe(false);
    expect(hasMovedOn(board(answer('b')), key, card)).toBe(false);
    expect(hasMovedOn(board(answer('b'), { running: ['b'] }), key, card)).toBe(true);
    expect(hasMovedOn(board([session('b', { turnStatus: ask('Now this', { at: LATER }) })]), key, card)).toBe(true);
  });

  it('is only one that has a card', () => {
    expect(answeredCard(board([session('read')]), 'work-read')).toBeNull();
  });
});
