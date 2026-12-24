import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBrowserProfileDir } from '@/lib/config/paths';
import { readTabs, tabFinder, writeTabs } from './tab-owners';

const kept = {
  agent: [{ id: 'A', url: 'https://shop.example/cart', front: true }],
  'ws-1': [{ id: 'B', url: 'https://shop.example/cart' }, { id: 'C', url: 'https://mail.example/inbox' }],
};
const whose = (tab: { owner: string } | null) => tab?.owner ?? null;

describe('whose a tab is', () => {
  it('goes by the tab while the browser stayed open, wherever it has gone since', () => {
    const find = tabFinder(kept, false);
    expect(whose(find({ id: 'B', url: 'https://elsewhere.example/' }))).toBe('ws-1');
    expect(find({ id: 'A', url: 'https://shop.example/cart' })).toMatchObject({ owner: 'agent', front: true });
    // A new one on a page someone else is on is a new one.
    expect(find({ id: 'D', url: 'https://mail.example/inbox' })).toBeNull();
    expect(find({ id: null, url: 'https://mail.example/inbox' })).toBeNull();
  });

  it('goes by the page once the browser started again, and finds each one once', () => {
    const find = tabFinder(kept, true);
    expect([1, 2, 3].map(id => whose(find({ id: `${id}`, url: 'https://shop.example/cart' })))).toEqual(['agent', 'ws-1', null]);
    // A site can lead somewhere else on it than last time, such as to its sign-in page.
    expect(find({ id: '4', url: 'https://mail.example/sign-in' })).toBeNull();
    expect(whose(find({ id: '4', url: 'https://mail.example/sign-in' }, true))).toBe('ws-1');
    expect(find({ id: '5', url: 'about:blank' }, true)).toBeNull();
  });
});

describe('the note of whose they are', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-tabs-')); vi.stubEnv('RI_ROOT', root); });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

  it('comes back as it was, and as nothing when it can\'t be read', async () => {
    expect(readTabs('agent')).toEqual({});
    fs.mkdirSync(getBrowserProfileDir('agent'), { recursive: true });
    await writeTabs('agent', kept);
    expect(readTabs('agent')).toEqual(kept);
    fs.writeFileSync(path.join(getBrowserProfileDir('agent'), 'ri-tabs.json'), '{"tabs":{"agent":[{"id":1},{"id":"A","url":"https://shop.example/"}]}}');
    expect(readTabs('agent')).toEqual({ agent: [{ id: 'A', url: 'https://shop.example/' }] });
    fs.writeFileSync(path.join(getBrowserProfileDir('agent'), 'ri-tabs.json'), '{"tabs"');
    expect(readTabs('agent')).toEqual({});
  });
});
