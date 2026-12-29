/**
 * The private store turn snapshots live in: taking a picture of a folder,
 * comparing two, and reading a file back out
 * (docs/turn-changes-and-restore.md, "Capture").
 *
 * Git does the storing, in a Git directory of Ri's own. The person's
 * repository is read for its settings, HEAD and tracked files, and never
 * written. A picture becomes visible in one step, when its ref is written
 * after everything it names.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getWorkDir } from '@/lib/config/paths';
import { processState } from '@/lib/process-state';
import { ALWAYS_LOCAL, localOnlyMatcher } from '@/lib/transfer/git-checkpoint';
import { HEAVY_DIRS } from '@/lib/workspaces/walk-folder';
import { SnapshotError, SnapshotGoneError } from './errors';
import { plainEnv, readUserGit, readUserGitText, runGit, storeGit, storeGitOk, storeGitOutput, zeroList, type StoreCall } from './git';
import { withLock } from './locks';
import type { SnapshotUnit } from './roots';
import { seedPack } from './seed-pack';
import {
  REPORTED_FILES,
  UNCOVERED_REASONS,
  type ChangedFile,
  type ChangeSummary,
  type GitPosition,
  type TakenSnapshot,
  type UncoveredReason,
  type UncoveredSummary,
} from './types';

export interface SnapshotLimits {
  /** A larger file is left out, and said to be. */
  fileBytes: number;
  /** A folder with more new files than this isn't captured. */
  files: number;
  /** Nor is one with more new content than this. */
  newBytes: number;
  /** Free space the store always leaves on its disk. */
  freeBytes: number;
}
export const SNAPSHOT_LIMITS: SnapshotLimits = {
  fileBytes: 25 * 1024 * 1024,
  files: 200_000,
  newBytes: 4 * 1024 ** 3,
  freeBytes: 1024 ** 3,
};

/** Past this many changed files, line counts and renames aren't worked out. */
const COUNTED_FILES = 2_000;
const EMPTY_BLOB = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';
const FORMAT = 1;

// ─── Where stores are ─────────────────────────────────────────

/**
 * A home and a worker for another home can run on one computer and share its
 * work folder. Each keeps its own stores, since only one process may own one.
 */
const owner = processState('turn-snapshots.owner', () => ({ scope: 'home' }));

export function setSnapshotOwner(scope: string): void {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(scope)) throw new Error('Not a snapshot owner name.');
  owner.scope = scope;
}

export function snapshotsDir(): string {
  return path.join(/* turbopackIgnore: true */ getWorkDir(), 'turn-snapshots', owner.scope);
}

const HEX_KEY = /^[0-9a-f]{16}$/;

export function storeDir(store: string): string {
  if (!HEX_KEY.test(store)) throw new SnapshotGoneError('Not a snapshot store.');
  return path.join(/* turbopackIgnore: true */ snapshotsDir(), 'stores', `${store}.git`);
}

const marker = (dir: string) => path.join(/* turbopackIgnore: true */ dir, 'ri-store.json');

export function storeExists(store: string): boolean {
  return fs.existsSync(/* turbopackIgnore: true */ marker(storeDir(store)));
}

async function openStore(unit: SnapshotUnit): Promise<string> {
  const dir = storeDir(unit.store);
  if (fs.existsSync(/* turbopackIgnore: true */ marker(dir))) return dir;
  return withLock(`init:${unit.store}`, 'exclusive', async () => {
    if (fs.existsSync(/* turbopackIgnore: true */ marker(dir))) return dir;
    await fs.promises.mkdir(/* turbopackIgnore: true */ path.dirname(dir), { recursive: true, mode: 0o700 });
    await storeInit(dir);
    // Bytes in, bytes out. This file outranks every .gitattributes in the
    // folder, so no line ending, keyword or LFS filter touches the content.
    await fs.promises.mkdir(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, 'info'), { recursive: true });
    await fs.promises.writeFile(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, 'info', 'attributes'), '* -text !eol -filter -ident -working-tree-encoding\n');
    await fs.promises.mkdir(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, 'ri-index'), { recursive: true });
    await storeGitOk(['hash-object', '-w', '--stdin'], { gitDir: dir, input: '' });
    // Last, so a store cut off halfway is made again rather than trusted.
    await fs.promises.writeFile(/* turbopackIgnore: true */ marker(dir), JSON.stringify({ format: FORMAT, kind: unit.kind }));
    return dir;
  });
}

