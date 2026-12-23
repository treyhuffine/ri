/**
 * Putting files back, so that every ending is known
 * (docs/turn-changes-and-restore.md, "Apply").
 *
 * Before the first write there is a picture of the folders as they are and a
 * journal on disk naming every file, what it holds and what it will hold. So
 * a failure can be undone from here, and a crash from the next start. Each
 * file is read again right before it's replaced, since nothing stops another
 * program from writing to it.
 */

import fs from 'node:fs';
import path from 'node:path';
import { processState } from '@/lib/process-state';
import { writeFileAtomic } from '@/lib/worker/durable-file';
import { markStuck, release, reserve } from './reservations';
import { buildPlan, foldersOf, requestPaths, sameState, type Entry } from './restore-plan';
import { SHOWN_FILES, type PlanRoot, type RestoreAnswer, type RestorePlan, type RestoreRequest, type RestoreResult, type RestoreStep } from './restore-types';
import { KEEP_MS } from './retention';
import { canonicalPath, type SnapshotUnit } from './roots';
import { captureUnit, fileOnDisk, filesIn, foldersIn, readBlob, snapshotsDir, type FileState } from './store';
import type { GitPosition } from './types';
import { settleTurnsOver, writersOver } from './writers';

interface JournalRoot {
  place: Pick<PlanRoot, 'unit' | 'store' | 'path' | 'label' | 'kind'>;
  /** Canonical, and everything a write needs to find a file again after a restart. */
  unit: SnapshotUnit;
  modes: boolean;
  /** The picture being restored, which says which folders belong. */
  target: string;
  /** The folder right before: where a failed restore returns to. */
  before: { id: string; git: GitPosition | null };
  after: { id: string; git: GitPosition | null } | null;
  entries: Entry[];
}
interface Journal {
  v: 1;
  id: string;
  chatSessionId: string;
  startedAt: string;
  state: RestoreResult['state'] | 'putting_back';
  problem: string | null;
  roots: JournalRoot[];
  /** Files it had begun to change when it failed, by position. Null when a crash left that unknown. */
  started: number[] | null;
  files: RestoreResult['files'];
}

const running = processState('turn-snapshots.restores', () => new Map<string, Promise<unknown>>());

const restoresDir = () => path.join(/* turbopackIgnore: true */ snapshotsDir(), 'restores');
const ID = /^[0-9a-f-]{36}$/;
const journalFile = (id: string) => {
  if (!ID.test(id)) throw new Error('Not a restore id.');
  return path.join(/* turbopackIgnore: true */ restoresDir(), `${id}.json`);
};

const save = (journal: Journal) => writeFileAtomic(journalFile(journal.id), JSON.stringify(journal));
/** Putting files back goes on without a record, on a full disk above all. The one on disk makes the next start do it again. */
function saveIfPossible(journal: Journal): void {
  try {
    save(journal);
  } catch (error) {
    console.error(`[turn-snapshots] couldn't record restore ${journal.id}:`, error);
  }
}

function read(id: string): Journal | null {
  try {
    return JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ journalFile(id), 'utf8')) as Journal;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** One restore, or one decision about it, at a time. A repeat joins it. */
function once<T>(id: string, work: () => Promise<T>): Promise<T> {
  const current = running.get(id) as Promise<T> | undefined;
  if (current) return current;
  const next = work().finally(() => { if (running.get(id) === next) running.delete(id); });
  running.set(id, next);
  return next;
}

// ─── Asking ───────────────────────────────────────────────────

export async function planRestore(request: RestoreRequest): Promise<RestorePlan> {
  const paths = requestPaths(request);
  await settleTurnsOver(paths);
  const { plan } = await buildPlan(request, writersOver(paths, request.id));
  return plan;
}

export async function restoreStatus(id: string): Promise<RestoreResult | null> {
  const journal = read(id);
  return journal ? resultOf(journal) : null;
}

