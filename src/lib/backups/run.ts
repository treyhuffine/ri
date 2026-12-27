/**
 * One backup, start to finish, and checking one (docs/backups.md).
 *
 * Runs in its own `ri backup` process, never in the server: copying and
 * hashing a database of many gigabytes would stall every request.
 *
 * 1. A full `createHomeBackup` into a staging folder in the Home's work
 *    folder: a consistent database copy while Ri keeps running, attachments,
 *    persona, skills and config, with a checksum per file.
 * 2. Packed once, beside it: the database compressed (`data.db.zst`), the
 *    secrets locked with the recovery key (`secrets.enc`), everything else
 *    as it is, and a format-2 manifest.
 * 3. Sent to every place, one after another. A folder gets it as
 *    `ri-<stamp>.partial`, renamed when complete. Cloud storage gets it
 *    through rclone, its summary last. Then that place's oldest backups past
 *    `keep` are removed, only ever this Home's.
 *
 * A place that fails doesn't stop the others. The run counts as failed when
 * any place missed the backup, and its record names which and why, so the
 * server can tell the person (`schedule.ts`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getAppRoot, getAttachmentsDir } from '@/lib/config/paths';
import {
  BACKUP_MANIFEST,
  PACKED_BACKUP_FORMAT_VERSION,
  SECRETS_PREFIX,
  createHomeBackup,
  isPackedEntry,
  readBackupManifest,
  verifyFilesAgainstManifest,
  type BackupManifest,
} from '@/lib/home/backup';
import { withSourceDatabase } from '@/lib/home/source-db';
import { cloneOrCopy, clonesInto } from '@/lib/service/clone';
import { CloudError, listRemoteBackups, listRemoteFolders, remoteJoin, removeRemoteBackup, uploadBackup } from './cloud';
import { BACKUP_NAME, BACKUP_SUMMARY, PARTIAL_NAME, listBackups, thisHomeId, type BackupSummary, type ListedBackup } from './list';
import { codecFor, compressFile, decompressFile, lockSecrets, recoveryKeyId, unlockSecrets, writeCodec } from './pack';
import {
  claimRunning,
  currentKeyId,
  folderOf,
  isFolderName,
  keepFor,
  readBackupSettings,
  readBackupStatus,
  recordBackupCheck,
  recordBackupRun,
  recordListing,
  recoveryKeyBytes,
  releaseRunning,
  updateBackupSettings,
  type BackupCheckRecord,
  type BackupPlace,
  type BackupRunRecord,
  type BackupSettings,
  type PlaceResult,
} from './state';

const GiB = 1024 ** 3;

export class BackupError extends Error {}

function stamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `ri-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export { BACKUP_SUMMARY, listBackups, type BackupSummary, type ListedBackup } from './list';

/** Free bytes where `target` is, or where it would be made. */
function freeBytes(target: string): number {
  let dir = path.resolve(/* turbopackIgnore: true */ target);
  while (!fs.existsSync(/* turbopackIgnore: true */ dir)) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const stat = fs.statfsSync(/* turbopackIgnore: true */ dir);
  return Number(stat.bavail) * Number(stat.bsize);
}

function folderBytes(dir: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(/* turbopackIgnore: true */ dir, e.name);
    if (e.isDirectory()) total += folderBytes(p);
    else if (e.isFile()) total += fs.statSync(/* turbopackIgnore: true */ p).size;
  }
  return total;
}

const gib = (bytes: number) => `${(bytes / GiB).toFixed(1)} GB`;

/**
 * Make the place's folder, or say why it can't be. A place whose parent is
 * gone (a drive that isn't connected, a cloud folder whose app was removed)
 * is never made, or the backup would land on this computer's own disk under
 * a path that looks like the drive.
 */
function ensurePlace(place: string, isDefault: boolean): void {
  if (fs.existsSync(/* turbopackIgnore: true */ place)) {
    if (!fs.statSync(/* turbopackIgnore: true */ place).isDirectory()) throw new BackupError(`${place} is a file, not a folder.`);
    return;
  }
  const parent = path.dirname(place);
  if (!isDefault && !fs.existsSync(/* turbopackIgnore: true */ parent)) {
    throw new BackupError(`Can't reach ${parent}. If it's a drive, connect it. If it's a cloud folder, check its app is running and signed in.`);
  }
  fs.mkdirSync(/* turbopackIgnore: true */ place, { recursive: true, mode: 0o700 });
}

