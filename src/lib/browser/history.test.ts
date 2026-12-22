import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_ROOT_ENV, getBrowserProfileDir } from '@/lib/config/paths';
import { processState } from '@/lib/process-state';
import { clearBrowserHistory, flushBrowserHistory, listBrowserHistory, recordBrowserVisit } from './history';

const at = (minute: number) => Date.parse('2026-12-21T09:00:00Z') + minute * 60_000;
const forget = () => processState('browser.history', () => new Map<string, unknown>()).clear();

describe('browsing history', () => {
  let root: string;
  const previous = process.env[APP_ROOT_ENV];
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-history-'));
    process.env[APP_ROOT_ENV] = root;
    fs.mkdirSync(getBrowserProfileDir('agent'), { recursive: true });
    fs.mkdirSync(getBrowserProfileDir('ws-1'), { recursive: true });
  });
  afterEach(() => {
    if (previous === undefined) delete process.env[APP_ROOT_ENV]; else process.env[APP_ROOT_ENV] = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('keeps each page once, newest first, and finds it by name or address', () => {
    recordBrowserVisit('agent', 'https://northwind.com/plan', 'Quarterly plan', at(0));
    recordBrowserVisit('agent', 'https://northwind.com/hiring', 'Hiring', at(1));
    recordBrowserVisit('agent', 'https://northwind.com/plan', '', at(2));
    expect(listBrowserHistory('agent').map(entry => entry.title)).toEqual(['Quarterly plan', 'Hiring']);
    expect(listBrowserHistory('agent', 'north plan')).toHaveLength(1);
    expect(listBrowserHistory('agent', 'hiring')[0].url).toBe('https://northwind.com/hiring');
    expect(listBrowserHistory('ws-1')).toEqual([]);
  });

  it('outlives a restart, and forgets when told to', async () => {
    recordBrowserVisit('agent', 'https://northwind.com/', 'Northwind', at(0));
    await flushBrowserHistory('agent');
    forget();
    expect(listBrowserHistory('agent')).toEqual([{ url: 'https://northwind.com/', title: 'Northwind', lastVisited: new Date(at(0)).toISOString() }]);
    await clearBrowserHistory('agent');
    forget();
    expect(listBrowserHistory('agent')).toEqual([]);
  });

  it('never keeps an address with a password in it, or one that isn\'t a web page', () => {
    for (const url of ['https://sam:secret@northwind.com/', 'about:blank', 'chrome://settings/', 'data:text/html,hi', 'nonsense']) recordBrowserVisit('agent', url, 'x');
    expect(listBrowserHistory('agent')).toEqual([]);
  });

  it('starts empty from a file it can\'t read', () => {
    fs.writeFileSync(path.join(getBrowserProfileDir('agent'), 'ri-history.json'), '{"history": [{"url": 4}, null, "x"');
    expect(listBrowserHistory('agent')).toEqual([]);
  });
});
