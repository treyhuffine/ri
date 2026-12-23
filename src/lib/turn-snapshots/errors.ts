import type { SnapshotProblem } from './types';

/** Why a snapshot couldn't be taken. `reason` is what the person is told. */
export class SnapshotError extends Error {
  constructor(readonly reason: SnapshotProblem, detail?: string) {
    super(detail ?? reason);
    this.name = 'SnapshotError';
  }
}

/** A snapshot, or a file in it, that this device no longer keeps or can't trust. */
export class SnapshotGoneError extends Error {
  constructor(message = 'This device no longer keeps that snapshot.') {
    super(message);
    this.name = 'SnapshotGoneError';
  }
}

export function problemOf(error: unknown): SnapshotProblem {
  if (error instanceof SnapshotError) return error.reason;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'folder_missing';
  if (code === 'EACCES' || code === 'EPERM') return 'no_permission';
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'low_disk';
  return 'git_failed';
}
