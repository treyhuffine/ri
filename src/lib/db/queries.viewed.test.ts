import { afterAll, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_DB = path.join(os.tmpdir(), `ri-viewed-test-${process.pid}.db`);
const clear = () => { for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true }); };

beforeEach(() => {
  clear();
  process.env.RI_DB_PATH = TEST_DB;
});
afterAll(clear);

it('reading a note or task is not an edit, so lists by last edited stay in order', async () => {
  const { getDb, resetDb } = await import('@/lib/db');
  resetDb();
  getDb();
  const q = await import('@/lib/db/queries');
  const older = q.createNote({ title: 'Older', body: 'a' });
  const task = q.createTask({ title: 'Order compost' });
  await new Promise(resolve => setTimeout(resolve, 5));
  const newer = q.createNote({ title: 'Newer', body: 'b' });

  q.markNoteViewed(older.id);
  q.markTaskViewed(task.id);

  expect(q.getNote(older.id)).toMatchObject({ updatedAt: older.updatedAt, lastViewedAt: expect.any(String) });
  expect(q.getTask(task.id)).toMatchObject({ updatedAt: task.updatedAt, lastViewedAt: expect.any(String) });
  expect(q.listNotes({ orderBy: 'updatedAt' }).map(note => note.id)).toEqual([newer.id, older.id]);
});
