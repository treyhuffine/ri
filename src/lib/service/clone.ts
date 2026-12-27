import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { untraced } from '@/lib/utils/untraced';

/**
 * Instant copies: a clone shares the original's blocks until either changes,
 * so it takes no time and no space (APFS on macOS, btrfs or xfs on Linux).
 * Updates, stored releases and backups all copy this way where the disk can.
 *
 * Its own module, because the store is in the server's build and the snapshot
 * code isn't: importing that from here would pull its runtime paths into every
 * server trace ("Traced paths" in AGENTS.md).
 */

/** statfs f_type for APFS. */
const APFS = 26;

/** Whether `cp -c` clones from `source` into `directory`: the same APFS volume. */
export function clonesOnMac(source: string, directory: string) {
  return process.platform === 'darwin' && fs.statSync(/* turbopackIgnore: true */ source).dev === fs.statSync(/* turbopackIgnore: true */ directory).dev
    && fs.statfsSync(/* turbopackIgnore: true */ directory).type === APFS;
}

/**
 * Clone one file. False, with nothing left behind, when this disk can't.
 * macOS: clonefile, through `cp -c`. Node's FICLONE flag makes a full copy
 * there, which on a nearly full disk would fill it. Checked first, since
 * `cp -c` quietly copies when it can't clone. Linux: the FICLONE ioctl.
 */
export function cloneFile(source: string, target: string): boolean {
  if (process.platform === 'darwin' && !clonesOnMac(source, path.dirname(target))) return false;
  try {
    if (process.platform === 'darwin') execFileSync(untraced('/bin/cp'), ['-c', source, target], { stdio: 'ignore' });
    else fs.copyFileSync(/* turbopackIgnore: true */ source, target, fs.constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    fs.rmSync(/* turbopackIgnore: true */ target, { force: true });
    return false;
  }
}

/** Copy one file, instantly where the disk can. */
export function cloneOrCopy(source: string, target: string): void {
  if (!cloneFile(source, target)) fs.copyFileSync(/* turbopackIgnore: true */ source, target);
}

/** Whether files clone from `source`'s disk into `directory`, tried on a small file there. */
export function clonesInto(source: string, directory: string): boolean {
  if (fs.statSync(/* turbopackIgnore: true */ source).dev !== fs.statSync(/* turbopackIgnore: true */ directory).dev) return false;
  const probe = path.join(/* turbopackIgnore: true */ directory, `.clone-probe-${randomUUID()}`);
  try {
    fs.writeFileSync(/* turbopackIgnore: true */ probe, 'x');
    return cloneFile(probe, `${probe}-copy`);
  } finally {
    for (const file of [probe, `${probe}-copy`]) fs.rmSync(/* turbopackIgnore: true */ file, { force: true });
  }
}