/** Restore what `planHash` describes, or say why not and write nothing. */
export function applyRestore(request: RestoreRequest, planHash: string, acceptPartial: boolean): Promise<RestoreAnswer> {
  return once(request.id, async () => {
    const earlier = read(request.id);
    // Asked again after an answer was lost: the first one stands.
    if (earlier) return { ok: true, result: resultOf(earlier) };
    const paths = requestPaths(request);
    await settleTurnsOver(paths);
    // Looking and reserving are one tick, so no turn starts in between.
    const blockers = writersOver(paths, request.id);
    if (blockers.length > 0) return { ok: false, refused: 'blocked', plan: (await buildPlan(request, blockers)).plan };
    reserve(request.id, paths);
    let journal: Journal | null = null;
    try {
      const { plan, roots } = await buildPlan(request, [], { durable: true });
      if (plan.hash !== planHash) return { ok: false, refused: 'stale', plan };
      if (plan.status === 'nothing' || plan.status === 'blocked') return { ok: false, refused: plan.status, plan };
      if (plan.status === 'partial' && !acceptPartial) return { ok: false, refused: 'needs_choice', plan };
      journal = {
        v: 1, id: request.id, chatSessionId: request.chatSessionId, startedAt: new Date().toISOString(), state: 'applying', problem: null, started: null, files: [],
        roots: roots.flatMap((root) => (root.problem || root.entries.length === 0 ? [] : [{
          place: root.place, unit: root.unit!, modes: root.current!.modes, target: root.target!, before: root.current!, after: null, entries: root.entries,
        }])),
      };
      // Everything to be written, and everything that may have to be written
      // back, is read once first. A damaged copy stops it here.
      for (const root of journal.roots) for (const entry of root.entries) {
        for (const state of [entry.to, entry.from]) if (state) await readBlob(root.unit.store, state.id);
      }
      save(journal);
      await carryOut(journal);
      return { ok: true, result: resultOf(journal) };
    } finally {
      letGo(request.id, journal);
    }
  });
}

function letGo(id: string, journal: Journal | null): void {
  if (journal?.state === 'needs_attention') markStuck(id);
  else release(id);
}

// ─── Writing ──────────────────────────────────────────────────

class ChangedMeanwhile extends Error {}

const messageOf = (error: unknown): string => {
  if (error instanceof ChangedMeanwhile) return error.message;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'The disk is full.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return "Ri isn't allowed to write one of the files.";
  return (error instanceof Error ? error.message : String(error)).slice(0, 400);
};

/** Each entry's position in the whole restore, which is how progress names it. */
function numbered(journal: Journal): Array<{ root: JournalRoot; entry: Entry; index: number }> {
  let index = 0;
  return journal.roots.flatMap((root) => root.entries.map((entry) => ({ root, entry, index: index++ })));
}

async function carryOut(journal: Journal): Promise<void> {
  const all = numbered(journal);
  const started = new Set<number>();
  try {
    for (const root of journal.roots) {
      const mine = all.filter((each) => each.root === root).map(({ entry, index }) => ({ path: entry.path, expect: entry.from, want: entry.to, index }));
      await swap(journal.id, root, mine, root.target, started);
    }
    await closingPictures(journal);
    // Written and then changed again by something else. The restore did its
    // part, and that change isn't Ri's to undo.
    for (const root of journal.roots) {
      if (!root.after) continue;
      const now = await filesIn(root.unit.store, root.after.id, root.entries.map((entry) => entry.path));
      for (const entry of root.entries) {
        if (!sameState(now.get(entry.path) ?? null, entry.to, root.modes)) journal.files.push({ path: shown(root, entry.path), label: root.place.label, state: 'changed_by_someone' });
      }
    }
    journal.files = journal.files.slice(0, SHOWN_FILES);
    // If this can't be written, the next start would undo it. So undo it now.
    save({ ...journal, state: 'done' });
    journal.state = 'done';
  } catch (error) {
    console.warn(`[turn-snapshots] restore ${journal.id} stopped, putting files back:`, error);
    journal.started = [...started];
    await putBack(journal, messageOf(error));
  }
}