/** Move a staged file into the place: a rename on the same disk, a copy otherwise. */
function moveInto(src: string, dest: string): void {
  fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true, mode: 0o700 });
  try {
    fs.renameSync(/* turbopackIgnore: true */ src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    fs.copyFileSync(/* turbopackIgnore: true */ src, dest);
    fs.chmodSync(/* turbopackIgnore: true */ dest, 0o600);
    fs.rmSync(/* turbopackIgnore: true */ src, { force: true });
  }
}

/**
 * Remove partial backups older than a day from this Home's own folder in a
 * place: copies cut short. Everything in that folder is this Home's, and a
 * partial younger than a day may still be being written.
 */
function clearStalePartials(homeDir: string, now: Date): void {
  let names: string[];
  try {
    names = fs.readdirSync(/* turbopackIgnore: true */ homeDir);
  } catch {
    return;
  }
  for (const name of names.filter((n) => PARTIAL_NAME.test(n))) {
    const dir = path.join(/* turbopackIgnore: true */ homeDir, name);
    if (now.getTime() - fs.statSync(/* turbopackIgnore: true */ dir).mtimeMs > 24 * 3600_000) fs.rmSync(/* turbopackIgnore: true */ dir, { recursive: true, force: true });
  }
}

/** The Home's id and name, read from its database without writing to it. */
function homeRecord(root: string): { id: string | null; name: string | null } {
  try {
    return withSourceDatabase(path.join(/* turbopackIgnore: true */ root, 'data.db'), (db) => {
      const row = db.prepare('SELECT id, name FROM home LIMIT 1').get() as { id: string; name: string } | undefined;
      return { id: row?.id ?? null, name: row?.name ?? null };
    });
  } catch {
    return { id: null, name: null };
  }
}

/**
 * This Home's own folder inside every place, like `My Ri (3f9a1c)`: its
 * name, and the random end of its id, so two Homes with the same name
 * never share one. Chosen once and kept in the settings.
 *
 * The settings stay on the computer, so a Home restored somewhere else
 * chooses again. It first looks for a folder its id already ends, in the
 * places it has, so a Home renamed before it was restored carries on in
 * the folder that holds its backups.
 */
export async function homeFolderName(root = getAppRoot()): Promise<string> {
  const settings = readBackupSettings();
  if (settings.homeFolder) return settings.homeFolder;
  const record = homeRecord(root);
  const id = (record.id ?? thisHomeId() ?? crypto.createHash('sha256').update(path.resolve(/* turbopackIgnore: true */ root)).digest('hex')).replace(/-/g, '');
  const suffix = ` (${id.slice(-6)})`;
  const name = (record.name ?? 'Ri').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 60) || 'Ri';
  const folder = (await existingHomeFolder(settings.places, suffix, root)) ?? `${name}${suffix}`;
  return updateBackupSettings({ homeFolder: folder }).homeFolder ?? folder;
}

