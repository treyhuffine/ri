/**
 * Where backups go and how the last ones went (docs/backups.md).
 *
 * Everything lives in `.config/backups/`, which belongs to this computer:
 * backups never carry it (`CONFIG_MACHINE_LOCAL` in `src/lib/home/backup.ts`),
 * so a Home moved to another computer chooses its own place there.
 *
 *   settings.json  the places, how many each keeps
 *   status.json    the last run, each place's last result and backups, checks
 *   running.json   the backup or check running now, by process id
 *
 * The server only reads these and starts runs. The run itself is a separate
 * `ri backup` process (`schedule.ts`), so all three are files, not memory.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, withFileLock } from '@/lib/config/atomic-file';
import { getAppRoot, getConfigDir } from '@/lib/config/paths';
import { THIS_COMPUTER_ID } from './constants';
import type { ListedBackup } from './list';
import { parseRecoveryKey } from './pack';

export { THIS_COMPUTER_ID };
export const DEFAULT_KEEP = 7;
export const MAX_KEEP = 60;

/**
 * A place backups go. A folder is anything that shows up as one: this
 * computer, another drive, a network share, or a cloud drive's folder
 * (iCloud Drive, Dropbox, Google Drive, OneDrive). Cloud storage is an rclone
 * remote and path (`b2:my-ri-backups`), for buckets and servers with no folder
 * on this computer (`cloud.ts`).
 */
export type BackupPlace = (
  | {
      id: string;
      kind: 'folder';
      /** Null means the folder beside the Home (`defaultPlace`). */
      path: string | null;
      label: string;
      /** True when it survives this computer dying: another drive, a share, a cloud drive's folder. */
      offComputer: boolean;
    }
  | { id: string; kind: 'cloud'; remote: string; label: string }
) & {
  /** How many this place keeps, when it isn't the settings' `keep` (a small iCloud plan, a big drive). */
  keep?: number;
};

export interface BackupSettings {
  /** Every backup goes to all of these. Never empty. */
  places: BackupPlace[];
  /** True once the person has chosen where backups go, this computer included. Get started asks until then. */
  placeChosen: boolean;
  /** How many of this Home's backups a place keeps, unless it says otherwise. */
  keep: number;
  /** Opens this Home's backups from when Ri locked their sign-ins (`pack.ts`). Homes made since have none. */
  recoveryKey?: string;
  /**
   * This Home's own folder inside every place, like `My Ri (3f9a1c)`, so
   * Homes sharing a place (an iCloud folder, a bucket) never touch each
   * other's backups. Chosen on the first backup and kept, so renaming the
   * Home doesn't strand its backups.
   */
  homeFolder?: string;
}

/** How one place did in one run. */
export interface PlaceResult {
  id: string;
  label: string;
  ok: boolean;
  error?: string;
}

export interface BackupRunRecord {
  startedAt: string;
  finishedAt: string;
  /** True when the backup reached every place. */
  ok: boolean;
  /** What went wrong, in words a person can act on. */
  error?: string;
  /** The backup's name, `ri-<stamp>`, the same in every place. */
  name?: string;
  bytes?: number;
  seconds?: number;
  by: 'schedule' | 'person';
  places?: PlaceResult[];
}

export interface BackupCheckRecord {
  at: string;
  ok: boolean;
  problems: string[];
}

export interface PlaceStatus {
  lastAttempt?: { at: string; ok: boolean; error?: string };
  lastSuccess?: { at: string; name: string };
  /**
   * This Home's backups there, as the last run found them. The server shows
   * this and never reads a place itself: a drive that stopped answering would
   * hang its one thread, and a bucket is a network call. `ri backup`
   * processes keep it current.
   */
  listing?: { at: string; backups: ListedBackup[] };
}

export interface BackupStatus {
  /** When this Home first looked at backups. The first nightly backup is the next 03:30 after it. */
  firstSeenAt: string;
  lastAttempt?: BackupRunRecord;
  /** The last run that reached every place. */
  lastSuccess?: BackupRunRecord;
  /** The first failed attempt since the last success, while backups keep failing. */
  failingSince?: string | null;
  /** The `failingSince` a notification already went out for, so a streak notifies once. */
  notifiedFailingSince?: string | null;
  /** Checks of folder backups, by `<place id>/<backup name>`. Dropped with the backup. */
  checks?: Record<string, BackupCheckRecord>;
  places?: Record<string, PlaceStatus>;
}

export const checkKey = (placeId: string, name: string) => `${placeId}/${name}`;

export interface RunningMark {
  pid: number;
  startedAt: string;
  kind: 'backup' | 'check';
  by: 'schedule' | 'person';
  /** The backup a check is reading: `<place id>/<backup name>`. */
  target?: string;
}