async function storeInit(dir: string): Promise<void> {
  const parent = path.dirname(dir);
  // `init` makes GIT_DIR itself, so it can't run from inside it like every other call.
  const result = await runGit(['init', '-q', '--bare', '--template=', '--object-format=sha1', dir], {
    cwd: parent,
    env: { ...plainEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (result.code !== 0) throw new SnapshotError('git_failed', result.stderr.slice(0, 500));
  await fs.promises.chmod(/* turbopackIgnore: true */ dir, 0o700);
}

// ─── What a capture leaves out ────────────────────────────────

const looksSecret = localOnlyMatcher([]);

/** Patterns that stand beside the folder's own ignore files. */
function extraExcludes(unit: SnapshotUnit): string[] {
  // A repository says what's built and what's source. A plain folder has
  // nobody to say, so the usual output folders are left out there.
  const names = unit.kind === 'git' ? ['node_modules'] : [...HEAVY_DIRS].filter((name) => name !== '.git');
  return names.flatMap((name) => ['-x', `${name}/`]);
}

export interface Uncovered {
  has(file: string): boolean;
  reason(file: string): UncoveredReason | null;
  entries: ReadonlyMap<string, UncoveredReason>;
}

/** Whether a path, or a folder it's in, was left out. */
function uncoveredSet(entries: ReadonlyMap<string, UncoveredReason>): Uncovered {
  // One case for every name: on a disk that ignores case, `Build/x` was
  // covered by `build/`. Elsewhere this only ever makes Ri more careful.
  const folded = new Map([...entries].map(([file, reason]) => [file.toLowerCase(), reason]));
  const reason = (file: string) => {
    const name = file.toLowerCase();
    let found = folded.get(name) ?? folded.get(`${name}/`);
    for (let slash = name.lastIndexOf('/'); !found && slash > 0; slash = name.lastIndexOf('/', slash - 1)) found = folded.get(name.slice(0, slash + 1));
    return found ?? null;
  };
  return { entries, reason, has: (file) => reason(file) !== null };
}

const withoutPrefix = (prefix: string, file: string) => (prefix && file.startsWith(`${prefix}/`) ? file.slice(prefix.length + 1) : file);

function summarizeUncovered(entries: ReadonlyMap<string, UncoveredReason>, prefix: string): UncoveredSummary {
  const counts: UncoveredSummary['counts'] = {};
  const examples: UncoveredSummary['examples'] = [];
  for (const [file, reason] of entries) {
    counts[reason] = (counts[reason] ?? 0) + 1;
    if (reason !== 'ignored' && examples.length < 12) examples.push({ path: withoutPrefix(prefix, file).slice(0, 4096), reason });
  }
  return { counts, examples };
}

// ─── Taking a picture ─────────────────────────────────────────

/**
 * How Git should treat the folder's names and modes: as the person's
 * repository does, or else as its disk does. Case is always the disk's: told
 * otherwise, Git takes a file renamed only in its capitals for two files, and
 * removing one removes both.
 */
async function workConfig(unit: SnapshotUnit, signal?: AbortSignal): Promise<string[]> {
  const values = new Map<string, string>([
    ['core.filemode', String(process.platform !== 'win32')],
    ['core.symlinks', String(process.platform !== 'win32')],
    ['core.ignorecase', String(ignoresCase(unit.path))],
    ['core.precomposeunicode', String(process.platform === 'darwin')],
  ]);
  // Read as Git reads it for them, with their own global ignore file.
  const out = await readUserGit(unit.top, ['config', '-z', '--type=path', '--get-regexp', '^core\\.(filemode|symlinks|precomposeunicode|excludesfile)$'], signal);
  for (const line of zeroList(out ?? Buffer.alloc(0))) {
    const at = line.indexOf('\n');
    if (at > 0 && (unit.kind === 'git' || line.startsWith('core.excludesfile\n')) && !line.startsWith('core.ignorecase\n')) values.set(line.slice(0, at), line.slice(at + 1));
  }
  return [...values].flatMap(([name, value]) => ['-c', `${name}=${value}`]);
}

/** Whether the disk a folder is on takes `Name` and `name` for one file. */
export function ignoresCase(folder: string): boolean {
  const name = path.basename(folder);
  const flipped = name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase();
  if (flipped === name) return process.platform === 'darwin' || process.platform === 'win32';
  try {
    const other = fs.statSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ path.dirname(folder), flipped));
    const same = fs.statSync(/* turbopackIgnore: true */ folder);
    return other.ino === same.ino && other.dev === same.dev;
  } catch {
    return false;
  }
}

export async function gitPosition(unit: Pick<SnapshotUnit, 'kind' | 'top'>, signal?: AbortSignal): Promise<GitPosition | null> {
  if (unit.kind !== 'git') return null;
  const [head, branch] = await Promise.all([
    readUserGitText(unit.top, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'], signal),
    readUserGitText(unit.top, ['symbolic-ref', '-q', '--short', 'HEAD'], signal),
  ]);
  return { head: head || null, branch: branch || null };
}

/**
 * Copy the current commit's files into a new store in one pack. Hashing the
 * folder afterwards then finds nearly every file already stored, which is
 * what makes the first picture of a large repository affordable. It is only
 * a head start: a failure leaves the capture slower, not wrong. It stops at
 * `maxBytes`, so a folder that turns out too large was never copied.
 */
async function seed(unit: SnapshotUnit, gitDir: string, limits: SnapshotLimits, maxBytes: number, signal?: AbortSignal): Promise<void> {
  if (unit.kind !== 'git') return;
  // One at a time in a store, so what a cut-off copy leaves behind is known to be nobody else's.
  await withLock(`seed:${unit.store}`, 'exclusive', async () => {
    const packDir = path.join(/* turbopackIgnore: true */ gitDir, 'objects', 'pack');
    const tooBig = path.join(/* turbopackIgnore: true */ gitDir, 'ri-not-seeded');
    const packs = await fs.promises.readdir(/* turbopackIgnore: true */ packDir).catch(() => []);
    if (packs.length > 0 || fs.existsSync(/* turbopackIgnore: true */ tooBig)) return;
    const spec = unit.prefix ? `HEAD:${unit.prefix}` : 'HEAD^{tree}';
    const tree = await readUserGitText(unit.top, ['rev-parse', '-q', '--verify', spec], signal);
    if (!tree) return;
    const answer = await seedPack({ top: unit.top, tree, gitDir, maxBlobBytes: limits.fileBytes, maxBytes, signal });
    if (answer === 'done') return;
    // Git keeps the half it had. And one that didn't fit isn't tried again before every message.
    for (const name of await fs.promises.readdir(/* turbopackIgnore: true */ packDir).catch(() => [])) {
      if (name.startsWith('tmp_')) await fs.promises.rm(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ packDir, name), { force: true });
    }
    if (answer === 'too_large') await fs.promises.writeFile(/* turbopackIgnore: true */ tooBig, '');
  });
}

interface Listed {
  /** Not in the index yet. */
  fresh: boolean;
  /** The person's repository tracks it, so its name never makes it a secret to leave out. */
  tracked: boolean;
}

/** lstat many paths without holding the thread or opening thousands at once. */
async function lstatAll(top: string, files: readonly string[], signal?: AbortSignal): Promise<Map<string, fs.Stats | string>> {
  const found = new Map<string, fs.Stats | string>();
  let next = 0;
  const work = async () => {
    while (next < files.length) {
      if (signal?.aborted) throw new SnapshotError('timed_out');
      const file = files[next++]!;
      try {
        found.set(file, await fs.promises.lstat(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ top, file)));
      } catch (error) {
        found.set(file, (error as NodeJS.ErrnoException).code ?? 'EIO');
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(32, files.length) }, work));
  return found;
}