/** A folder in one of the places that ends with this Home's id, from before it was restored here. */
async function existingHomeFolder(places: BackupPlace[], suffix: string, root: string): Promise<string | null> {
  for (const place of places) {
    try {
      const names = place.kind === 'folder'
        ? fs.readdirSync(/* turbopackIgnore: true */ folderOf(place, root), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
        : await listRemoteFolders(place.remote);
      const found = names.filter((n) => n.endsWith(suffix) && isFolderName(n)).sort()[0];
      if (found) return found;
    } catch {
      // A place that can't be read now gets looked at on the next backup.
    }
  }
  return null;
}

/** Remove all but the newest `keep` of this Home's backups in a folder. Returns what's kept, newest first. */
export function pruneBackups(folder: string, keep: number, root = getAppRoot()): { kept: ListedBackup[]; removed: string[] } {
  const all = listBackups(folder, root);
  const kept = all.slice(0, Math.max(keep, 1));
  const old = all.slice(Math.max(keep, 1));
  for (const backup of old) fs.rmSync(/* turbopackIgnore: true */ backup.dir, { recursive: true, force: true });
  return { kept, removed: old.map((b) => b.name) };
}

/** Copy a packed backup folder, cloning file by file where the disk allows it. */
function copyFolder(src: string, dest: string): void {
  fs.mkdirSync(/* turbopackIgnore: true */ dest, { recursive: true, mode: 0o700 });
  for (const e of fs.readdirSync(/* turbopackIgnore: true */ src, { withFileTypes: true })) {
    const from = path.join(/* turbopackIgnore: true */ src, e.name);
    const to = path.join(/* turbopackIgnore: true */ dest, e.name);
    if (e.isDirectory()) copyFolder(from, to);
    else if (e.isFile()) {
      cloneOrCopy(from, to);
      fs.chmodSync(/* turbopackIgnore: true */ to, 0o600);
    }
  }
}

export interface RunBackupOptions {
  by: BackupRunRecord['by'];
  now?: Date;
  root?: string;
  /** Progress for a person watching from the terminal. */
  log?: (line: string) => void;
}

/**
 * Back up this Home now, to every place, record how it went, and return the
 * record. Never throws for an ordinary failure: the record says what went
 * wrong. Returns null when another backup or check is already running.
 */
export async function runBackup(opts: RunBackupOptions): Promise<BackupRunRecord | null> {
  const mark = claimRunning({ kind: 'backup', by: opts.by });
  if (!mark) return null;
  const started = opts.now ?? new Date();
  const log = opts.log ?? (() => {});
  let record: BackupRunRecord;
  try {
    const result = await backupOnce({ ...opts, now: started, log });
    record = { startedAt: started.toISOString(), finishedAt: new Date().toISOString(), by: opts.by, ...result };
  } catch (err) {
    const error = err instanceof BackupError ? err.message : `The backup failed: ${err instanceof Error ? err.message : String(err)}`;
    record = { startedAt: started.toISOString(), finishedAt: new Date().toISOString(), ok: false, by: opts.by, error };
  } finally {
    releaseRunning();
  }
  recordBackupRun(record);
  return record;
}

type PackedBackup = { dir: string; name: string; bytes: number };

async function backupOnce(opts: Required<Pick<RunBackupOptions, 'now' | 'log'>> & RunBackupOptions): Promise<Omit<BackupRunRecord, 'startedAt' | 'finishedAt' | 'by'>> {
  const root = path.resolve(/* turbopackIgnore: true */ opts.root ?? getAppRoot());
  const dbPath = path.join(/* turbopackIgnore: true */ root, 'data.db');
  if (!fs.existsSync(/* turbopackIgnore: true */ dbPath)) throw new BackupError(`There's no Home in ${root} to back up.`);
  const settings = readBackupSettings();

  // Inside the Home's own work folder, whatever RI_WORK_DIR says: the
  // secrets sit here in the clear until they're locked, so they never leave
  // the Home's folder.
  const stagingParent = path.join(/* turbopackIgnore: true */ root, '.work', 'backup-staging');
  fs.mkdirSync(/* turbopackIgnore: true */ stagingParent, { recursive: true, mode: 0o700 });
  const stageNeeds = stagingBytes(dbPath, stagingParent);
  if (freeBytes(stagingParent) < stageNeeds) {
    throw new BackupError(`Not enough free space on this computer to make a backup: it needs about ${gib(stageNeeds)}. Free up some space, then back up again.`);
  }

  const name = stamp(opts.now);
  const staging = path.join(/* turbopackIgnore: true */ stagingParent, name);
  const packedDir = path.join(/* turbopackIgnore: true */ stagingParent, `${name}.packed`);
  fs.rmSync(/* turbopackIgnore: true */ staging, { recursive: true, force: true });
  fs.rmSync(/* turbopackIgnore: true */ packedDir, { recursive: true, force: true });
  try {
    opts.log('Copying the Home...');
    const packed = await stageAndPack(root, settings, staging, packedDir, name);
    fs.rmSync(/* turbopackIgnore: true */ staging, { recursive: true, force: true });

    const homeFolder = await homeFolderName(root);
    const places: PlaceResult[] = [];
    for (const place of settings.places) {
      opts.log(`Saving to ${place.label}...`);
      try {
        const keep = keepFor(place, settings);
        const removed = place.kind === 'folder'
          ? deliverToFolder(packed, place, homeFolder, keep, root, opts.now)
          : await deliverToCloud(packed, place, homeFolder, keep, root, opts.now);
        if (removed.length > 0) opts.log(`Removed ${removed.join(', ')} from ${place.label} (keeping ${keep}).`);
        places.push({ id: place.id, label: place.label, ok: true });
      } catch (err) {
        const message = err instanceof BackupError || err instanceof CloudError ? err.message : `It failed: ${err instanceof Error ? err.message : String(err)}`;
        opts.log(`${place.label}: ${message}`);
        places.push({ id: place.id, label: place.label, ok: false, error: message });
      }
    }

    const failed = places.filter((p) => !p.ok);
    const saved = places.filter((p) => p.ok).map((p) => p.label);
    const error = failed.length === 0
      ? undefined
      : `${saved.length > 0 ? `Saved to ${listWords(saved)}, but not to ` : 'Couldn\'t save to '}${failed.map((f) => `${f.label} (${f.error})`).join(', or ')}`;
    return {
      ok: failed.length === 0,
      ...(error ? { error } : {}),
      name,
      bytes: packed.bytes,
      seconds: Math.round((Date.now() - opts.now.getTime()) / 1000),
      places,
    };
  } finally {
    fs.rmSync(/* turbopackIgnore: true */ staging, { recursive: true, force: true });
    fs.rmSync(/* turbopackIgnore: true */ packedDir, { recursive: true, force: true });
  }
}

/**
 * Room to make a backup in: the packed backup, plus the copy it's packed from.
 * Where the disk clones, that copy costs only what the database's log changes
 * in it. Elsewhere it's the whole Home again. The packed size is the last
 * backup's, and a quarter for growth, or half the database before there is one.
 */
function stagingBytes(dbPath: string, stagingParent: string): number {
  const size = (file: string) => fs.statSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false })?.size ?? 0;
  const dbBytes = size(dbPath);
  const attachmentBytes = folderBytes(getAttachmentsDir());
  const status = readBackupStatus();
  const last = status.lastAttempt?.bytes ?? status.lastSuccess?.bytes;
  const packed = last ? last * 1.25 : dbBytes / 2 + attachmentBytes;
  const copy = clonesInto(dbPath, stagingParent) ? size(`${dbPath}-wal`) * 2 : dbBytes + attachmentBytes;
  return packed + copy + GiB;
}

