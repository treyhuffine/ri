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
import { markStuck, release, reserve } from './reservations';
import { _forgetUnsaved, allJournals, forgetJournal, readJournal, saveIfPossible, saveJournal, saveTheRest, type Entry, type Journal, type JournalRoot } from './restore-journal';
import { buildPlan, changedPaths, dropPictures, foldersOf, sameState, type WorkingRoot } from './restore-plan';
import { SHOWN_FILES, type RestoreAnswer, type RestorePlan, type RestoreRequest, type RestoreResult, type RestoreStep } from './restore-types';
import { KEEP_MS } from './retention';
import { canonicalPath } from './roots';
import { captureUnit, fileOnDisk, filesIn, foldersIn, openBlobs, type BlobReader, type FileState } from './store';
import { settleTurnsOver, writersOver } from './writers';

const running = processState('turn-snapshots.restores', () => new Map<string, Promise<unknown>>());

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
  await settleTurnsOver(changedPaths(request));
  return (await look(request)).plan;
}

/** The plan as things stand. What it showed stays readable, and its pictures don't outlive it. */
async function look(request: RestoreRequest) {
  const made = await buildPlan(request, (paths) => writersOver(paths, request.id), { picture: 'preview' });
  await dropPictures(request.id, made.roots, 'preview');
  return made;
}

export async function restoreStatus(id: string): Promise<RestoreResult | null> {
  const journal = readJournal(id);
  if (journal) return resultOf(journal);
  // Still checking the folder. Nothing is written yet, and may be in a moment.
  return running.has(id) ? { state: 'applying', problem: null, fileCount: 0, files: [], step: null } : null;
}

