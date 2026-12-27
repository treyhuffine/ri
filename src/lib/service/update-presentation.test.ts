import { expect, it } from 'vitest';
import type { Release } from './release-trust';
import type { UpdateRecord } from './update';
import { answeredUpdate, askedUpdateNotice, endsWorkText, maintenanceWindowText, railUpdateNotice, readyUpdateNotice, releaseLabel, updateProgress, updateStatusText } from './update-presentation';

const record: UpdateRecord = { format: 1, phase: 'downloading', changedAt: '', release: { runtime: { size: 4 * 1024 ** 2 } } as Release };
it('distinguishes byte transfer from verification after the last byte', () => {
  expect(updateStatusText({ ...record, bytes: 2 * 1024 ** 2 })).toBe('Downloading update…');
  expect(updateProgress({ ...record, bytes: 2 * 1024 ** 2 })).toEqual({ percent: 50, text: '2.0 of 4.0 MiB downloaded' });
  expect(updateStatusText({ ...record, bytes: 4 * 1024 ** 2 })).toMatch(/Verifying/);
  expect(updateProgress({ ...record, bytes: 10 * 1024 ** 2 })?.percent).toBe(100);
});
it('retains the waiting reason and identifies maintenance phases while busy', () => {
  expect(updateStatusText({ ...record, phase: 'waiting', reason: '2 chats', busy: true })).toBe('Waiting for 2 chats to finish');
  expect(updateStatusText({ ...record, phase: 'waiting', reason: 'a quiet moment' })).toBe('Waiting for a quiet moment');
  // Asked for, and still checking the release: it isn't waiting on anything.
  expect(updateStatusText({ ...record, phase: 'waiting' })).toBe('Getting ready to update');
  expect(updateStatusText({ ...record, phase: 'waiting', reason: 'Not enough free disk space to update safely. The update needs 2.0 GiB free and 1.0 GiB is.' }))
    .toBe('Not enough free disk space to update safely. The update needs 2.0 GiB free and 1.0 GiB is');
  expect(updateStatusText({ ...record, phase: 'waiting', reason: 'Waiting for the maintenance window (UTC)' })).toBe('Waiting for the maintenance window (UTC)');
  expect(updateStatusText({ ...record, phase: 'waiting', heldUntil: new Date(Date.now() + 60_000).toISOString() })).toMatch(/^You asked to update later/);
  expect(updateStatusText({ ...record, phase: 'checkpointing', busy: true })).toBe('Backing up your data…');
  expect(updateStatusText({ ...record, phase: 'validating', busy: true })).toMatch(/migrations/);
  expect(updateProgress({ ...record, phase: 'ready' })).toBeNull();
});
it('shows windows that cross midnight in the selected zone', () => {
  expect(maintenanceWindowText({ hour: 23, durationHours: 3, timeZone: 'America/Denver' })).toBe('between 23:00 and 02:00 (America/Denver)');
});
it('puts a waiting update in the rail only for people who can act on it, and only while it waits', () => {
  const waiting = { ...record, phase: 'waiting' as const, reason: '8 chats, 2 background tasks' };
  expect(railUpdateNotice({ canUseUpdates: true, update: waiting })).toBe('Waiting for 8 chats, 2 background tasks to finish');
  // Someone who can't act on updates sees the refresh notice afterwards instead.
  expect(railUpdateNotice({ canUseUpdates: false, update: waiting })).toBeNull();
  for (const phase of ['idle', 'available', 'downloading', 'ready', 'draining', 'checkpointing', 'validating', 'committed', 'failed'] as const) {
    expect(railUpdateNotice({ canUseUpdates: true, update: { ...waiting, phase } })).toBeNull();
  }
  expect(railUpdateNotice({ canUseUpdates: true })).toBeNull();
  expect(railUpdateNotice(undefined)).toBeNull();
});

it('shows a downloaded update immediately, with its version and release notes', () => {
  const update = { ...record, phase: 'waiting' as const, automatic: true, release: { ...record.release!, version: '0.2.0', notes: 'Faster chats' } };
  expect(readyUpdateNotice({ canUseUpdates: true, update })).toEqual({ label: '0.2.0', notes: 'Faster chats' });
  expect(readyUpdateNotice({ canUseUpdates: false, update })).toBeNull();
  expect(readyUpdateNotice({ canUseUpdates: true })).toBeNull();
  // Asked for already, so there's nothing left to answer.
  expect(readyUpdateNotice({ canUseUpdates: true, update: { ...update, automatic: false } })).toBeNull();
  for (const phase of ['available', 'downloading', 'ready', 'draining', 'committed', 'failed'] as const) {
    expect(readyUpdateNotice({ canUseUpdates: true, update: { ...update, phase } })).toBeNull();
  }
});

it('names a build from a checkout by its commit, with no notes', () => {
  // What `offer` records: no feed entry, and the checkout's version can be the one running.
  const update: UpdateRecord = { format: 1, phase: 'waiting', changedAt: '', automatic: true,
    release: { version: '0.1.0', runtime: { id: 'a'.repeat(64) } }, local: { commit: 'fc418c0a4d2e9b7f', checkout: '/src/ri' } };
  expect(readyUpdateNotice({ canUseUpdates: true, update })).toEqual({ label: 'main fc418c0a', notes: '' });
  expect(releaseLabel(update.release!, update.local)).toBe('main fc418c0a');
  expect(releaseLabel(update.release!, {})).toBe('0.1.0');
  expect(releaseLabel(update.release!)).toBe('0.1.0');
});

