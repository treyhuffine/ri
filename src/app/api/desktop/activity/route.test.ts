import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RailSessionRow } from '@/lib/db/queries';
import { readDesktopActivity } from '@/lib/sessions/desktop-activity-contract';

const { sessions, siblings, running, pending, startedBy, startedActivity, continuing, underReview } = vi.hoisted(() => ({ sessions: vi.fn(), siblings: vi.fn(), running: vi.fn(), pending: vi.fn(), startedBy: vi.fn(), startedActivity: vi.fn(), continuing: vi.fn(), underReview: vi.fn() }));
vi.mock('@/lib/db/queries', () => ({ listRailSessions: sessions, listRailSiblingTabs: siblings, getHome: () => null, startedByForChats: startedBy, startedChatActivity: startedActivity, listChatsUnderReview: underReview }));
vi.mock('@/lib/executor/status-snapshot', () => ({ listRunningSessions: running, listSessionsWithPending: pending }));
vi.mock('@/lib/sessions/continuing', () => ({ listContinuingSessions: continuing }));
vi.mock('@/lib/auth/config-file', () => ({ readAuthConfig: () => ({ localToken: 'owner' }) }));
import { GET } from './route';

function session(id: string, over: Partial<RailSessionRow> = {}): RailSessionRow {
  return { id, status: 'active', surfaceKind: null, label: `Chat ${id}`, execution: null,
    lastOutcomeEventAt: null, unreadMarkerAt: null, lastViewedAt: null, lastActivityAt: null,
    startedAt: '2026-09-01 00:00:00', ...over } as RailSessionRow;
}
const request = (owner = 'owner', capability = 'private-desktop-capability') => new NextRequest('https://localhost/api/desktop/activity', {
  headers: { authorization: `Bearer ${owner}`, 'x-ri-desktop-client': capability },
});
beforeEach(() => {
  vi.stubEnv('RI_DESKTOP_CLIENT_SECRET', 'private-desktop-capability');
  sessions.mockReset().mockReturnValue([]); siblings.mockReset().mockReturnValue([]);
  running.mockReset().mockReturnValue([]); pending.mockReset().mockReturnValue([]);
  startedBy.mockReset().mockReturnValue(new Map()); startedActivity.mockReset().mockReturnValue(new Map());
  continuing.mockReset().mockReturnValue([]); underReview.mockReset().mockReturnValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe('owner desktop activity API', () => {
  it.each([['', ''], ['owner', ''], ['phone', 'private-desktop-capability'], ['owner', 'wrong']])('requires both owner and native capability (%s, %s)', (owner, capability) => {
    expect(GET(request(owner, capability)).status).toBe(403);
    expect(sessions).not.toHaveBeenCalled(); expect(running).not.toHaveBeenCalled(); expect(pending).not.toHaveBeenCalled();
  });

  it('uses mutually exclusive rail state with input priority over running and unread', async () => {
    const unread = { lastOutcomeEventAt: '2026-09-26T00:00:00Z' };
    sessions.mockReturnValue([session('input', unread), session('running', unread), session('unread', unread),
      session('waiting'), session('settled-import', { surfaceKind: 'imported_agent' }), session('archived', { status: 'archived' })]);
    running.mockReturnValue(['input', 'running', 'archived', 'main-chat']);
    pending.mockReturnValue(['input', 'archived', 'main-chat']);
    const response = GET(request());
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = readDesktopActivity(await response.json());
    expect(body).toEqual({ running: 1, needsInput: 1, unread: 1, attention: 2,
      targets: [
        { sessionId: 'input', label: 'Chat input', state: 'needsInput' },
        { sessionId: 'unread', label: 'Chat unread', state: 'unread' },
        { sessionId: 'running', label: 'Chat running', state: 'running' },
      ] });
  });

  it('counts a chat still working on its own as running, not unread, as the rail does', async () => {
    const unread = { lastOutcomeEventAt: '2026-09-26T00:00:00Z' };
    sessions.mockReturnValue([session('subagent', unread), session('done', unread)]);
    continuing.mockReturnValue(['subagent']);
    const body = readDesktopActivity(await GET(request()).json());
    expect(body).toMatchObject({ running: 1, unread: 1, needsInput: 0 });
    expect(body.targets).toEqual([
      { sessionId: 'done', label: 'Chat done', state: 'unread' },
      { sessionId: 'subagent', label: 'Chat subagent', state: 'running' },
    ]);
  });

  it('counts a review on the chat whose work it reads: working, then needing you when the reviewer asks', async () => {
    const unread = { lastOutcomeEventAt: '2026-09-26T00:00:00Z' };
    const asksYou = { ...unread, turnStatus: { line: 'Merge it', needsYou: true, effort: null, unblocks: null, at: '2026-09-26T00:00:00Z' } };
    sessions.mockReturnValue([session('built', unread), session('unseen-ask', asksYou)]);
    underReview.mockReturnValue([{ reviewId: 'r1', chatId: 'built', reviewerSessionId: 'reviewer-1' }, { reviewId: 'r2', chatId: 'unseen-ask', reviewerSessionId: 'reviewer-2' }]);
    running.mockReturnValue(['reviewer-1', 'reviewer-2']);
    expect(readDesktopActivity(await GET(request()).json())).toMatchObject({ running: 1, unread: 1, needsInput: 0 });
    pending.mockReturnValue(['reviewer-1']);
    const asking = readDesktopActivity(await GET(request()).json());
    expect(asking).toMatchObject({ running: 0, unread: 1, needsInput: 1 });
    expect(asking.targets[0]).toEqual({ sessionId: 'built', label: 'Chat built', state: 'needsInput' });
  });

  it('counts a chat once by all its tabs and opens the tab that needs you, as the rail does', async () => {
    sessions.mockReturnValue([session('build', { executionId: 'launch', execution: { label: 'Launch' } } as Partial<RailSessionRow>)]);
    // A sibling tab carries no execution of its own (`listRailSiblingTabs`).
    const tab = (id: string, over: Partial<RailSessionRow> = {}) => {
      const row: Partial<RailSessionRow> = session(id, { executionId: 'launch', ...over });
      delete row.execution;
      return row;
    };
    siblings.mockReturnValue([tab('review', { lastOutcomeEventAt: '2026-09-26T00:00:00Z' }), tab('ask')]);
    running.mockReturnValue(['build', 'ask']);
    const replied = readDesktopActivity(await GET(request()).json());
    expect(replied).toMatchObject({ running: 0, unread: 1, needsInput: 0, attention: 1 });
    expect(replied.targets).toEqual([{ sessionId: 'review', label: 'Launch', state: 'unread' }]);
    pending.mockReturnValue(['ask']);
    const asking = readDesktopActivity(await GET(request()).json());
    expect(asking).toMatchObject({ running: 0, unread: 0, needsInput: 1, attention: 1 });
    expect(asking.targets).toEqual([{ sessionId: 'ask', label: 'Launch', state: 'needsInput' }]);
  });

  it('leaves out a started chat whose answer already went back, as the rail does', async () => {
    const unread = { lastOutcomeEventAt: '2026-09-26T00:00:00Z' };
    sessions.mockReturnValue([session('started', unread), session('mine', unread)]);
    startedBy.mockReturnValue(new Map([['started', { requestId: 'r', sessionId: 'parent', address: 'session:parent', kind: 'chat' }]]));
    startedActivity.mockReturnValue(new Map([['started', { answerReturnedAt: '2026-09-26 00:00:05', personWrote: false }]]));
    const body = readDesktopActivity(await GET(request()).json());
    expect(body.unread).toBe(1);
    expect(body.targets.map(target => target.sessionId)).toEqual(['mine']);
  });

  it('bounds destinations while keeping complete counts, with input before unread and newest first', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => session(`s${i}`, { startedAt: `2026-09-${String(i + 1).padStart(2, '0')} 00:00:00` }));
    sessions.mockReturnValue(rows); pending.mockReturnValue(rows.map(row => row.id));
    const body = readDesktopActivity(await GET(request()).json());
    expect(body.attention).toBe(12); expect(body.needsInput).toBe(12);
    expect(body.targets.map(target => target.sessionId)).toEqual(['s11', 's10', 's9', 's8', 's7']);
  });

  it('uses execution labels and sends no prompt, transcript, attachment, path or takeover secret', async () => {
    sessions.mockReturnValue([session('private', {
      label: 'Fallback chat title', standInTitle: 'my private message', scratchPad: 'private body', externalTranscriptPath: '/private/transcript',
      execution: { label: '\nExecution\u202e title' + 'x'.repeat(150), takeoverToken: 'never-send-this', worktreePath: '/private/worktree' },
    } as unknown as Partial<RailSessionRow>)]);
    pending.mockReturnValue(['private']);
    const body = readDesktopActivity(await GET(request()).json());
    expect(body.targets[0]).toEqual({ sessionId: 'private', state: 'needsInput', label: ('Execution  title' + 'x'.repeat(150)).slice(0, 100) });
    // A chat with no title yet has none here, rather than what the person wrote.
    sessions.mockReturnValue([session('untitled', { label: null, standInTitle: 'my private message', chatStandIn: { title: 'my private message', onItsWay: true } })]);
    pending.mockReturnValue(['untitled']);
    const untitled = readDesktopActivity(await GET(request()).json());
    expect(untitled.targets).toMatchObject([{ sessionId: 'untitled', state: 'needsInput' }]);
    expect(JSON.stringify([body, untitled])).not.toMatch(/private message|private body|transcript|never-send-this|worktree|Fallback chat/);
  });

  it('returns unavailable without leaking errors when the service cannot read activity', async () => {
    sessions.mockImplementation(() => { throw new Error('/private/database details'); });
    const response = GET(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Desktop activity is temporarily unavailable.' });
  });
});
