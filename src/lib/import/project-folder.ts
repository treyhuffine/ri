import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathIsDirectory } from './history-source';

/**
 * Which project a chat found on this computer belongs to.
 *
 * A chat remembers the folder it ran in, and that folder is often a worktree:
 * one of many short-lived copies of the same repository. The project is the
 * repository, so its chats belong together, in one agent.
 */

/** The nearest folder at or above this one with a `.git` in it, and whether that's a directory. */
async function gitEntryAbove(folder: string): Promise<{ top: string; isDirectory: boolean } | null> {
  for (let dir = folder; ; dir = path.dirname(dir)) {
    const found = await stat(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, '.git')).catch(() => null);
    if (found) return { top: dir, isDirectory: found.isDirectory() };
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * The folder in the main checkout that `folder` is a worktree copy of, or
 * `folder` itself when it isn't one: outside git, in the main checkout, in a
 * submodule, or in a worktree of a repository that has no checkout of its own.
 *
 * Read from git's own files (a worktree's `.git` names its record, and
 * `commondir` there names the repository), because a list of hundreds of
 * folders is too many to start git for.
 */
export async function mainCheckoutFolder(folder: string): Promise<string> {
  const own = path.normalize(folder);
  if (!(await pathIsDirectory(own))) return own;
  const entry = await gitEntryAbove(own);
  if (!entry || entry.isDirectory) return own;
  try {
    const pointer = await readFile(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ entry.top, '.git'), 'utf8');
    const record = pointer.match(/^gitdir: (.+)$/m)?.[1]?.trim();
    if (!record) return own;
    const recordDir = path.resolve(/* turbopackIgnore: true */ entry.top, record);
    // A submodule has a `.git` file too, and no `commondir`: this throws, and it stays its own project.
    const shared = (await readFile(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ recordDir, 'commondir'), 'utf8')).trim();
    const repository = path.resolve(/* turbopackIgnore: true */ recordDir, shared);
    const main = path.dirname(repository);
    if (path.basename(repository) !== '.git' || !(await pathIsDirectory(main))) return own;
    // A chat that ran in a package of the worktree belongs to that package.
    const inside = path.join(/* turbopackIgnore: true */ main, path.relative(entry.top, own));
    return (await pathIsDirectory(inside)) ? inside : main;
  } catch {
    return own;
  }
}

/** Where folders that aren't anyone's project live on this computer. */
export interface ComputerFolders {
  home: string;
  temporary: string[];
}

function computerFolders(): ComputerFolders {
  return { home: os.homedir(), temporary: [os.tmpdir(), '/tmp', '/private/tmp', '/var/tmp', '/var/folders', '/private/var/folders'] };
}

function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Whether a folder is a Ri home: its database beside its settings. */
async function isRiHome(folder: string): Promise<boolean> {
  const database = await stat(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ folder, 'data.db')).catch(() => null);
  return !!database?.isFile() && pathIsDirectory(path.join(/* turbopackIgnore: true */ folder, '.config'));
}

/**
 * Whether a folder is a project someone works on, rather than somewhere a chat
 * happened to run: the home folder and what's above it, Downloads, temporary
 * folders, and a Ri home with everything in it, whose chats are Ri's own.
 * Setup only offers projects. Settings, Imports lists the rest too.
 */
export async function isProjectFolder(folder: string, computer: ComputerFolders = computerFolders()): Promise<boolean> {
  const own = path.normalize(folder);
  if (contains(own, computer.home) || own === path.join(/* turbopackIgnore: true */ computer.home, 'Downloads')) return false;
  if (computer.temporary.some((temporary) => contains(path.normalize(temporary), own))) return false;
  for (let dir = own; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
    if (await isRiHome(dir)) return false;
  }
  return true;
}
