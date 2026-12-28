import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { canonical } from './paths';
import { checkSearchIndexes, createCheckpoint, restoreCheckpointDatabase, verifyCheckpoint } from './checkpoint';
let root: string;
let dbFile: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-checkpoint-')); vi.stubEnv('RI_ROOT', path.join(root, 'home'));
  fs.mkdirSync(path.join(root, 'home/.config'), { recursive: true });
  fs.mkdirSync(path.join(root, 'home/.work/unpublished'), { recursive: true });
  dbFile = path.join(root, 'home/data.db');
  const db = new Database(dbFile); db.exec("CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes VALUES(1, 'before');"); db.close();
  fs.writeFileSync(path.join(root, 'home/.config/key'), 'encrypted-secret-key');
  fs.writeFileSync(path.join(root, 'home/.work/unpublished/file'), 'uncommitted work');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
it('verifies all files and restores only the database before activation', async () => {
  const profile = path.join(root, 'home/.config/electron-demo');
  fs.mkdirSync(profile); fs.writeFileSync(path.join(profile, 'live-draft'), 'latest browser draft');
  const speech = path.join(root, 'home/.work/speech'); fs.mkdirSync(speech); fs.writeFileSync(path.join(speech, 'downloaded-model'), 'regenerable model');
  fs.writeFileSync(path.join(root, 'home/.config/managed-speech.json'), '{"enabled":true}');
  fs.writeFileSync(`${dbFile}.jobs.lock.sqlite`, 'volatile controller job epoch');
  const checkpoint = await createCheckpoint(path.join(root, 'backup'));
  const manifest = verifyCheckpoint(checkpoint);
  expect(manifest.entries.map(entry => entry.source)).toContain(canonical(path.join(root, 'home/.config/key')));
  expect(manifest.entries.map(entry => entry.source)).toContain(canonical(path.join(root, 'home/.work/unpublished/file')));
  expect(manifest.entries.some(entry => entry.source.includes('/electron-demo/'))).toBe(false);
  expect(manifest.entries.some(entry => entry.source.includes('/.work/speech/'))).toBe(false);
  expect(manifest.entries.some(entry => entry.source.endsWith('/managed-speech.json'))).toBe(true);
  expect(manifest.entries.some(entry => entry.source.endsWith('.jobs.lock.sqlite'))).toBe(false);
  const db = new Database(dbFile); db.exec("UPDATE notes SET body='candidate';"); db.close();
  fs.writeFileSync(path.join(root, 'home/.work/unpublished/file'), 'external edit');
  await restoreCheckpointDatabase(checkpoint);
  const restored = new Database(dbFile); expect(restored.prepare('SELECT body FROM notes').pluck().get()).toBe('before'); restored.close();
  expect(fs.readFileSync(path.join(root, 'home/.work/unpublished/file'), 'utf8')).toBe('external edit');
  expect(fs.readFileSync(path.join(profile, 'live-draft'), 'utf8')).toBe('latest browser draft');
  expect(fs.readFileSync(path.join(speech, 'downloaded-model'), 'utf8')).toBe('regenerable model');
  expect(fs.readdirSync(checkpoint).some(file => file.startsWith('failed-'))).toBe(true);
});
it('refuses a corrupt checkpoint without touching live data', async () => {
  const checkpoint = await createCheckpoint(path.join(root, 'backup'));
  fs.appendFileSync(path.join(checkpoint, 'database.sqlite'), 'corrupt');
  await expect(restoreCheckpointDatabase(checkpoint)).rejects.toThrow('checksum');
  const db = new Database(dbFile); expect(db.prepare('SELECT body FROM notes').pluck().get()).toBe('before'); db.close();
});
it('refuses recovery storage inside the data root', async () => {
  await expect(createCheckpoint(path.join(root, 'home/backup'))).rejects.toThrow('outside');
});

function expectLiveDataUntouched() {
  const db = new Database(dbFile);
  try { expect(db.prepare('SELECT body FROM notes').pluck().get()).toBe('before'); }
  finally { db.close(); }
  expect(fs.readFileSync(path.join(root, 'home/.config/key'), 'utf8')).toBe('encrypted-secret-key');
  expect(fs.readFileSync(path.join(root, 'home/.work/unpublished/file'), 'utf8')).toBe('uncommitted work');
}

it('refuses insufficient recovery space before allocating a checkpoint or changing live data', async () => {
  const stat = fs.statfsSync(root);
  vi.spyOn(fs, 'statfsSync').mockReturnValue({ ...stat, bavail: 0 });
  await expect(createCheckpoint(path.join(root, 'backup'))).rejects.toThrow('Not enough free disk space');
  expect(fs.readdirSync(root)).toEqual(['home']);
  expectLiveDataUntouched();
});

it('removes an incomplete checkpoint after ENOSPC while preserving every live file', async () => {
  const copy = fs.copyFileSync;
  vi.spyOn(fs, 'copyFileSync').mockImplementation((from, to, flags) => {
    if (String(from).endsWith('/unpublished/file')) {
      // Reproduce a write that starts and then runs out of space, without
      // changing the real filesystem's available space.
      fs.writeFileSync(to, 'partial');
      throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
    }
    copy(from, to, flags);
  });
  await expect(createCheckpoint(path.join(root, 'backup'))).rejects.toMatchObject({ code: 'ENOSPC' });
  expect(fs.readdirSync(root)).toEqual(['home']);
  expectLiveDataUntouched();
});

it('does not publish a checkpoint whose manifest cannot be made durable', async () => {
  const sync = fs.fsyncSync;
  const open = fs.openSync;
  let manifestFd: number | undefined;
  vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
    const fd = open(file, flags, mode);
    if (String(file).includes('checkpoint.json.')) manifestFd = fd;
    return fd;
  });
  vi.spyOn(fs, 'fsyncSync').mockImplementation(fd => {
    if (fd === manifestFd) throw Object.assign(new Error('Checkpoint manifest disk failure'), { code: 'ENOSPC' });
    sync(fd);
  });
  await expect(createCheckpoint(path.join(root, 'backup'))).rejects.toMatchObject({ code: 'ENOSPC' });
  expect(manifestFd).toBeDefined();
  expect(fs.readdirSync(root)).toEqual(['home']);
  expectLiveDataUntouched();
});

it('notices a search index whose table was rebuilt with new rowids', () => {
  const db = new Database(dbFile);
  db.exec(`
    CREATE TABLE tasks(id TEXT PRIMARY KEY, title TEXT);
    INSERT INTO tasks(rowid, id, title) VALUES (5, 'a', 'alpha'), (9, 'b', 'beta');
    CREATE VIRTUAL TABLE tasks_fts USING fts5(title, content='tasks', content_rowid='rowid');
    INSERT INTO tasks_fts(tasks_fts) VALUES ('rebuild');
  `);
  checkSearchIndexes(dbFile);
  db.exec("CREATE TABLE __new_tasks(id TEXT PRIMARY KEY, title TEXT, status TEXT); INSERT INTO __new_tasks(id, title) SELECT id, title FROM tasks; DROP TABLE tasks; ALTER TABLE __new_tasks RENAME TO tasks;");
  db.close();
  expect(() => checkSearchIndexes(dbFile)).toThrow(/malformed/);
});