it('keeps a postponed notice hidden until the hold ends', () => {
  const now = Date.now();
  const update = { ...record, phase: 'waiting' as const, automatic: true, heldUntil: new Date(now + 60_000).toISOString() };
  expect(readyUpdateNotice({ canUseUpdates: true, update }, now)).toBeNull();
  expect(readyUpdateNotice({ canUseUpdates: true, update }, now + 60_000)).not.toBeNull();
});

it('tells the person who asked what happens next, until it starts', () => {
  const update: UpdateRecord = { ...record, phase: 'waiting', approved: true, now: true, reason: 'Getting ready to update', release: { version: '0.2.0', runtime: { id: 'a'.repeat(64) } } };
  expect(askedUpdateNotice(update)).toEqual({ title: 'Updating to Ri 0.2.0', detail: 'Getting ready. You can keep working until Ri restarts.', endsWork: false, failed: false });
  expect(askedUpdateNotice({ ...update, reason: '2 chats' })).toEqual({ title: 'Ri 0.2.0 is waiting to update', detail: 'Waiting for 2 chats to finish. Ri updates by itself after that.', endsWork: true, failed: false });
  // Ending chats wouldn't help with these.
  expect(askedUpdateNotice({ ...update, reason: 'the backup to finish' })).toMatchObject({ detail: 'Waiting for the backup to finish. Ri updates by itself after that.', endsWork: false });
  expect(askedUpdateNotice({ ...update, reason: 'Not enough free disk space to update safely.' })).toMatchObject({ detail: 'Not enough free disk space to update safely.', endsWork: false });
  expect(askedUpdateNotice({ ...update, phase: 'failed', error: 'A file changed on disk' })).toMatchObject({ title: "Ri 0.2.0 didn't install", detail: 'A file changed on disk', failed: true });
  for (const phase of ['ready', 'draining', 'committed', 'idle'] as const) expect(askedUpdateNotice({ ...update, phase })).toBeNull();
  expect(askedUpdateNotice({ ...update, automatic: true })).toBeNull();
});

it('shows an answer before the Home has taken it in', () => {
  const now = Date.now();
  const waiting = { ...record, phase: 'waiting' as const, approved: true, automatic: true, reason: 'a quiet moment', busy: false };
  const status = (update: UpdateRecord) => ({ canUseUpdates: true, update });
  const held = answeredUpdate(waiting, { action: 'later' }, now);
  expect(readyUpdateNotice(status(held), now)).toBeNull();
  expect(railUpdateNotice(status(held), now)).toMatch(/^You asked to update later/);
  for (const action of ['apply', 'apply-now'] as const) {
    const asked = answeredUpdate({ ...waiting, reason: '2 chats' }, { action }, now);
    expect(readyUpdateNotice(status(asked), now)).toBeNull();
    expect(updateStatusText(asked)).toBe('Getting ready to update');
  }
  // Update when idle says what it waits for beside the chats, and the card is done.
  const idle = answeredUpdate({ ...waiting, reason: '2 chats' }, { action: 'when-idle' }, now);
  expect(readyUpdateNotice(status(idle), now)).toBeNull();
  expect(railUpdateNotice(status(idle), now)).toBe('Waiting for a quiet moment');
  expect(answeredUpdate({ ...waiting, phase: 'ready' }, { action: 'when-idle' }, now)).toMatchObject({ phase: 'waiting', now: false, automatic: false });
  expect(updateStatusText(answeredUpdate({ ...waiting, phase: 'available' }, { action: 'when-idle' }, now))).toBe('Getting the update…');
  // One a person asked for goes back to asking them, rather than waiting an hour.
  expect(answeredUpdate({ ...waiting, automatic: false }, { action: 'later' }, now)).toMatchObject({ phase: 'ready', approved: false });
  // With automatic updates on, Ri asks by itself after the hold.
  expect(answeredUpdate({ ...waiting, automatic: false, policy: { auto: true } }, { action: 'later' }, now)).toMatchObject({ phase: 'waiting', automatic: true, heldUntil: held.heldUntil });
  // Update now fetches a release it doesn't have yet.
  expect(updateStatusText(answeredUpdate({ ...waiting, phase: 'available' }, { action: 'apply' }, now))).toBe('Getting the update…');
  expect(updateStatusText(answeredUpdate({ ...waiting, phase: 'idle' }, { action: 'check' }, now))).toBe('Checking for updates…');
  expect(updateStatusText(answeredUpdate({ ...waiting, phase: 'available' }, { action: 'download' }, now))).toBe('Downloading update…');
});

it('says what Update now ends, and promises chats carry on only where they do', () => {
  expect(endsWorkText({ work: ['2 chats', '3 background tasks'], resumes: true })).toBe('This ends 2 chats and 3 background tasks. Chats pick up where they left off after the update.');
  expect(endsWorkText({ work: ['1 chat'], resumes: false })).toBe('This ends 1 chat. Ended chats wait for the next message.');
  expect(endsWorkText({ work: ['1 chat', '2 background tasks', '1 busy terminal'], resumes: true })).toMatch(/^This ends 1 chat, 2 background tasks and 1 busy terminal\. /);
  expect(endsWorkText({ work: ['1 busy terminal'], resumes: true })).toBe('This ends 1 busy terminal.');
});
