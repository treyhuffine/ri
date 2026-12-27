/**
 * Reading another root's database without writing to that root.
 *
 * Ri databases run in WAL mode. Opening one, even read-only, creates its
 * `-wal` and `-shm` files when they don't exist yet, which is a write into a
 * root that is supposed to be only read (a stopped home, a production home
 * being backed up). `better-sqlite3` does not accept URI filenames, so
 * SQLite's `immutable` flag is not available. Instead:
 *
 * - When the sidecar files exist, the home may be running. Opening read-only
 *   creates nothing new and sees its latest committed writes.
 * - When they don't, nothing has the database open. Clone the file
 *   (copy-on-write on APFS, so instant and free) and read the clone.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { cloneFile, cloneOrCopy } from '@/lib/service/clone';

const GiB = 1024 ** 3;

export function hasSidecars(dbPath: string): boolean {
  return fs.existsSync(`${dbPath}-wal`) || fs.existsSync(`${dbPath}-shm`);
}

/**
 * Clone a database that's in use: its file, then its log, while a read is
 * open. The read keeps what the file needs in the log: pages a checkpoint
 * moves into the file meanwhile are still there, and opening the clone
 * replays them. If the log was already empty, the read keeps new pages out of
 * the file instead. A write that lands in between is either whole in the log
 * or ignored. The file goes first, because a log cloned first could miss pages
 * the file already has. False when this disk can't clone.
 */
function cloneInUse(source: Database.Database, dbPath: string, destPath: string): boolean {
  source.exec('BEGIN');
  try {
    source.prepare('SELECT count(*) FROM sqlite_master').get();
    const hasLog = fs.existsSync(`${dbPath}-wal`);
    if (cloneFile(dbPath, destPath) && (!hasLog || cloneFile(`${dbPath}-wal`, `${destPath}-wal`))) return true;
    fs.rmSync(destPath, { force: true });
    return false;
  } finally {
    source.exec('COMMIT');
  }
}

/**
 * Write a consistent copy of `dbPath` to `destPath`, as a clone where the disk
 * can: instant, and free until one of them changes. The copy is switched to
 * rollback-journal mode, so reading it later never creates sidecar files
 * next to it. `getDb()` switches a restored database back to WAL on open.
 */
export async function copySourceDatabase(dbPath: string, destPath: string): Promise<void> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  let copied = false;
  if (!hasSidecars(dbPath)) {
    cloneOrCopy(dbPath, destPath);
    // Something opened the database while it was being copied. The copy may
    // be torn, so take one that allows for that.
    copied = !hasSidecars(dbPath);
    if (!copied) fs.rmSync(destPath, { force: true });
  }
  if (!copied) {
    const source = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      // Where the disk can't clone, SQLite's online backup copies every page,
      // as long as that leaves room for the Home that may be writing there.
      // It restarts whenever another connection writes to the source between
      // steps, and a running home writes chat events all the time. After the
      // first step, copy every remaining page in one step so a busy home can't
      // keep it restarting.
      if (!cloneInUse(source, dbPath, destPath)) {
        const { bavail, bsize } = fs.statfsSync(path.dirname(destPath));
        if (bavail * bsize < fs.statSync(dbPath).size + GiB) throw new Error('There isn\'t enough free space to copy the database.');
        await source.backup(destPath, { progress: ({ totalPages }) => totalPages });
      }
    } finally {
      source.close();
    }
  }
  const dest = new Database(destPath);
  try {
    dest.pragma('journal_mode = DELETE');
  } finally {
    dest.close();
  }
}

/**
 * Run `fn` against a read-only view of `dbPath` without writing into its
 * folder. A database with no sidecars is read from a temporary clone.
 */
export function withSourceDatabase<T>(dbPath: string, fn: (db: Database.Database) => T): T {
  if (!fs.existsSync(dbPath)) throw new Error(`No database at ${dbPath}.`);
  let tmpDir: string | null = null;
  let target = dbPath;
  if (!hasSidecars(dbPath)) {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-source-db-'));
    target = path.join(tmpDir, 'data.db');
    cloneOrCopy(dbPath, target);
  }
  const db = new Database(target, { readonly: !tmpDir, fileMustExist: true });
  try {
    return fn(db);
  } finally {
    db.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
