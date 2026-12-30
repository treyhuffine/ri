/** The chat's side of sharing a browser: the card, the note, and when the person last wrote. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_NAME, APP_SHORT_ID } from '@/constants/app';

const wakeChat = vi.fn();
vi.mock('@/lib/sessions/wake', async (original) => ({ ...await original<typeof import('@/lib/sessions/wake')>(), wakeChat }));

describe('asking the person into the browser', () => {
  const prefix = APP_SHORT_ID.toUpperCase();
  const keys = [`${prefix}_ROOT`, `${prefix}_DB_PATH`, `${prefix}_MIRROR_DISABLED`];
  const saved = new Map<string, string | undefined>();
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-hand-back-'));
    for (const key of keys) saved.set(key, process.env[key]);
    process.env[keys[0]] = root;
    process.env[keys[1]] = path.join(root, 'data.db');
    process.env[keys[2]] = '1';
    vi.resetModules();
    wakeChat.mockClear();
  });
  afterEach(() => {
    for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function load() {
    const queries = await import('@/lib/db/queries');
    const handBack = await import('./hand-back');
    const events = await import('./request-events');
    const chat = queries.createChatSession({ harness: 'claude', type: 'execution', userId: 'local' }).id;
    return { queries, handBack, events, chat };
  }
  const view = { profile: 'ws-1', workspaceId: '1', reason: 'Sign in to Northwind', site: 'northwind.com', tabId: null, everywhere: true };
  const tab = { profile: 'ws-1', id: 'tab-1' };

  it('keeps the request in the chat, so its card still works after a restart', async () => {
    const { handBack, events, queries, chat } = await load();
    const id = handBack.showBrowserRequest(chat, view)!;
    expect(handBack.readBrowserRequest(id)).toEqual({ chat, view });
    expect(events.browserRequestView(queries.getChatEventById(id)!.raw)).toEqual(view);
    expect(handBack.showBrowserRequest('no-such-chat', view)).toBeNull();
    expect(handBack.readBrowserRequest('no-such-event')).toBeNull();
    expect(handBack.agentName(chat)).toBe(APP_NAME);
  });

  it('shows the hand back and wakes the agent with what it asked for', async () => {
    const { handBack, events, queries, chat } = await load();
    const id = handBack.showBrowserRequest(chat, view)!;
    handBack.browserIsBack(chat, 'done', { id, chat, name: 'Planning', reason: view.reason }, tab);
    const rows = queries.listRecentChatEvents(chat);
    expect(events.browserHandedBackView(rows[0].raw)).toEqual({ requestId: id, how: 'done' });
    expect(wakeChat).toHaveBeenCalledExactlyOnceWith(chat, expect.stringContaining('after you asked: "Sign in to Northwind"'));
    handBack.browserIsBack(chat, 'idle', null, tab);
    expect(wakeChat).toHaveBeenLastCalledWith(chat, expect.stringContaining('may not be finished'));
  });

  it('says which of the person\'s profiles the tab is in, when it isn\'t the chat\'s own', async () => {
    const { handBack, queries } = await load();
    const { createNamedBrowserProfile } = await import('@/lib/db/browser-profile-queries');
    const work = createNamedBrowserProfile({ name: 'Client work' }).id;
    const agent = queries.createWorkspace({ name: 'Planning', cwd: path.join(root, 'planning'), isGit: false, filesToCopy: [], status: 'active' }).id;
    const chat = queries.createChatSession({ harness: 'claude', type: 'execution', workspaceId: agent, userId: 'local' }).id;
    expect(handBack.handBackNote(chat, 'done', null, { profile: work, id: 'tab-1' })).toContain('so pass profile "Client work".');
    expect(handBack.handBackNote(chat, 'done', null, { profile: `ws-${agent}`, id: 'tab-1' })).not.toContain('pass profile');
  });

  it('gives each chat its own agent\'s browser, and only the Home\'s main chat the person\'s', async () => {
    const { queries, chat } = await load();
    const { chatBrowserProfile } = await import('./profiles');
    const { getDefaultProfile } = await import('./config');
    const agent = queries.createWorkspace({ name: 'Planning', cwd: path.join(root, 'planning'), isGit: false, filesToCopy: [], status: 'active' }).id;
    const start = (type: 'execution' | 'coordinator', workspaceId: string | null) => queries.createChatSession({ harness: 'claude', type, workspaceId, userId: 'local' }).id;
    expect(chatBrowserProfile(start('execution', agent))).toBe(`ws-${agent}`);
    expect(chatBrowserProfile(start('coordinator', agent))).toBe(`ws-${agent}`);
    expect(chatBrowserProfile(chat)).toBe('execution');
    expect(chatBrowserProfile(start('coordinator', null))).toBe(getDefaultProfile());
  });

  it('knows when the person last wrote themselves, from an index', async () => {
    const { queries, chat } = await load();
    const { getRawDb } = await import('@/lib/db');
    expect(queries.lastPersonMessageAt(chat)).toBeNull();
    const say = (content: string, minute: number, source: 'user' | 'agent' = 'user') => queries.insertChatEvent({
      sessionId: chat, role: source === 'user' ? 'user' : 'assistant', source, content, createdAt: `2026-12-21T09:0${minute}:00.000Z`,
    });
    say('Take a look at the plan', 1);
    say('[from trigger "Morning"]\nCheck the page', 2);
    say('Done', 3, 'agent');
    expect(queries.lastPersonMessageAt(chat)).toBe('2026-12-21T09:01:00.000Z');
    // It waited behind a running turn. What they've done in the browser since comes after it.
    queries.insertChatEvent({
      sessionId: chat, role: 'user', source: 'user', content: 'Then the summary', createdAt: '2026-12-21T09:09:00.000Z', raw: { writtenAt: '2026-12-21T09:04:00.000Z' },
    });
    expect(queries.lastPersonMessageAt(chat)).toBe('2026-12-21T09:04:00.000Z');

    const db = getRawDb();
    const prepare = db.prepare.bind(db);
    let sql = '';
    vi.spyOn(db, 'prepare').mockImplementation((text: string) => { if (text.includes('chat_events')) sql = text; return prepare(text); });
    queries.lastPersonMessageAt(chat);
    vi.restoreAllMocks();
    const plan = prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => 'x')) as Array<{ detail: string }>;
    expect(plan.map(step => step.detail).join('\n')).toContain('idx_chat_events_recall');
    expect(plan.map(step => step.detail).join('\n')).not.toMatch(/SCAN chat_events(?! USING)|TEMP B-TREE/);
  });
});
