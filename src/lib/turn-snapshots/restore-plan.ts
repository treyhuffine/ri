/**
 * Working out what restoring to before a turn would do, and whether it can
 * (docs/turn-changes-and-restore.md, "Plan"). Writes nothing in the folder.
 *
 * Every decision is made per file, by content: a file goes back only when it
 * holds exactly what this chat's work left in it, and is deleted only when
 * the picture before the turn shows it wasn't there.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SnapshotGoneError } from './errors';
import { readUserGit, readUserGitText, zeroList } from './git';
import { readJournal, type Entry } from './restore-journal';
import { SHOWN_FILES, type ConflictReason, type PlanConflict, type PlanRoot, type RestoreBlocker, type RestorePlan, type RestoreRequest, type RestoreStep, type RootProblem } from './restore-types';
import { canonicalPath, resolveUnits, type SnapshotUnit } from './roots';
import { captureUnit, filesIn, ignoresCase, namesIn, openSnapshot, rawChanges, type FileState, type OpenedSnapshot } from './store';
import type { GitPosition } from './types';

/** More than this and it isn't one turn's edits any more. */
export const MAX_RESTORE_FILES = 5_000;

/** One folder's part of the plan, with everything the restore needs and nothing cut short. */
export interface WorkingRoot {
  place: Pick<PlanRoot, 'unit' | 'store' | 'path' | 'label' | 'kind'>;
  problem: RootProblem | null;
  unit: SnapshotUnit | null;
  /** The picture before the first of the chat's changes here, which says which folders belong. */
  target: string | null;
  /** The folder as it is now, already taken and kept: what a restore can go back to. */
  current: { id: string; git: GitPosition | null; modes: boolean } | null;
  entries: Entry[];
  conflicts: PlanConflict[];
  kept: string[];
  lost: string[];
  commitsStay: boolean;
}

export function sameState(a: FileState | null, b: FileState | null, modes: boolean): boolean {
  if (!a || !b) return a === b;
  return a.id === b.id && (a.mode === b.mode || (!modes && a.mode !== '120000' && b.mode !== '120000'));
}

/** The folders a request touches, canonical, whether or not they're there. */
export function requestPaths(request: RestoreRequest): string[] {
  return [...new Set(request.steps.flatMap((step) => step.roots.map((root) => canonicalPath(root.path))))];
}

type StepRoot = RestoreStep['roots'][number];
interface LoadedStep {
  before: OpenedSnapshot;
  /** By path from `top`. */
  changes: Map<string, { before: FileState | null; after: FileState | null; reason?: ConflictReason }>;
}

async function load(step: RestoreStep, root: StepRoot): Promise<LoadedStep> {
  const before = await openSnapshot(root.store, root.before!);
  if (step.kind === 'restore') {
    // Only what the restore itself wrote. Its pictures also hold whatever
    // anybody else did to the folder in the meantime.
    const journal = readJournal(step.id)?.roots.find((each) => each.unit.unit === root.unit);
    if (!journal) throw new SnapshotGoneError();
    const stayed = new Set(journal.stayed);
    const changes = new Map(journal.entries.filter((entry) => !stayed.has(entry.path)).map((entry) => [entry.path, { before: entry.from, after: entry.to }]));
    if (ignoresCase(root.path)) await joinNames(root, changes);
    return { before, changes };
  }
  const [after, changes] = await Promise.all([openSnapshot(root.store, root.after!), rawChanges(root.store, root.before!, root.after!)]);
  const theirs = await changedByOthers(step, folderAbove(root.path, before.manifest.prefix));
  return {
    before,
    changes: new Map(changes.map(({ path: file, ...change }) => {
      const reason = before.uncovered.has(file) ? 'not_covered_before' as const : after.uncovered.has(file) ? 'not_covered_after' as const
        : theirs === 'unknown' || theirs.has(file) ? 'other_chat' as const : undefined;
      return [file, { ...change, ...(reason ? { reason } : {}) }];
    })),
  };
}

