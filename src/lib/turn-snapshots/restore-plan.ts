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
import { MAX_RESTORE_FILES, SHOWN_FILES, type ConflictReason, type PlanConflict, type PlanRoot, type RestoreBlocker, type RestorePlan, type RestoreRequest, type RestoreStep, type RootProblem } from './restore-types';
import { deleteRefs } from './retention';
import { canonicalPath, isWithin, overlaps, resolveUnits, type SnapshotUnit } from './roots';
import { captureUnit, fileOnDisk, filesIn, filesUnder, ignoresCase, movesIn, openSnapshot, rawChanges, SNAPSHOT_LIMITS, type FileState, type OpenedSnapshot } from './store';
import type { GitPosition } from './types';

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
  steps: LoadedStep[];
  /** Content that isn't surely this chat's, or that can't go back here. A file elsewhere that has it may be the only one. */
  held: Set<string>;
  kept: string[];
  lost: string[];
  commitsStay: boolean;
  branch: string | null;
}

/** An empty file. No work is lost with one. */
const EMPTY = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';

export function sameState(a: FileState | null, b: FileState | null, modes: boolean): boolean {
  if (!a || !b) return a === b;
  return a.id === b.id && (a.mode === b.mode || (!modes && a.mode !== '120000' && b.mode !== '120000'));
}

/** The folders something changed in, or may have, canonical, whether or not they're there. */
export function changedPaths(request: RestoreRequest): string[] {
  return [...new Set(request.steps.flatMap((step) => step.roots.filter((root) => !root.before || root.before !== root.after).map((root) => canonicalPath(root.path))))];
}

type StepRoot = RestoreStep['roots'][number];
interface LoadedStep {
  before: OpenedSnapshot;
  /** A turn's two pictures. A restore has none of its own work alone. */
  pictures: { store: string; before: string; after: string } | null;
  moves?: Array<{ from: string; to: string }>;
  /** Files that weren't only this chat's by the time this step touched them. */
  mixed: Set<string>;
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
    return { before, pictures: null, mixed: new Set(), changes };
  }
  const [after, changes] = await Promise.all([openSnapshot(root.store, root.after!), rawChanges(root.store, root.before!, root.after!)]);
  const theirs = await changedByOthers(step, root, folderAbove(root.path, before.manifest.prefix));
  return {
    before, pictures: { store: root.store, before: root.before!, after: root.after! }, mixed: new Set(),
    changes: new Map(changes.map(({ path: file, ...change }) => {
      const reason = before.uncovered.has(file) ? 'not_covered_before' as const : after.uncovered.has(file) ? 'not_covered_after' as const
        : theirs === 'unknown' || theirs.has(file) ? 'other_chat' as const : undefined;
      return [file, { ...change, ...(reason ? { reason } : {}) }];
    })),
  };
}

/** Where paths start from, given a captured folder and its place within that. */
const folderAbove = (folder: string, prefix: string) => (prefix ? path.resolve(/* turbopackIgnore: true */ folder, ...prefix.split('/').map(() => '..')) : folder);

/**
 * Files another chat at work here meanwhile may have changed, from `top`, or
 * that there's no telling. Its own two pictures miss what it changed and
 * changed back, like a stash it took before this turn began and popped during
 * it. So when it began first, what differs between the two first pictures
 * counts too, and when it ended last, between the two last ones.
 */
