/**
 * The record a restore keeps on its device: every file it was going to
 * change, what each held and what each was to hold. It's written before the
 * first of them is touched, so a stop at any point can be finished, and it's
 * what an undo goes by afterwards.
 */

import fs from 'node:fs';
import path from 'node:path';
import { processState } from '@/lib/process-state';
import { writeFileAtomic } from '@/lib/worker/durable-file';
import type { PlanRoot, RestoreResult } from './restore-types';
import type { SnapshotUnit } from './roots';
import { snapshotsDir, type FileState } from './store';
import type { GitPosition } from './types';

/** One file to change. Paths are from `top`, with `/`. */
export interface Entry {
  path: string;
  from: FileState | null;
  to: FileState | null;
  staged: boolean;
}
export interface JournalRoot {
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
  /** Files that never changed, in one a person kept unfinished. */
  stayed?: string[];
}
export interface Journal {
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

const restoresDir = () => path.join(/* turbopackIgnore: true */ snapshotsDir(), 'restores');
const ID = /^[0-9a-f-]{36}$/;
const journalFile = (id: string) => {
  if (!ID.test(id)) throw new Error('Not a restore id.');
  return path.join(/* turbopackIgnore: true */ restoresDir(), `${id}.json`);
};

/** Ones whose last state couldn't be written, on a full disk above all. The next start would act on the older one. */
const unsaved = processState('turn-snapshots.unsaved-journals', () => new Map<string, Journal>());

export function saveJournal(journal: Journal): void {
  writeFileAtomic(journalFile(journal.id), JSON.stringify(journal));
  unsaved.delete(journal.id);
}

/** Putting files back goes on without a record. */
export function saveIfPossible(journal: Journal): void {
  try {
    saveJournal(journal);
  } catch (error) {
    unsaved.set(journal.id, structuredClone(journal));
    console.error(`[turn-snapshots] couldn't record restore ${journal.id}:`, error);
  }
}

/** Write what couldn't be written before. Throws while it still can't, and then no new restore may start. */
export function saveTheRest(): void {
  for (const journal of [...unsaved.values()]) saveJournal(journal);
}

export function readJournal(id: string): Journal | null {
  const pending = unsaved.get(id);
  if (pending) return structuredClone(pending);
  try {
    return JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ journalFile(id), 'utf8')) as Journal;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function allJournals(): Journal[] {
  let names: string[];
  try {
    names = fs.readdirSync(/* turbopackIgnore: true */ restoresDir());
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const id = name.endsWith('.json') ? name.slice(0, -5) : '';
    try {
      return ID.test(id) ? [readJournal(id)!] : [];
    } catch (error) {
      console.error(`[turn-snapshots] couldn't read the journal of restore ${id}:`, error);
      return [];
    }
  });
}

export function forgetJournal(id: string): void {
  fs.rmSync(/* turbopackIgnore: true */ journalFile(id), { force: true });
}

/** For tests: what a process that stopped would no longer know. */
export const _forgetUnsaved = () => unsaved.clear();