/**
 * On a disk that ignores case, a restore that removed `A.ts` and brought
 * `a.ts` back changed one file, and pictures of it since have one name.
 */
async function joinNames(root: StepRoot, changes: Map<string, { before: FileState | null; after: FileState | null }>): Promise<void> {
  const names = Map.groupBy(changes.keys(), (file) => file.toLowerCase());
  const twins = [...names.values()].filter((group) => group.length > 1);
  if (twins.length === 0) return;
  const pictured = await filesIn(root.store, root.after!, twins.flat());
  for (const group of twins) {
    const states = group.map((file) => changes.get(file)!);
    for (const file of group) changes.delete(file);
    changes.set(group.find((file) => pictured.has(file)) ?? group[0]!, {
      before: states.find((each) => each.before)?.before ?? null, after: states.find((each) => each.after)?.after ?? null,
    });
  }
}

/** Where paths start from, given a captured folder and its place within that. */
const folderAbove = (folder: string, prefix: string) => (prefix ? path.resolve(/* turbopackIgnore: true */ folder, ...prefix.split('/').map(() => '..')) : folder);

/** Files that also changed while another chat was at work here, from `top`, or that there's no telling. */
async function changedByOthers(step: RestoreStep, top: string): Promise<Set<string> | 'unknown'> {
  const files = new Set<string>();
  for (const other of step.others ?? []) {
    if (!other.before || !other.after) return 'unknown';
    try {
      const { manifest } = await openSnapshot(other.store, other.after);
      const theirTop = folderAbove(other.path, manifest.prefix);
      for (const change of await rawChanges(other.store, other.before, other.after)) {
        files.add(theirTop === top ? change.path : path.relative(top, path.join(/* turbopackIgnore: true */ theirTop, change.path)).split(path.sep).join('/'));
      }
    } catch (error) {
      if (error instanceof SnapshotGoneError) return 'unknown';
      throw error;
    }
  }
  return files;
}