export function backupStateDir(): string {
  return path.join(/* turbopackIgnore: true */ getConfigDir(), 'backups');
}

const settingsPath = () => path.join(/* turbopackIgnore: true */ backupStateDir(), 'settings.json');
const statusPath = () => path.join(/* turbopackIgnore: true */ backupStateDir(), 'status.json');
const runningPath = () => path.join(/* turbopackIgnore: true */ backupStateDir(), 'running.json');

/** The folder beside the Home, `~/ri-backups` for `~/ri`. Same disk, so it guards against mistakes, not a dead disk. */
export function defaultPlace(root = getAppRoot()): string {
  const resolved = path.resolve(/* turbopackIgnore: true */ root);
  return path.join(/* turbopackIgnore: true */ path.dirname(resolved), `${path.basename(resolved)}-backups`);
}

export function thisComputerPlace(): BackupPlace {
  return { id: THIS_COMPUTER_ID, kind: 'folder', path: null, label: 'This computer', offComputer: false };
}

/** Where a folder place's backups go on disk. */
export function folderOf(place: Extract<BackupPlace, { kind: 'folder' }>, root = getAppRoot()): string {
  return place.path ?? defaultPlace(root);
}

/** The place as a person reads it in a list: its folder or its remote. */
export function placeLocation(place: BackupPlace, root = getAppRoot()): string {
  return place.kind === 'folder' ? folderOf(place, root) : place.remote;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8')) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    // A file cut short or hand-edited badly: start over rather than stop backing up.
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

function normalizeKeep(value: unknown): number | undefined {
  return Number.isInteger(value) ? Math.min(Math.max(value as number, 1), MAX_KEEP) : undefined;
}

function normalizePlace(raw: unknown): BackupPlace | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.id !== 'string' || !p.id || typeof p.label !== 'string') return null;
  const keep = normalizeKeep(p.keep);
  const own = keep === undefined ? {} : { keep };
  if (p.kind === 'folder' && (p.path === null || (typeof p.path === 'string' && path.isAbsolute(p.path)))) {
    return { id: p.id, kind: 'folder', path: p.path as string | null, label: p.label, offComputer: p.offComputer === true, ...own };
  }
  if (p.kind === 'cloud' && typeof p.remote === 'string' && p.remote.includes(':')) {
    return { id: p.id, kind: 'cloud', remote: p.remote, label: p.label, ...own };
  }
  return null;
}

/** How many backups a place keeps: its own number, or the settings' one. */
export function keepFor(place: BackupPlace, settings: Pick<BackupSettings, 'keep'>): number {
  return place.keep ?? settings.keep;
}

type StoredSettings = Partial<BackupSettings> & { place?: unknown };

function normalizeSettings(raw: StoredSettings | null): BackupSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const keep = normalizeKeep(raw.keep) ?? DEFAULT_KEEP;
  const places = Array.isArray(raw.places) ? raw.places.map(normalizePlace).filter((p): p is BackupPlace => !!p) : [];
  // A single `place` from before places were a list.
  if (!Array.isArray(raw.places) && typeof raw.place === 'string' && path.isAbsolute(raw.place)) {
    places.push({ id: newPlaceId(), kind: 'folder', path: raw.place, label: path.basename(raw.place), offComputer: true });
  }
  const recoveryKey = typeof raw.recoveryKey === 'string' && parseRecoveryKey(raw.recoveryKey) ? raw.recoveryKey : undefined;
  const homeFolder = typeof raw.homeFolder === 'string' && isFolderName(raw.homeFolder) ? raw.homeFolder : undefined;
  return {
    places: places.length > 0 ? places : [thisComputerPlace()],
    placeChosen: raw.placeChosen === true,
    keep,
    ...(recoveryKey ? { recoveryKey } : {}),
    ...(homeFolder ? { homeFolder } : {}),
  };
}

/** One plain folder name: no separators, nothing that climbs out of the place. */
export function isFolderName(name: string): boolean {
  return name.length > 0 && name.length <= 100 && !/[\\/\x00-\x1f]/.test(name) && name !== '.' && name !== '..';
}

export function newPlaceId(): string {
  return crypto.randomBytes(4).toString('hex');
}

/** The settings, made the first time anything asks. */
export function readBackupSettings(): BackupSettings {
  const existing = normalizeSettings(readJson<StoredSettings>(settingsPath()));
  if (existing) return existing;
  return withFileLock(settingsPath(), () => {
    const again = normalizeSettings(readJson<StoredSettings>(settingsPath()));
    if (again) return again;
    const fresh: BackupSettings = { places: [thisComputerPlace()], placeChosen: false, keep: DEFAULT_KEEP };
    atomicWriteFile(settingsPath(), JSON.stringify(fresh, null, 2) + '\n');
    return fresh;
  });
}

