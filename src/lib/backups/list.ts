/**
 * This Home's backups in a place, read from small files only (docs/backups.md).
 *
 * Kept apart from `run.ts`, which copies and packs a Home, so the server can
 * list backups for Settings without loading the backup code itself (that
 * runs in its own `ri backup` process).
 */

import fs from 'node:fs';
import path from 'node:path';
import { getAppRoot } from '@/lib/config/paths';
import { readMachineIdentity } from '@/lib/home/identity';

/** A small file beside the manifest: whose backup this is and how big, read without parsing the manifest. */
export const BACKUP_SUMMARY = 'ri-backup.json';
/** `BACKUP_MANIFEST` in `src/lib/home/backup.ts`, written last, so a backup without one isn't finished. */
const MANIFEST = 'manifest.json';
export const BACKUP_NAME = /^ri-\d{8}-\d{6}$/;
export const PARTIAL_NAME = /^ri-\d{8}-\d{6}\.partial$/;

export interface BackupSummary {
  homeId: string | null;
  root: string;
  createdAt: string;
  totalBytes: number;
}

export interface ListedBackup extends BackupSummary {
  name: string;
  dir: string;
}

export function thisHomeId(): string | null {
  try {
    return readMachineIdentity()?.homeId ?? null;
  } catch {
    return null;
  }
}

export function readSummary(dir: string): BackupSummary | null {
  try {
    return JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, BACKUP_SUMMARY), 'utf8')) as BackupSummary;
  } catch {
    return null;
  }
}

/** True for a backup this Home wrote. A place can hold several Homes' backups, and Ri only ever touches its own. */
export function isOurs(summary: BackupSummary, id: string | null, root: string): boolean {
  if (summary.homeId && id) return summary.homeId === id;
  return path.resolve(/* turbopackIgnore: true */ summary.root) === path.resolve(/* turbopackIgnore: true */ root);
}

/** This Home's finished backups in `place`, newest first. */
export function listBackups(place: string, root = getAppRoot()): ListedBackup[] {
  let names: string[];
  try {
    names = fs.readdirSync(/* turbopackIgnore: true */ place);
  } catch {
    return [];
  }
  const id = thisHomeId();
  return names
    .filter((name) => BACKUP_NAME.test(name))
    .sort()
    .reverse()
    .flatMap((name) => {
      const dir = path.join(/* turbopackIgnore: true */ place, name);
      const summary = readSummary(dir);
      return summary && isOurs(summary, id, root) && fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, MANIFEST))
        ? [{ ...summary, name, dir }]
        : [];
    });
}