async function changedByOthers(step: RestoreStep, root: StepRoot, top: string): Promise<Set<string> | 'unknown'> {
  const files = new Set<string>();
  for (const other of step.others ?? []) {
    // The chats may only share a linked folder, and then this one is nobody else's.
    if (!overlaps(other.path, root.path)) continue;
    if (!other.before || !other.after) return 'unknown';
    try {
      const { manifest } = await openSnapshot(other.store, other.after);
      const place = { store: other.store, top: folderAbove(other.path, manifest.prefix) };
      const theirs = { before: { ...place, id: other.before }, after: { ...place, id: other.after } };
      const mine = { store: root.store, top };
      // One of the two folders holds the other, and only the inner one is in both.
      const shared = other.path.length > root.path.length ? other.path : root.path;
      for (const [a, b] of [
        [theirs.before, theirs.after],
        ...(other.beganFirst ? [[theirs.before, { ...mine, id: root.before! }] as const] : []),
        ...(other.endedLast ? [[{ ...mine, id: root.after! }, theirs.after] as const] : []),
      ]) for (const file of await differing(a, b, shared)) files.add(fromTop(top, file));
    } catch (error) {
      if (error instanceof SnapshotGoneError) return 'unknown';
      throw error;
    }
  }
  return files;
}

const fromTop = (top: string, file: string) => path.relative(top, file).split(path.sep).join('/');

/** Files in one folder that differ between two pictures, which can be of different folders around it. Full paths. */
async function differing(a: { store: string; top: string; id: string }, b: { store: string; top: string; id: string }, folder: string): Promise<string[]> {
  const full = (top: string, file: string) => path.join(/* turbopackIgnore: true */ top, file);
  if (a.store === b.store && a.top === b.top) return (await rawChanges(a.store, a.id, b.id, fromTop(a.top, folder))).map((change) => full(a.top, change.path));
  const [before, after] = await Promise.all([a, b].map(async ({ store, top, id }) =>
    new Map([...await filesUnder(store, id, fromTop(top, folder))].map(([file, state]) => [full(top, file), state]))));
  return [...new Set([...before!.keys(), ...after!.keys()])].filter((file) => !sameState(before!.get(file) ?? null, after!.get(file) ?? null, true));
}

interface PlanOptions {
  /** What its pictures of the folders as they are now are kept as: the one a restore can go back to, or one just for looking. */
  picture: 'before' | 'preview';
}
/** Where a plan keeps its picture of a folder. */
const pictureRef = (id: string, unit: string, picture: PlanOptions['picture']) => `refs/ri/restores/${id}/${unit}/${picture}`;

/** Let go of a plan's pictures, once nothing can need them. */
export async function dropPictures(id: string, roots: readonly WorkingRoot[], picture: PlanOptions['picture']): Promise<void> {
  for (const { place, current } of roots) if (current) await deleteRefs(place.store, [pictureRef(id, place.unit, picture)]).catch(() => {});
}

