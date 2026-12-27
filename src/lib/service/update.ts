import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readRunning } from '@/lib/backups/state';
import { atomicWriteFile } from '@/lib/config/atomic-file';
import { serviceIdentity } from './paths';
import { getRuntimeInstallDir, installedRuntime, verifyRuntime } from './runtime';
import { checkRuntime } from './runtime-manifest';
import { releaseDirectory } from './store';
import { clearMaintenance, exclusiveActivity, exclusiveDatabaseAccess, writeMaintenance } from './maintenance';
import type { MaintenanceGate } from './maintenance-state';
import { checkSearchIndexes } from './checkpoint';
import { createSnapshot, listSnapshots, restoreSnapshot, snapshotChanges, snapshotSpaceProblem, SNAPSHOT_RETENTION_MS, type SnapshotChanges } from './snapshot';
import { beginActivation, clearActivation, readActivation, type Activation } from './activation';
import { withStoreLock } from './store';
import { checkRelease, checkReleaseVersion, downloadRelease, releasePolicy, type Release } from './release';
import { MaintenanceWindowSchema, type MaintenanceWindow } from './update-settings';
import { readOrigin } from './origin';
import { GETTING_READY, nextTimingStep, QUIET_REASON, updateTiming } from './update-timing';
import { compareVersions } from './version-order';

export type UpdatePhase = 'idle' | 'available' | 'downloading' | 'ready' | 'waiting' | 'draining' | 'checkpointing' | 'validating' | 'committed' | 'failed' | 'recovery-required';
/** A release built on this computer from a checkout (docs/always-on-spec.md
 * section 8). It takes the same switch as a published one, without the feed. */
export interface LocalRelease { commit?: string; checkout?: string }
/** The release an update moves to. One from the feed has every field. One built
 * here from a checkout has no feed entry, so it knows only its version and
 * runtime: no notes, sizes, signature or compatibility. */
export type UpdateRelease = Pick<Release, 'version'> & Partial<Omit<Release, 'version' | 'runtime'>>
  & { runtime: Pick<Release['runtime'], 'id'> & Partial<Release['runtime']> };
export interface UpdateRecord {
  format: 1; phase: UpdatePhase; release?: UpdateRelease; priorId?: string; checkpoint?: string;
  approved?: boolean; bytes?: number; reason?: string; error?: string; changedAt: string;
  committedAt?: string; window?: MaintenanceWindow;
  local?: LocalRelease;
  /** Update now: switch even though chats are running, which ends them. */
  force?: boolean;
  /** A rollback under way, written before it changes anything, so a crash at
   * any step finishes it instead of guessing from what's on disk (7.6). */
  rollback?: { to: string; leaving: string; snapshot: string };
  /** Approved by the rule in section 7.2, not by a person. */
  automatic?: boolean;
  /** Update now: a person asking, which goes ahead of a maintenance window. */
  now?: boolean;
  /** Not now: no automatic update or notice before this. */
  heldUntil?: string;
  /** When this wait began, for the 24-hour notice. */
  waitingSince?: string;
  /** The last switch the rule made, for the 12-hour spacing. */
  lastAutomaticAt?: string;
  /** A release that failed here or that its owner rolled back. Nothing moves to
   * it by itself again. A newer one, or a person asking, still can. */
  rejected?: string;
}
export interface RuntimeTarget { id: string; repo: string; node: string }
export interface UpdateBackend {
  /** A connected device never checkpoints, opens or migrates a Home database. */
  storage?: 'home' | 'worker';
  /** The connected device's journal writer lock, held through validation/recovery. */
  exclusiveStorage?(): Promise<() => void>;
  activity(): Promise<string[]>;
  /** Work that rules out a switch before draining starts. Unlike `activity`, it
   * leaves out idle agent processes, which only draining can close. */
  work?(): Promise<string[]>;
  /** What the rule in section 7.2 reads on a Home. A connected computer has no
   * such rule, since it follows its Home as soon as its chats finish. */
  quiet?(): Promise<{ work: string[]; lastUseAt: number }>;
  /** Local formats and unresolved work on peers must remain readable. */
  compatibility?(target: RuntimeTarget): Promise<string[]>;
  verify?(resources: string): Promise<{ id: string }>;
  download?(release: Release, progress: (bytes: number) => void): Promise<unknown>;
  /** A Home's snapshot (section 7.4 step 3), or a connected device's journal
   * checkpoint in `recovery`. Returns where it was saved. */
  checkpoint?(request: { from: string; to: string; recovery: string }): Promise<string>;
  restore?(directory: string): Promise<unknown>;
  /** Migrations the target would apply to this Home's database. */
  pendingMigrations?(target: RuntimeTarget): Promise<number>;
  verifyDatabase?(target: RuntimeTarget): Promise<unknown>;
  prepareIdle?(): Promise<void>;
  resumeAdmission?(): Promise<void>;
  /** Write down the chats `stop` is about to end, so the next server carries them on. */
  noteEndedWork?(): Promise<void>;
  stop(): Promise<void>;
  /** The check-only start. `migrations` it will apply, which can take minutes. */
  validate(target: RuntimeTarget, token: string, migrations?: number): Promise<void>;
  activate(): Promise<void>;
  restart(target: RuntimeTarget): Promise<void>;
  unavailable?(error: string): void;
  assertNoLegacyWriters(): Promise<void>;
}
export interface RollbackStatus {
  available: boolean;
  reason?: string;
  /** The release rollback goes back to, and the one it leaves. */
  from?: string;
  to?: string;
  snapshot?: string;
  createdAt?: string;
  expiresAt?: string;
  changes?: SnapshotChanges;
}
const transient = new Set<UpdatePhase>(['draining', 'checkpointing', 'validating']);
const RELEASE_ID = /^[a-f0-9]{64}$/;