/** Which of these the person's repository tracks. */
async function trackedBy(unit: SnapshotUnit, files: readonly string[], signal?: AbortSignal): Promise<Set<string>> {
  const tracked = new Set<string>();
  if (unit.kind !== 'git') return tracked;
  for (let i = 0; i < files.length; i += 200) {
    for (const file of zeroList((await readUserGit(unit.top, ['ls-files', '-z', '--', ...files.slice(i, i + 200)], signal)) ?? Buffer.alloc(0))) tracked.add(file);
  }
  return tracked;
}

export interface CaptureOptions {
  /** The ref that publishes it. */
  ref: string;
  when: TakenSnapshot['when'];
  signal?: AbortSignal;
  /** Reach the disk before returning. */
  durable?: boolean;
  limits?: Partial<SnapshotLimits>;
}

const REF = /^refs\/ri\/(turns|restores)\/[A-Za-z0-9-]{1,64}\/[0-9a-f]{16}\/[a-z]{1,16}$/;

/** Take one picture of a folder. Rejects with a `SnapshotError` and publishes nothing when it can't. */
export async function captureUnit(unit: SnapshotUnit, options: CaptureOptions): Promise<TakenSnapshot> {
  if (!REF.test(options.ref)) throw new Error('Not a snapshot ref.');
  return withLock(`unit:${unit.unit}`, 'exclusive', () => withLock(`store:${unit.store}`, 'shared', async () => {
    try {
      return await capture(unit, options);
    } catch (error) {
      if (!(error instanceof SnapshotError) || error.reason !== 'git_failed' || !BROKEN_INDEX.test(error.message)) throw error;
      // The index is only a head start. One that a stop left damaged, or
      // naming content that was cleaned up since, is made again from the folder.
      await fs.promises.rm(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ storeDir(unit.store), 'ri-index', unit.unit), { force: true });
      return capture(unit, options);
    }
  }));
}

/** Give a picture that's already kept another name, so it lasts as long as either. */
export const keepAlso = (store: string, id: string, ref: string) => withLock(`store:${store}`, 'shared', async () => {
  if (!REF.test(ref)) throw new Error('Not a snapshot ref.');
  await storeGitOk(['update-ref', ref, id], { gitDir: storeDir(store) });
});

/** What Git says about an index it can't read, or one naming objects that aren't there. */
const BROKEN_INDEX = /invalid object|error building trees|cache entry has null|index file (corrupt|smaller)|bad (index file )?(signature|version|sha1)|unable to read (tree|sha1|[0-9a-f]{40})/i;

const identityOf = async (folder: string) => {
  const stat = await fs.promises.stat(/* turbopackIgnore: true */ folder);
  return `${stat.dev}:${stat.ino}`;
};

