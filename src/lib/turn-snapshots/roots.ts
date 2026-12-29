/**
 * Which folders a chat's snapshots cover, by their real place on this device.
 * Two names for one folder are one unit, a folder inside another that already
 * covers it is dropped, and one too broad to picture is refused.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAppRoot } from '@/lib/config/paths';
import { HEAVY_DIRS } from '@/lib/workspaces/walk-folder';
import { problemOf } from './errors';
import { readUserGit, readUserGitText } from './git';
import type { SnapshotProblem } from './types';

/** A folder the chat may change, as the home named it. */
export interface DeclaredRoot {
  path: string;
  /** The linked folder's name, or null for the chat's own folder. */
  label: string | null;
}

export interface SnapshotUnit {
  /** Its canonical path. */
  path: string;
  label: string | null;
  kind: 'git' | 'folder';
  /** The folder Git paths start from: the repository's top, or the folder itself. */
  top: string;
  /** `path` within `top`, with `/`, or '' when they're the same. */
  prefix: string;
  /** Names the store: one per repository, shared by its worktrees, or per plain folder. */
  store: string;
  /** Names this folder's own index within it. */
  unit: string;
  /** The repository's shared Git directory, only ever read. */
  commonDir: string | null;
}

export interface RefusedRoot {
  path: string;
  label: string | null;
  reason: SnapshotProblem;
}

const key = (...parts: string[]) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16);

/** Whether `inner` is `outer` or inside it. Both canonical. */
export function isWithin(inner: string, outer: string): boolean {
  if (inner === outer) return true;
  const base = outer.endsWith(path.sep) ? outer : outer + path.sep;
  return inner.startsWith(base);
}

export function overlaps(a: string, b: string): boolean {
  return isWithin(a, b) || isWithin(b, a);
}

/** A folder's real path, or its nearest existing parent's with the rest appended. Never throws. */
export function canonicalPath(folder: string): string {
  const rest: string[] = [];
  let current = path.resolve(/* turbopackIgnore: true */ folder);
  for (;;) {
    try {
      return path.join(/* turbopackIgnore: true */ fs.realpathSync.native(/* turbopackIgnore: true */ current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(/* turbopackIgnore: true */ folder);
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** A drive, the home folder, a folder holding either, or one holding Ri's own data. */
function tooBroad(folder: string): boolean {
  if (path.dirname(folder) === folder) return true;
  return isWithin(canonicalPath(os.homedir()), folder) || isWithin(canonicalPath(getAppRoot()), folder);
}

async function unitFor(root: DeclaredRoot, signal?: AbortSignal): Promise<SnapshotUnit | RefusedRoot> {
  const refuse = (reason: SnapshotProblem): RefusedRoot => ({ ...root, reason });
  let real: string;
  try {
    real = await fs.promises.realpath(/* turbopackIgnore: true */ root.path);
    if (!(await fs.promises.stat(/* turbopackIgnore: true */ real)).isDirectory()) return refuse('folder_missing');
  } catch (error) {
    return refuse(problemOf(error));
  }
  if (tooBroad(real)) return refuse('folder_too_broad');
  const folder: SnapshotUnit = {
    path: real, label: root.label, kind: 'folder', top: real, prefix: '', commonDir: null,
    store: key('folder', real), unit: key('folder', real),
  };
  const answer = await readUserGitText(real, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], signal);
  const [toplevel, common] = answer?.split('\n') ?? [];
  if (!toplevel || !common) return folder;
  const top = canonicalPath(toplevel);
  const commonDir = canonicalPath(common);
  if (!isWithin(real, top)) return folder;
  const prefix = path.relative(top, real).split(path.sep).join('/');
  // A folder its own repository ignores (a home folder kept in Git often
  // ignores everything) would come out empty, so it stands on its own.
  if (prefix && (await readUserGit(top, ['check-ignore', '-q', '--', prefix], signal)) !== null) return folder;
  return { path: real, label: root.label, kind: 'git', top, prefix, commonDir, store: key('git', commonDir), unit: key('git', top, prefix) };
}

/** Whether `outer`'s snapshot already holds everything `inner`'s would. */
function covers(outer: SnapshotUnit, inner: SnapshotUnit): boolean {
  if (outer.kind !== inner.kind || !isWithin(inner.path, outer.path)) return false;
  // Another repository inside is left out of the outer one, so it's its own.
  if (outer.kind === 'git') return outer.top === inner.top;
  return !path.relative(outer.path, inner.path).split(path.sep).some((part) => HEAVY_DIRS.has(part));
}

export async function resolveUnits(roots: readonly DeclaredRoot[], signal?: AbortSignal): Promise<{ units: SnapshotUnit[]; refused: RefusedRoot[] }> {
  const units: SnapshotUnit[] = [];
  const refused: RefusedRoot[] = [];
  for (const answer of await Promise.all(roots.map((root) => unitFor(root, signal)))) {
    if ('reason' in answer) refused.push(answer);
    else units.push(answer);
  }
  const kept = units.filter((unit, i) => !units.some((other, j) => {
    if (i === j || !covers(other, unit)) return false;
    // The same folder twice: the first one named keeps it.
    return other.path !== unit.path || j < i;
  }));
  return { units: kept, refused };
}