/** "A", "A and B", "A, B and C". */
function listWords(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** Copy the Home into `staging`, then pack it into `packedDir`. */
async function stageAndPack(root: string, settings: BackupSettings, staging: string, packedDir: string, name: string): Promise<PackedBackup> {
  const manifest = await createHomeBackup({ root, outDir: staging });
  if (manifest.database.quickCheck !== 'ok') {
    throw new BackupError(`The copy of your Home's database failed its integrity check (${manifest.database.quickCheck}). The backups you already have were kept.`);
  }
  fs.mkdirSync(/* turbopackIgnore: true */ packedDir, { recursive: true, mode: 0o700 });

  const codec = writeCodec();
  const dbFile = `data.db${codec.ext}`;
  const db = await compressFile(path.join(/* turbopackIgnore: true */ staging, 'data.db'), path.join(/* turbopackIgnore: true */ packedDir, dbFile), codec);
  const packed: NonNullable<BackupManifest['packed']> = { database: { file: dbFile, ...db } };

  const keyId = currentKeyId(settings);
  const secretEntries = manifest.files.filter((f) => f.path.startsWith(SECRETS_PREFIX));
  if (secretEntries.length > 0) {
    const locked = lockSecrets(
      secretEntries.map((f) => ({ path: f.path, data: fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ staging, ...f.path.split('/'))) })),
      recoveryKeyBytes(settings),
    );
    fs.writeFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ packedDir, 'secrets.enc'), locked, { mode: 0o600 });
    packed.secrets = { file: 'secrets.enc', size: locked.length, sha256: crypto.createHash('sha256').update(locked).digest('hex'), keyId };
  }

  const finalManifest: BackupManifest = { ...manifest, format: PACKED_BACKUP_FORMAT_VERSION, packed };
  for (const f of manifest.files) {
    if (isPackedEntry(finalManifest, f.path)) continue;
    moveInto(path.join(/* turbopackIgnore: true */ staging, ...f.path.split('/')), path.join(/* turbopackIgnore: true */ packedDir, ...f.path.split('/')));
  }
  fs.writeFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ packedDir, BACKUP_MANIFEST), JSON.stringify(finalManifest, null, 2) + '\n', { mode: 0o600 });
  const summary: BackupSummary = { homeId: manifest.database.homeId ?? thisHomeId(), root, createdAt: manifest.createdAt, totalBytes: 0, keyId };
  summary.totalBytes = folderBytes(packedDir) + Buffer.byteLength(JSON.stringify(summary, null, 2) + '\n');
  fs.writeFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ packedDir, BACKUP_SUMMARY), JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 });
  return { dir: packedDir, name, bytes: summary.totalBytes };
}

