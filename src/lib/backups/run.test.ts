/**
 * A whole backup on real files: a small Home with a live WAL database,
 * packed once and sent to every place (folders, and cloud storage through a
 * stand-in rclone), checked, restored, pruned, and the ways a place fails.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as cloneSupport from '@/lib/service/clone';
import { readBackupManifest, restoreHomeBackup } from '@/lib/home/backup';
import { lockBackup, newRecoveryKey } from '@/test/fixtures/locked-backup';
import { BACKUP_SUMMARY, checkBackup, homeFolderName, listBackups, pruneBackups, refreshListings, runBackup, runCheck } from './run';
import { backupOverview } from './schedule';
import {
  claimRunning,
  defaultPlace,
  readBackupSettings,
  readBackupStatus,
  recordBackupRun,
  releaseRunning,
  updateBackupSettings,
  type BackupPlace,
} from './state';

const FAKE_RCLONE = path.join(__dirname, 'test', 'fake-rclone.mjs');

let tmp: string;
let root: string;
let place: string;
let saved: Record<string, string | undefined>;

function write(rel: string, content: string | Buffer) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

const HOME_ID = '01a25311-0000-7000-8000-00000000a1b2';
/** This Home's own folder inside every place. */
const HOME_FOLDER = 'My Ri (00a1b2)';

