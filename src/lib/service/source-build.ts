/**
 * Releases built from a checkout (docs/always-on-spec.md section 8). Only
 * when the owner runs `ri update`, never on a schedule. The same packaging
 * script as a published release, so the owner's Homes run what users get.
 *
 * The checkout itself is never touched: not its working tree, index or
 * branch. The build happens in a separate worktree at the chosen commit,
 * inside the installation's build folder, and that worktree is removed after.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { getRuntimeBaseDir } from './paths';
import { stageRelease } from './store';
import { freeBytes } from './snapshot';
import { untraced } from '@/lib/utils/untraced';
import { extractPortableNode, fetchPortableNode, portableNodeArchive, portableNodeBinary } from '../../../desktop/portable-node.mjs';

/** Room a build needs: the build output, the packaged release before it moves
 * into the store, and the build's own scratch files. */
export const BUILD_FREE_BYTES = 8 * 1024 ** 3;

export class DivergedBranchesError extends Error {}

export interface CommitChoice {
  commit: string;
  /** Which branch it came from. Both contain it when they are equal. */
  ref: 'main' | 'origin/main';
  fetched: boolean;
}

function git(checkout: string, args: string[]) {
  return execFileSync(untraced('git'), ['-C', checkout, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function revision(checkout: string, ref: string) {
  try { return git(checkout, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) || null; } catch { return null; }
}
function contains(checkout: string, newer: string, older: string) {
  try { git(checkout, ['merge-base', '--is-ancestor', older, newer]); return true; } catch { return false; }
}

/** Of `main` and `origin/main`, the one that contains the other: the newest
 * committed main, pushed or not. Uncommitted changes are never built. */
export function selectCommit(checkout: string, options: { fetch?: boolean } = {}): CommitChoice {
  if (!fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ checkout, '.git'))) throw new Error(`${checkout} isn't a git checkout.`);
  let fetched = false;
  if (options.fetch !== false) {
    try {
      if (git(checkout, ['remote']).split('\n').includes('origin')) { git(checkout, ['fetch', '--quiet', 'origin', 'main']); fetched = true; }
    } catch { /* offline: build what this checkout already has */ }
  }
  const local = revision(checkout, 'refs/heads/main');
  const remote = revision(checkout, 'refs/remotes/origin/main');
  if (!local && !remote) throw new Error(`${checkout} has no main branch.`);
  if (!remote || remote === local) return { commit: local!, ref: 'main', fetched };
  if (!local) return { commit: remote, ref: 'origin/main', fetched };
  if (contains(checkout, remote, local)) return { commit: remote, ref: 'origin/main', fetched };
  if (contains(checkout, local, remote)) return { commit: local, ref: 'main', fetched };
  throw new DivergedBranchesError(`main and origin/main have diverged in ${checkout}. Merge or rebase them, then run ri update again.`);
}

export interface Run { (command: string, args: string[], options: { cwd: string; env?: Record<string, string>; log: number }): Promise<void> }

/** Lower CPU and disk priority, so the Homes keep their share while it runs. */
export function background(command: string, args: string[]): [string, string[]] {
  if (process.platform === 'darwin') return ['/usr/sbin/taskpolicy', ['-c', 'utility', command, ...args]];
  return ['nice', ['-n', '10', command, ...args]];
}

/** The build's scripts run on the build's own Node (`buildNode`), whichever
 * `node` comes first on the caller's PATH. Another app's Node can't always load
 * native modules: the one inside ChatGPT.app is signed with library validation,
 * so it refuses lightningcss and the install's gallery build fails. */
export function buildPath(execPath = process.execPath, inherited = process.env.PATH ?? ''): string {
  return [path.dirname(execPath), inherited].filter(Boolean).join(path.delimiter);
}

/** The exact Node version a commit pins in its `.nvmrc`, or null for a commit
 * from before the pin. Packaging checks anything else and says what it needs. */
export function pinnedNodeVersion(worktree: string): string | null {
  let pinned: string;
  try { pinned = fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ worktree, '.nvmrc'), 'utf8').trim().replace(/^v/, ''); } catch { return null; }
  return /^\d+\.\d+\.\d+$/.test(pinned) ? pinned : null;
}

export interface BuildNodeOptions {
  /** The Node running this command and its version. Tests pass others. */
  execPath?: string;
  current?: string;
  fetch?: typeof globalThis.fetch;
  /** Called before getting a version this computer hasn't built with yet. */
  fetching?: (version: string) => void;
}

/**
 * The Node a commit builds on: the one its `.nvmrc` pins, since packaging
 * refuses any other so native modules match the runtime the release ships.
 * That is usually the Node running `ri update` (the installed `ri` runs on the
 * newest release's Node), and otherwise the official portable Node of that
 * version, downloaded once into `cache` like the one packaging ships. So a
 * contributor's shell Node never matters, and neither does a commit that moves
 * the pin past the release doing the building.
 */