/** This Home's folder inside a folder place. */
export function homeDirIn(place: Extract<BackupPlace, { kind: 'folder' }>, homeFolder: string, root: string): string {
  return path.join(/* turbopackIgnore: true */ folderOf(place, root), homeFolder);
}

/** Put the packed backup in a folder place, then prune it. Returns the names removed. */
function deliverToFolder(packed: PackedBackup, place: Extract<BackupPlace, { kind: 'folder' }>, homeFolder: string, keep: number, root: string, now: Date): string[] {
  const folder = path.resolve(/* turbopackIgnore: true */ folderOf(place, root));
  if (folder === root || folder.startsWith(root + path.sep)) {
    throw new BackupError("Backups can't go inside the Home they back up. Remove this place in Settings, Backups.");
  }
  ensurePlace(folder, place.path === null);
  const homeDir = homeDirIn(place, homeFolder, root);
  fs.mkdirSync(/* turbopackIgnore: true */ homeDir, { recursive: true, mode: 0o700 });
  clearStalePartials(homeDir, now);
  const needs = (clonesInto(packed.dir, homeDir) ? 0 : packed.bytes) + GiB / 2;
  if (freeBytes(homeDir) < needs) {
    throw new BackupError(`Not enough free space in ${folder}: a backup needs about ${gib(needs)}. Free some up, or keep fewer backups.`);
  }
  const partial = path.join(/* turbopackIgnore: true */ homeDir, `${packed.name}.partial`);
  const final = path.join(/* turbopackIgnore: true */ homeDir, packed.name);
  if (fs.existsSync(/* turbopackIgnore: true */ final)) throw new BackupError(`${packed.name} is already there.`);
  fs.rmSync(/* turbopackIgnore: true */ partial, { recursive: true, force: true });
  try {
    copyFolder(packed.dir, partial);
    fs.renameSync(/* turbopackIgnore: true */ partial, final);
  } finally {
    fs.rmSync(/* turbopackIgnore: true */ partial, { recursive: true, force: true });
  }
  const { kept, removed } = pruneBackups(homeDir, keep, root);
  recordListing(place.id, kept);
  return removed;
}

/** Upload the packed backup to a cloud place, then prune it. Returns the names removed. */
async function deliverToCloud(packed: PackedBackup, place: Extract<BackupPlace, { kind: 'cloud' }>, homeFolder: string, keep: number, root: string, now: Date): Promise<string[]> {
  const remote = remoteJoin(place.remote, homeFolder);
  await uploadBackup(packed.dir, remote, packed.name);
  const listing = await listRemoteBackups(remote, thisHomeId(), root, now);
  const kept = listing.backups.slice(0, Math.max(keep, 1));
  const old = listing.backups.slice(Math.max(keep, 1)).map((b) => b.name);
  for (const name of [...old, ...listing.abandoned]) await removeRemoteBackup(remote, name);
  recordListing(place.id, kept);
  return old;
}

/**
 * List every place again and record what's there, for `ri backup status`.
 * Returns each place's problem, when listing it failed.
 */