/** Restore what `planHash` describes, or say why not and write nothing. */
export function applyRestore(request: RestoreRequest, planHash: string, acceptPartial: boolean): Promise<RestoreAnswer> {
  return once(request.id, async () => {
    const earlier = readJournal(request.id);
    // Asked again after an answer was lost: the first one stands.
    if (earlier) return { ok: true, result: resultOf(earlier) };
    await settleTurnsOver(changedPaths(request));
    const { plan: seen, paths } = await look(request);
    // Looking for writers and reserving are one tick, so no turn starts in between.
    const blockers = writersOver(paths, request.id);
    if (blockers.length > 0) return { ok: false, refused: 'blocked', plan: { ...seen, blockers, status: 'blocked' } };
    if (seen.hash !== planHash) return { ok: false, refused: 'stale', plan: seen };
    if (seen.status === 'nothing' || seen.status === 'blocked') return { ok: false, refused: seen.status, plan: seen };
    if (seen.status === 'partial' && !acceptPartial) return { ok: false, refused: 'needs_choice', plan: seen };
    reserve(request.id, paths);
    let journal: Journal | null = null;
    let pictured: WorkingRoot[] = [];
    try {
      // Again, now that nobody else can start here. It's what the folders can go back to.
      const { plan, roots } = await buildPlan(request, () => [], { picture: 'before' });
      pictured = roots;
      if (plan.hash !== planHash) return { ok: false, refused: 'stale', plan };
      journal = {
        v: 1, id: request.id, chatSessionId: request.chatSessionId, startedAt: new Date().toISOString(), state: 'applying', problem: null, started: null, files: [],
        roots: roots.flatMap((root) => (root.problem || root.entries.length === 0 ? [] : [{
          place: root.place, unit: root.unit!, modes: root.current!.modes, target: root.target!, before: root.current!, after: null, entries: root.entries,
        }])),
      };
      // Everything to be written, and everything that may have to be written
      // back, is read once first. A damaged copy stops it here.
      for (const root of journal.roots) await withBlobs(root, async (blobs) => {
        for (const entry of root.entries) for (const state of [entry.to, entry.from]) if (state) await blobs.read(state.id);
      });
      saveTheRest();
      saveJournal(journal);
      pictured = [];
      await carryOut(journal);
      return { ok: true, result: resultOf(journal) };
    } finally {
      // Stopped before there was anything to go back from.
      await dropPictures(request.id, pictured, 'before');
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

async function withBlobs<T>(root: JournalRoot, work: (blobs: BlobReader) => Promise<T>): Promise<T> {
  const blobs = openBlobs(root.unit.store);
  try {
    return await work(blobs);
  } finally {
    blobs.close();
  }
}

async function carryOut(journal: Journal): Promise<void> {
  const all = numbered(journal);
  const started = new Set<number>();
  try {
    for (const root of journal.roots) {
      const mine = all.filter((each) => each.root === root).map(({ entry, index }) => ({ path: entry.path, expect: entry.from, want: entry.to, index }));
      await withBlobs(root, (blobs) => swap(journal.id, root, mine, root.target, started, blobs));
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
    saveJournal({ ...journal, state: 'done' });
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
      else if (now !== 'other' && sameState(now, entry.to, root.modes) && started(index)) back.push({ path: entry.path, expect: entry.to, want: entry.from, index });
      else {
        // Not touched by Ri, so whatever is there is somebody's own work and
        // the right thing to leave, even when it's what Ri would have written.
        // Touched, it's on top of a restored file.
        say('changed_by_someone');
        unsettled ||= started(index);
      }
    }
    // One at a time, so one that can't go back doesn't keep the others from it.
    const order = [...back.filter((each) => !each.want), ...back.filter((each) => each.want)];
    await withBlobs(root, async (blobs) => {
      for (const each of order) {
        let state: RestoreResult['files'][number]['state'] = 'put_back';
        try {
          await swap(journal.id, root, [each], root.before.id, new Set(), blobs);
        } catch (error) {
          console.warn(`[turn-snapshots] couldn't put a file back in restore ${journal.id}:`, error);
          state = error instanceof ChangedMeanwhile ? 'changed_by_someone' : 'failed';
          unsettled = true;
        }
        files.set(each.index, { path: shown(root, each.path), label: root.place.label, state });
      }
    });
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

/** What is at a file's place. Folders with nothing in them are nothing: a picture has none, so nobody would know why the file can't go there. */
async function stateOf(root: JournalRoot, file: string): ReturnType<typeof fileOnDisk> {
  const state = await fileOnDisk(onDisk(root, file));
  return state === 'other' && await emptyFolders(onDisk(root, file)) ? null : state;
}

/** This folder and the ones in it, innermost first, when there's nothing else in any of them. */
async function emptyFolders(folder: string, found: string[] = []): Promise<string[] | null> {
  const inside = await fs.promises.readdir(/* turbopackIgnore: true */ folder, { withFileTypes: true }).catch(() => null);
  if (!inside || inside.some((each) => !each.isDirectory()) || found.length > SHOWN_FILES) return null;
  for (const each of inside) if (!await emptyFolders(path.join(/* turbopackIgnore: true */ folder, each.name), found)) return null;
  found.push(folder);
  return found;
}

const temporary = (id: string, root: JournalRoot, file: string, index: number) =>
  path.join(/* turbopackIgnore: true */ path.dirname(onDisk(root, file)), `.ri-restore-${id.slice(-12)}-${index}`);

/**
 * Take files from one state to the other: the ones leaving first, then the
 * folders that leaves empty, then the ones arriving, so a file can take a
 * folder's place and the other way around.
 */
async function swap(id: string, root: JournalRoot, files: Swap[], target: string, started: Set<number>, blobs: BlobReader): Promise<void> {
  // The folder named in the plan, still standing where it was.
  if (canonicalPath(root.unit.path) !== root.unit.path) throw new ChangedMeanwhile("The chat's folder was moved or replaced.");
  const leaving = files.filter((file) => !file.want);
  for (const file of leaving) {
    await checkFolders(root, file.path);
    await checkUnchanged(root, file);
    await fs.promises.unlink(/* turbopackIgnore: true */ onDisk(root, file.path));
    started.add(file.index);
  }
  await removeEmptied(root, leaving.map((file) => file.path), target);
  for (const file of files) if (file.want) await arrive(id, root, file, file.want, started, blobs);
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

async function arrive(id: string, root: JournalRoot, file: Swap, want: FileState, started: Set<number>, blobs: BlobReader): Promise<void> {
  const bytes = await blobs.read(want.id);
  const place = onDisk(root, file.path);
  const beside = temporary(id, root, file.path, file.index);
  await checkUnchanged(root, file);
  await checkFolders(root, file.path, true);
  try {
    if (want.mode === '120000') await fs.promises.symlink(/* turbopackIgnore: true */ bytes, /* turbopackIgnore: true */ beside);
    else {
      const old = file.expect && file.expect.mode !== '120000' ? (await fs.promises.stat(/* turbopackIgnore: true */ place)).mode & 0o777 : null;
      // One that was private is never readable by others, not even while it's written.
      const handle = await fs.promises.open(/* turbopackIgnore: true */ beside, 'wx', old !== null ? 0o600 : want.mode === '100755' ? 0o777 : 0o666);
      try {
        await handle.writeFile(bytes);
        // The permissions it had, with only the executable bit as pictured, where pictures say anything about it.
        if (old !== null) await handle.chmod(!root.modes ? old : want.mode === '100755' ? old | ((old & 0o444) >> 2) : old & ~0o111);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    // As late as it can be: the last line here replaces it. A folder only goes while it's empty.
    await checkUnchanged(root, file);
    if (!file.expect) for (const folder of await emptyFolders(place) ?? []) await fs.promises.rmdir(/* turbopackIgnore: true */ folder);
    await fs.promises.rename(/* turbopackIgnore: true */ beside, /* turbopackIgnore: true */ place);
    started.add(file.index);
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
    fileCount: journal.roots.reduce((n, root) => n + root.entries.length - (root.stayed?.length ?? 0), 0),
    files: journal.files,
    step: journal.state === 'done' || journal.state === 'kept' ? { id: journal.id, kind: 'restore', roots } : null,
  };
}

const pathsOf = (journal: Journal) => journal.roots.map((root) => root.unit.path);

/** A person's answer to a restore that needs attention: try again to put its files back, or leave them as they are. */
export function settleRestore(id: string, choice: 'put_back' | 'keep'): Promise<RestoreResult | null> {
  return once(id, async () => {
    const journal = readJournal(id);
    if (journal?.state !== 'needs_attention') return journal ? resultOf(journal) : null;
    if (choice === 'put_back') {
      if (writersOver(pathsOf(journal), id).length > 0) return resultOf(journal);
      await putBack(journal, null);
    } else {
      await closingPictures(journal);
      for (const root of journal.roots) {
        const states = await Promise.all(root.entries.map((entry) => stateOf(root, entry.path).catch(() => 'other' as const)));
        root.stayed = root.entries.filter((entry, i) => { const now = states[i]!; return now !== 'other' && sameState(now, entry.from, root.modes); }).map((entry) => entry.path);
      }
      journal.state = 'kept';
      saveJournal(journal);
    }
    letGo(id, journal);
    return resultOf(journal);
  });
}

/**
 * At start: put back whatever a restore cut off by a crash had changed, and
 * hold the folders of any that still needs a person. Called before anything
 * can run in them.
 */
export async function recoverRestores(): Promise<void> {
  for (const journal of allJournals()) {
    if (journal.state === 'done' || journal.state === 'put_back' || journal.state === 'kept') continue;
    reserve(journal.id, pathsOf(journal), journal.state === 'needs_attention');
    if (journal.state === 'needs_attention') continue;
    await once(journal.id, async () => {
      try {
        await putBack(journal, journal.problem ?? 'Ri stopped before it finished.');
      } catch (error) {
        console.error(`[turn-snapshots] couldn't put back restore ${journal.id}:`, error);
        journal.state = 'needs_attention';
        saveJournal(journal);
      }
      letGo(journal.id, journal);
    });
  }
}

/** Restores whose pictures must be kept whatever their age, after dropping the records of old finished ones. */
export function activeRestores(now = Date.now()): Set<string> {
  const active = new Set<string>(running.keys());
  try {
    saveTheRest();
  } catch { /* Still no room. The next restore, or the next cleanup, tries again. */ }
  for (const journal of allJournals()) {
    if (journal.state === 'applying' || journal.state === 'putting_back' || journal.state === 'needs_attention') active.add(journal.id);
    else if (now - Date.parse(journal.startedAt) > KEEP_MS) forgetJournal(journal.id);
  }
  return active;
}

/** For tests: forget what was running, as a crash would. */
export function _forgetRunning(): void {
  running.clear();
  _forgetUnsaved();
}