async function planRoot(request: RestoreRequest, unitKey: string, { picture }: PlanOptions): Promise<{ root: WorkingRoot; unknown: Set<string> }> {
  const steps = request.steps.map((step) => ({ step, root: step.roots.find((root) => root.unit === unitKey) }));
  const found = steps.find((each) => each.root)!.root!;
  const place = { unit: found.unit, store: found.store, path: found.path, label: found.label, kind: found.kind };
  const root: WorkingRoot = { place, problem: null, unit: null, target: null, current: null, entries: [], conflicts: [], steps: [], held: new Set(), kept: [], lost: [], commitsStay: false, branch: null };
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
  const { before } = loaded[0]!.step;
  // The chat changed nothing here, so nothing about the folder now matters:
  // a linked one others also work in may be on any branch, or gone.
  if (loaded.every((each) => each.step.changes.size === 0)) {
    root.lost = await lostSince(folderAbove(found.path, before.manifest.prefix), before);
    return { root, unknown };
  }
  root.steps = loaded.map((each) => each.step);
  const oneFile = sameFile(found.path);
  const { files, mixed } = follow(root.steps, oneFile, before.manifest.modes);
  // Until this folder turns out to be one that can be written to, nothing here goes back.
  root.held = new Set([...mixed, ...files.flatMap(({ to }) => (to ? [to.id] : []))]);
  if (found.label !== null && !request.linked.some((each) => isWithin(found.path, canonicalPath(each)))) return stop('not_linked');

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
    const taken = await captureUnit(unit, { ref: pictureRef(request.id, unit.unit, picture), when: 'before_turn', durable: picture === 'before' });
    now = await openSnapshot(unit.store, taken.id);
  } catch (error) {
    console.warn('[turn-snapshots] a restore couldn\'t picture its folder:', error);
    return stop('cannot_picture');
  }
  root.current = { id: now.id, git: now.manifest.git, modes: now.manifest.modes };
  if (unit.kind === 'git') {
    const problem = await positionProblem(unit, loaded.map((each) => each.root), now.manifest.git);
    if (problem) return stop(problem);
    const [then, git] = [loaded[0]!.root.gitBefore, now.manifest.git];
    root.commitsStay = then?.head !== git?.head;
    root.branch = then?.branch !== git?.branch ? git?.branch ?? null : null;
  }

  root.held = mixed;
  const { entries, conflicts } = await compareFiles(unit, files, now);
  if (entries.length > MAX_RESTORE_FILES) return stop('too_many_files');
  const placed = await checkPlaces(unit, entries);
  root.conflicts = [...conflicts, ...placed.conflicts].sort((a, b) => (a.path < b.path ? -1 : 1));
  const staged = unit.kind === 'git'
    ? new Set(zeroList((await readUserGit(unit.top, ['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '-z'])) ?? Buffer.alloc(0)))
    : new Set<string>();
  root.entries = placed.entries.map((entry) => ({ ...entry, staged: staged.has(entry.path) }));
  const ours = new Set([...root.entries, ...root.conflicts].map((each) => oneFile(each.path)));
  // One that Git ignores now isn't a change, only out of the picture.
  root.kept = (await rawChanges(unit.store, root.target!, now.id)).filter((change) => change.after || !now.uncovered.has(change.path))
    .map((change) => change.path).filter((file) => !ours.has(oneFile(file)));
  root.lost = await lostSince(unit.top, before, now);
  return { root, unknown };
}

const MAX_LOST_LOOKED = 2_000;

/** What the first picture left out, and isn't there any more: a secret, an ignored database, a large video. */
async function lostSince(top: string, before: OpenedSnapshot, now?: OpenedSnapshot): Promise<string[]> {
  const gone = [...before.uncovered.entries.keys()].filter((file) => !now?.uncovered.entries.has(file)).slice(0, MAX_LOST_LOOKED);
  const missing = await Promise.all(gone.map(async (file) => (await lstat(path.join(/* turbopackIgnore: true */ top, file)).catch(() => true)) === null));
  return gone.filter((_, i) => missing[i]);
}

/** What two names of one file have in common. On a disk that ignores case, `A.ts` and `a.ts` are one file, whichever a picture calls it. */
const sameFile = (folder: string): ((file: string) => string) => (ignoresCase(folder) ? (file) => file.toLowerCase() : (file) => file);

interface Followed {
  /** More than one only where a disk ignores case. The first is its name in the first change. */
  names: string[];
  /** What it held before the first of the chat's changes. */
  to: FileState | null;
  /** What the last one left in it. */
  left: FileState | null;
  reason: ConflictReason | null;
}

/**
 * Follow each file through the chat's own changes. `mixed` is everything a
 * file held from the point where it may have been somebody else's work too.
 */
function follow(steps: LoadedStep[], oneFile: (file: string) => string, modes: boolean): { files: Followed[]; mixed: Set<string> } {
  const files: Followed[] = [];
  const mixed = new Set<string>();
  for (const group of Map.groupBy(new Set(steps.flatMap((step) => [...step.changes.keys()])), oneFile).values()) {
    const file: Followed = { names: group, to: null, left: null, reason: null };
    let first: string | null = null;
    for (const step of steps) {
      const changes = group.flatMap((name) => { const change = step.changes.get(name); return change ? [{ name, ...change }] : []; });
      if (changes.length === 0) continue;
      const was = changes.find((change) => change.before);
      file.reason ??= changes.find((change) => change.reason)?.reason ?? null;
      if (first === null) file.to = was?.before ?? null;
      else if (!sameState(was?.before ?? null, file.left, modes)) file.reason ??= 'changed_between';
      file.left = changes.find((change) => change.after)?.after ?? null;
      first ??= (was ?? changes[0]!).name;
      if (!file.reason) continue;
      group.forEach((name) => step.mixed.add(name));
      for (const state of [was?.before, file.left]) if (state) mixed.add(state.id);
    }
    file.names = [first!, ...group.filter((name) => name !== first)];
    files.push(file);
  }
  return { files, mixed };
}

/** What each file the chat changed holds now, and so whether it goes back. */
async function compareFiles(unit: SnapshotUnit, files: Followed[], now: OpenedSnapshot): Promise<{ entries: Entry[]; conflicts: PlanConflict[] }> {
  const nowFiles = await filesIn(unit.store, now.id, files.flatMap(({ names }) => names));
  const { modes } = now.manifest;
  const entries: Entry[] = [];
  const conflicts: PlanConflict[] = [];
  for (const { names, to, left, reason: known } of files) {
    let reason = known;
    // Its name on disk, or the one it had.
    const file = names.find((name) => nowFiles.has(name)) ?? names[0]!;
    const current = nowFiles.get(file) ?? null;
    const hidden = names.some((name) => now.uncovered.has(name))
      && await fileOnDisk(onDisk(unit, file), SNAPSHOT_LIMITS.fileBytes).catch(() => 'other' as const);
    if (hidden) {
      // Ignored since, above all. It's still there to be read, and may never have changed.
      if (hidden !== 'other' && sameState(hidden, to, modes)) continue;
      reason ??= 'changed_since';
    } else if (sameState(current, to, modes)) continue; // Already as it was.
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
async function checkPlaces(unit: SnapshotUnit, entries: Entry[]): Promise<{ entries: Entry[]; conflicts: PlanConflict[] }> {
  const conflicts: PlanConflict[] = [];
  const ok: Entry[] = [];
  const leaving = new Set<string>();
  for (const entry of [...entries.filter((each) => !each.to), ...entries.filter((each) => each.to)]) {
    const reason = await parentProblem(unit, entry.path, leaving) ?? (entry.from ? null : await occupied(unit, entry.path, leaving));
    if (reason) conflicts.push({ path: entry.path, reason, now: entry.from, to: entry.to });
    else {
      ok.push(entry);
      if (!entry.to) leaving.add(entry.path);
    }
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
async function occupied(unit: SnapshotUnit, file: string, leaving: ReadonlySet<string>): Promise<ConflictReason | null> {
  try {
    const stat = await lstat(onDisk(unit, file));
    if (!stat) return null;
    if (!stat.isDirectory()) return 'in_the_way';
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
 * Restoring files never moves a branch, so the history has to be what it was
 * then, or that and more. Files from one line of work laid over another, or
 * over a rewritten one, isn't something to do on its own. What the branch is
 * called doesn't matter: a turn that makes one for its work and commits
 * there is the ordinary case.
 */
async function positionProblem(unit: SnapshotUnit, steps: StepRoot[], now: GitPosition | null): Promise<RootProblem | null> {
  const places = [steps[0]!.gitBefore, steps.at(-1)!.gitAfter, now];
  for (let i = 0; i + 1 < places.length; i++) {
    const [older, newer] = [places[i], places[i + 1]];
    if (!older?.head || older.head === newer?.head) continue;
    if (newer?.head && (await readUserGit(unit.top, ['merge-base', '--is-ancestor', older.head, newer.head])) !== null) continue;
    return older.branch === newer?.branch ? 'history_rewritten' : i === 0 ? 'turn_switched_branch' : 'branch_changed';
  }
  return null;
}

/**
 * A restore never takes the last copy of something it can't put back. The
 * chat may have moved a file that somebody made a new one in place of, or that
 * a person had added to. Whatever has that content now stays.
 */
async function keepOnlyCopies(roots: readonly WorkingRoot[]): Promise<void> {
  for (;;) {
    const held = new Set(roots.flatMap((root) => [...root.held, ...root.conflicts.flatMap(({ to }) => (to ? [to.id] : []))]));
    held.delete(EMPTY);
    // Those stay, so what they have isn't at stake.
    for (const root of roots) for (const { now } of root.conflicts) if (now) held.delete(now.id);
    let found = false;
    for (const root of roots) {
      const moved = await movedFrom(root);
      const staying = root.entries.filter(({ path: file, from, to }) => from && from.id !== to?.id && (held.has(from.id) || moved.has(file)));
      if (staying.length === 0) continue;
      found = true;
      root.entries = root.entries.filter((entry) => !staying.includes(entry));
      root.conflicts = [...root.conflicts, ...staying.map(({ path: file, from, to }) => ({ path: file, reason: 'only_copy' as const, now: from, to }))].sort((a, b) => (a.path < b.path ? -1 : 1));
    }
    if (!found) return;
  }
}

/** Where the chat's turns moved the files that can't go back, or weren't only its own. Edited on the way, their content alone wouldn't say. */
async function movedFrom(root: WorkingRoot): Promise<Set<string>> {
  const moved = new Set<string>();
  const staying = new Set(root.conflicts.flatMap(({ path: file, to }) => (to ? [file] : [])));
  if (root.entries.length === 0 || (staying.size === 0 && root.steps.every((step) => step.mixed.size === 0))) return moved;
  for (const step of root.steps) {
    step.mixed.forEach((file) => staying.add(file));
    step.moves ??= step.pictures ? await movesIn(step.pictures.store, step.pictures.before, step.pictures.after) : [];
    for (const { from, to } of step.moves) {
      if (!staying.has(from)) continue;
      staying.add(to);
      moved.add(to);
    }
  }
  return moved;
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

/**
 * The plan, and the folders it writes in. Only those have to be quiet, so
 * work in a linked folder this chat never changed is in nobody's way.
 */
export async function buildPlan(request: RestoreRequest, blockersOver: (paths: string[]) => RestoreBlocker[], options: PlanOptions): Promise<{ plan: RestorePlan; roots: WorkingRoot[]; paths: string[] }> {
  const units = [...new Set(request.steps.flatMap((step) => step.roots.map((root) => root.unit)))];
  const unknown = new Set<string>();
  const roots: WorkingRoot[] = [];
  for (const unit of units) {
    const planned = await planRoot(request, unit, options);
    planned.unknown.forEach((id) => unknown.add(id));
    roots.push(planned.root);
  }
  await keepOnlyCopies(roots);
  const count = roots.reduce((n, root) => n + root.entries.length, 0);
  const paths = roots.filter((root) => root.entries.length > 0).map((root) => root.unit!.path);
  const blockers = blockersOver(paths);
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
      files: root.entries.map((entry) => ({
        ...entry, path: inFolder(root, entry.path), action: !entry.to ? 'delete' as const : !entry.from ? 'create' as const : 'write' as const,
      })).sort((a, b) => (a.path < b.path ? -1 : 1)),
      conflictCount: root.conflicts.length,
      conflicts: root.conflicts.slice(0, SHOWN_FILES).map((conflict) => ({ ...conflict, path: inFolder(root, conflict.path) })),
      kept: { count: root.kept.length, examples: root.kept.slice(0, 5).map((file) => inFolder(root, file)) },
      lost: { count: root.lost.length, examples: root.lost.slice(0, 5).map((file) => inFolder(root, file)) },
      commitsStay: root.commitsStay,
      branch: root.branch?.slice(0, 200) ?? null,
    })),
  };
  return { plan, roots, paths };
}