async function closingPictures(journal: Journal): Promise<void> {
  for (const root of journal.roots) {
    try {
      const taken = await captureUnit(root.unit, { ref: `refs/ri/restores/${journal.id}/${root.unit.unit}/after`, when: 'after_turn' });
      root.after = { id: taken.id, git: taken.git };
    } catch (error) {
      console.warn('[turn-snapshots] no picture after a restore, so it can\'t be undone from Ri:', error);
    }
  }
}

/** Undo whatever part of it happened. Safe to run again, and after a restart. */
async function putBack(journal: Journal, problem: string | null): Promise<void> {
  journal.state = 'putting_back';
  journal.problem = problem ?? journal.problem;
  saveIfPossible(journal);
  const started = (index: number) => !journal.started || journal.started.includes(index);
  const files = new Map<number, RestoreResult['files'][number]>();
  let unsettled = false;
  const all = numbered(journal);
  for (const root of journal.roots) {
    const back: Swap[] = [];
    for (const { entry, index } of all.filter((each) => each.root === root)) {
      const say = (state: RestoreResult['files'][number]['state']) => files.set(index, { path: shown(root, entry.path), label: root.place.label, state });
      await fs.promises.rm(/* turbopackIgnore: true */ temporary(journal.id, root, entry.path, index), { force: true }).catch(() => {});
      let now: Awaited<ReturnType<typeof fileOnDisk>>;
      try {
        now = await stateOf(root, entry.path);
      } catch {
        say('failed');
        unsettled ||= started(index);
        continue;
      }
      if (now !== 'other' && sameState(now, entry.from, root.modes)) say('as_it_was');
      else if (now !== 'other' && sameState(now, entry.to, root.modes)) back.push({ path: entry.path, expect: entry.to, want: entry.from, index });
      else {
        // Not touched by Ri, so whatever is there is somebody's own work and
        // the right thing to leave. Touched, it's on top of a restored file.
        say('changed_by_someone');
        unsettled ||= started(index);
      }
    }
    // One at a time, so one that can't go back doesn't keep the others from it.
    const order = [...back.filter((each) => !each.want), ...back.filter((each) => each.want)];
    for (const each of order) {
      let state: RestoreResult['files'][number]['state'] = 'put_back';
      try {
        await swap(journal.id, root, [each], root.before.id, new Set());
      } catch (error) {
        console.warn(`[turn-snapshots] couldn't put a file back in restore ${journal.id}:`, error);
        state = error instanceof ChangedMeanwhile ? 'changed_by_someone' : 'failed';
        unsettled = true;
      }
      files.set(each.index, { path: shown(root, each.path), label: root.place.label, state });
    }
  }
  journal.files = [...files.entries()].sort(([a], [b]) => a - b).map(([, file]) => file)
    .sort((a, b) => Number(settled(a.state)) - Number(settled(b.state))).slice(0, SHOWN_FILES);
  journal.state = unsettled ? 'needs_attention' : 'put_back';
  saveIfPossible(journal);
}
const settled = (state: string) => state === 'as_it_was' || state === 'put_back';

interface Swap {
  path: string;
  expect: FileState | null;
  want: FileState | null;
  index: number;
}

const onDisk = (root: JournalRoot, file: string) => path.join(/* turbopackIgnore: true */ root.unit.top, file);
const shown = (root: JournalRoot, file: string) => (root.unit.prefix && file.startsWith(`${root.unit.prefix}/`) ? file.slice(root.unit.prefix.length + 1) : file);

/**
 * What a file holds, under exactly this name. On a disk that ignores case,
 * `Foo.ts` also answers for `foo.ts`, so when a restore covers both, the
 * names on disk decide which one it is.
 */