export async function refreshListings(root = getAppRoot()): Promise<Record<string, string>> {
  const problems: Record<string, string> = {};
  const homeFolder = await homeFolderName(root);
  for (const place of readBackupSettings().places) {
    try {
      if (place.kind === 'folder') recordListing(place.id, listBackups(homeDirIn(place, homeFolder, root), root));
      else recordListing(place.id, (await listRemoteBackups(remoteJoin(place.remote, homeFolder), thisHomeId(), root)).backups);
    } catch (err) {
      problems[place.id] = err instanceof Error ? err.message : String(err);
    }
  }
  return problems;
}

export interface CheckResult extends BackupCheckRecord {
  /** Things the check couldn't look at, which aren't problems. */
  notes: string[];
}

/**
 * Read a backup back and prove it would restore: every file's checksum, the
 * database decompressed and matched against the checksum taken before it was
 * packed, and the secrets unlocked with this Home's key and matched too.
 * Nothing is written. A packed database is only hashed as it streams.
 */
export async function checkBackup(dir: string): Promise<CheckResult> {
  const problems: string[] = [];
  const notes: string[] = [];
  let manifest: BackupManifest;
  try {
    manifest = readBackupManifest(dir);
  } catch (err) {
    return { at: new Date().toISOString(), ok: false, problems: [err instanceof Error ? err.message : String(err)], notes };
  }
  problems.push(...verifyFilesAgainstManifest(dir, manifest).problems);
  const expected = new Map(manifest.files.map((f) => [f.path, f.sha256]));

  const dbFile = manifest.packed?.database.file ?? (['data.db.zst', 'data.db.gz'].find((f) => fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, f))) ?? null);
  if (dbFile && !problems.some((p) => p.startsWith(dbFile))) {
    try {
      const { sha256 } = await decompressFile(path.join(/* turbopackIgnore: true */ dir, dbFile), codecFor(path.extname(dbFile)));
      if (sha256 !== expected.get('data.db')) problems.push('The database inside doesn\'t match the one that was backed up.');
    } catch (err) {
      problems.push(`The database inside can't be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const secrets = manifest.packed?.secrets;
  if (secrets && !problems.some((p) => p.startsWith(secrets.file))) {
    const settings = readBackupSettings();
    if (secrets.keyId !== currentKeyId(settings)) {
      notes.push("Its secrets are locked with another recovery key, so they weren't checked.");
    } else {
      try {
        const key = recoveryKeyBytes(settings);
        if (recoveryKeyId(key) !== secrets.keyId) throw new Error('key mismatch');
        for (const f of unlockSecrets(fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, secrets.file)), key)) {
          if (crypto.createHash('sha256').update(f.data).digest('hex') !== expected.get(f.path)) problems.push(`${f.path} inside the secrets doesn't match.`);
        }
      } catch (err) {
        problems.push(`The secrets can't be opened: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return { at: new Date().toISOString(), ok: problems.length === 0, problems, notes };
}

/**
 * Check a backup in a folder place by name and record the result for
 * Settings. Null when something else is running. Cloud storage isn't checked
 * here, since it would mean downloading the whole backup.
 */
export async function runCheck(placeId: string, name: string, opts: { by: BackupRunRecord['by']; root?: string }): Promise<CheckResult | null> {
  if (!BACKUP_NAME.test(name)) throw new BackupError(`${name} isn't a backup name.`);
  const root = opts.root ?? getAppRoot();
  const place = readBackupSettings().places.find((p) => p.id === placeId);
  if (!place) throw new BackupError(`There's no place ${placeId} in Settings, Backups.`);
  if (place.kind !== 'folder') {
    throw new BackupError(`Checking reads a backup back in full, so it works on folders. To check one in ${place.label}, download it and run \`ri backup check\` on that folder.`);
  }
  const all = listBackups(homeDirIn(place, await homeFolderName(root), root), root);
  recordListing(place.id, all);
  const backup = all.find((b) => b.name === name);
  if (!backup) throw new BackupError(`There's no backup named ${name} in ${place.label}.`);
  const mark = claimRunning({ kind: 'check', by: opts.by, target: `${place.id}/${name}` });
  if (!mark) return null;
  try {
    const result = await checkBackup(backup.dir);
    recordBackupCheck(place.id, name, { at: result.at, ok: result.ok, problems: result.problems });
    return result;
  } finally {
    releaseRunning();
  }
}