async function capture(unit: SnapshotUnit, options: CaptureOptions): Promise<TakenSnapshot> {
  const { signal } = options;
  const limits = { ...SNAPSHOT_LIMITS, ...options.limits };
  const missing = () => { throw new SnapshotError('folder_missing'); };
  const identity = await identityOf(unit.path).catch(missing);
  const gitDir = await openStore(unit);
  const free = await freeBytes(gitDir);
  if (free < limits.freeBytes) throw new SnapshotError('low_disk');
  const indexFile = path.join(/* turbopackIgnore: true */ gitDir, 'ri-index', unit.unit);
  // This process is the store's only owner and holds this folder's lock, so a
  // lock file here is left over from a Git command that was cut off.
  await fs.promises.rm(/* turbopackIgnore: true */ `${indexFile}.lock`, { force: true });
  const [position, config] = await Promise.all([gitPosition(unit, signal), workConfig(unit, signal)]);
  if (!fs.existsSync(/* turbopackIgnore: true */ indexFile)) await seed(unit, gitDir, limits, Math.min(limits.newBytes, free - limits.freeBytes), signal);

  const call: StoreCall = { gitDir, work: { top: unit.top, indexFile, config }, signal, durable: options.durable };
  const here = unit.prefix ? ['--', unit.prefix] : [];
  const infoExclude = unit.commonDir ? path.join(/* turbopackIgnore: true */ unit.commonDir, 'info', 'exclude') : null;
  const excludes = [
    '--exclude-standard',
    ...(infoExclude && fs.existsSync(/* turbopackIgnore: true */ infoExclude) ? [`--exclude-from=${infoExclude}`] : []),
    ...extraExcludes(unit),
  ];

  const uncovered = new Map<string, UncoveredReason>();
  const unreadable = new Set<string>();
  const closed = new Set<string>();
  const forced = await followIgnores(unit, call, excludes, here);
  let pending: string[] = [];
  let retries = 0;
  for (let pass = 0; ; pass++) {
    // Stat information only: a file touched but not changed stops being read again.
    await storeGit(['update-index', '-q', '--refresh'], call);
    const listed = new Map<string, Listed>();
    if (pass === 0) for (const file of forced) listed.set(file, { fresh: true, tracked: true });
    const { stdout, stderr } = await storeGitOutput(['ls-files', '-z', '-t', '-o', '-m', '-d', ...excludes, ...here], call);
    // Git leaves out a folder it can't open and only mentions it. Nothing
    // says what's in there, which isn't the same as nothing being there.
    for (const [, folder] of stderr.matchAll(/^warning: could not open directory '(.+?)\/?': /gm)) closed.add(`${folder}/`);
    for (const entry of zeroList(stdout)) {
      const file = entry.slice(2);
      const fresh = entry.startsWith('? ');
      listed.set(file, { fresh: fresh && (listed.get(file)?.fresh ?? true), tracked: listed.get(file)?.tracked ?? false });
    }
    uncovered.clear();
    const { add, remove, bytes } = await classify(unit, listed, { limits, uncovered, unreadable, signal });
    if (add.length === 0 && remove.length === 0) { pending = []; break; }
    if (add.length > limits.files) throw new SnapshotError('too_many_files');
    if (bytes > limits.newBytes) throw new SnapshotError('too_large');
    if (free - bytes < limits.freeBytes) throw new SnapshotError('low_disk');
    pending = [...add, ...remove];
    // Something in the folder is being written faster than it can be read.
    // The rest is still a picture. These paths are marked as not to be relied on.
    if (pass >= 3 + retries) break;
    if (remove.length > 0) await storeGitOk(['update-index', '-z', '--force-remove', '--stdin'], { ...call, input: `${remove.join('\0')}\0` });
    if (add.length > 0) {
      const added = await storeGit(['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], { ...call, input: `${add.join('\0')}\0` });
      if (added.code !== 0) {
        const file = /^fatal: Unable to process path (.+)$/m.exec(added.stderr)?.[1];
        if (!file || retries >= 25) throw new SnapshotError(/permission denied/i.test(added.stderr) ? 'no_permission' : 'git_failed', added.stderr.slice(0, 500));
        if (/permission denied/i.test(added.stderr)) unreadable.add(file);
        retries++;
      }
    }
  }
  for (const file of pending) uncovered.set(file, 'changing');
  for (const folder of closed) uncovered.set(folder, 'unreadable');
  const ignored = zeroList(await storeGitOk(['ls-files', '-z', '-o', '-i', '--directory', ...excludes, ...here], call)).sort();
  ignored.forEach((file, i) => {
    // A folder Git ignores comes alone. One with nothing but ignored files in
    // it, like a `.DS_Store`, comes with them, and isn't left out itself.
    if (uncovered.has(file) || (file.endsWith('/') && ignored[i + 1]?.startsWith(file))) return;
    uncovered.set(file, 'ignored');
  });

  const files = (await storeGitOk(['write-tree'], call)).toString('utf8').trim();
  const manifest: Manifest = { format: FORMAT, kind: unit.kind, prefix: unit.prefix, git: position, modes: config.includes('core.filemode=true') };
  const listing = [...uncovered].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([file, reason]) => `${reason} ${file}`).join('\0');
  const store = { gitDir, signal, durable: options.durable };
  const [uncoveredId, manifestId] = await Promise.all([listing, JSON.stringify(manifest)].map(async (input) =>
    (await storeGitOk(['hash-object', '-w', '--stdin'], { ...store, input })).toString('utf8').trim()));
  const id = (await storeGitOk(['mktree', '-z'], {
    ...store,
    input: `040000 tree ${files}\tfiles\x00100644 blob ${manifestId}\tmanifest.json\x00100644 blob ${uncoveredId}\tuncovered\0`,
  })).toString('utf8').trim();
  // Another folder standing where this one was would make this a picture of
  // the wrong thing.
  if ((await identityOf(unit.path).catch(missing)) !== identity) throw new SnapshotError('folder_changed');
  // The index's own ref keeps its files from being cleaned up between captures.
  await storeGitOk(['update-ref', '--stdin'], { ...store, input: `update refs/ri/index/${unit.unit} ${files}\nupdate ${options.ref} ${id}\n` });
  return { status: 'taken', id, when: options.when, at: new Date().toISOString(), git: position, uncovered: summarizeUncovered(uncovered, unit.prefix) };
}

/**
 * Bring the index in line with what's ignored now, since it would go on
 * following any file it has. One that's ignored since the last picture, or
 * that looks like a secret, is let go of, unless the person's repository
 * tracks it. Answers with the ones it does track and the store hasn't seen.
 */
async function followIgnores(unit: SnapshotUnit, call: StoreCall, excludes: string[], here: string[]): Promise<string[]> {
  const matching = ['ls-files', '-z', '-c', '-i', ...excludes, ...ALWAYS_LOCAL.flatMap((name) => ['-x', name]), ...here];
  const [theirs, ours] = await Promise.all([
    unit.kind === 'git' ? readUserGit(unit.top, matching, call.signal) : Buffer.alloc(0),
    storeGitOk(matching, call),
  ]);
  // Without an answer from their repository, what it tracks is unknown and nothing changes.
  if (!theirs) return [];
  const [tracked, known] = [theirs, ours].map((list) => new Set(zeroList(list))) as [Set<string>, Set<string>];
  const gone = [...known].filter((file) => !tracked.has(file));
  if (gone.length > 0) await storeGitOk(['update-index', '-z', '--force-remove', '--stdin'], { ...call, input: `${gone.join('\0')}\0` });
  return [...tracked].filter((file) => !known.has(file));
}

/** Sort what Git listed into what to store, what to drop and what stays out, with the reason. */
async function classify(
  unit: SnapshotUnit,
  listed: ReadonlyMap<string, Listed>,
  { limits, uncovered, unreadable, signal }: { limits: SnapshotLimits; uncovered: Map<string, UncoveredReason>; unreadable: ReadonlySet<string>; signal?: AbortSignal },
): Promise<{ add: string[]; remove: string[]; bytes: number }> {
  const files: string[] = [];
  for (const file of listed.keys()) {
    // Git lists a repository inside the folder as a folder, and never what's in it.
    if (file.endsWith('/')) uncovered.set(file, 'nested_repository');
    // A name that isn't text can't be passed back to Git or shown.
    else if (file.includes('\uFFFD')) uncovered.set(file, 'unsupported_name');
    else files.push(file);
  }
  if (files.length > limits.files) throw new SnapshotError('too_many_files');
  const stats = await lstatAll(unit.top, files, signal);
  // A folder that became a link: what's behind it belongs somewhere else.
  const parents = new Set(files.flatMap((file) => file.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))));
  const links = [...await lstatAll(unit.top, [...parents], signal)].flatMap(([folder, stat]) => (typeof stat !== 'string' && stat.isSymbolicLink() ? [`${folder}/`] : []));
  const maybeSecret = files.filter((file) => listed.get(file)!.fresh && !listed.get(file)!.tracked && looksSecret(file));
  const tracked = maybeSecret.length > 0 ? await trackedBy(unit, maybeSecret, signal) : new Set<string>();
  const secret = new Set(maybeSecret.filter((file) => !tracked.has(file)));
  const add: string[] = [];
  const remove: string[] = [];
  let bytes = 0;
  for (const file of files) {
    const { fresh } = listed.get(file)!;
    const stat = stats.get(file)!;
    const leaveOut = (reason: UncoveredReason) => {
      uncovered.set(file, reason);
      if (!fresh) remove.push(file);
    };
    if (links.length > 0 && links.some((folder) => file.startsWith(folder))) { if (!fresh) remove.push(file); }
    else if (typeof stat === 'string') {
      if (stat === 'ENOENT' || stat === 'ENOTDIR') { if (!fresh) remove.push(file); }
      else leaveOut('unreadable');
    } else if (stat.isDirectory()) { if (!fresh) remove.push(file); }
    else if (unreadable.has(file)) leaveOut('unreadable');
    else if (secret.has(file)) leaveOut('secret');
    else if (stat.isSymbolicLink()) add.push(file);
    else if (!stat.isFile()) leaveOut('special');
    else if (stat.size > limits.fileBytes) leaveOut('too_large');
    else {
      add.push(file);
      bytes += stat.size;
    }
  }
  return { add, remove, bytes };
}