/** What the target's migrations would change, read without writing anything. */
export async function pendingMigrations(target: RuntimeTarget): Promise<number> {
  const folder = path.join(/* turbopackIgnore: true */ target.repo, 'drizzle');
  if (!fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ folder, 'meta/_journal.json'))) return 0;
  const database = serviceIdentity().database;
  if (!fs.existsSync(/* turbopackIgnore: true */ database)) return 0;
  const [{ inspectMigrationHistory }, { default: Database }] = await Promise.all([import('@/lib/db/migrate'), import('better-sqlite3')]);
  const db = new Database(database, { readonly: true, fileMustExist: true });
  try { return inspectMigrationHistory(db, folder).pending.length; } finally { db.close(); }
}

/**
 * The snapshots recovery still needs, which retention must leave alone. Once a
 * new release has started work, its snapshot only serves a rollback on request
 * and follows the 7-day rule, or it would hold old database blocks on the disk
 * until the next update.
 */
export function snapshotsInUse(record: Pick<UpdateRecord, 'phase' | 'checkpoint' | 'rollback'>, activation: Pick<Activation, 'candidate' | 'restore'>): string[] {
  if (record.rollback) return [record.rollback.snapshot];
  if (!record.checkpoint) return [];
  return ['validating', 'recovery-required'].includes(record.phase) || activation.candidate || activation.restore ? [record.checkpoint] : [];
}

/** One instance in the service owner. Every GUI/CLI action uses its private
 * control socket, so there is no second updater or independent DB migrator. */
const DRAIN_RETRY_MS = 5 * 60_000;
/** A `ri` command in another process, which stopping the server doesn't end. */
class CommandRunning extends Error {}
const NOT_WAITING = { automatic: undefined, now: undefined, heldUntil: undefined, waitingSince: undefined };

