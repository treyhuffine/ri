import { expect, it } from 'vitest';
import {
  chatLastActive,
  easyIds,
  filterCandidates,
  groupCandidates,
  isSettled,
  quickPick,
  rangeBetween,
  type ArchiveCandidate,
} from './archive-picks';
import type { ChatTurnStatus } from './turn-status';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const idle = { isPending: false, isStreaming: false, isUnread: false, isBackground: false };
const fyi = (line: string): ChatTurnStatus => ({ line, needsYou: false, effort: null, unblocks: null, at: '2026-12-01T00:00:00Z' });
const asks = (line: string): ChatTurnStatus => ({ ...fyi(line), needsYou: true, effort: 'quick' });

const chat = (id: string, over: Partial<ArchiveCandidate> = {}): ArchiveCandidate => ({
  id, title: id, agentId: 'web', agentName: 'Website', turnStatus: null, dot: idle, openTabId: id, lastActive: NOW,
  inactive: false, settled: false, pinned: false, open: false, ...over,
});
const ids = (chats: readonly ArchiveCandidate[]) => chats.map((c) => c.id);

it('leaves live, pinned and open chats out of every pick that takes many', () => {
  const marks = { inactive: true, settled: true };
  const chats = [
    chat('plain', marks),
    chat('unread', { ...marks, dot: { ...idle, isUnread: true } }),
    chat('working', { ...marks, dot: { ...idle, isStreaming: true } }),
    chat('background', { ...marks, dot: { ...idle, isBackground: true } }),
    chat('asking', { ...marks, dot: { ...idle, isPending: true } }),
    chat('pinned', { ...marks, pinned: true }),
    chat('on-screen', { ...marks, open: true }),
    chat('recent'),
  ];
  expect(ids(quickPick('inactive', chats))).toEqual(['plain', 'unread']);
  expect(ids(quickPick('settled', chats))).toEqual(['plain', 'unread']);
  expect(ids(quickPick('all', chats))).toEqual(['plain', 'unread', 'recent']);
});

it('leaves the same chats out of a range, at its ends too', () => {
  const chats = [chat('pinned', { pinned: true }), chat('a'), chat('open', { open: true }), chat('b'), chat('busy', { dot: { ...idle, isStreaming: true } })];
  expect(easyIds(chats, chats.map((c) => c.id))).toEqual(['a', 'b']);
  expect(easyIds(chats, ['b', 'busy'])).toEqual(['b']);
  expect(easyIds(chats, ['pinned', 'open'])).toEqual([]);
});

it('counts a chat as settled only when no tab of it asks for something', () => {
  const tab = (turnStatus: ArchiveCandidate['turnStatus']) => ({ startedAt: '2026-12-01T00:00:00Z', unreadMarkerAt: null, turnStatus });
  expect(isSettled(tab(null))).toBe(false);
  expect(isSettled(tab(fyi('Merged, nothing needed')))).toBe(true);
  expect(isSettled(tab(asks('Pick A or B')))).toBe(false);
  expect(isSettled({ ...tab(fyi('Merged')), otherTabs: [tab(null)] })).toBe(true);
  expect(isSettled({ ...tab(fyi('Merged')), otherTabs: [tab(asks('Pick A or B'))] })).toBe(false);
});

it('dates a chat by its most recent tab', () => {
  const tab = (at: string) => ({ startedAt: '2026-12-01T00:00:00Z', unreadMarkerAt: null, lastActivityAt: at });
  expect(chatLastActive({ ...tab('2026-12-02T00:00:00Z'), otherTabs: [tab('2026-12-20T00:00:00Z')] })).toBe(Date.parse('2026-12-20T00:00:00Z'));
});

it('filters by every word across the title, agent and status line', () => {
  const chats = [
    chat('a', { title: 'Fix the login redirect', turnStatus: fyi('Merged the fix') }),
    chat('b', { title: 'Reconcile Amex', agentId: 'fin', agentName: 'Finances' }),
  ];
  expect(ids(filterCandidates(chats, '', null))).toEqual(['a', 'b']);
  expect(ids(filterCandidates(chats, 'merged LOGIN', null))).toEqual(['a']);
  expect(ids(filterCandidates(chats, 'finances', null))).toEqual(['b']);
  expect(ids(filterCandidates(chats, '', 'fin'))).toEqual(['b']);
  expect(ids(filterCandidates(chats, 'login', 'fin'))).toEqual([]);
});

it("keeps the rail's agent order, longest idle first, with unknown agents last", () => {
  const chats = [
    chat('new', { lastActive: NOW - DAY }),
    chat('old', { lastActive: NOW - 9 * DAY }),
    chat('fin', { agentId: 'fin', agentName: 'Finances' }),
    chat('gone', { agentId: null, agentName: 'Agent removed' }),
  ];
  const groups = groupCandidates(chats, 'agent', { agentIds: ['fin', 'web'], now: NOW });
  expect(groups.map((g) => [g.label, ids(g.chats)])).toEqual([
    ['Finances', ['fin']], ['Website', ['old', 'new']], ['Agent removed', ['gone']],
  ]);
});

it('groups by age from the longest idle, on exact day boundaries', () => {
  const at = (days: number) => chat(`${days}d`, { lastActive: NOW - days * DAY });
  const groups = groupCandidates([at(0), at(1), at(7), at(14), at(30), at(90), chat('ahead', { lastActive: NOW + 1000 })], 'oldest', { agentIds: [], now: NOW });
  expect(groups.map((g) => [g.label, ids(g.chats)])).toEqual([
    ['More than a month ago', ['90d', '30d']],
    ['More than 2 weeks ago', ['14d']],
    ['More than a week ago', ['7d']],
    ['In the last week', ['1d']],
    ['In the last day', ['0d', 'ahead']],
  ]);
});

it('ranges either way, and falls back to the one row', () => {
  const order = ['a', 'b', 'c', 'd'];
  expect(rangeBetween(order, 'a', 'c')).toEqual(['a', 'b', 'c']);
  expect(rangeBetween(order, 'd', 'b')).toEqual(['b', 'c', 'd']);
  expect(rangeBetween(order, null, 'b')).toEqual(['b']);
  expect(rangeBetween(order, 'filtered-out', 'b')).toEqual(['b']);
});
