import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBrowserProfileDir } from '@/lib/config/paths';
import { latest, readTabs, tabFinder, writeTabs } from './tab-owners';

const kept = {
  agent: [{ id: 'A', url: 'https://shop.example/cart', front: true }],
  'ws-1': [{ id: 'B', url: 'https://shop.example/cart' }, { id: 'C', url: 'https://mail.example/inbox' }],
};
const whose = (tab: { owner: string } | null) => tab?.owner ?? null;

describe('whose a tab is', () => {
  it('goes by the tab while the browser stayed open, wherever it has gone since', () => {
    const find = tabFinder(kept, false, 'agent');
    expect(whose(find({ id: 'B', url: 'https://elsewhere.example/' }))).toBe('ws-1');
    expect(find({ id: 'A', url: 'https://shop.example/cart' })).toMatchObject({ owner: 'agent', front: true });
    // A new one on a page someone else is on is a new one.
    expect(find({ id: 'D', url: 'https://mail.example/inbox' })).toBeNull();
    expect(find({ id: null, url: 'https://mail.example/inbox' })).toBeNull();
  });

  it('goes by the page once the browser started again, and finds each one once', () => {
    const find = tabFinder({ 'ws-1': kept['ws-1'], agent: kept.agent }, true, 'agent');
    // The person's come first, since theirs are the ones a browser brings back.
    expect([1, 2, 3].map(id => whose(find({ id: `${id}`, url: 'https://shop.example/cart' })))).toEqual(['agent', 'ws-1', null]);
    // A site can lead somewhere else on it than last time, such as to its sign-in page.
    expect(find({ id: '4', url: 'https://mail.example/sign-in' })).toBeNull();
    expect(whose(find({ id: '4', url: 'https://mail.example/sign-in' }, true))).toBe('ws-1');
    expect(find({ id: '5', url: 'about:blank' }, true)).toBeNull();
  });
});

it('keeps the last few tabs, and the one in front however long ago it opened', () => {
  expect(latest([1, 2, 3, 4], 2, tab => tab === 1)).toEqual([1, 3, 4]);
  expect(latest([1, 2, 3, 4], 2, tab => tab === 4)).toEqual([3, 4]);
  expect(latest([1], 2, () => false)).toEqual([1]);
});

describe('the note of whose they are', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-tabs-')); vi.stubEnv('RI_ROOT', root); });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

  it('comes back as it was, and as nothing when it can\'t be read', async () => {
    expect(readTabs('agent')).toEqual({ tabs: {}, alone: false });
    fs.mkdirSync(getBrowserProfileDir('agent'), { recursive: true });
    await writeTabs('agent', kept);
    expect(readTabs('agent')).toEqual({ tabs: kept, alone: false });
    await writeTabs('agent', kept, true);
    expect(readTabs('agent')).toEqual({ tabs: kept, alone: true });
    fs.writeFileSync(path.join(getBrowserProfileDir('agent'), 'ri-tabs.json'), '{"tabs":{"agent":[{"id":1},{"id":"A","url":"https://shop.example/"}]}}');
    expect(readTabs('agent')).toEqual({ tabs: { agent: [{ id: 'A', url: 'https://shop.example/' }] }, alone: false });
    fs.writeFileSync(path.join(getBrowserProfileDir('agent'), 'ri-tabs.json'), '{"tabs"');
    expect(readTabs('agent')).toEqual({ tabs: {}, alone: false });
  });
});