async function planRoot(request: RestoreRequest, unitKey: string, options: { durable?: boolean }): Promise<{ root: WorkingRoot; unknown: Set<string> }> {
  const steps = request.steps.map((step) => ({ step, root: step.roots.find((root) => root.unit === unitKey) }));
  const found = steps.find((each) => each.root)!.root!;
  const place = { unit: found.unit, store: found.store, path: found.path, label: found.label, kind: found.kind };
  const root: WorkingRoot = { place, problem: null, unit: null, target: null, current: null, entries: [], conflicts: [], kept: [], lost: [], commitsStay: false };
  const unknown = new Set<string>();
  const stop = (problem: RootProblem) => ({ root: { ...root, problem }, unknown });

  const first = steps[0]!.root;
  if (first && (!first.before || !first.after)) return stop('no_pictures');
  const loaded: Array<{ root: StepRoot; step: LoadedStep }> = [];
  for (const { step, root: here } of steps) {
    if (!here) continue;
    if (!here.before || !here.after) { unknown.add(step.id); continue; }
    try {
      loaded.push({ root: here, step: await load(step, here) });
    } catch (error) {
      if (!(error instanceof SnapshotGoneError)) throw error;
      if (here === first) return stop('pictures_gone');
      unknown.add(step.id);
    }
  }
  if (loaded.length === 0) return { root, unknown };
  root.target = loaded[0]!.root.before;

  const { units: [unit], refused } = await resolveUnits([{ path: found.path, label: found.label }]);
  if (!unit) return stop(refused[0]?.reason === 'folder_missing' ? 'folder_missing' : 'cannot_picture');
  if (unit.unit !== found.unit || unit.store !== found.store) return stop('folder_replaced');
  root.unit = unit;
  if (unit.kind === 'git') {
    const problem = await unfinishedOperation(unit);
    if (problem) return stop('unfinished_operation');
  }
  let now: OpenedSnapshot;
  try {
    const taken = await captureUnit(unit, { ref: `refs/ri/restores/${request.id}/${unit.unit}/before`, when: 'before_turn', durable: options.durable });
    now = await openSnapshot(unit.store, taken.id);
  } catch (error) {
    console.warn('[turn-snapshots] a restore couldn\'t picture its folder:', error);
    return stop('cannot_picture');
  }
  root.current = { id: now.id, git: now.manifest.git, modes: now.manifest.modes };
  if (unit.kind === 'git') {
    const problem = await positionProblem(unit, loaded.map((each) => each.root), now.manifest.git);
    if (problem) return stop(problem);
    root.commitsStay = loaded[0]!.root.gitBefore?.head !== now.manifest.git?.head;
  }

  const { entries, conflicts } = await followFiles(unit, loaded.map((each) => each.step), now);
  if (entries.length > MAX_RESTORE_FILES) return stop('too_many_files');
  const placed = await checkPlaces(unit, entries, root.target!);
  root.conflicts = [...conflicts, ...placed.conflicts].sort((a, b) => (a.path < b.path ? -1 : 1));
  const staged = unit.kind === 'git'
    ? new Set(zeroList((await readUserGit(unit.top, ['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '-z'])) ?? Buffer.alloc(0)))
    : new Set<string>();
  root.entries = placed.entries.map((entry) => ({ ...entry, staged: staged.has(entry.path) }));
  const ours = new Set([...root.entries, ...root.conflicts].map((each) => each.path));
  root.kept = (await rawChanges(unit.store, root.target!, now.id)).map((change) => change.path).filter((file) => !ours.has(file));
  root.lost = await lostSince(unit, loaded[0]!.step.before, now);
  return { root, unknown };
}

const MAX_LOST_LOOKED = 2_000;

/** What the first picture left out, and isn't there any more: a secret, an ignored database, a large video. */
async function lostSince(unit: SnapshotUnit, before: OpenedSnapshot, now: OpenedSnapshot): Promise<string[]> {
  const gone = [...before.uncovered.entries.keys()].filter((file) => !now.uncovered.entries.has(file)).slice(0, MAX_LOST_LOOKED);
  const missing = await Promise.all(gone.map(async (file) => (await lstat(onDisk(unit, file)).catch(() => true)) === null));
  return gone.filter((_, i) => missing[i]);
}

/**
 * Follow each file through the chat's own changes. `to` is what it held
 * before the first of them, `left` what the last one left in it.
 */
async function followFiles(unit: SnapshotUnit, steps: LoadedStep[], now: OpenedSnapshot): Promise<{ entries: Entry[]; conflicts: PlanConflict[] }> {
  const files = new Set(steps.flatMap((step) => [...step.changes.keys()]));
  const nowFiles = await filesIn(unit.store, now.id, [...files]);
  const { modes } = now.manifest;
  const entries: Entry[] = [];
  const conflicts: PlanConflict[] = [];
  for (const file of files) {
    let to: FileState | null = null;
    let left: FileState | null = null;
    let seen = false;
    let reason: ConflictReason | null = null;
    for (const step of steps) {
      const change = step.changes.get(file);
      if (!change) continue;
      reason ??= change.reason ?? null;
      if (!seen) to = change.before;
      else if (!sameState(change.before, left, modes)) reason ??= 'changed_between';
      left = change.after;
      seen = true;
    }
    const current = nowFiles.get(file) ?? null;
    if (now.uncovered.has(file)) reason ??= 'changed_since';
    else if (sameState(current, to, modes)) continue; // Already as it was.
    else if (!sameState(current, left, modes)) reason ??= 'changed_since';
    if (reason) conflicts.push({ path: file, reason, now: current, to });
    else entries.push({ path: file, from: current, to, staged: false });
  }
  return { entries, conflicts };
}

/**
 * Whether each file can go where it belongs: no link among its folders,
 * nothing there that the pictures don't know about, and leave to write.
 */
async function checkPlaces(unit: SnapshotUnit, entries: Entry[], target: string): Promise<{ entries: Entry[]; conflicts: PlanConflict[] }> {
  const conflicts: PlanConflict[] = [];
  const ok: Entry[] = [];
  const refuse = (entry: Entry, reason: ConflictReason) => conflicts.push({ path: entry.path, reason, now: entry.from, to: entry.to });
  const leaving = new Set<string>();
  const going = entries.filter((each) => !each.to);
  // On a disk that ignores case, one file answers to both names.
  const belongs = going.length > 0 && ignoresCase(unit.path) ? new Map((await namesIn(unit.store, target)).map((file) => [file.toLowerCase(), file])) : null;
  const arriving = new Set(entries.filter((each) => each.to).map((each) => each.path));
  for (const entry of going) {
    const twin = belongs?.get(entry.path.toLowerCase());
    const reason = twin && !arriving.has(twin) ? 'name_case' : await parentProblem(unit, entry.path, leaving);
    if (reason) refuse(entry, reason);
    else {
      ok.push(entry);
      leaving.add(entry.path);
    }
  }
  const leavingAnyCase = new Set([...leaving].map((file) => file.toLowerCase()));
  for (const entry of entries.filter((each) => each.to)) {
    const reason = await parentProblem(unit, entry.path, leaving)
      ?? (entry.from ? null : await occupied(unit, entry.path, leaving, leavingAnyCase));
    if (reason) refuse(entry, reason);
    else ok.push(entry);
  }
  return { entries: ok, conflicts };
}

const onDisk = (unit: SnapshotUnit, file: string) => path.join(/* turbopackIgnore: true */ unit.top, file);
const lstat = (file: string) => fs.promises.lstat(/* turbopackIgnore: true */ file).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
  throw error;
});

/** The folders of a file, from just inside the covered folder down. */
export function foldersOf(prefix: string, file: string): string[] {
  const parts = file.split('/');
  const skip = prefix ? prefix.split('/').length : 0;
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/')).slice(skip);
}

async function parentProblem(unit: SnapshotUnit, file: string, leaving: ReadonlySet<string>): Promise<ConflictReason | null> {
  let deepest = unit.path;
  try {
    for (const folder of foldersOf(unit.prefix, file)) {
      const stat = await lstat(onDisk(unit, folder));
      // Missing, or about to be: it will be made.
      if (!stat || leaving.has(folder)) break;
      if (stat.isSymbolicLink()) return 'link_in_path';
      if (!stat.isDirectory()) return 'in_the_way';
      deepest = onDisk(unit, folder);
    }
    await fs.promises.access(/* turbopackIgnore: true */ deepest, fs.constants.W_OK | fs.constants.X_OK);
    return null;
  } catch {
    return 'no_permission';
  }
}

/** Something at a path the pictures say is free: ignored, too large, or a folder that isn't all leaving. */
async function occupied(unit: SnapshotUnit, file: string, leaving: ReadonlySet<string>, leavingAnyCase: ReadonlySet<string>): Promise<ConflictReason | null> {
  try {
    const stat = await lstat(onDisk(unit, file));
    if (!stat) return null;
    // On a disk that ignores case, this is the same file under its other name.
    if (!stat.isDirectory()) return leavingAnyCase.has(file.toLowerCase()) ? null : 'in_the_way';
    let seen = 0;
    const walk = async (folder: string): Promise<boolean> => {
      for (const child of await fs.promises.readdir(/* turbopackIgnore: true */ onDisk(unit, folder), { withFileTypes: true })) {
        const name = `${folder}/${child.name}`;
        if (++seen > MAX_RESTORE_FILES) return false;
        if (child.isDirectory() ? !(await walk(name)) : !leaving.has(name)) return false;
      }
      return true;
    };
    return (await walk(file)) ? null : 'in_the_way';
  } catch {
    return 'no_permission';
  }
}

const UNFINISHED = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'];

async function unfinishedOperation(unit: SnapshotUnit): Promise<boolean> {
  const gitDir = await readUserGitText(unit.top, ['rev-parse', '--absolute-git-dir']);
  if (!gitDir) return true;
  if (UNFINISHED.some((name) => fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ gitDir, name)))) return true;
  return ((await readUserGit(unit.top, ['ls-files', '-u', '-z']))?.length ?? 1) > 0;
}

/**
 * Restoring files never moves a branch, so the branch has to be where the
 * chat's work left it, or further along. Files from one branch laid over
 * another, or over a rewritten one, isn't something to do on its own.
 */
async function positionProblem(unit: SnapshotUnit, steps: StepRoot[], now: GitPosition | null): Promise<RootProblem | null> {
  if (steps.some((step) => step.gitBefore?.branch !== step.gitAfter?.branch)) return 'turn_switched_branch';
  const last = steps.at(-1)!.gitAfter;
  if (last?.branch !== now?.branch || steps.some((step) => step.gitAfter?.branch !== last?.branch)) return 'branch_changed';
  const heads = [steps[0]!.gitBefore?.head, last?.head, now?.head];
  for (let i = 0; i + 1 < heads.length; i++) {
    const [older, newer] = [heads[i], heads[i + 1]];
    if (!older || older === newer) continue;
    if (!newer || (await readUserGit(unit.top, ['merge-base', '--is-ancestor', older, newer])) === null) return 'history_rewritten';
  }
  return null;
}

/** Everything the person's yes covers. A plan made again must match it exactly. */
function hashOf(request: RestoreRequest, roots: readonly WorkingRoot[], unknown: ReadonlySet<string>): string {
  const state = (each: FileState | null) => (each ? `${each.mode} ${each.id}` : '-');
  const text = JSON.stringify([
    1, request.steps.map((step) => step.id), [...unknown].sort(),
    roots.map((root) => [
      root.place.unit, root.problem, root.current?.git ?? null,
      root.entries.map((entry) => [entry.path, state(entry.from), state(entry.to), entry.staged]).sort(),
      root.conflicts.map((conflict) => [conflict.path, conflict.reason, state(conflict.now)]).sort(),
    ]),
  ]);
  return createHash('sha256').update(text).digest('hex');
}

const inFolder = (root: WorkingRoot, file: string) => {
  const prefix = root.unit?.prefix;
  return prefix && file.startsWith(`${prefix}/`) ? file.slice(prefix.length + 1) : file;
};

export async function buildPlan(request: RestoreRequest, blockers: RestoreBlocker[], options: { durable?: boolean } = {}): Promise<{ plan: RestorePlan; roots: WorkingRoot[] }> {
  const units = [...new Set(request.steps.flatMap((step) => step.roots.map((root) => root.unit)))];
  const unknown = new Set<string>();
  const roots: WorkingRoot[] = [];
  for (const unit of units) {
    const planned = await planRoot(request, unit, options);
    planned.unknown.forEach((id) => unknown.add(id));
    roots.push(planned.root);
  }
  const count = roots.reduce((n, root) => n + root.entries.length, 0);
  const incomplete = unknown.size > 0 || roots.some((root) => root.problem || root.conflicts.length > 0);
  const plan: RestorePlan = {
    hash: hashOf(request, roots, unknown),
    status: blockers.length > 0 || (count === 0 && incomplete) ? 'blocked' : count === 0 ? 'nothing' : incomplete ? 'partial' : 'ready',
    blockers,
    unknownTurns: unknown.size,
    roots: roots.map((root) => ({
      ...root.place,
      problem: root.problem,
      fileCount: root.entries.length,
      files: root.entries.slice(0, SHOWN_FILES).map((entry) => ({
        ...entry, path: inFolder(root, entry.path), action: !entry.to ? 'delete' as const : !entry.from ? 'create' as const : 'write' as const,
      })).sort((a, b) => (a.path < b.path ? -1 : 1)),
      conflictCount: root.conflicts.length,
      conflicts: root.conflicts.slice(0, SHOWN_FILES).map((conflict) => ({ ...conflict, path: inFolder(root, conflict.path) })),
      kept: { count: root.kept.length, examples: root.kept.slice(0, 5).map((file) => inFolder(root, file)) },
      lost: { count: root.lost.length, examples: root.lost.slice(0, 5).map((file) => inFolder(root, file)) },
      commitsStay: root.commitsStay,
    })),
  };
  return { plan, roots };
}

