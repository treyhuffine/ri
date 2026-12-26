import type { LocalRelease, RollbackStatus, UpdateRecord, UpdateRelease } from './update';
import type { MaintenanceWindow } from './update-settings';

export function maintenanceWindowText(window: MaintenanceWindow) {
  const time = (hour: number) => `${String(hour % 24).padStart(2, '0')}:00`;
  return `between ${time(window.hour)} and ${time(window.hour + window.durationHours)} (${window.timeZone})`;
}

/** What a waiting update is waiting for, as Settings and `ri status` say it (7.1). */
export function updateWaitingText(update: Pick<UpdateRecord, 'reason' | 'heldUntil'>, now = Date.now()) {
  if (update.heldUntil && Date.parse(update.heldUntil) > now) return `You asked to update later. Ri asks again when it's quiet after ${new Date(update.heldUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  const reason = (update.reason ?? 'Getting ready to update').replace(/^waiting for /i, '').replace(/\.$/, '');
  if (countsRunningWork(update.reason)) return `Waiting for ${reason} to finish`;
  // A problem, such as a full disk, is already a sentence.
  return /^[A-Z]/.test(reason) ? reason : `Waiting for ${reason}`;
}

/** Whether an update waits on running work, which updating now would end. Nothing else is helped by that. */
export function countsRunningWork(reason: string | undefined) {
  return /^\d+ /.test(reason ?? '');
}

/**
 * The rail's row while an installed update waits on running work, or null.
 * Only for people who can act on updates, and only while one waits: what it
 * says is what Settings and `ri status` say (`updateWaitingText`).
 */
export function railUpdateNotice(status: { canUseUpdates: boolean; update?: Pick<UpdateRecord, 'phase' | 'reason' | 'heldUntil'> } | undefined, now = Date.now()): string | null {
  if (!status?.canUseUpdates || status.update?.phase !== 'waiting') return null;
  return updateWaitingText(status.update, now);
}

/** A release's name, as `ri update` and `ri status` say it: a build from a
 * checkout by its commit, since its version can match the one running. */
export function releaseLabel(release: Pick<UpdateRelease, 'version'>, local?: LocalRelease) {
  return local?.commit ? `main ${local.commit.slice(0, 8)}` : release.version;
}

/** The card for an update Ri will install by itself, until it does or the person
 * postpones it. One they asked for needs no answer: the rail says what it waits for. */
export function readyUpdateNotice(status: { canUseUpdates: boolean; update?: Pick<UpdateRecord, 'phase' | 'heldUntil' | 'release' | 'automatic' | 'local'> }, now = Date.now()) {
  const update = status.update;
  if (!status.canUseUpdates || update?.phase !== 'waiting' || !update.automatic || !update.release) return null;
  if (update.heldUntil && Date.parse(update.heldUntil) > now) return null;
  // A build from a checkout has no feed entry, so no notes.
  return { label: releaseLabel(update.release, update.local), notes: update.release.notes ?? '' };
}

export function updateStatusText(update: UpdateRecord & { busy?: boolean }) {
  if (update.phase === 'downloading') return (update.bytes ?? 0) >= (update.release?.runtime.size ?? Infinity) ? 'Verifying and preparing the downloaded runtime…' : 'Downloading update…';
  if (update.phase === 'waiting') return updateWaitingText(update);
  const phases: Record<UpdateRecord['phase'], string> = {
    idle: update.busy ? 'Checking for updates…' : 'Up to date',
    available: 'Update available', downloading: 'Downloading update…', ready: 'Downloaded and verified',
    waiting: 'Waiting for work to finish', draining: 'Waiting for active work and saving changes…',
    checkpointing: 'Backing up your data…', validating: 'Applying and checking database migrations…',
    committed: 'Up to date', failed: 'Update needs attention', 'recovery-required': 'Recovery required',
  };
  return phases[update.phase];
}

export function updateProgress(update: UpdateRecord) {
  if (update.phase !== 'downloading') return null;
  const total = update.release?.runtime.size;
  const bytes = Math.max(0, Math.min(update.bytes ?? 0, total ?? Infinity));
  const mib = (value: number) => (value / 1024 ** 2).toFixed(1);
  return {
    percent: total ? Math.min(100, Math.floor(bytes / total * 100)) : undefined,
    text: total ? `${mib(bytes)} of ${mib(total)} MiB downloaded` : `${mib(bytes)} MiB downloaded`,
  };
}

/** What going back one release would lose, shown before anyone confirms it (7.6). */
export function describeRollback(rootLabel: string, state: RollbackStatus) {
  if (!state.available) return state.reason ?? 'Rollback is not available.';
  const changes = state.changes;
  const lost = changes ? [
    changes.messages && `${changes.messages} chat message${changes.messages === 1 ? '' : 's'}`,
    changes.chats && `${changes.chats} chat${changes.chats === 1 ? '' : 's'} changed`,
    changes.tasks && `${changes.tasks} task${changes.tasks === 1 ? '' : 's'} changed`,
    changes.notes && `${changes.notes} note${changes.notes === 1 ? '' : 's'} changed`,
  ].filter(Boolean) : [];
  return [
    `Roll ${rootLabel} back to the version it ran before the update at ${new Date(state.createdAt!).toLocaleString()}?`,
    lost.length ? `Everything written since then would be lost: ${lost.join(', ')}.` : 'Nothing has been written since then.',
    'Work the newer version already did, such as a message it sent, may happen again, because the restored records no longer show it.',
    'Any chat still running ends when it restarts.',
    `Rollback is possible until ${new Date(state.expiresAt!).toLocaleString()}.`,
  ].join('\n');
}
