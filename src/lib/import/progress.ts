import { processState } from '@/lib/process-state';

/**
 * How bringing chats in is going, kept by the home that does the work. It can
 * take minutes, so a page that was reloaded, or lost its connection halfway,
 * asks here instead of guessing.
 */
export interface ImportProgress {
  /** Going on now, everything asked for added up. Null when nothing is. */
  running: { done: number; total: number } | null;
  /** How the last one ended, since the home started. */
  last: { imported: number; missed: number } | null;
}

const state = processState('import.progress', () => ({
  running: new Set<{ done: number; total: number }>(),
  last: null as ImportProgress['last'],
}));

export function importProgress(): ImportProgress {
  const runs = [...state.running];
  return {
    running: runs.length === 0 ? null : {
      done: runs.reduce((sum, run) => sum + run.done, 0),
      total: runs.reduce((sum, run) => sum + run.total, 0),
    },
    last: state.last,
  };
}

/** Counts one import of `total` chats while `work` goes through them, calling `step` after each. */
export async function trackImport<T extends { importedSessions: number; syncedSessions: number; failures: unknown[] }>(
  total: number,
  work: (step: () => void) => Promise<T>,
): Promise<T> {
  const run = { done: 0, total };
  state.running.add(run);
  // An import that never got to its chats didn't bring any in.
  let last: NonNullable<ImportProgress['last']> = { imported: 0, missed: total };
  try {
    const result = await work(() => { run.done += 1; });
    last = { imported: result.importedSessions + result.syncedSessions, missed: result.failures.length };
    return result;
  } finally {
    state.running.delete(run);
    state.last = last;
  }
}