export class UpdateCoordinator {
  private busy = false;
  /** The release already fully checked: once per update, not once per try. */
  private verified?: string;
  /** A drain closes the Home to new work, so after one that couldn't finish the
   * next waits. The 30-second tick would otherwise keep it closed half the time. */
  private drainAfter = 0;
  /** The quiet stretch starts no earlier than this: the wait began, or work was seen. */
  private quietFrom = Date.now();
  /** Settles when the download an answer started is over, so the update goes on from there without waiting for a tick. */
  fetched = Promise.resolve();
  /** Counts the answers people give, so a step under way sees one arrive and starts over with it. */
  private answers = 0;
  private record: UpdateRecord;
  private readonly file: string;
  constructor(private backend: UpdateBackend, private directory = getRuntimeInstallDir(), private timing = { drain: 15_000, poll: 500, grace: 2000 }) {
    this.file = path.join(/* turbopackIgnore: true */ directory, 'update.json');
    this.record = fs.existsSync(/* turbopackIgnore: true */ this.file) ? JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ this.file, 'utf8')) : { format: 1, phase: 'idle', changedAt: new Date().toISOString() };
    if (this.record.format !== 1 || !['idle', 'available', 'downloading', 'ready', 'waiting', ...transient, 'committed', 'failed', 'recovery-required'].includes(this.record.phase)) throw new Error('Unsupported update record. Recovery is required.');
  }
  status() {
    // A Home with no release can't move, so this computer's feed isn't its business.
    let ownRelease = false;
    try { ownRelease = !!installedRuntime(this.directory); } catch { /* An unreadable selection shows as none. */ }
    const policy = ownRelease ? releasePolicy() : null;
    const { source, checkout } = readOrigin();
    return { ...this.record, configured: !!policy, busy: this.busy, policy: policy ? {
      channel: policy.channel, auto: policy.auto, metered: policy.metered,
    } : null, origin: { source, ...(checkout ? { checkout } : {}) },
    // If a Home hasn't been able to switch for a day, status says so (section 7.1).
    waitingLong: this.record.phase === 'waiting' && !!this.record.waitingSince && Date.now() - Date.parse(this.record.waitingSince) >= updateTiming().longWaitMs };
  }
  private save(change: Partial<UpdateRecord>) {
    this.record = { ...this.record, ...change, changedAt: new Date().toISOString() };
    atomicWriteFile(this.file, JSON.stringify(this.record));
  }
  /** `full` hashes every file. Without it, only the manifest and entry files
   * are checked, for a release verified earlier in the same step or that ran. */
  private async target(id: string, full = false): Promise<RuntimeTarget> {
    if (!RELEASE_ID.test(id)) throw new Error('Invalid runtime selection');
    const directory = releaseDirectory(id, this.directory);
    const manifest = !full ? checkRuntime(directory) : this.backend.verify ? await this.backend.verify(directory) : verifyRuntime(directory);
    if (manifest.id !== id) throw new Error('Staged runtime identity mismatch');
    return { id, repo: path.join(/* turbopackIgnore: true */ directory, 'server'), node: path.join(/* turbopackIgnore: true */ directory, 'node/bin/node') };
  }
  /** Move this Home's pointers under the store's lock, so another Home's
   * cleanup never sees a release both of them have just stopped naming. */
  private async select(id: string, previous?: string) {
    await this.target(id);
    // A finished update stays recorded, so every controller start lands here
    // with nothing to change. Homes booting together shouldn't queue for this
    // lock, and recovery failing on it would leave a Home down.
    const pointer = (name: string) => { try { return fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ this.directory, name), 'utf8').trim(); } catch { return null; } };
    if (pointer('active-release') === id && (!previous || pointer('previous-release') === previous)) return;
    withStoreLock(() => {
      if (previous) atomicWriteFile(path.join(/* turbopackIgnore: true */ this.directory, 'previous-release'), `${previous}\n`);
      atomicWriteFile(path.join(/* turbopackIgnore: true */ this.directory, 'active-release'), `${id}\n`);
    });
  }
  /** `background` work failing isn't something to show a person: a laptop waking
   * before its Wi-Fi shouldn't say anything needs attention. */
  private async exclusive<T>(action: () => Promise<T>, background = false) {
    if (this.busy) throw new Error('Another update action is in progress');
    this.busy = true;
    try { return await action(); }
    catch (error) { if (!background && this.record.phase !== 'recovery-required') this.save({ error: message(error) }); throw error; }
    finally { this.busy = false; }
  }
  async check(background = false) {
    await this.exclusive(async () => {
      if (transient.has(this.record.phase) || this.record.phase === 'recovery-required') throw new Error('Resolve the current update before checking another release');
      // A release built from a checkout waits for its switch. The feed doesn't replace it.
      if (this.record.local && ['ready', 'waiting'].includes(this.record.phase)) return this.status();
      return this.considerRelease(await checkRelease());
    }, background);
    // Already asked for, so nothing else is going to fetch it.
    return this.record.approved && this.record.phase === 'available' ? this.download() : this.status();
  }
  /** A connected computer asks for its Home's version rather than the newest. */
  async checkVersion(version: string) {
    return this.exclusive(async () => {
      if (transient.has(this.record.phase) || this.record.phase === 'recovery-required') throw new Error('Resolve the current update before checking another release');
      return this.considerRelease(await checkReleaseVersion(version));
    }, true);
  }
  private considerRelease(release: Release) {
    const current = installedRuntime(this.directory);
    // Nothing new, so what's recorded about it is still true: where it stands, why
    // it failed or that it just finished. Those stay readable until something changes.
    // A check that failed earlier has now worked, so its error is over.
    const settled = () => {
      if (this.record.error && !['failed', 'recovery-required'].includes(this.record.phase)) this.save({ error: undefined });
      return this.status();
    };
    if (this.record.release?.runtime.id === release.runtime.id && ['ready', 'waiting', 'failed', 'committed'].includes(this.record.phase)) return settled();
    // Already on it, or on something newer. Nothing here ever moves backwards by
    // itself: going back is a rollback, which a person asks for.
    if (current && (release.runtime.id === current.id || this.isOlder(release, current.repo))) {
      if (!['idle', 'committed'].includes(this.record.phase)) this.save({ release, phase: 'idle', local: undefined, approved: false, force: false, bytes: 0, error: undefined, reason: undefined, ...NOT_WAITING });
      return settled();
    }
    const rejected = release.runtime.id === this.record.rejected;
    // Update when idle asked for a quiet moment, so it holds for a newer release
    // too. Update now was about the one on screen, so that's asked again.
    const { approved, automatic, now, waitingSince } = this.record;
    const whenIdle = !!approved && !automatic && !now && !rejected;
    this.save({ release, phase: 'available', local: undefined, approved: whenIdle, force: false, bytes: 0, error: undefined,
      // Rolled back from this one: the reason it isn't moving stays on show.
      reason: rejected ? this.record.reason : whenIdle ? QUIET_REASON : undefined,
      committedAt: undefined, checkpoint: undefined, priorId: undefined, ...NOT_WAITING, ...(whenIdle ? { automatic: false, now: false, waitingSince } : {}) });
    return this.status();
  }
  private isOlder(release: Release, repo: string) {
    try { return compareVersions(release.version, JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ repo, 'package.json'), 'utf8')).version) < 0; }
    catch { return false; }
  }
  async download() {
    return this.exclusive(async () => {
      if (!this.record.release || !['available', 'failed'].includes(this.record.phase) || this.record.local) throw new Error('Check for an eligible release first');
      // Another Home on this computer may have fetched it already (section 3.2).
      if (fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ releaseDirectory(this.record.release.runtime.id, this.directory), 'runtime-manifest.json'))) {
        this.save({ phase: this.afterDownload(), bytes: this.record.release.runtime.size, error: undefined });
        return this.status();
      }
      try {
        // Recheck withdrawal/expiry just before downloading, not just discovery.
        const release = await checkReleaseVersion(this.record.release.version);
        if (release.runtime.id !== this.record.release.runtime.id) throw new Error('The release changed. Check for updates again.');
        this.save({ phase: 'downloading', bytes: 0, error: undefined });
        let lastProgress = 0;
        await (this.backend.download ?? downloadRelease)(release, bytes => { if (Date.now() - lastProgress > 1000 || bytes === release.runtime.size) { lastProgress = Date.now(); this.save({ bytes }); } });
        // The download checked every file, so Update now doesn't read them all again.
        this.verified = release.runtime.id;
        this.save({ phase: this.afterDownload(), bytes: release.runtime.size });
      } catch (error) { this.save({ phase: 'failed', approved: false, force: false, error: message(error), ...NOT_WAITING }); throw error; }
      return this.status();
    });
  }
  /** Someone pressed Update now before it had downloaded. */
  private afterDownload(): UpdatePhase { return this.record.approved ? 'waiting' : 'ready'; }
  /** A release staged on this computer, built from a checkout (section 8). */
  async offer(id: string, local: LocalRelease = {}) {
    return this.exclusive(async () => {
      if (transient.has(this.record.phase) || this.record.phase === 'recovery-required') throw new Error('Resolve the current update before offering another release');
      // It could never switch, and would sit waiting and refuse to be moved.
      if (!installedRuntime(this.directory)) throw new Error("This Home doesn't run a release yet. `ri start` moves it to one.");
      const target = await this.target(id);
      const version = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ target.repo, 'package.json'), 'utf8')).version as string;
      const reset = { approved: false, force: false, bytes: 0, error: undefined, reason: undefined, committedAt: undefined, checkpoint: undefined, priorId: undefined, ...NOT_WAITING };
      if (installedRuntime(this.directory)?.id === id) this.save({ ...reset, phase: 'idle', release: undefined, local: undefined });
      else this.save({ ...reset, phase: 'ready', local, release: { version, runtime: { id } } });
      return this.status();
    });
  }
  /** A person asking: Update now in Settings or the update notice, or `ri update`. It
   * skips the quiet stretch, and waits for running chats unless told not to.
   * `now` is false for Update when idle and a scheduled update, which wait for a
   * quiet moment. A window left out keeps the one there is, and null removes it. */
  approve(window?: UpdateRecord['window'] | null, force = false, now = !window) {
    if (window) window = MaintenanceWindowSchema.parse(window);
    this.assertAnswerable();
    // Update now also works before the release has downloaded: with automatic
    // updates off, or on a limited connection, nothing else would fetch it.
    const fetchFirst = !this.busy && !!this.record.release && !this.record.local && ['available', 'failed'].includes(this.record.phase);
    if (!fetchFirst && !['ready', 'waiting'].includes(this.record.phase)) {
      // A window can be chosen before any release exists, and applies to the next one.
      if (window !== undefined) { this.save({ window: window ?? undefined }); return this.status(); }
      throw new Error('Download an update before scheduling activation');
    }
    this.drainAfter = 0;
    this.answers++;
    if (!now) this.quietFrom = Date.now();
    const waiting = { approved: true, window: window === undefined ? this.record.window : window ?? undefined, now, force, reason: now ? GETTING_READY : QUIET_REASON, error: undefined, automatic: false, heldUntil: undefined, waitingSince: this.record.waitingSince ?? new Date().toISOString() };
    if (fetchFirst) {
      this.save(waiting);
      this.fetched = this.download().then(() => {}, error => console.warn('[update] Download failed:', message(error)));
      return this.status();
    }
    this.save({ ...waiting, phase: 'waiting' });
    return this.status();
  }
  /** The rule taking over a downloaded release (section 7.2). Nothing moves by
   * itself to a release that already failed here or was rolled back. */
  approveAutomatically() {
    if (this.busy || this.record.phase !== 'ready' || !this.record.release) return this.status();
    if (this.record.rejected === this.record.release.runtime.id) return this.status();
    this.quietFrom = Date.now();
    this.save({ approved: true, automatic: true, phase: 'waiting', force: false, reason: QUIET_REASON, heldUntil: undefined, waitingSince: new Date().toISOString() });
    return this.status();
  }
  /** Checking a release keeps this busy for up to half a minute, and nothing has
   * started by then, so a person's answer still counts. */
  private assertAnswerable() {
    if (transient.has(this.record.phase)) throw new Error('The update has already started');
    if (this.busy && !['ready', 'waiting'].includes(this.record.phase)) throw new Error('Ri is busy getting the update. Try again in a moment');
  }
  /** Don't update yet. With automatic updates on, the rule asks again after the
   * hold. Otherwise the update goes back to ready, for them to ask again. */
  later() {
    this.assertAnswerable();
    if (this.record.phase !== 'waiting') return this.status();
    this.answers++;
    const { automatic, local, rejected, release } = this.record;
    if (automatic || (this.backend.quiet && readOrigin().auto && !local && rejected !== release?.runtime.id)) this.save({ automatic: true, now: undefined, force: false,
      heldUntil: new Date(Date.now() + updateTiming().holdMs).toISOString(), reason: 'you asked to update later' });
    else this.save({ approved: false, force: false, phase: 'ready', window: undefined, reason: undefined, ...NOT_WAITING });
    return this.status();
  }
  async tick() {
    const answers = this.answers;
    await this.step();
    // Someone answered during that step. Act on it now, not at the next tick.
    if (this.answers !== answers) await this.tick();
  }
  private async step() {
    if (this.busy || !this.record.approved || this.record.phase !== 'waiting') return;
    // The switch went off after the rule took this release on. Someone can still
    // press Update now. A connected computer has no switch: it follows its Home.
    if (this.record.automatic && this.backend.quiet && !readOrigin().auto) { this.save({ approved: false, phase: 'ready', reason: undefined, ...NOT_WAITING }); return; }
    if (!this.record.force && Date.now() < this.drainAfter) return;
    const window = this.record.now ? undefined : this.record.window;
    if (window) {
      const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: window.timeZone }).format(new Date()));
      if ((hour - window.hour + 24) % 24 >= window.durationHours) { this.save({ reason: `Waiting for the maintenance window (${window.timeZone})` }); return; }
    }
    // Update now is the only one that doesn't wait for a quiet moment.
    if (!this.record.now && this.backend.quiet && !(await this.quietEnough())) return;
    await this.apply().catch(() => {});
  }
  /** One step of the rule in section 7.2. A server that doesn't answer isn't quiet. */
  private async quietEnough(): Promise<boolean> {
    const answers = this.answers;
    let facts: { work: string[]; lastUseAt: number };
    try { facts = await this.backend.quiet!(); } catch { return false; }
    // A check may have replaced the release while that was running, or someone answered.
    if (this.record.phase !== 'waiting' || !this.record.approved || this.answers !== answers) return false;
    const now = Date.now();
    if (facts.work.length) this.quietFrom = now;
    const time = (value?: string) => value ? Date.parse(value) : undefined;
    const decide = () => nextTimingStep({ now, work: facts.work, lastUseAt: facts.lastUseAt, quietFrom: this.quietFrom,
      heldUntil: time(this.record.heldUntil),
      // The 12 hours between updates are for the ones nobody asked for.
      lastAutomaticAt: this.record.automatic ? time(this.record.lastAutomaticAt) : undefined });
    let step = decide();
    if (step.step !== 'wait') {
      const clear = await this.clearToSwitch();
      if (this.answers !== answers) return false;
      // Checking the release took a while, so the facts it decided on have gone stale.
      if (clear === 'checked') return this.quietEnough();
      if (clear === 'blocked') return false;
      if (this.record.phase !== 'waiting' || !this.record.approved) return false;
      step = decide();
    }
    if (step.step === 'update') return true;
    if (this.record.reason !== step.reason) this.save({ reason: step.reason });
    return false;
  }
  /** What stopping the server wouldn't clear, so it's asked while the Home still
   * serves: a backup, which is a process of its own, or a disk too full for the
   * snapshot. A connected computer keeps no Home data, so it has neither. */
  private notYet() {
    if (this.backend.storage === 'worker') return null;
    if (readRunning()) return 'the backup to finish';
    try { return snapshotSpaceProblem(); } catch (error) { return message(error); }
  }
  /**
   * What could stop a switch, settled while the Home still serves. Hashing a
   * release takes a while, and an answer during it is acted on as soon as it's done.
   */
  private async clearToSwitch(): Promise<'clear' | 'checked' | 'blocked'> {
    const id = this.record.release!.runtime.id;
    const answers = this.answers;
    if (this.busy) return 'blocked';
    if (this.verified !== id) {
      try { await this.exclusive(() => this.target(id, true)); this.verified = id; return 'checked'; }
      catch (error) {
        // Shutting down mid-check says nothing about the release.
        if (!(error as { stopped?: boolean }).stopped) this.save({ phase: 'failed', approved: false, force: false, error: message(error), ...NOT_WAITING, rejected: id });
        return 'blocked';
      }
    }
    let blocked: string[];
    try { blocked = await this.backend.compatibility?.(await this.target(id)) ?? []; }
    catch (error) { blocked = [message(error)]; }
    const notYet = this.notYet();
    if (notYet) blocked = [...blocked, notYet];
    if (this.answers !== answers) return 'blocked';
    if (blocked.length) { this.save({ reason: blocked.join(', ') }); return 'blocked'; }
    return 'clear';
  }

  /** Close admission, give requests in flight a moment and wait for the work
   * `waitFor` names. Returns the exclusive activity lease when everything let
   * go of it, or the reasons to wait. */
  private async drain(gate: MaintenanceGate, waitFor: () => Promise<string[]>): Promise<{ lease?: () => void } | { reasons: string[] }> {
    writeMaintenance(gate);
    // An idle agent that won't close ends with the server instead.
    await this.backend.prepareIdle?.().catch(error => console.warn('[update] Closing idle agents failed:', message(error)));
    // A server that doesn't answer for a moment is a reason to wait, not to give up.
    const check = () => waitFor().catch(() => ['the server to answer']);
    const reasons = await check();
    if (reasons.length) return { reasons };
    // Give every viewer a chance to flush. New foreground/background work
    // is refused, document PATCH completions still get acknowledged.
    const started = Date.now();
    const deadline = started + this.timing.drain;
    let current: string[] = [];
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, this.timing.poll));
      current = await check();
      if (current.length) { this.save({ reason: current.join(', ') }); continue; }
      if (Date.now() - started < this.timing.grace) continue;
      try { return { lease: exclusiveActivity() }; } catch { /* admitted request/CLI is still draining */ }
    }
    // Only work with a name is worth more waiting. Anything else has had its
    // moment, as in a restart: a request left open never holds up an update.
    return current.length ? { reasons: current } : {};
  }

  /** With the server gone, its turns have let go, and any `ri` command an agent
   * left running gets a moment to finish. */
  private async leaseAfterStop() {
    const deadline = Date.now() + this.timing.drain;
    while (Date.now() < deadline) {
      try { return exclusiveActivity(); } catch { await new Promise(resolve => setTimeout(resolve, this.timing.poll)); }
    }
    try { return exclusiveActivity(); }
    catch { throw new CommandRunning('A command is still running against this Home. Try again when it finishes.'); }
  }

  async apply() {
    return this.exclusive(async () => {
      if (!this.record.release || !['ready', 'waiting'].includes(this.record.phase)) throw new Error('No verified update is ready');
      if (this.backend.storage === 'worker' && (!this.backend.checkpoint || !this.backend.restore || !this.backend.verifyDatabase || !this.backend.exclusiveStorage)) throw new Error('Connected-device updates require local journal checkpoint, restore, verification and writer lock support');
      const prior = installedRuntime(this.directory);
      if (!prior) throw new Error('Managed updates require a staged installation');
      // Update now still drains requests and keeps peers compatible. It only
      // stops waiting for running chats, which the restart then ends.
      const force = !!this.record.force;
      // Until draining starts, another answer changes what this does.
      const answers = this.answers;
      const answered = () => this.answers !== answers;
      // This runs every 30 seconds for as long as a chat takes. Waiting costs
      // nothing: the Home stays open, nothing is hashed, and a later `--now` is
      // free to act.
      if (!force) {
        const running = await this.backend.work?.() ?? [];
        if (answered()) return this.status();
        if (running.length) { this.save({ phase: 'waiting', reason: running.join(', ') }); return this.status(); }
      }
      // Waiting for these costs no downtime (7.4 step 3).
      const notYet = this.notYet();
      if (notYet) {
        this.drainAfter = Date.now() + DRAIN_RETRY_MS;
        this.save({ phase: 'waiting', reason: notYet });
        return this.status();
      }
      // The one full check of the release, while the Home still serves.
      const id = this.record.release.runtime.id;
      let target: RuntimeTarget;
      try { target = await this.target(id, this.verified !== id); }
      catch (error) {
        // Asks again only when someone does: this would rehash on every tick.
        if (!(error as { stopped?: boolean }).stopped) this.save({ phase: 'failed', approved: false, force: false, error: message(error), ...NOT_WAITING, rejected: id });
        throw error;
      }
      this.verified = id;
      if (!this.record.local) {
        try {
          const eligible = await checkReleaseVersion(this.record.release.version);
          if (eligible.runtime.id !== target.id) throw new Error('This release is no longer eligible. Check for updates again.');
        } catch (error) {
          if (answered()) return this.status();
          // Do not repeatedly hash/retry a withdrawn or untrusted release every
          // idle tick. A fresh check and approval are required after failure.
          this.save({ phase: 'failed', approved: false, error: message(error), ...NOT_WAITING });
          throw error;
        }
      }
      const compatibility = () => this.backend.compatibility?.(target) ?? Promise.resolve([]);
      const blocked = await compatibility();
      if (answered()) return this.status();
      if (blocked.length) { this.save({ phase: 'waiting', reason: blocked.join(', ') }); return this.status(); }
      const token = randomBytes(32).toString('hex');
      const gate = { phase: 'draining' as const, token, startedAt: new Date().toISOString() };
      this.save({ phase: 'draining', priorId: prior.id, checkpoint: undefined, error: undefined, committedAt: undefined });
      let activity: (() => void) | undefined;
      let access: (() => void) | undefined;
      let stopped = false;
      try {
        const drained = await this.drain(gate, async () => [...(force ? [] : await this.backend.activity()), ...await compatibility()]);
        if ('reasons' in drained) {
          this.drainAfter = Date.now() + DRAIN_RETRY_MS;
          clearMaintenance(); this.save({ phase: 'waiting', reason: drained.reasons.join(', ') }); return this.status();
        }
        activity = drained.lease;
        if (force) await this.backend.noteEndedWork?.().catch(error => console.warn('[update] Noting the chats this ends failed:', message(error)));
        writeMaintenance({ ...gate, phase: 'offline' });
        stopped = true;
        await this.backend.stop();
        activity ??= await this.leaseAfterStop();
        access = this.backend.storage === 'worker' ? await this.backend.exclusiveStorage!() : exclusiveDatabaseAccess();
        await this.backend.assertNoLegacyWriters();
        this.save({ phase: 'checkpointing' });
        const recovery = path.join(/* turbopackIgnore: true */ this.directory, 'recovery', `${Date.now()}-${target.id.slice(0, 12)}`);
        const checkpoint = await (this.backend.checkpoint ?? (request => createSnapshot(request)))({ from: prior.id, to: target.id, recovery });
        this.save({ phase: 'validating', checkpoint });
        const migrations = this.backend.storage === 'worker' ? 0 : await (this.backend.pendingMigrations ?? pendingMigrations)(target);
        // The check-only start: the database is prepared and nothing that acts
        // outside it runs, so the snapshot can still undo everything (7.4 step 4).
        await this.backend.validate(target, token, migrations);
        // Ri is offline here, so this must stay quick however large the database
        // is (7.4 step 4). A migration that could break a link was checked by
        // the check-only start, before it committed.
        if (this.backend.storage === 'worker') await this.backend.verifyDatabase?.(target);
        else if (migrations > 0) {
          if (this.backend.verifyDatabase) await this.backend.verifyDatabase(target);
          else checkSearchIndexes(serviceIdentity().database);
        }
        // Durable point of no rollback. From here every recovery preserves
        // the upgraded DB, even if activation or the controller then crashes.
        // The fallback first: committed with no activation record would leave
        // the launcher unable to put the previous release back.
        beginActivation(target.id, prior.id, this.directory);
        const committedAt = new Date().toISOString();
        this.save({ phase: 'committed', committedAt, approved: false, force: false, reason: undefined, ...NOT_WAITING, rejected: undefined, lastAutomaticAt: this.record.automatic ? committedAt : this.record.lastAutomaticAt });
        await this.select(target.id, prior.id);
        access?.(); access = undefined;
        activity(); activity = undefined;
        clearMaintenance();
        await this.backend.activate();
        stopped = false;
        return this.status();
      } catch (error) {
        if (this.record.committedAt) {
          this.save({ phase: 'recovery-required', error: `The new database is retained. ${message(error)}` });
          // Validation can still be alive if runtime selection or handoff
          // failed. Recovery must never swap/select under that backend.
          await this.backend.stop();
          throw error;
        }
        if (stopped) {
          await this.backend.stop();
          if (this.record.checkpoint) {
            try {
              if (!access) access = this.backend.storage === 'worker' ? await this.backend.exclusiveStorage!() : exclusiveDatabaseAccess();
              await (this.backend.restore ?? restoreSnapshot)(this.record.checkpoint);
            } catch (recoveryError) {
              this.save({ phase: 'recovery-required', approved: false, error: `Recovery needs attention. ${message(recoveryError)}` });
              throw recoveryError;
            }
          }
          await this.select(prior.id);
          clearActivation(this.directory);
        }
        clearMaintenance();
        access?.(); access = undefined;
        activity?.(); activity = undefined;
        // The disk filled up after the check above, or someone's `ri` command is
        // still going. That's no fault of the release, and it tries again by itself.
        const again = error instanceof CommandRunning || /^Not enough free disk space/.test(message(error));
        if (again) {
          this.drainAfter = Date.now() + DRAIN_RETRY_MS;
          this.quietFrom = Date.now();
          // Update now was about the chats running when it was asked, and it has ended those.
          this.save({ phase: 'waiting', force: false, reason: error instanceof CommandRunning ? 'another Ri command to finish' : message(error), error: undefined, checkpoint: undefined, priorId: undefined });
        } else this.save({ phase: 'failed', approved: false, force: false, error: message(error), ...NOT_WAITING, rejected: this.record.release?.runtime.id });
        if (stopped) {
          try { await this.backend.restart(await this.target(prior.id)); stopped = false; }
          catch (restartError) { this.save({ error: message(restartError) }); throw restartError; }
        }
        if (again) return this.status();
        throw error;
      } finally {
        access?.(); activity?.();
        if (!stopped) await this.backend.resumeAdmission?.();
        if (stopped) this.backend.unavailable?.(this.record.error ?? 'The backend stopped during an update. Review recovery before restarting.');
      }
    });
  }

  /** Whether `ri update --rollback` can go back one release (section 7.6), and
   * until when: the snapshot from the last switch is kept for 7 days. */
  rollbackStatus(now = Date.now()): RollbackStatus {
    if (this.backend.storage === 'worker') return { available: false, reason: 'A connected computer keeps no Home data to roll back.' };
    if (transient.has(this.record.phase) || this.record.phase === 'recovery-required') return { available: false, reason: 'An update is still in progress or needs recovery.' };
    const current = installedRuntime(this.directory)?.id;
    const latest = listSnapshots()[0];
    if (!latest) return { available: false, reason: "There's no snapshot from an update to go back to. Snapshots are kept for 7 days." };
    const { directory, manifest } = latest;
    if (manifest.to !== current) return { available: false, reason: "The last snapshot doesn't belong to the version this Home runs, so there's nothing to roll back." };
    // A Home's first move to a release: no older release here to go back to.
    if (manifest.from === manifest.to) return { available: false, reason: `This Home has run only this version on this computer, so there's nothing older to go back to. A copy of its database from before its migrations is in ${directory}.` };
    const expiresAt = new Date(Date.parse(manifest.createdAt) + 7 * 24 * 60 * 60_000).toISOString();
    if (now - Date.parse(manifest.createdAt) > SNAPSHOT_RETENTION_MS) return { available: false, reason: `Rollback expired on ${expiresAt}.`, expiresAt };
    if (!fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ releaseDirectory(manifest.from, this.directory), 'runtime-manifest.json'))) {
      return { available: false, reason: 'The version to go back to is no longer on this computer.' };
    }
    return { available: true, from: manifest.from, to: manifest.to, snapshot: directory, createdAt: manifest.createdAt, expiresAt };
  }

  /** What a rollback would lose: everything written since the switch. */
  rollbackPreview(now = Date.now()): RollbackStatus {
    const state = this.rollbackStatus(now);
    if (!state.available) return state;
    const manifest = listSnapshots()[0]!.manifest;
    return { ...state, changes: snapshotChanges(manifest) };
  }

  /** Go back one release on request (section 7.6): restore the snapshot from
   * the switch, point the Home at the release before it, and hand over. */
  async rollback() {
    return this.exclusive(async () => {
      const state = this.rollbackStatus();
      if (!state.available) throw new Error(state.reason);
      if (readRunning()) throw new Error('A backup is running. Try again when it finishes.');
      const target = await this.target(state.from!, true);
      const gate = { phase: 'draining' as const, token: randomBytes(32).toString('hex'), startedAt: new Date().toISOString() };
      let activity: (() => void) | undefined;
      let access: (() => void) | undefined;
      try {
        // Rolling back is a deliberate request: it waits for requests, not for chats.
        const drained = await this.drain(gate, async () => []);
        if ('reasons' in drained) { clearMaintenance(); throw new Error(drained.reasons.join(', ')); }
        activity = drained.lease;
        writeMaintenance({ ...gate, phase: 'offline' });
        await this.backend.stop();
        activity ??= await this.leaseAfterStop();
        access = exclusiveDatabaseAccess();
        await this.backend.assertNoLegacyWriters();
        // From here a crash finishes the rollback: recovery reads this record.
        this.save({ rollback: { to: target.id, leaving: state.to!, snapshot: state.snapshot! } });
        await this.finishRollback();
        access(); access = undefined;
        activity(); activity = undefined;
        clearMaintenance();
        await this.backend.activate();
        return this.status();
      } catch (error) {
        clearMaintenance();
        access?.(); activity?.();
        // Stopped before anything changed: the controller starts the server
        // again on its next probe. Past that point, a person has to look.
        if (this.record.rollback) {
          this.save({ phase: 'recovery-required', error: `The rollback didn't finish. ${message(error)}` });
          this.backend.unavailable?.(this.record.error!);
        }
        throw error;
      }
    });
  }

  /** Safe to repeat: a restore already done changes nothing the second time. */
  private async finishRollback() {
    const { to, leaving, snapshot } = this.record.rollback!;
    await (this.backend.restore ?? restoreSnapshot)(snapshot);
    await this.select(to, leaving);
    clearActivation(this.directory);
    const left = this.record.release?.version;
    this.save({ phase: 'idle', approved: false, force: false, committedAt: undefined, checkpoint: undefined, priorId: undefined, release: undefined, local: undefined, error: undefined, rollback: undefined,
      ...NOT_WAITING, rejected: leaving,
      reason: `Rolled back${left ? ` from ${left}` : ''} at ${new Date().toISOString()}.` });
  }

  /** Runs before any token bootstrap, DB opener, scheduler or public socket. */
  async recover(retry = false) {
    // Restoring a checkpoint can await an out-of-process helper. Keep the
    // controller's busy fence held so a concurrent recover/stop/handoff cannot
    // race the database replacement or release ownership while it runs.
    return this.exclusive(async () => {
      const recovered = await this.recoverExclusive(retry);
      // A crash while offline leaves the gate behind, and a server can't open
      // the database under it. This controller owns the Home and nothing is
      // under way, so it's stale.
      clearMaintenance();
      return recovered;
    });
  }
  private async recoverExclusive(retry: boolean) {
    // Update now is a choice about the chats running when it was asked. A later
    // start of this controller mustn't end the ones running by then.
    if (this.record.force && this.record.phase === 'waiting') this.save({ force: false });
    if (this.record.rollback) {
      const release = exclusiveDatabaseAccess();
      try {
        await this.backend.assertNoLegacyWriters();
        await this.finishRollback();
        clearMaintenance();
      } catch (error) { this.save({ phase: 'recovery-required', error: `The rollback didn't finish. ${message(error)}` }); throw error; }
      finally { release(); }
      return;
    }
    const activation = readActivation(this.directory);
    if (activation.restore) return this.recoverFailedActivation(activation);
    if (retry && this.record.phase === 'recovery-required') {
      if (!this.record.committedAt && (!this.record.checkpoint || !this.record.priorId)) throw new Error('No complete recovery record is available. Inspect the preserved data before proceeding.');
      this.save({ phase: this.record.committedAt ? 'committed' : 'validating' });
    }
    if (this.record.phase === 'recovery-required') throw new Error(this.record.error ?? 'Manual recovery required');
    if (this.record.committedAt && this.record.release) {
      await this.select(this.record.release.runtime.id, this.record.priorId); clearMaintenance(); return;
    }
    if (this.record.phase === 'validating') {
      if (this.backend.storage === 'worker' && !this.backend.exclusiveStorage) throw new Error('Connected-device recovery requires its journal writer lock.');
      const release = this.backend.storage === 'worker' ? await this.backend.exclusiveStorage!() : exclusiveDatabaseAccess();
      try {
        await this.backend.assertNoLegacyWriters();
        if (!this.record.checkpoint || !this.record.priorId) throw new Error('Incomplete recovery record');
        await (this.backend.restore ?? restoreSnapshot)(this.record.checkpoint);
        await this.select(this.record.priorId);
        clearMaintenance();
        this.save({ phase: 'failed', approved: false, error: 'Interrupted update recovered. The prior version and data were restored.' });
        clearActivation(this.directory);
      } catch (error) { this.save({ phase: 'recovery-required', error: message(error) }); throw error; }
      finally { release(); }
    } else if (transient.has(this.record.phase) || this.record.phase === 'downloading') {
      clearMaintenance();
      this.save({ phase: this.record.phase === 'downloading' ? 'available' : 'ready', approved: false, reason: 'Interrupted update. Review and retry.' });
    }
  }

  /** The launcher put the previous release back because the new one never
   * started work (section 7.6). Only its check-only start ran, which changed
   * nothing outside the database and config, so the snapshot undoes it exactly. */
  private async recoverFailedActivation(activation: Activation) {
    const release = this.backend.storage === 'worker' ? await this.backend.exclusiveStorage?.() : exclusiveDatabaseAccess();
    try {
      await this.backend.assertNoLegacyWriters();
      if (this.record.checkpoint) await (this.backend.restore ?? restoreSnapshot)(this.record.checkpoint);
      const back = activation.previous ?? this.record.priorId;
      if (back && installedRuntime(this.directory)?.id !== back) await this.select(back);
      const version = this.record.release?.version;
      // The record first, the evidence last: a crash between them repeats this
      // recovery, which is safe, instead of selecting the rejected release.
      this.save({ phase: 'failed', approved: false, force: false, committedAt: undefined, ...NOT_WAITING, rejected: this.record.release?.runtime.id,
        error: `The update${version ? ` to ${version}` : ''} didn't start, so Ri went back to the version it ran before. Nothing it did needed undoing, because it never started work.` });
      clearActivation(this.directory);
      clearMaintenance();
    } catch (error) { this.save({ phase: 'recovery-required', error: message(error) }); throw error; }
    finally { release?.(); }
  }
}
function message(error: unknown) { return error instanceof Error ? error.message : 'Update failed'; }
