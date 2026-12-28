import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as cloneSupport from '@/lib/service/clone';
import { copySourceDatabase, hasSidecars, withSourceDatabase } from './source-db';

let tmp: string;
let dbPath: string;

function makeDb(rows: number): Database.Database {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec('CREATE TABLE t (n INTEGER)');
  const insert = db.prepare('INSERT INTO t VALUES (?)');
  for (let i = 0; i < rows; i++) insert.run(i);
  return db;
}

const count = (db: Database.Database) =>
  (db.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-source-db-test-'));
  dbPath = path.join(tmp, 'data.db');
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('withSourceDatabase', () => {
  it('reads a stopped database without creating sidecar files', () => {
    makeDb(3).close();
    expect(hasSidecars(dbPath)).toBe(false);
    expect(withSourceDatabase(dbPath, count)).toBe(3);
    expect(fs.readdirSync(tmp)).toEqual(['data.db']);
  });

  it('reads the latest writes of an open database', () => {
    const live = makeDb(5);
    expect(hasSidecars(dbPath)).toBe(true);
    expect(withSourceDatabase(dbPath, count)).toBe(5);
    live.close();
  });
});

describe('copySourceDatabase', () => {
  it('copies a stopped database without touching its folder', async () => {
    makeDb(4).close();
    const dest = path.join(tmp, 'out', 'data.db');
    await copySourceDatabase(dbPath, dest);
    expect(fs.readdirSync(tmp).sort()).toEqual(['data.db', 'out']);
    const copy = new Database(dest, { readonly: true });
    expect(count(copy)).toBe(4);
    expect(copy.pragma('journal_mode', { simple: true })).toBe('delete');
    copy.close();
    expect(fs.readdirSync(path.join(tmp, 'out'))).toEqual(['data.db']);
  });

  it('copies rows that are still in the WAL of a running database', async () => {
    const live = makeDb(7);
    const dest = path.join(tmp, 'out', 'data.db');
    await copySourceDatabase(dbPath, dest);
    live.close();
    const copy = new Database(dest, { readonly: true });
    expect(count(copy)).toBe(7);
    copy.close();
    expect(fs.readdirSync(path.join(tmp, 'out'))).toEqual(['data.db']);
  });

  it('copies a running database where the disk can\'t clone', async () => {
    vi.spyOn(cloneSupport, 'cloneFile').mockReturnValue(false);
    const live = makeDb(7);
    const dest = path.join(tmp, 'out', 'data.db');
    await copySourceDatabase(dbPath, dest);
    live.close();
    const copy = new Database(dest, { readonly: true });
    expect(count(copy)).toBe(7);
    copy.close();
  });

  it("won't fill the disk a running Home writes to with a full copy", async () => {
    vi.spyOn(cloneSupport, 'cloneFile').mockReturnValue(false);
    vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 1000, bsize: 4096 } as fs.StatsFs);
    const live = makeDb(7);
    const dest = path.join(tmp, 'out', 'data.db');
    await expect(copySourceDatabase(dbPath, dest)).rejects.toThrow('enough free space');
    live.close();
    expect(fs.existsSync(dest)).toBe(false);
  });

  it('is whole every time while another process keeps writing and checkpointing', async () => {
    const live = new Database(dbPath);
    live.pragma('journal_mode = WAL');
    // Every write moves an amount between two rows and pads a third, so any
    // copy that mixes two moments has the wrong total or fails its check.
    live.exec("CREATE TABLE t (n INTEGER, pad TEXT); INSERT INTO t VALUES (500, ''), (500, '')");
    live.close();
    const writer = spawn(process.execPath, ['-e', `
      const db = new (require('better-sqlite3'))(process.argv[1]);
      db.pragma('wal_autocheckpoint = 8');
      const move = db.transaction((by) => {
        db.prepare('UPDATE t SET n = n - ?, pad = ? WHERE rowid = 1').run(by, 'x'.repeat(by * 900));
        db.prepare('UPDATE t SET n = n + ?, pad = ? WHERE rowid = 2').run(by, 'y'.repeat(20000 - by * 900));
      });
      process.stdout.write('ready');
      const until = Date.now() + 30000;
      for (let i = 0; Date.now() < until; i++) move((i % 19) + 1);
    `, dbPath], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      await new Promise((resolve) => writer.stdout.once('data', resolve));
      const seen = new Set<number>();
      for (let i = 0; i < 40; i++) {
        const dest = path.join(tmp, `out-${i}`, 'data.db');
        await copySourceDatabase(dbPath, dest);
        const copy = new Database(dest, { readonly: true });
        expect(copy.pragma('quick_check', { simple: true })).toBe('ok');
        expect(copy.prepare('SELECT sum(n) FROM t').pluck().get()).toBe(1000);
        seen.add(copy.prepare('SELECT n FROM t WHERE rowid = 1').pluck().get() as number);
        copy.close();
      }
      // The writer really was writing in between.
      expect(seen.size).toBeGreaterThan(5);
    } finally {
      writer.kill();
    }
  }, 30_000);
});