async function stateOf(root: JournalRoot, file: string): ReturnType<typeof fileOnDisk> {
  const place = onDisk(root, file);
  const state = await fileOnDisk(place);
  if (!state || root.entries.filter((entry) => entry.path.toLowerCase() === file.toLowerCase()).length < 2) return state;
  const folder = path.dirname(place);
  const names = canonicalPath(folder) === folder ? await fs.promises.readdir(/* turbopackIgnore: true */ folder) : [];
  return names.includes(path.basename(place)) ? state : null;
}

const temporary = (id: string, root: JournalRoot, file: string, index: number) =>
  path.join(/* turbopackIgnore: true */ path.dirname(onDisk(root, file)), `.ri-restore-${id.slice(-12)}-${index}`);

/**
 * Take files from one state to the other: the ones leaving first, then the
 * folders that leaves empty, then the ones arriving, so a file can take a
 * folder's place and the other way around.
 */
async function swap(id: string, root: JournalRoot, files: Swap[], target: string, started: Set<number>): Promise<void> {
  // The folder named in the plan, still standing where it was.
  if (canonicalPath(root.unit.path) !== root.unit.path) throw new ChangedMeanwhile("The chat's folder was moved or replaced.");
  const leaving = files.filter((file) => !file.want);
  for (const file of leaving) {
    await checkFolders(root, file.path);
    await checkUnchanged(root, file);
    started.add(file.index);
    await fs.promises.unlink(/* turbopackIgnore: true */ onDisk(root, file.path));
  }
  await removeEmptied(root, leaving.map((file) => file.path), target);
  for (const file of files) if (file.want) await arrive(id, root, file, file.want, started);
}

/** No link may stand among a file's folders, or the write would land somewhere else. */
async function checkFolders(root: JournalRoot, file: string, make = false): Promise<void> {
  for (const folder of foldersOf(root.unit.prefix, file)) {
    const place = onDisk(root, folder);
    const stat = await fs.promises.lstat(/* turbopackIgnore: true */ place).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (stat ? !stat.isDirectory() : !make) throw new ChangedMeanwhile(`${shown(root, folder)} was replaced while files were being restored.`);
    if (!stat) await fs.promises.mkdir(/* turbopackIgnore: true */ place);
  }
}

async function checkUnchanged(root: JournalRoot, file: Swap): Promise<void> {
  const now = await stateOf(root, file.path);
  if (now === 'other' || !sameState(now, file.expect, root.modes)) throw new ChangedMeanwhile(`${shown(root, file.path)} changed while files were being restored.`);
}

