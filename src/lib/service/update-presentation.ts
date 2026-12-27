import type { LocalRelease, RollbackStatus, UpdateRecord, UpdateRelease } from './update';
import type { MaintenanceWindow, UpdateAction } from './update-settings';
import { GETTING_READY, QUIET_REASON, updateTiming } from './update-timing';

export function maintenanceWindowText(window: MaintenanceWindow) {
  const time = (hour: number) => `${String(hour % 24).padStart(2, '0')}:00`;
  return `between ${time(window.hour)} and ${time(window.hour + window.durationHours)} (${window.timeZone})`;
}

/** What a waiting update is waiting for, as Settings and `ri status` say it (7.1). */
export function updateWaitingText(update: Pick<UpdateRecord, 'reason' | 'heldUntil'>, now = Date.now()) {
  if (update.heldUntil && Date.parse(update.heldUntil) > now) return `You asked to update later. Ri asks again when it's quiet after ${new Date(update.heldUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  const reason = (update.reason ?? GETTING_READY).replace(/^waiting for /i, '').replace(/\.$/, '');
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
 * answers. One they asked for, now or when idle, needs no answer: the rail says
 * what it waits for. */
export function readyUpdateNotice(status: { canUseUpdates: boolean; update?: Pick<UpdateRecord, 'phase' | 'heldUntil' | 'release' | 'automatic' | 'local'> }, now = Date.now()) {
  const update = status.update;
  if (!status.canUseUpdates || update?.phase !== 'waiting' || !update.automatic || !update.release) return null;
  if (update.heldUntil && Date.parse(update.heldUntil) > now) return null;
  // A build from a checkout has no feed entry, so no notes.
  return { label: releaseLabel(update.release, update.local), notes: update.release.notes ?? '' };
}

/** What the card tells the person who selected Update now there: that it was heard,
 * what it waits for and, if it comes to that, that it failed. Null once there's nothing to say. */
export function askedUpdateNotice(update: Pick<UpdateRecord, 'phase' | 'reason' | 'heldUntil' | 'release' | 'automatic' | 'approved' | 'local' | 'error'>) {
  if (!update.release) return null;
  const label = releaseLabel(update.release, update.local);
  if (update.phase === 'failed') return { title: `Ri ${label} didn't install`, detail: update.error ?? 'Ri is still on the version it had.', endsWork: false, failed: true };
  if (update.phase !== 'waiting' || update.automatic || !update.approved) return null;
  if (gettingReady(update)) return { title: `Updating to Ri ${label}`, detail: 'Getting ready. You can keep working until Ri restarts.', endsWork: false, failed: false };
  const waiting = updateWaitingText(update);
  return { title: `Ri ${label} is waiting to update`, detail: waiting.startsWith('Waiting for') ? `${waiting}. Ri updates by itself after that.` : `${waiting}.`,
    endsWork: countsRunningWork(update.reason), failed: false };
}

/** What Update now would end, as the card and Settings ask about it first.
 * `resumes` where the chats carry on by themselves afterwards. */
export function endsWorkText({ work, resumes }: { work: string[]; resumes: boolean }) {
  const all = work.length > 1 ? `${work.slice(0, -1).join(', ')} and ${work.at(-1)}` : work[0];
  if (!work.some(item => / chats?$/.test(item))) return `This ends ${all}.`;
  return `This ends ${all}. ${resumes ? 'Chats pick up where they left off after the update.' : 'Ended chats wait for the next message.'}`;
}

/** Asked for, and nothing found to wait for yet. */
export function gettingReady(update: Pick<UpdateRecord, 'phase' | 'reason'>) {
  return update.phase === 'waiting' && (update.reason ?? GETTING_READY) === GETTING_READY;
}

/** The update as it will be once the Home takes this in, so the screen changes on
 * the click. The Home's own answer replaces it, and a refusal puts it back. */
export function answeredUpdate<T extends UpdateRecord & { busy: boolean; policy?: { auto: boolean } | null }>(update: T, { action }: Pick<UpdateAction, 'action'>, now = Date.now()): T {
  if (action === 'later') {
    if (update.phase !== 'waiting') return update;
    return update.automatic || (update.policy?.auto && !update.local) ? { ...update, automatic: true, now: undefined, heldUntil: new Date(now + updateTiming().holdMs).toISOString() }
      : { ...update, phase: 'ready', approved: false, reason: undefined };
  }
  if (action === 'apply' || action === 'apply-now') {
    const asked = { ...update, approved: true, now: true, automatic: false, reason: GETTING_READY, error: undefined, heldUntil: undefined };
    return ['ready', 'waiting'].includes(update.phase) ? { ...asked, phase: 'waiting' } : { ...asked, busy: true };
  }
  if (action === 'when-idle') {
    const asked = { ...update, approved: true, now: false, automatic: false, reason: QUIET_REASON, error: undefined, heldUntil: undefined };
    return ['ready', 'waiting'].includes(update.phase) ? { ...asked, phase: 'waiting' } : { ...asked, busy: true };
  }
  if (action === 'download') return { ...update, phase: 'downloading', bytes: 0, error: undefined, busy: true };
  return { ...update, busy: true };
}

export function updateStatusText(update: UpdateRecord & { busy?: boolean }) {
  // Update now fetches a release it doesn't have yet, and looks it up first.
  if (update.approved && update.busy && ['available', 'failed'].includes(update.phase)) return 'Getting the update…';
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