export async function buildNode(worktree: string, cache: string, options: BuildNodeOptions = {}): Promise<string> {
  const execPath = options.execPath ?? process.execPath;
  const version = pinnedNodeVersion(worktree);
  if (!version || version === (options.current ?? process.versions.node)) return execPath;
  const folder = path.join(/* turbopackIgnore: true */ cache, portableNodeArchive(version).replace(/\.(?:tar\.gz|zip)$/, ''));
  const binary = portableNodeBinary(folder);
  if (fs.existsSync(/* turbopackIgnore: true */ binary)) return binary;
  options.fetching?.(version);
  const archive = await fetchPortableNode({ version, cache, ...(options.fetch ? { fetch: options.fetch } : {}) });
  // Extracted beside the cache and moved in whole, so a folder that exists is complete.
  const partial = fs.mkdtempSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ cache, '.node-'));
  try {
    const extracted = path.join(/* turbopackIgnore: true */ partial, 'node');
    extractPortableNode(archive, extracted);
    if (!fs.existsSync(/* turbopackIgnore: true */ portableNodeBinary(extracted))) throw new Error(`The Node ${version} download has no ${path.relative(folder, binary)}`);
    fs.rmSync(/* turbopackIgnore: true */ folder, { recursive: true, force: true });
    fs.renameSync(/* turbopackIgnore: true */ extracted, folder);
  } finally {
    fs.rmSync(/* turbopackIgnore: true */ partial, { recursive: true, force: true });
  }
  // One Node is kept: the one the newest build pinned.
  for (const name of fs.readdirSync(/* turbopackIgnore: true */ cache)) {
    if (name.startsWith('node-v') && name !== path.basename(folder) && name !== path.basename(archive)) fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ cache, name), { recursive: true, force: true });
  }
  return binary;
}

const runCommand: Run = (command, args, options) => new Promise((resolve, reject) => {
  const child = spawn(untraced(command), args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ['ignore', options.log, options.log] });
  child.once('error', reject);
  child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${path.basename(command)} ${args.slice(0, 3).join(' ')} failed (${signal ?? `exit ${code}`})`)));
});

export interface BuildOptions {
  checkout: string;
  commit: string;
  base?: string;
  /** Each step as it starts, for the person waiting on `ri update`. */
  step?: (description: string) => void;
  run?: Run;
  /** Free bytes where the build goes. Tests pass a fixed value. */
  free?: (directory: string) => number;
  /** The Node the build runs on. Tests stand in for the download. */
  node?: typeof buildNode;
}
export interface BuildResult { id: string; version: string; commit: string; log: string }

/** Never `git worktree prune`: it forgets every worktree that isn't on disk right now, and git stops
 * working in a chat's once the drive it's on is connected again. */
async function removeWorktree(checkout: string, worktree: string, run: Run, log: number) {
  fs.rmSync(/* turbopackIgnore: true */ worktree, { recursive: true, force: true });
  await run('git', ['-C', checkout, 'worktree', 'remove', '--force', worktree], { cwd: checkout, log }).catch(() => {});
}

/** Build the commit into a release and stage it in the shared store. The Homes
 * keep running the current release throughout, and still do if this fails. */
export async function buildRelease(options: BuildOptions): Promise<BuildResult> {
  const base = options.base ?? getRuntimeBaseDir();
  const run = options.run ?? runCommand;
  const builds = path.join(/* turbopackIgnore: true */ base, 'builds');
  fs.mkdirSync(/* turbopackIgnore: true */ builds, { recursive: true, mode: 0o700 });
  const free = (options.free ?? freeBytes)(builds);
  if (free < BUILD_FREE_BYTES) throw new Error(`Not enough free disk space to build Ri. A build needs ${(BUILD_FREE_BYTES / 1024 ** 3).toFixed(0)} GiB free and ${(free / 1024 ** 3).toFixed(1)} GiB is.`);
  const short = options.commit.slice(0, 12);
  const worktree = path.join(/* turbopackIgnore: true */ builds, short);
  const output = path.join(/* turbopackIgnore: true */ builds, `${short}.release`);
  const logPath = path.join(/* turbopackIgnore: true */ builds, `${short}.log`);
  const log = fs.openSync(/* turbopackIgnore: true */ logPath, 'w', 0o600);
  let current = `Preparing ${short}`;
  const step = (description: string) => { current = description; options.step?.(description); };
  try {
    // A worktree or release a crashed build left behind.
    await removeWorktree(options.checkout, worktree, run, log);
    fs.rmSync(/* turbopackIgnore: true */ output, { recursive: true, force: true });
    step(`Preparing ${short}`);
    await run('git', ['-C', options.checkout, 'worktree', 'add', '--detach', worktree, options.commit], { cwd: options.checkout, log });
    try {
      // The portable Node download is the same for every build.
      const cache = path.join(/* turbopackIgnore: true */ builds, 'downloads');
      fs.mkdirSync(/* turbopackIgnore: true */ cache, { recursive: true, mode: 0o700 });
      fs.symlinkSync(cache, path.join(/* turbopackIgnore: true */ worktree, '.electron-demo'));
      const node = await (options.node ?? buildNode)(worktree, cache, { fetching: version => step(`Getting Node ${version}`) });
      step('Installing dependencies');
      await run(...background('pnpm', ['install', '--frozen-lockfile']), { cwd: worktree, log, env: { PATH: buildPath(node) } });
      step('Building (a few minutes)');
      await run(...background(node, ['desktop/package.mjs', '--headless', '--release-dir', output]), { cwd: worktree, log, env: { PATH: buildPath(node), RI_RELEASE_COMMIT: options.commit } });
      step('Adding it to this computer');
      const version = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ worktree, 'package.json'), 'utf8')).version as string;
      const manifest = stageRelease(output, base, { move: true });
      return { id: manifest.id, version, commit: options.commit, log: logPath };
    } finally {
      await removeWorktree(options.checkout, worktree, run, log);
      fs.rmSync(/* turbopackIgnore: true */ output, { recursive: true, force: true });
      // The packager's staging folder, which a failed build leaves behind.
      for (const name of fs.readdirSync(/* turbopackIgnore: true */ builds)) {
        if (name.startsWith('.package-stage-')) fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ builds, name), { recursive: true, force: true });
      }
    }
  } catch (error) {
    // The Homes keep running. Say which step failed and where its log is (section 8).
    throw new Error(`The build failed at "${current}": ${error instanceof Error ? error.message : String(error)}. The log: ${logPath}`, { cause: error });
  } finally { fs.closeSync(log); }
}

export { releaseCommit } from './release-commit';