function seedHome(homeId = HOME_ID, name = 'My Ri') {
  fs.mkdirSync(root, { recursive: true });
  const db = new Database(path.join(root, 'data.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`CREATE TABLE home (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT);`);
  db.prepare('INSERT INTO home VALUES (?, ?)').run(homeId, name);
  const insert = db.prepare('INSERT INTO tasks VALUES (?, ?)');
  for (let i = 0; i < 50; i++) insert.run(`t${i}`, `Task ${i} ${'x'.repeat(200)}`);
  write('attachments/019a.png', crypto.randomBytes(2048));
  write('MEMORY.md', '# memory');
  write('.config/config.json', '{"localToken":"ri_live_secret"}');
  write('.config/integrations/key', 'sealing-key');
  write('.config/machine.json', JSON.stringify({ version: 1, homeId, deviceId: 'd1' }));
  return db;
}

const folder = (dir: string, id = 'f1', label = 'Backup Drive'): BackupPlace => ({ id, kind: 'folder', path: dir, label, offComputer: true });
const cloud = (remote: string, id = 'c1'): BackupPlace => ({ id, kind: 'cloud', remote, label: remote });
/** This Home's folder inside a place's folder. */
const mine = (dir: string) => path.join(dir, HOME_FOLDER);
const backupIn = (dir: string, name: string) => path.join(mine(dir), name);
const bucket = (remote: string, sub: string) => path.join(tmp, 'cloud', remote, sub, HOME_FOLDER);

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-backup-run-'));
  root = path.join(tmp, 'ri');
  place = path.join(tmp, 'place');
  saved = { RI_ROOT: process.env.RI_ROOT, RI_RCLONE: process.env.RI_RCLONE, FAKE_RCLONE_ROOT: process.env.FAKE_RCLONE_ROOT, FAKE_RCLONE_REMOTES: process.env.FAKE_RCLONE_REMOTES, FAKE_RCLONE_FAIL: process.env.FAKE_RCLONE_FAIL };
  process.env.RI_ROOT = root;
  process.env.RI_RCLONE = FAKE_RCLONE;
  process.env.FAKE_RCLONE_ROOT = path.join(tmp, 'cloud');
  process.env.FAKE_RCLONE_REMOTES = 'b2,r2';
  delete process.env.FAKE_RCLONE_FAIL;
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('room to make a backup', () => {
  const GiB = 1024 ** 3;
  const statfs = fs.statfsSync;
  const free = (bytes: number) => {
    vi.spyOn(fs, 'statfsSync').mockImplementation(((dir: string) => ({ ...statfs(dir), bsize: 1, bavail: bytes })) as typeof fs.statfsSync);
  };
  /** The database's size as a full Home's, without writing one. */
  const bigDatabase = (bytes: number) => {
    const stat = fs.statSync;
    vi.spyOn(fs, 'statSync').mockImplementation(((file: string, options?: fs.StatSyncOptions) => {
      const found = stat(file, options);
      if (found && String(file) === path.join(root, 'data.db')) found.size = bytes;
      return found;
    }) as typeof fs.statSync);
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it('is about the size of the last backup where the disk clones, however big the Home is', async () => {
    seedHome().close();
    vi.spyOn(cloneSupport, 'clonesInto').mockReturnValue(true);
    bigDatabase(38 * GiB);
    updateBackupSettings({ places: [folder(place)], placeChosen: true });
    recordBackupRun({ startedAt: '2026-12-09T03:30:00Z', finishedAt: '2026-12-09T03:34:00Z', ok: true, by: 'schedule', bytes: 6 * GiB });

    free(8 * GiB);
    expect((await runBackup({ by: 'person' }))?.error).toContain('it needs about 8.5 GB');
    free(9 * GiB);
    expect((await runBackup({ by: 'person' }))?.error).toBeUndefined();
  });

  it('is the whole Home again where it can\'t', async () => {
    seedHome().close();
    vi.spyOn(cloneSupport, 'clonesInto').mockReturnValue(false);
    bigDatabase(38 * GiB);
    updateBackupSettings({ places: [folder(place)], placeChosen: true });
    free(40 * GiB);
    expect((await runBackup({ by: 'person' }))?.error).toContain('it needs about 58.0 GB');
  });
});

describe('runBackup', () => {
  it('packs the Home: the database compressed, and everything else as it is, sign-ins included', async () => {
    const db = seedHome();
    updateBackupSettings({ places: [folder(place)], placeChosen: true });
    const record = await runBackup({ by: 'person' });
    db.close();
    expect(record).toMatchObject({ ok: true, by: 'person', places: [{ id: 'f1', ok: true }] });
    const [backup] = listBackups(mine(place));
    expect(backup.dir).toBe(backupIn(place, record!.name!));
    expect(backup.homeId).toBe(HOME_ID);
    expect(await homeFolderName()).toBe(HOME_FOLDER);

    const files = fs.readdirSync(backup.dir).sort();
    expect(files).toEqual(expect.arrayContaining(['data.db.zst', '.config', 'manifest.json', BACKUP_SUMMARY, 'attachments', 'MEMORY.md']));
    expect(files).not.toContain('data.db');
    // The sign-ins are readable by this account only, like the rest.
    const config = path.join(backup.dir, '.config', 'config.json');
    expect(fs.readFileSync(config, 'utf8')).toContain('ri_live_secret');
    if (process.platform !== 'win32') {
      expect(fs.statSync(config).mode & 0o077).toBe(0);
      expect(fs.statSync(backup.dir).mode & 0o077).toBe(0);
    }
    const manifest = readBackupManifest(backup.dir);
    expect(manifest.format).toBe(2);
    expect(manifest.packed?.secrets).toBeUndefined();
    // No key is made for a Home that never needed one.
    expect(readBackupSettings().recoveryKey).toBeUndefined();
    // The backup settings themselves never travel.
    expect(manifest.skipped.find((s) => s.entry === '.config/backups')?.reason).toMatch(/this machine/);
    expect(readBackupStatus()).toMatchObject({ lastSuccess: { ok: true }, failingSince: null });
    // Nothing is left behind in the work folder.
    expect(fs.readdirSync(path.join(root, '.work', 'backup-staging'))).toEqual([]);
    // Each Home keeps to its own folder in a place.
    expect(fs.readdirSync(place)).toEqual([HOME_FOLDER]);
  });

  it('sends the same backup to every place: folders, cloud storage, and more than one of each', async () => {
    seedHome().close();
    const second = path.join(tmp, 'second');
    fs.mkdirSync(second);
    updateBackupSettings({ places: [folder(place), folder(second, 'f2', 'NAS'), cloud('b2:my-ri-backups'), cloud('r2:ri', 'c2')], placeChosen: true });
    const record = await runBackup({ by: 'schedule' });
    expect(record).toMatchObject({ ok: true, places: [{ ok: true }, { ok: true }, { ok: true }, { ok: true }] });
    const name = record!.name!;
    for (const dir of [mine(place), mine(second), bucket('b2', 'my-ri-backups'), bucket('r2', 'ri')]) {
      expect(fs.existsSync(path.join(dir, name, 'manifest.json'))).toBe(true);
      expect(fs.existsSync(path.join(dir, name, BACKUP_SUMMARY))).toBe(true);
    }
    // A cloud copy restores like any other.
    const fromCloud = path.join(tmp, 'restored-from-b2');
    await expect(restoreHomeBackup({ backupDir: path.join(bucket('b2', 'my-ri-backups'), name), root: fromCloud })).resolves.toMatchObject({ secretsLeftOut: false });
    expect(fs.readFileSync(path.join(fromCloud, '.config/config.json'), 'utf8')).toContain('ri_live_secret');

    const overview = backupOverview();
    expect(overview.places.map((p) => [p.label, p.lastSuccess?.name, p.backups.map((b) => b.name)])).toEqual([
      ['Backup Drive', name, [name]],
      ['NAS', name, [name]],
      ['b2:my-ri-backups', name, [name]],
      ['r2:ri', name, [name]],
    ]);
    expect(overview.onlyThisComputer).toBe(false);
  });

  it('still saves to the places that work, and says which failed and why', async () => {
    seedHome().close();
    const unplugged = path.join(tmp, 'Volumes', 'Seagate', 'Ri Backups');
    process.env.FAKE_RCLONE_FAIL = 'copy';
    updateBackupSettings({ places: [folder(place, 'f1', 'iCloud Drive'), folder(unplugged, 'f2', 'Seagate'), cloud('b2:my-ri-backups')], placeChosen: true });
    const record = await runBackup({ by: 'schedule' });
    expect(record).toMatchObject({ ok: false, places: [{ ok: true }, { ok: false }, { ok: false }] });
    expect(record!.error).toMatch(/^Saved to iCloud Drive, but not to Seagate \(Can't reach .*Seagate.*connect it.*\), or b2:my-ri-backups \(Couldn't upload to b2:my-ri-backups\/My Ri \(00a1b2\): 401 unauthorized\)/);
    // An unplugged drive's folder is never made on this computer's disk.
    expect(fs.existsSync(path.dirname(unplugged))).toBe(false);
    expect(listBackups(mine(place))).toHaveLength(1);
    const status = readBackupStatus();
    expect(status.failingSince).toBe(record!.startedAt);
    expect(status.places?.f1).toMatchObject({ lastAttempt: { ok: true }, lastSuccess: { name: record!.name } });
    expect(status.places?.f2?.lastAttempt).toMatchObject({ ok: false, error: expect.stringMatching(/Can't reach/) });

    // Plugged back in and signed in again: the streak ends.
    fs.mkdirSync(path.dirname(unplugged), { recursive: true });
    delete process.env.FAKE_RCLONE_FAIL;
    const again = await runBackup({ by: 'schedule', now: new Date(Date.now() + 1000) });
    expect(again).toMatchObject({ ok: true });
    expect(readBackupStatus()).toMatchObject({ failingSince: null });
  });

  it('checks clean, and restores everything with nothing to type', async () => {
    seedHome().close();
    updateBackupSettings({ places: [folder(place)], placeChosen: true });
    const record = await runBackup({ by: 'person' });
    const dir = backupIn(place, record!.name!);
    expect(await checkBackup(dir)).toMatchObject({ ok: true, problems: [], notes: [] });

    const target = path.join(tmp, 'restored');
    await expect(restoreHomeBackup({ backupDir: dir, root: target })).resolves.toMatchObject({ secretsLeftOut: false });
    expect(fs.readFileSync(path.join(target, '.config/config.json'), 'utf8')).toContain('ri_live_secret');
    const restored = new Database(path.join(target, 'data.db'), { readonly: true });
    expect((restored.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n).toBe(50);
    restored.close();
  });

  describe('a backup from when Ri locked the sign-ins inside', () => {
    /** One of those, with this Home still holding its key. */
    async function older(): Promise<{ dir: string; key: string }> {
      seedHome().close();
      updateBackupSettings({ places: [folder(place)], placeChosen: true });
      const record = await runBackup({ by: 'person' });
      const dir = backupIn(place, record!.name!);
      const key = newRecoveryKey();
      lockBackup(dir, key);
      const file = path.join(root, '.config/backups/settings.json');
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), recoveryKey: key }));
      return { dir, key };
    }

    it('restores whole with its key, or all but the sign-ins without it', async () => {
      const { dir, key } = await older();
      const withKey = path.join(tmp, 'restored');
      await expect(restoreHomeBackup({ backupDir: dir, root: withKey, recoveryKey: key })).resolves.toMatchObject({ secretsLeftOut: false });
      expect(fs.readFileSync(path.join(withKey, '.config/config.json'), 'utf8')).toContain('ri_live_secret');

      const withoutKey = path.join(tmp, 'restored-no-key');
      await expect(restoreHomeBackup({ backupDir: dir, root: withoutKey })).resolves.toMatchObject({ secretsLeftOut: true });
      expect(fs.existsSync(path.join(withoutKey, '.config'))).toBe(false);
      expect(fs.existsSync(path.join(withoutKey, 'data.db'))).toBe(true);
    });

    it('checks with the key this Home still has, and says so when it has none', async () => {
      const { dir, key } = await older();
      expect(await checkBackup(dir)).toMatchObject({ ok: true, problems: [], notes: [] });
      // Changing where backups go keeps the key, or these would stop opening.
      expect(updateBackupSettings({ keep: 3 }).recoveryKey).toBe(key);
      // New backups are full copies all the same.
      const next = await runBackup({ by: 'person', now: new Date(Date.now() + 1000) });
      expect(readBackupManifest(backupIn(place, next!.name!)).packed?.secrets).toBeUndefined();

      const settings = path.join(root, '.config/backups/settings.json');
      fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(fs.readFileSync(settings, 'utf8')), recoveryKey: undefined }));
      expect(await checkBackup(dir)).toMatchObject({ ok: true, notes: [expect.stringContaining("weren't checked")] });
      // Losing the key never loses where backups go.
      expect(readBackupSettings()).toMatchObject({ keep: 3, places: [{ id: 'f1' }] });
    });

    it('refuses another key before writing anything', async () => {
      const { dir } = await older();
      const target = path.join(tmp, 'restored');
      await expect(restoreHomeBackup({ backupDir: dir, root: target, recoveryKey: newRecoveryKey() })).rejects.toThrow(/belongs to different backups/);
      await expect(restoreHomeBackup({ backupDir: dir, root: target, recoveryKey: 'nope' })).rejects.toThrow(/isn't a recovery key/);
      expect(fs.existsSync(target)).toBe(false);
    });
  });

  it('finds a damaged database inside a backup', async () => {
    seedHome().close();
    updateBackupSettings({ places: [folder(place)], placeChosen: true });
    const record = await runBackup({ by: 'person' });
    const zst = path.join(backupIn(place, record!.name!), 'data.db.zst');
    const bytes = fs.readFileSync(zst);
    bytes[Math.floor(bytes.length / 2)] ^= 0xff;
    fs.writeFileSync(zst, bytes);
    const check = await checkBackup(backupIn(place, record!.name!));
    expect(check.ok).toBe(false);
    expect(check.problems.join('\n')).toMatch(/data\.db\.zst: checksum mismatch/);
  });

  it('records a check by place and name for Settings, and only checks folders', async () => {
    seedHome().close();
    updateBackupSettings({ places: [folder(place), cloud('b2:bucket')], placeChosen: true });
    const record = await runBackup({ by: 'person' });
    await expect(runCheck('f1', record!.name!, { by: 'person' })).resolves.toMatchObject({ ok: true });
    expect(backupOverview().places[0].backups[0].check).toMatchObject({ ok: true, problems: [] });
    await expect(runCheck('f1', 'ri-20200101-000000', { by: 'person' })).rejects.toThrow(/no backup named/);
    await expect(runCheck('c1', record!.name!, { by: 'person' })).rejects.toThrow(/works on folders/);
  });

  it('goes beside the Home by default, and a folder inside the Home fails on its own', async () => {
    seedHome().close();
    const record = await runBackup({ by: 'schedule' });
    expect(record).toMatchObject({ ok: true, places: [{ id: 'this-computer', label: 'This computer', ok: true }] });
    expect(listBackups(mine(defaultPlace(root)))).toHaveLength(1);
    expect(backupOverview().onlyThisComputer).toBe(true);

    updateBackupSettings((s) => ({ places: [...s.places, folder(path.join(root, 'backups'), 'inside', 'Inside')] }));
    const inside = await runBackup({ by: 'schedule', now: new Date(Date.now() + 1000) });
    expect(inside).toMatchObject({ ok: false, error: expect.stringMatching(/^Saved to This computer, but not to Inside \(Backups can't go inside the Home/) });
  });

  it("doesn't start while another backup or check runs", async () => {
    seedHome().close();
    expect(claimRunning({ kind: 'check', by: 'person', target: 'f1/x' })).not.toBeNull();
    try {
      await expect(runBackup({ by: 'person' })).resolves.toBeNull();
    } finally {
      releaseRunning();
    }
  });
});

describe('Homes sharing a place', () => {
  it('keep apart, even backing up in the same second', async () => {
    const shared = path.join(tmp, 'shared');
    fs.mkdirSync(shared);
    const now = new Date(2026, 11, 8, 3, 30, 0);
    const homes = [
      { dir: path.join(tmp, 'ri'), id: HOME_ID, name: 'My Ri' },
      { dir: path.join(tmp, 'team'), id: '01a25311-0000-7000-8000-0000000c0ffe', name: 'Dynamism' },
    ];
    for (const home of homes) {
      root = home.dir;
      process.env.RI_ROOT = home.dir;
      seedHome(home.id, home.name).close();
      updateBackupSettings({ places: [folder(shared), cloud('b2:shared')], placeChosen: true, keep: 1 });
      expect(await runBackup({ by: 'schedule', now })).toMatchObject({ ok: true });
    }
    for (const folderName of ['My Ri (00a1b2)', 'Dynamism (0c0ffe)']) {
      for (const dir of [path.join(shared, folderName), path.join(tmp, 'cloud', 'b2', 'shared', folderName)]) {
        expect(fs.readdirSync(dir)).toEqual(['ri-20261208-033000']);
        expect(JSON.parse(fs.readFileSync(path.join(dir, 'ri-20261208-033000', BACKUP_SUMMARY), 'utf8')).homeId).toBe(folderName.startsWith('My') ? homes[0].id : homes[1].id);
      }
    }
  });

  it('find their folder again after a restore elsewhere, even renamed in between', async () => {
    const db = seedHome();
    updateBackupSettings({ places: [folder(place), cloud('b2:bucket')], placeChosen: true });
    await runBackup({ by: 'schedule' });
    // Restored on another computer: the backup settings stayed behind, and the Home was renamed.
    db.prepare('UPDATE home SET name = ?').run('Renamed');
    db.close();
    fs.rmSync(path.join(root, '.config', 'backups'), { recursive: true });
    updateBackupSettings({ places: [cloud('b2:bucket'), folder(place)], placeChosen: true });
    expect(await homeFolderName()).toBe(HOME_FOLDER);
    await runBackup({ by: 'schedule', now: new Date(Date.now() + 1000) });
    expect(fs.readdirSync(place)).toEqual([HOME_FOLDER]);
    expect(listBackups(mine(place))).toHaveLength(2);
    expect(fs.readdirSync(bucket('b2', 'bucket'))).toHaveLength(2);
  });

  it("keep their folder name when the Home is renamed, so its backups aren't stranded", async () => {
    const db = seedHome();
    await runBackup({ by: 'schedule' });
    db.prepare('UPDATE home SET name = ?').run('Renamed');
    db.close();
    await runBackup({ by: 'schedule', now: new Date(Date.now() + 1000) });
    expect(fs.readdirSync(defaultPlace(root))).toEqual([HOME_FOLDER]);
    expect(listBackups(mine(defaultPlace(root)))).toHaveLength(2);
  });
});

describe('staging', () => {
  it("stays inside the Home's own folder, wherever the work folder is", async () => {
    seedHome().close();
    // A work folder that can't be written to: staging there would fail the run.
    const outside = path.join(tmp, 'external-work');
    fs.writeFileSync(outside, 'not a folder');
    const saved = process.env.RI_WORK_DIR;
    process.env.RI_WORK_DIR = outside;
    try {
      expect(await runBackup({ by: 'schedule' })).toMatchObject({ ok: true });
    } finally {
      if (saved === undefined) delete process.env.RI_WORK_DIR;
      else process.env.RI_WORK_DIR = saved;
    }
  });
});

describe('restoring a doctored backup', () => {
  it('refuses a manifest that names files outside the backup', async () => {
    seedHome().close();
    updateBackupSettings({ places: [folder(place)], placeChosen: true });
    const record = await runBackup({ by: 'person' });
    const dir = backupIn(place, record!.name!);
    const manifestPath = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.files.push({ path: '../../outside.txt', size: 1, sha256: 'x' });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const target = path.join(tmp, 'restored');
    await expect(restoreHomeBackup({ backupDir: dir, root: target })).rejects.toThrow(/names a file outside itself/);
    expect(fs.existsSync(path.join(tmp, 'outside.txt'))).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe('backupOverview', () => {
  it('shows what the last run found in each place, never reading a place itself, until a refresh', async () => {
    seedHome().close();
    updateBackupSettings({ places: [folder(place), cloud('b2:bucket')], placeChosen: true });
    const record = await runBackup({ by: 'person' });
    expect(backupOverview().places.map((p) => p.backups.length)).toEqual([1, 1]);

    // Removed behind Ri's back: the server still shows the last run's lists.
    fs.rmSync(backupIn(place, record!.name!), { recursive: true });
    fs.rmSync(path.join(bucket('b2', 'bucket'), record!.name!), { recursive: true });
    expect(backupOverview().places.map((p) => p.backups.length)).toEqual([1, 1]);
    await expect(refreshListings()).resolves.toEqual({});
    expect(backupOverview().places.map((p) => p.backups.length)).toEqual([0, 0]);
  });
});

describe('pruning', () => {
  it("keeps the newest in each place and never touches anything else there", async () => {
    seedHome().close();
    updateBackupSettings({ places: [folder(place), cloud('b2:bucket')], placeChosen: true, keep: 2 });
    const t0 = Date.now();
    const names: string[] = [];
    for (let i = 0; i < 3; i++) names.push((await runBackup({ by: 'schedule', now: new Date(t0 + i * 1000) }))!.name!);
    expect(fs.readdirSync(bucket('b2', 'bucket')).sort()).toEqual([names[1], names[2]]);
    expect(listBackups(mine(place)).map((b) => b.name)).toEqual([names[2], names[1]]);

    // A stray backup of another Home in this Home's folder, and the person's own folder beside it.
    const other = path.join(mine(place), 'ri-20000101-000000');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, BACKUP_SUMMARY), JSON.stringify({ homeId: 'someone-else', root: '/elsewhere', createdAt: '', totalBytes: 0 }));
    fs.writeFileSync(path.join(other, 'manifest.json'), '{}');
    fs.mkdirSync(path.join(place, 'photos'));
    expect(pruneBackups(mine(place), 1)).toEqual({ kept: [expect.objectContaining({ name: names[2] })], removed: [names[1]] });
    expect(fs.existsSync(other)).toBe(true);
    expect(fs.existsSync(path.join(place, 'photos'))).toBe(true);
  });

  it('lets a place keep its own number while the others follow the shared one', async () => {
    seedHome().close();
    const big = path.join(tmp, 'big-drive');
    fs.mkdirSync(big);
    updateBackupSettings({ places: [folder(place), { ...folder(big, 'f2', 'Big Drive'), keep: 3 }, { ...cloud('b2:bucket'), keep: 1 }], placeChosen: true, keep: 2 });
    const t0 = Date.now();
    for (let i = 0; i < 4; i++) await runBackup({ by: 'schedule', now: new Date(t0 + i * 1000) });
    expect(listBackups(mine(place))).toHaveLength(2);
    expect(listBackups(mine(big))).toHaveLength(3);
    expect(fs.readdirSync(bucket('b2', 'bucket'))).toHaveLength(1);
    expect(backupOverview().places.map((p) => [p.label, p.keep, p.ownKeep])).toEqual([
      ['Backup Drive', 2, false],
      ['Big Drive', 3, true],
      ['b2:bucket', 1, true],
    ]);
  });

  it("clears an upload cut short over a day ago from this Home's folder, and nothing outside it", async () => {
    seedHome().close();
    const ours = bucket('b2', 'bucket');
    const theirs = path.join(tmp, 'cloud', 'b2', 'bucket', 'Team (99ffee)');
    for (const dir of [ours, theirs]) {
      fs.mkdirSync(path.join(dir, 'ri-20200101-000000'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'ri-20200101-000000', 'data.db.zst'), 'half');
    }
    updateBackupSettings({ places: [cloud('b2:bucket')], placeChosen: true });
    const record = await runBackup({ by: 'schedule' });
    expect(fs.readdirSync(ours)).toEqual([record!.name]);
    expect(fs.readdirSync(theirs)).toEqual(['ri-20200101-000000']);
  });

  it("never removes anything when a backup's summary can't be read", async () => {
    seedHome().close();
    updateBackupSettings({ places: [cloud('b2:bucket')], placeChosen: true, keep: 1 });
    const first = await runBackup({ by: 'schedule', now: new Date(Date.now() - 2 * 86_400_000) });
    // A summary-less upload from long ago, and a read that fails for another reason (an expired key).
    fs.mkdirSync(path.join(bucket('b2', 'bucket'), 'ri-20200101-000000'), { recursive: true });
    process.env.FAKE_RCLONE_FAIL = 'cat';
    const second = await runBackup({ by: 'schedule' });
    expect(second).toMatchObject({ ok: false, places: [{ ok: false, error: expect.stringMatching(/Couldn't read .* 401 unauthorized/) }] });
    expect(fs.readdirSync(bucket('b2', 'bucket')).sort()).toEqual(['ri-20200101-000000', first!.name, second!.name].sort());
  });
});