/** Change some settings. An older recovery key never changes here: backups locked with it would stop opening. */
export function updateBackupSettings(change: Partial<Omit<BackupSettings, 'recoveryKey'>> | ((current: BackupSettings) => Partial<Omit<BackupSettings, 'recoveryKey'>>)): BackupSettings {
  readBackupSettings();
  return withFileLock(settingsPath(), () => {
    const current = normalizeSettings(readJson<StoredSettings>(settingsPath()))!;
    const patch = typeof change === 'function' ? change(current) : change;
    const next = normalizeSettings({ ...current, ...patch, recoveryKey: current.recoveryKey })!;
    atomicWriteFile(settingsPath(), JSON.stringify(next, null, 2) + '\n');
    return next;
  });
}

export function readBackupStatus(now: Date = new Date()): BackupStatus {
  const existing = readJson<BackupStatus>(statusPath());
  if (existing?.firstSeenAt) return existing;
  return updateBackupStatus((s) => s, now);
}

/** Read, change and write the status under its lock. */
export function updateBackupStatus(change: (status: BackupStatus) => BackupStatus, now: Date = new Date()): BackupStatus {
  return withFileLock(statusPath(), () => {
    const current = readJson<BackupStatus>(statusPath());
    const base: BackupStatus = current?.firstSeenAt ? current : { firstSeenAt: now.toISOString() };
    const next = change(base);
    atomicWriteFile(statusPath(), JSON.stringify(next, null, 2) + '\n');
    return next;
  });
}

/** Record a finished run: last attempt, last success, each place's result, and the failing streak. */
export function recordBackupRun(run: BackupRunRecord): BackupStatus {
  return updateBackupStatus((s) => {
    const places = { ...s.places };
    for (const result of run.places ?? []) {
      const prior = places[result.id] ?? {};
      places[result.id] = {
        ...prior,
        lastAttempt: { at: run.finishedAt, ok: result.ok, ...(result.error ? { error: result.error } : {}) },
        lastSuccess: result.ok && run.name ? { at: run.finishedAt, name: run.name } : prior.lastSuccess,
      };
    }
    return {
      ...s,
      places,
      lastAttempt: run,
      lastSuccess: run.ok ? run : s.lastSuccess,
      failingSince: run.ok ? null : (s.failingSince ?? run.startedAt),
    };
  });
}

export function recordBackupCheck(placeId: string, name: string, check: BackupCheckRecord): BackupStatus {
  return updateBackupStatus((s) => ({ ...s, checks: { ...s.checks, [checkKey(placeId, name)]: check } }));
}

/** Record what's in a place now, for the server to show, and drop checks of backups no longer there. */
export function recordListing(placeId: string, backups: ListedBackup[]): void {
  updateBackupStatus((s) => {
    const names = new Set(backups.map((b) => checkKey(placeId, b.name)));
    const checks = Object.fromEntries(
      Object.entries(s.checks ?? {}).filter(([key]) => !key.startsWith(`${placeId}/`) || names.has(key)),
    );
    const places = { ...s.places, [placeId]: { ...s.places?.[placeId], listing: { at: new Date().toISOString(), backups } } };
    return { ...s, places, checks };
  });
}

/** Forget a removed place's status and checks. Its backups stay where they are. */
export function forgetPlace(placeId: string): void {
  updateBackupStatus((s) => {
    const places = { ...s.places };
    delete places[placeId];
    const checks = Object.fromEntries(Object.entries(s.checks ?? {}).filter(([key]) => !key.startsWith(`${placeId}/`)));
    return { ...s, places, checks };
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** What's running now, or null. A mark left by a process that's gone counts as nothing. */
export function readRunning(): RunningMark | null {
  const mark = readJson<RunningMark>(runningPath());
  return mark && alive(mark.pid) ? mark : null;
}

/** Mark this process as running a backup or check. Null when another one already is. */
export function claimRunning(mark: Omit<RunningMark, 'pid' | 'startedAt'>): RunningMark | null {
  fs.mkdirSync(backupStateDir(), { recursive: true, mode: 0o700 });
  const full: RunningMark = { ...mark, pid: process.pid, startedAt: new Date().toISOString() };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(/* turbopackIgnore: true */ runningPath(), JSON.stringify(full) + '\n', { flag: 'wx', mode: 0o600 });
      return full;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (readRunning()) return null;
      // Left by a run that died: clear it and try once more.
      fs.rmSync(/* turbopackIgnore: true */ runningPath(), { force: true });
    }
  }
  return null;
}

export function releaseRunning(): void {
  const mark = readJson<RunningMark>(runningPath());
  if (mark?.pid === process.pid) fs.rmSync(/* turbopackIgnore: true */ runningPath(), { force: true });
}
