/**
 * Every write to a record people see in several windows is announced once it's
 * stored, whoever made it (docs/multi-window.md): through the queries in this
 * process, or by another process with the same file open, as `ri agent` has.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { GlobalSessionStreamMessage } from './bus';

let root: string;
let q: typeof import('@/lib/db/queries');
let outside: typeof import('./outside-writes');
let feed: typeof import('./page-feed');
let heard: string[];
let stop: () => void;
const human = { source: 'human' } as const;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-outside-writes-'));
  vi.stubEnv('RI_ROOT', root);
  vi.stubEnv('RI_DB_PATH', '');
  vi.stubEnv('RI_CONFIG_DIR', '');
  vi.stubEnv('RI_WORK_DIR', '');
  vi.stubEnv('RI_MIRROR_DISABLED', '1');
  vi.resetModules();
  const { ensureHomeIdentity } = await import('@/lib/home/identity');
  ensureHomeIdentity();
  q = await import('@/lib/db/queries');
  outside = await import('./outside-writes');
  feed = await import('./page-feed');
  const { globalSessionChannel, subscribe } = await import('./bus');
  stop = subscribe(globalSessionChannel, (message) => {
    const m = message as GlobalSessionStreamMessage;
    if (m.kind === 'entity_updated') heard.push(`${m.entity}:${m.id}`);
  });
});
beforeEach(() => { heard = []; });
afterAll(() => { stop(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it('announces what this server writes, with the markdown mirror off', () => {
  const note = q.createNote({ title: 'Plan', body: 'one' });
  const task = q.createTask({ title: 'Ship' });
  expect(heard).toEqual(expect.arrayContaining([`note:${note.id}`, `task:${task.id}`]));
  heard = [];
  q.updateNote(note.id, { body: 'two' }, human);
  q.updateTask(task.id, { title: 'Ship it' }, human);
  q.saveScratchpad('jotted', '');
  q.deleteNote(note.id);
  expect(heard).toEqual([`note:${note.id}`, `task:${task.id}`, 'scratchpad:1', `note:${note.id}`]);
});

it('announces what another process writes and deletes, and nothing when nothing changed', () => {
  const edited = q.createNote({ title: 'Edited outside', body: '' });
  const removed = q.createTask({ title: 'Removed outside' });
  const untouched = q.createTask({ title: 'Untouched' });
  const release = outside.followOutsideWrites();
  const other = new Database(path.join(root, 'data.db'));
  try {
    heard = [];
    outside.announceOutsideWrites();
    expect(heard).toEqual([]);

    other.prepare("UPDATE notes SET body = 'from a terminal', updated_at = ? WHERE id = ?").run('2099-01-01T00:00:00.000Z', edited.id);
    other.prepare('DELETE FROM tasks WHERE id = ?').run(removed.id);
    outside.announceOutsideWrites();
    expect(heard.sort()).toEqual([`note:${edited.id}`, `task:${removed.id}`].sort());
    expect(heard).not.toContain(`task:${untouched.id}`);

    heard = [];
    outside.announceOutsideWrites();
    expect(heard).toEqual([]);
  } finally { other.close(); release(); }
});

it("doesn't announce this server's own writes a second time when another process writes", () => {
  const ours = q.createNote({ title: 'Ours', body: '' });
  const gone = q.createNote({ title: 'Gone', body: '' });
  const theirs = q.createNote({ title: 'Theirs', body: '' });
  const release = outside.followOutsideWrites();
  const other = new Database(path.join(root, 'data.db'));
  try {
    q.updateNote(ours.id, { body: 'typed in a window' }, human);
    q.deleteNote(gone.id);
    heard = [];
    other.prepare("UPDATE notes SET updated_at = '2099-01-03T00:00:00.000Z' WHERE id = ?").run(theirs.id);
    outside.announceOutsideWrites();
    expect(heard).toEqual([`note:${theirs.id}`]);
  } finally { other.close(); release(); }
});

it('sends them to a page, and looks only while a page is listening', () => {
  vi.useFakeTimers();
  const other = new Database(path.join(root, 'data.db'));
  const note = q.createNote({ title: 'Seen on a page', body: '' });
  const frames: string[] = [];
  const emit = (event: string, data: unknown) => { if (event === 'entity_updated') frames.push((data as { id: string }).id); };
  const close = feed.openPageFeed({ s: [], t: [] }, emit, { signal: new AbortController().signal });
  try {
    other.prepare("UPDATE notes SET updated_at = '2099-01-02T00:00:00.000Z' WHERE id = ?").run(note.id);
    vi.advanceTimersByTime(1_000);
    expect(frames).toEqual([note.id]);
    close();
    expect(vi.getTimerCount()).toBe(0);
  } finally { close(); other.close(); vi.useRealTimers(); }
});