export async function freeBytes(dir: string): Promise<number> {
  try {
    const stat = await fs.promises.statfs(/* turbopackIgnore: true */ dir);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

// ─── Reading one back ─────────────────────────────────────────

interface Manifest {
  format: number;
  kind: SnapshotUnit['kind'];
  /** The captured folder within the paths' starting point. */
  prefix: string;
  git: GitPosition | null;
  /** The disk keeps the executable bit, so a difference in it means something. */
  modes: boolean;
}

export interface OpenedSnapshot {
  id: string;
  manifest: Manifest;
  uncovered: Uncovered;
}

/** Open a snapshot kept here. Rejects with `SnapshotGoneError` when it isn't, or isn't whole. */
export async function openSnapshot(store: string, id: string): Promise<OpenedSnapshot> {
  if (!/^[0-9a-f]{40}$/.test(id) || !storeExists(store)) throw new SnapshotGoneError();
  const gitDir = storeDir(store);
  const [manifestBytes, listing] = await Promise.all(['manifest.json', 'uncovered'].map((name) => storeGit(['cat-file', 'blob', `${id}:${name}`], { gitDir })));
  if (manifestBytes!.code !== 0 || listing!.code !== 0) throw new SnapshotGoneError();
  const manifest = JSON.parse(manifestBytes!.stdout.toString('utf8')) as Manifest;
  if (manifest.format !== FORMAT) throw new SnapshotGoneError('That snapshot was made by a different version of Ri.');
  const entries = new Map<string, UncoveredReason>();
  for (const line of zeroList(listing!.stdout)) {
    const at = line.indexOf(' ');
    const reason = line.slice(0, at) as UncoveredReason;
    if (UNCOVERED_REASONS.includes(reason)) entries.set(line.slice(at + 1), reason);
  }
  return { id, manifest, uncovered: uncoveredSet(entries) };
}

/** One path's content: its blob and mode. Null when it isn't there. */
export interface FileState {
  id: string;
  mode: '100644' | '100755' | '120000';
}
export interface RawChange {
  /** Relative to the store's starting point, not to the captured folder. */
  path: string;
  before: FileState | null;
  after: FileState | null;
}

const NOTHING = /^0+$/;
const stateOf = (mode: string, id: string): FileState | null =>
  NOTHING.test(id) ? null : { id, mode: mode === '100755' || mode === '120000' ? mode : '100644' };

/** Every path that differs, with no guess about renames: what a restore works from. */
export async function rawChanges(store: string, beforeId: string, afterId: string, within = ''): Promise<RawChange[]> {
  if (beforeId === afterId) return [];
  const out = await storeGit(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', `${beforeId}:files`, `${afterId}:files`, ...(within ? ['--', within] : [])], { gitDir: storeDir(store) });
  if (out.code !== 0) throw new SnapshotGoneError();
  const tokens = zeroList(out.stdout);
  const changes: RawChange[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const [oldMode, newMode, oldId, newId] = tokens[i]!.slice(1).split(' ') as [string, string, string, string];
    changes.push({ path: tokens[i + 1]!, before: stateOf(oldMode, oldId), after: stateOf(newMode, newId) });
  }
  return changes;
}

/** Which files Git takes for moved ones between two pictures, edited on the way or not. */
export async function movesIn(store: string, beforeId: string, afterId: string): Promise<Array<{ from: string; to: string }>> {
  const out = await storeGit(['diff-tree', '-r', '-z', '-M', '--diff-filter=R', '--name-status', `${beforeId}:files`, `${afterId}:files`], { gitDir: storeDir(store) });
  if (out.code !== 0) throw new SnapshotGoneError();
  const tokens = zeroList(out.stdout);
  return Array.from({ length: Math.floor(tokens.length / 3) }, (_, i) => ({ from: tokens[i * 3 + 1]!, to: tokens[i * 3 + 2]! }));
}

/** The state of these paths in one snapshot. A path that isn't there isn't in the answer. */
export async function filesIn(store: string, id: string, files: readonly string[]): Promise<Map<string, FileState>> {
  const found = new Map<string, FileState>();
  for (let i = 0; i < files.length; i += 500) await listTree(store, [`${id}:files`, '--', ...files.slice(i, i + 500)], found);
  return found;
}

/** Every file a snapshot has in one folder. */
export const filesUnder = (store: string, id: string, folder: string) =>
  listTree(store, ['-r', `${id}:files`, ...(folder ? ['--', folder] : [])], new Map());

async function listTree(store: string, args: string[], found: Map<string, FileState>): Promise<Map<string, FileState>> {
  const out = await storeGit(['ls-tree', '-z', '--full-tree', ...args], { gitDir: storeDir(store) });
  if (out.code !== 0) throw new SnapshotGoneError();
  for (const line of zeroList(out.stdout)) {
    const tab = line.indexOf('\t');
    const [mode, type, blob] = line.slice(0, tab).split(' ') as [string, string, string];
    if (type === 'blob') found.set(line.slice(tab + 1), stateOf(mode, blob)!);
  }
  return found;
}

/** Which of these folders a snapshot has files in. */
export async function foldersIn(store: string, id: string, folders: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < folders.length; i += 500) {
    const out = await storeGit(['ls-tree', '-z', '-d', '--name-only', '--full-tree', `${id}:files`, '--', ...folders.slice(i, i + 500)], { gitDir: storeDir(store) });
    if (out.code !== 0) throw new SnapshotGoneError();
    for (const folder of zeroList(out.stdout)) found.add(folder);
  }
  return found;
}

/** Reads files' exact bytes out of a store, each checked against the hash that names it. One at a time. */
export interface BlobReader {
  read(id: string): Promise<Buffer>;
  close(): void;
}

/**
 * One Git process answers every read, since starting one per file is most of
 * what a restore of many small files would spend its time on.
 */
export function openBlobs(store: string, maxBytes = SNAPSHOT_LIMITS.fileBytes + 1024): BlobReader {
  let child: ReturnType<typeof startReader> | null = null;
  const startReader = () => {
    const started = spawn('git', ['-c', 'core.hooksPath=/dev/null', 'cat-file', '--batch'], {
      cwd: storeDir(store), stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...plainEnv(), GIT_DIR: storeDir(store), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
    started.stdin.on('error', () => {});
    return started;
  };
  const close = () => {
    child?.kill('SIGKILL');
    child = null;
  };
  const answer = (id: string) => new Promise<Buffer>((resolve, reject) => {
    const git = (child ??= startReader());
    const parts: Buffer[] = [];
    let have = 0;
    /** Bytes of the whole answer: its first line, the content and a newline. Known once that line is in. */
    let need: number | null = null;
    let from = 0;
    const settle = (act: () => void) => {
      git.stdout.off('data', onData);
      git.off('close', onGone);
      git.off('error', onGone);
      act();
    };
    const onGone = () => settle(() => {
      if (child === git) child = null;
      reject(new SnapshotGoneError(DAMAGED));
    });
    const onData = (chunk: Buffer) => {
      parts.push(chunk);
      have += chunk.length;
      if (need === null) {
        const start = Buffer.concat(parts);
        const line = start.indexOf(10);
        if (line < 0) return;
        const size = /^[0-9a-f]{40} blob (\d+)$/.exec(start.toString('latin1', 0, line))?.[1];
        // Missing, or more than a picture ever holds. What follows isn't read, so neither is the next from this one.
        if (size === undefined || Number(size) > maxBytes) return settle(() => { close(); reject(new SnapshotGoneError(DAMAGED)); });
        from = line + 1;
        need = from + Number(size) + 1;
      }
      if (have >= need) settle(() => resolve(Buffer.concat(parts).subarray(from, need! - 1)));
    };
    git.stdout.on('data', onData);
    git.once('close', onGone);
    git.once('error', onGone);
    git.stdin.write(`${id}\n`);
  });
  return {
    close,
    async read(id) {
      if (!/^[0-9a-f]{40}$/.test(id)) throw new SnapshotGoneError();
      const bytes = await answer(id);
      if (blobId(bytes) !== id) throw new SnapshotGoneError(DAMAGED);
      return bytes;
    },
  };
}
const DAMAGED = 'The saved copy of a file is damaged or gone.';

/** The hash Git gives this content. */
export function blobId(bytes: Buffer): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

/** What is on disk at a path now. `other` is something a snapshot never holds, such as a folder, or a file over `maxBytes`. */
export async function fileOnDisk(file: string, maxBytes = Number.POSITIVE_INFINITY): Promise<FileState | null | 'other'> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(/* turbopackIgnore: true */ file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
  if (stat.isSymbolicLink()) return { id: blobId(await fs.promises.readlink(/* turbopackIgnore: true */ file, { encoding: 'buffer' })), mode: '120000' };
  if (!stat.isFile() || stat.size > maxBytes) return 'other';
  const bytes = await fs.promises.readFile(/* turbopackIgnore: true */ file);
  return { id: blobId(bytes), mode: process.platform !== 'win32' && stat.mode & 0o100 ? '100755' : '100644' };
}

// ─── Comparing two for people ─────────────────────────────────

/** The changed files between two snapshots, with renames found and lines counted when there aren't too many. */
export async function describeChanges(store: string, beforeId: string, afterId: string): Promise<{ files: ChangedFile[]; uncounted: boolean }> {
  const [before, after] = await Promise.all([openSnapshot(store, beforeId), openSnapshot(store, afterId)]);
  if (beforeId === afterId) return { files: [], uncounted: false };
  // Ignored during the turn, or taken out of Git and looking like a secret:
  // it's only out of the picture, which the turn says for all of them at once.
  const outOfSight = (file: string) => ['ignored', 'secret'].includes(after.uncovered.reason(file) ?? '');
  const raw = (await rawChanges(store, beforeId, afterId)).filter((change) => change.after || !outOfSight(change.path));
  const prefix = after.manifest.prefix;
  const uncounted = raw.length > COUNTED_FILES;
  const files: ChangedFile[] = [];
  if (uncounted) {
    for (const change of raw) {
      files.push({ path: change.path, status: !change.before ? 'added' : !change.after ? 'deleted' : 'modified', additions: 0, deletions: 0, binary: false });
    }
  } else if (raw.length > 0) {
    const out = await storeGit(['diff-tree', '-r', '-z', '-M', '--raw', '--numstat', '--no-abbrev', '--no-ext-diff', '--no-textconv', `${beforeId}:files`, `${afterId}:files`], { gitDir: storeDir(store) });
    if (out.code !== 0) throw new SnapshotGoneError();
    files.push(...parseCounted(out.stdout).filter((file) => file.status !== 'deleted' || !outOfSight(file.path)));
  }
  return {
    uncounted,
    files: files.map((file) => {
      const coverage = (file.status === 'added' || file.status === 'modified') && before.uncovered.has(file.path)
        ? { coverage: 'not_covered_before' as const }
        : (file.status === 'deleted' || file.status === 'modified') && after.uncovered.has(file.path)
          ? { coverage: 'not_covered_after' as const }
          : {};
      return {
        ...file,
        path: withoutPrefix(prefix, file.path),
        ...(file.oldPath ? { oldPath: withoutPrefix(prefix, file.oldPath) } : {}),
        ...coverage,
      };
    }),
  };
}

/** One of the files `describeChanges` lists, line by line, by the names it has there. */
export async function describeFile(store: string, beforeId: string, afterId: string, file: string, oldFile = file): Promise<FileDiff> {
  const { manifest: { prefix } } = await openSnapshot(store, afterId);
  const [from, to] = [oldFile, file].map((name) => (prefix ? `${prefix}/${name}` : name)) as [string, string];
  const [before, after] = await Promise.all([filesIn(store, beforeId, [from]), filesIn(store, afterId, [to])]);
  return diffBlobs(store, before.get(from)?.id ?? null, after.get(to)?.id ?? null);
}

/** `--raw --numstat -z`: every raw record first, then every count. */
function parseCounted(out: Buffer): ChangedFile[] {
  const tokens = out.toString('utf8').split('\0');
  const files: ChangedFile[] = [];
  const byPath = new Map<string, ChangedFile>();
  let i = 0;
  while (tokens[i]?.startsWith(':')) {
    const letter = tokens[i]!.split(' ')[4]?.[0];
    const first = tokens[i + 1]!;
    const renamed = letter === 'R' || letter === 'C';
    const file: ChangedFile = {
      path: renamed ? tokens[i + 2]! : first,
      ...(renamed ? { oldPath: first } : {}),
      status: renamed ? 'renamed' : letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified',
      additions: 0, deletions: 0, binary: false,
    };
    files.push(file);
    byPath.set(file.path, file);
    i += renamed ? 3 : 2;
  }
  while (i < tokens.length && tokens[i]) {
    const [added, removed, name] = tokens[i]!.split('\t') as [string, string, string];
    const target = name ? byPath.get(name) : byPath.get(tokens[i + 2]!);
    if (target) {
      if (added === '-') target.binary = true;
      else Object.assign(target, { additions: Number(added), deletions: Number(removed) });
    }
    i += name ? 1 : 3;
  }
  return files;
}

export async function summarizeChange(store: string, beforeId: string, afterId: string): Promise<ChangeSummary> {
  const { files, uncounted } = await describeChanges(store, beforeId, afterId);
  return {
    files: files.length,
    additions: files.reduce((n, file) => n + file.additions, 0),
    deletions: files.reduce((n, file) => n + file.deletions, 0),
    uncounted,
    first: files.slice(0, REPORTED_FILES),
  };
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: Array<{ kind: 'add' | 'del' | 'ctx'; text: string }>;
}
export interface FileDiff {
  hunks: DiffHunk[];
  binary: boolean;
  /** The file or its difference is longer than Ri shows. */
  truncated: boolean;
}

export const DIFF_LIMITS = { fileBytes: 2 * 1024 * 1024, lines: 4_000 };

/** The line-by-line difference between two contents, or between one and nothing. */
export async function diffBlobs(store: string, before: string | null, after: string | null): Promise<FileDiff> {
  const gitDir = storeDir(store);
  const ids = [before ?? EMPTY_BLOB, after ?? EMPTY_BLOB];
  const sizes = await storeGit(['cat-file', '--batch-check=%(objecttype) %(objectsize)'], { gitDir, input: `${ids.join('\n')}\n` });
  const lines = sizes.stdout.toString('utf8').trim().split('\n');
  if (sizes.code !== 0 || lines.length !== 2 || lines.some((line) => !line.startsWith('blob '))) throw new SnapshotGoneError();
  if (lines.some((line) => Number(line.split(' ')[1]) > DIFF_LIMITS.fileBytes)) return { hunks: [], binary: false, truncated: true };
  const out = await storeGitOk(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U3', ids[0]!, ids[1]!], { gitDir });
  return parseHunks(out.toString('utf8'));
}

export function parseHunks(text: string): FileDiff {
  const result: FileDiff = { hunks: [], binary: false, truncated: false };
  let hunk: DiffHunk | null = null;
  let left = 0;
  let count = 0;
  for (const line of text.split('\n')) {
    if (left <= 0) {
      const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (at) {
        hunk = { oldStart: Number(at[1]), oldLines: Number(at[2] ?? 1), newStart: Number(at[3]), newLines: Number(at[4] ?? 1), lines: [] };
        left = hunk.oldLines + hunk.newLines;
        result.hunks.push(hunk);
      } else if (line.startsWith('Binary files ')) result.binary = true;
      continue;
    }
    const kind = line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : line[0] === ' ' ? 'ctx' : null;
    if (!kind) continue;
    left -= kind === 'ctx' ? 2 : 1;
    if (++count > DIFF_LIMITS.lines) {
      result.truncated = true;
      break;
    }
    hunk!.lines.push({ kind, text: line.slice(1) });
  }
  return result;
}