async function arrive(id: string, root: JournalRoot, file: Swap, want: FileState, started: Set<number>): Promise<void> {
  const bytes = await readBlob(root.unit.store, want.id);
  const place = onDisk(root, file.path);
  const beside = temporary(id, root, file.path, file.index);
  await checkUnchanged(root, file);
  started.add(file.index);
  await checkFolders(root, file.path, true);
  try {
    if (want.mode === '120000') await fs.promises.symlink(/* turbopackIgnore: true */ bytes, /* turbopackIgnore: true */ beside);
    else {
      const old = file.expect && file.expect.mode !== '120000' ? (await fs.promises.stat(/* turbopackIgnore: true */ place)).mode & 0o777 : null;
      const handle = await fs.promises.open(/* turbopackIgnore: true */ beside, 'wx', want.mode === '100755' ? 0o777 : 0o666);
      try {
        await handle.writeFile(bytes);
        // The permissions it had, with only the executable bit as pictured.
        if (old !== null && root.modes) await handle.chmod(want.mode === '100755' ? old | ((old & 0o444) >> 2) : old & ~0o111);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    // As late as it can be: the next line replaces it.
    await checkUnchanged(root, file);
    await fs.promises.rename(/* turbopackIgnore: true */ beside, /* turbopackIgnore: true */ place);
  } catch (error) {
    await fs.promises.rm(/* turbopackIgnore: true */ beside, { force: true }).catch(() => {});
    throw error;
  }
}

/** Remove folders the leaving files emptied, unless the picture being restored has them. Never one with anything in it. */
async function removeEmptied(root: JournalRoot, files: string[], target: string): Promise<void> {
  const folders = [...new Set(files.flatMap((file) => foldersOf(root.unit.prefix, file)))];
  if (folders.length === 0) return;
  const belong = await foldersIn(root.unit.store, target, folders);
  for (const folder of folders.filter((each) => !belong.has(each)).sort((a, b) => b.length - a.length)) {
    await fs.promises.rmdir(/* turbopackIgnore: true */ onDisk(root, folder)).catch(() => {});
  }
}

// ─── After a stop ─────────────────────────────────────────────

function resultOf(journal: Journal): RestoreResult {
  const roots: RestoreStep['roots'] = journal.roots.map((root) => ({
    ...root.place, before: root.before.id, after: root.after?.id ?? null, gitBefore: root.before.git, gitAfter: root.after?.git ?? null,
  }));
  return {
    state: journal.state === 'putting_back' ? 'applying' : journal.state,
    problem: journal.problem,
    fileCount: journal.roots.reduce((n, root) => n + root.entries.length, 0),
    files: journal.files,
    step: journal.state === 'done' || journal.state === 'kept' ? { id: journal.id, kind: 'restore', roots } : null,
  };
}

const pathsOf = (journal: Journal) => journal.roots.map((root) => root.unit.path);

/** A person's answer to a restore that needs attention: try again to put its files back, or leave them as they are. */
export function settleRestore(id: string, choice: 'put_back' | 'keep'): Promise<RestoreResult | null> {
  return once(id, async () => {
    const journal = read(id);
    if (journal?.state !== 'needs_attention') return journal ? resultOf(journal) : null;
    if (choice === 'put_back') {
      if (writersOver(pathsOf(journal), id).length > 0) return resultOf(journal);
      await putBack(journal, null);
    } else {
      await closingPictures(journal);
      journal.state = 'kept';
      save(journal);
    }
    letGo(id, journal);
    return resultOf(journal);
  });
}

function journals(): Journal[] {
  let names: string[];
  try {
    names = fs.readdirSync(/* turbopackIgnore: true */ restoresDir());
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const id = name.endsWith('.json') ? name.slice(0, -5) : '';
    try {
      return ID.test(id) ? [read(id)!] : [];
    } catch (error) {
      console.error(`[turn-snapshots] couldn't read the journal of restore ${id}:`, error);
      return [];
    }
  });
}

/**
 * At start: put back whatever a restore cut off by a crash had changed, and
 * hold the folders of any that still needs a person. Called before anything
 * can run in them.
 */
export async function recoverRestores(): Promise<void> {
  for (const journal of journals()) {
    if (journal.state === 'done' || journal.state === 'put_back' || journal.state === 'kept') continue;
    reserve(journal.id, pathsOf(journal), journal.state === 'needs_attention');
    if (journal.state === 'needs_attention') continue;
    await once(journal.id, async () => {
      try {
        await putBack(journal, journal.problem ?? 'Ri stopped before it finished.');
      } catch (error) {
        console.error(`[turn-snapshots] couldn't put back restore ${journal.id}:`, error);
        journal.state = 'needs_attention';
        save(journal);
      }
      letGo(journal.id, journal);
    });
  }
}

/** Restores whose pictures must be kept whatever their age, after dropping the records of old finished ones. */
export function activeRestores(now = Date.now()): Set<string> {
  const active = new Set<string>(running.keys());
  for (const journal of journals()) {
    if (journal.state === 'applying' || journal.state === 'putting_back' || journal.state === 'needs_attention') active.add(journal.id);
    else if (now - Date.parse(journal.startedAt) > KEEP_MS) fs.rmSync(/* turbopackIgnore: true */ journalFile(journal.id), { force: true });
  }
  return active;
}

/** For tests: forget what was running, as a crash would. */
export function _forgetRunning(): void {
  running.clear();
}
