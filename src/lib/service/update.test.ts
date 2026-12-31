import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntimeManifest, stageRuntime, installedRuntime, getRuntimeInstallDir, verifyRuntime } from './runtime';
import { readMaintenance, acquireDatabaseAccess, beginActivity } from './maintenance';
import { createCheckpoint } from './checkpoint';
import { UpdateCoordinator, type UpdateBackend, type UpdateRecord } from './update';
import type { Release } from './release';
const mocked = vi.hoisted(() => ({ check: vi.fn(), policy: vi.fn() }));
vi.mock('./release', () => ({ checkRelease: mocked.check, checkReleaseVersion: mocked.check, releasePolicy: mocked.policy, downloadRelease: vi.fn() }));
let directory: string;
let root: string;
let prior: string;
let candidate: string;
let release: Release;
let backend: UpdateBackend;
let database: string;
const timing = { drain: 30, poll: 1, grace: 0 };
function write(body: string) { const db = new Database(database); try { db.prepare('UPDATE notes SET body=?').run(body); } finally { db.close(); } }
function read() { const db = new Database(database); try { return db.prepare('SELECT body FROM notes').pluck().get(); } finally { db.close(); } }
function save(record: Partial<UpdateRecord>) { fs.writeFileSync(path.join(directory, 'update.json'), JSON.stringify({ format: 1, phase: 'ready', release, priorId: prior, changedAt: new Date().toISOString(), ...record })); }
function coordinator() { return new UpdateCoordinator(backend, directory, timing); }
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-update-test-'));
  vi.stubEnv('RI_ROOT', path.join(root, 'home')); vi.stubEnv('RI_INSTALL_ROOT', path.join(root, 'installed'));
  fs.mkdirSync(path.join(root, 'home'));
  database = path.join(root, 'home/data.db');
  const db = new Database(database); db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes VALUES (1, 'before');"); db.close();
  const resources = path.join(root, 'resources');
  for (const file of ['node/bin/node', 'server/dist/service/main.cjs', 'server/dist/service/http-server.cjs', 'server/dist/service/handoff.cjs', 'server/dist/service/runtime-job.cjs', 'server/dist/cli/index.mjs']) {
    fs.mkdirSync(path.dirname(path.join(resources, file)), { recursive: true }); fs.writeFileSync(path.join(resources, file), file);
  }
  fs.writeFileSync(path.join(resources, 'server/package.json'), '{"version":"0.1.0"}');
  prior = createRuntimeManifest(resources).id; stageRuntime(resources);
  fs.writeFileSync(path.join(resources, 'server/package.json'), '{"version":"0.2.0"}');
  candidate = createRuntimeManifest(resources).id; stageRuntime(resources);
  directory = getRuntimeInstallDir();
  release = { runtime: { id: candidate }, version: '0.2.0' } as Release;
  mocked.check.mockResolvedValue(release); mocked.policy.mockReturnValue({});
  backend = { activity: vi.fn(async () => []), stop: vi.fn(async () => {}), validate: vi.fn(async () => { write('migrated'); }), activate: vi.fn(async () => {}), restart: vi.fn(async () => {}), assertNoLegacyWriters: vi.fn(async () => {}) };
  save({});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it('preserves an approved maintenance window across controller restarts', () => {
  const window = { hour: 23, durationHours: 3, timeZone: 'America/Denver' };
  coordinator().approve(window);
  expect(coordinator().status()).toMatchObject({ phase: 'waiting', approved: true, window });
});
it('honors cross-midnight windows and never stops busy work inside a window', async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-26T04:00:00Z'));
  backend.activity = vi.fn(async () => ['2 executions']);
  coordinator().approve({ hour: 23, durationHours: 3, timeZone: 'UTC' });
  const updater = coordinator();
  await updater.tick();
  expect(backend.activity).not.toHaveBeenCalled();
  expect(updater.status().reason).toMatch(/maintenance window/);
  vi.setSystemTime(new Date('2026-09-27T00:00:00Z'));
  await updater.tick();
  expect(backend.activity).toHaveBeenCalledOnce();
  expect(backend.stop).not.toHaveBeenCalled();
  expect(updater.status()).toMatchObject({ phase: 'waiting', approved: true, reason: '2 executions' });
});
it('lets an explicit immediate request replace a schedule and Later revoke approval', () => {
  const updater = coordinator();
  updater.approve({ hour: 3, durationHours: 2, timeZone: 'UTC' });
  updater.approve();
  // Ahead of the window this once. It still applies to the next release.
  expect(coordinator().status()).toMatchObject({ approved: true, now: true, window: { hour: 3 } });
  updater.later();
  expect(coordinator().status()).toMatchObject({ phase: 'ready', approved: false });
});
it('rejects an invalid schedule without approving the release', () => {
  const updater = coordinator();
  expect(() => updater.approve({ hour: 3, durationHours: 2, timeZone: 'invalid' })).toThrow();
  expect(updater.status().approved).not.toBe(true);
});

it('checkpoints and validates before the durable commit and admission reopening', async () => {
  backend.validate = vi.fn(async (_target, token) => {
    expect(readMaintenance()).toMatchObject({ phase: 'offline', token });
    expect(() => acquireDatabaseAccess(database)).toThrow();
    expect(() => beginActivity()).toThrow();
    write('migrated');
  });
  backend.activate = vi.fn(async () => { expect(readMaintenance()).toBeNull(); expect(installedRuntime()?.id).toBe(candidate); });
  const updater = coordinator(); await updater.apply();
  expect(updater.status().phase).toBe('committed'); expect(read()).toBe('migrated');
  expect(backend.activate).toHaveBeenCalledOnce();
});
it('leaves busy work on the original runtime', async () => {
  backend.activity = vi.fn(async () => ['1 execution']);
  const updater = coordinator(); updater.approve(); await updater.apply();
  expect(updater.status()).toMatchObject({ phase: 'waiting', reason: '1 execution', approved: true });
  expect(backend.stop).not.toHaveBeenCalled(); expect(readMaintenance()).toBeNull();
});
it('reports a completed fast download while runtime verification is still busy', async () => {
  release.runtime.size = 100;
  save({ phase: 'available' });
  const updater = coordinator();
  backend.download = async (_release, progress) => {
    progress(10); progress(100);
    expect(updater.status()).toMatchObject({ phase: 'downloading', bytes: 100, busy: true });
  };
  await updater.download();
  expect(updater.status()).toMatchObject({ phase: 'ready', bytes: 100, busy: false });
});
it('cancels pending activation when the publisher withdraws the release', async () => {
  mocked.check.mockRejectedValueOnce(new Error('This release was withdrawn'));
  const updater = coordinator(); updater.approve();
  await expect(updater.apply()).rejects.toThrow('withdrawn');
  expect(updater.status()).toMatchObject({ phase: 'failed', approved: false });
  expect(backend.stop).not.toHaveBeenCalled(); expect(readMaintenance()).toBeNull();
});
it('waits for work that starts while it drains, and leaves the Home running', async () => {
  let work: string[] = [];
  backend.activity = vi.fn(async () => { const now = work; work = ['1 chat']; return now; });
  const updater = coordinator(); await updater.apply();
  expect(updater.status()).toMatchObject({ phase: 'waiting', reason: '1 chat' });
  expect(backend.stop).not.toHaveBeenCalled(); expect(readMaintenance()).toBeNull();
});
it('restores the checkpoint after migration or validation failure', async () => {
  backend.validate = vi.fn(async () => { write('half-migrated'); throw new Error('candidate crashed'); });
  const updater = coordinator(); await expect(updater.apply()).rejects.toThrow('candidate crashed');
  expect(read()).toBe('before'); expect(installedRuntime()?.id).toBe(prior);
  expect(updater.status().phase).toBe('failed'); expect(backend.restart).toHaveBeenCalledOnce();
});
it('brings the Home back on the version it ran when it cannot check for other writers', async () => {
  // A stuck lsof once held this check, and the Home offline with it, for good.
  backend.assertNoLegacyWriters = vi.fn(async () => { throw new Error("Ri couldn't check whether another program has this database open"); });
  backend.restart = vi.fn(async () => { expect(readMaintenance()).toBeNull(); });
  const updater = coordinator();
  await expect(updater.apply()).rejects.toThrow("couldn't check");
  expect(backend.stop).toHaveBeenCalled();
  expect(backend.validate).not.toHaveBeenCalled();
  expect(backend.restart).toHaveBeenCalledOnce();
  expect(installedRuntime()?.id).toBe(prior);
  expect(updater.status()).toMatchObject({ phase: 'failed', busy: false, error: expect.stringContaining("couldn't check") });
  expect(readMaintenance()).toBeNull();
  expect(read()).toBe('before');
});
it('restarts the unchanged prior runtime after checkpoint disk exhaustion without migrating or restoring', async () => {
  backend.checkpoint = vi.fn(async () => { throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' }); });
  backend.restore = vi.fn();
  backend.restart = vi.fn(async () => {
    expect(readMaintenance()).toBeNull();
    const release = acquireDatabaseAccess(database); release();
    expect(read()).toBe('before');
  });
  const updater = coordinator();
  await expect(updater.apply()).rejects.toMatchObject({ code: 'ENOSPC' });
  expect(backend.checkpoint).toHaveBeenCalledOnce();
  expect(backend.validate).not.toHaveBeenCalled();
  expect(backend.restore).not.toHaveBeenCalled();
  expect(backend.activate).not.toHaveBeenCalled();
  expect(backend.restart).toHaveBeenCalledOnce();
  expect(installedRuntime()?.id).toBe(prior);
  expect(updater.status()).toMatchObject({ phase: 'failed', approved: false, busy: false });
  expect(updater.status().checkpoint).toBeUndefined();
  // A fresh controller must see the same completed failure, rather than a
  // durable validating/committed marker pointing at a nonexistent snapshot.
  expect(coordinator().status()).toMatchObject({ phase: 'failed', priorId: prior });
  expect(read()).toBe('before');
});
it('never restores a checkpoint after committing, even if activation fails', async () => {
  backend.unavailable = vi.fn();
  backend.activate = vi.fn(async () => { write('new user data'); throw new Error('activation failed'); });
  const updater = coordinator(); await expect(updater.apply()).rejects.toThrow('activation failed');
  expect(read()).toBe('new user data'); expect(updater.status().phase).toBe('recovery-required');
  expect(backend.stop).toHaveBeenCalledTimes(2);
  expect(backend.unavailable).toHaveBeenCalledWith(expect.stringContaining('new database is retained'));
  await expect(coordinator().recover()).rejects.toThrow('retained');
  expect(read()).toBe('new user data');
});
it('exposes a stopped recovery failure to the controller instead of remaining updating', async () => {
  backend.validate = vi.fn(async () => { write('candidate'); throw new Error('candidate crashed'); });
  backend.restore = vi.fn(async () => { throw new Error('checkpoint unavailable'); });
  backend.unavailable = vi.fn();
  const updater = coordinator();
  await expect(updater.apply()).rejects.toThrow('checkpoint unavailable');
  expect(updater.status()).toMatchObject({ phase: 'recovery-required', busy: false });
  expect(backend.unavailable).toHaveBeenCalledWith(expect.stringContaining('checkpoint unavailable'));
  expect(backend.restart).not.toHaveBeenCalled();
});
it('exposes a failed prior-runtime restart while retaining its restored database', async () => {
  backend.validate = vi.fn(async () => { write('candidate'); throw new Error('candidate crashed'); });
  backend.restart = vi.fn(async () => { throw new Error('prior backend could not restart'); });
  backend.unavailable = vi.fn();
  const updater = coordinator();
  await expect(updater.apply()).rejects.toThrow('prior backend could not restart');
  expect(read()).toBe('before');
  expect(backend.unavailable).toHaveBeenCalledOnce();
  await expect(updater.recover(true)).resolves.toBeUndefined();
});
it.each(['draining', 'checkpointing'] as const)('recovers a controller crash in %s without restoring untouched data', async phase => {
  save({ phase }); const updater = coordinator(); await updater.recover();
  expect(read()).toBe('before'); expect(updater.status().phase).toBe('ready');
});
it('recovers a controller crash during candidate validation', async () => {
  const checkpoint = await createCheckpoint(path.join(directory, 'recovery/test'));
  write('candidate'); save({ phase: 'validating', checkpoint });
  await coordinator().recover(); expect(read()).toBe('before'); expect(installedRuntime()?.id).toBe(prior);
});
it('preserves the new database after a crash at the committed phase', async () => {
  write('accepted after commit'); save({ phase: 'committed', committedAt: new Date().toISOString() });
  await coordinator().recover(); expect(read()).toBe('accepted after commit'); expect(installedRuntime()?.id).toBe(candidate);
});
it('leaves corrupted recovery material untouched and refuses to boot', async () => {
  const checkpoint = await createCheckpoint(path.join(directory, 'recovery/test'));
  fs.appendFileSync(path.join(checkpoint, 'database.sqlite'), 'corrupt');
  write('candidate'); save({ phase: 'validating', checkpoint });
  const updater = coordinator(); await expect(updater.recover()).rejects.toThrow('checksum');
  expect(updater.status().phase).toBe('recovery-required'); expect(read()).toBe('candidate');
});
it('excludes other controller actions throughout an asynchronous recovery', async () => {
  let finishRestore!: () => void;
  let restored!: () => void;
  const restoreStarted = new Promise<void>(resolve => { restored = resolve; });
  const restorePending = new Promise<void>(resolve => { finishRestore = resolve; });
  backend.restore = vi.fn(async () => { restored(); await restorePending; });
  save({ phase: 'validating', checkpoint: '/verified/checkpoint' });
  const updater = coordinator();
  const recovery = updater.recover();
  await restoreStarted;
  try {
    expect(updater.status().busy).toBe(true);
    await expect(updater.recover(true)).rejects.toThrow('Another update action');
    await expect(updater.check()).rejects.toThrow('Another update action');
    expect(backend.restore).toHaveBeenCalledOnce();
  } finally { finishRestore(); await recovery; }
  expect(updater.status()).toMatchObject({ busy: false, phase: 'failed' });
});

it('keeps a release waiting when an unreachable peer has incompatible unresolved work', async () => {
  backend.compatibility = vi.fn(async () => ['Waiting for MacBook journals before an incompatible update']);
  const updater = coordinator(); updater.approve(); await updater.apply();
  expect(updater.status()).toMatchObject({ phase: 'waiting', approved: true, reason: expect.stringContaining('MacBook') });
  expect(backend.stop).not.toHaveBeenCalled();
  expect(readMaintenance()).toBeNull();
  expect(installedRuntime()?.id).toBe(prior);
});
it('rechecks peer compatibility after admission drains, before stopping the Home', async () => {
  backend.compatibility = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue(['MacBook disconnected with undelivered work']);
  const updater = coordinator(); await updater.apply();
  expect(updater.status().phase).toBe('waiting');
  expect(backend.stop).not.toHaveBeenCalled();
  expect(read()).toBe('before');
});


it('updates a connected device without any Home database or migration access', async () => {
  fs.rmSync(database);
  backend.storage = 'worker';
  backend.exclusiveStorage = vi.fn(async () => () => {});
  backend.checkpoint = vi.fn(async () => '/verified/worker-checkpoint');
  backend.restore = vi.fn(async () => {});
  backend.validate = vi.fn(async () => {});
  backend.verifyDatabase = vi.fn(async () => {});
  backend.prepareIdle = vi.fn(async () => {});
  backend.resumeAdmission = vi.fn(async () => {});
  await coordinator().apply();
  expect(backend.checkpoint).toHaveBeenCalledOnce();
  expect(backend.verifyDatabase).toHaveBeenCalledOnce();
  expect(backend.restore).not.toHaveBeenCalled();
  expect(backend.activate).toHaveBeenCalledOnce();
  expect(fs.existsSync(database)).toBe(false);
  expect(fs.existsSync(`${database}.access.sqlite`)).toBe(false);
});
it('refuses a connected-device updater with missing local checkpoint adapters', async () => {
  fs.rmSync(database); backend.storage = 'worker';
  await expect(coordinator().apply()).rejects.toThrow('local journal checkpoint');
  expect(backend.stop).not.toHaveBeenCalled(); expect(fs.existsSync(database)).toBe(false);
});
it('reopens worker admission when busy work defers an approved update', async () => {
  backend.prepareIdle = vi.fn(async () => {}); backend.resumeAdmission = vi.fn(async () => {});
  backend.activity = vi.fn(async () => ['A local setup request is still running']);
  const updater = coordinator(); updater.approve(); await updater.apply();
  expect(backend.prepareIdle).toHaveBeenCalledOnce(); expect(backend.resumeAdmission).toHaveBeenCalledOnce();
  expect(backend.stop).not.toHaveBeenCalled(); expect(updater.status().phase).toBe('waiting');
});
it('recovers an interrupted worker validation without opening a database or rewinding journals', async () => {
  fs.rmSync(database); backend.storage = 'worker';
  backend.exclusiveStorage = vi.fn(async () => () => {});
  backend.restore = vi.fn(async () => {});
  save({ phase: 'validating', checkpoint: '/verified/worker-checkpoint' });
  await coordinator().recover();
  expect(backend.restore).toHaveBeenCalledWith('/verified/worker-checkpoint');
  expect(fs.existsSync(database)).toBe(false);
  expect(fs.existsSync(`${database}.access.sqlite`)).toBe(false);
});

it('holds the worker journal writer lock through checkpoint and validation and preserves pending results', async () => {
  fs.rmSync(database);
  const { acquireWorkerLock } = await import('@/lib/worker/lock');
  const { createWorkerCheckpoint, verifyWorkerCheckpoint } = await import('./worker-checkpoint');
  const { getWorkDir } = await import('@/lib/config/paths');
  const journal = path.join(getWorkDir(), 'journal/home.jsonl');
  fs.mkdirSync(path.dirname(journal), { recursive: true });
  const pending = '{"position":1,"eventId":"pending-result"}\n';
  fs.writeFileSync(journal, pending);
  backend.storage = 'worker';
  backend.exclusiveStorage = async () => (await acquireWorkerLock()).release;
  backend.checkpoint = async ({ recovery }) => {
    await expect(acquireWorkerLock()).rejects.toThrow('already running');
    return createWorkerCheckpoint(recovery);
  };
  backend.restore = async directory => verifyWorkerCheckpoint(directory);
  backend.validate = async () => {
    await expect(acquireWorkerLock()).rejects.toThrow('already running');
    expect(fs.readFileSync(journal, 'utf8')).toBe(pending);
  };
  backend.verifyDatabase = async () => expect(fs.existsSync(database)).toBe(false);
  backend.activate = async () => { const lock = await acquireWorkerLock(); lock.release(); };
  const updater = coordinator(); await updater.apply();
  expect(updater.status().phase).toBe('committed');
  expect(fs.readFileSync(journal, 'utf8')).toBe(pending);
  expect(fs.existsSync(database)).toBe(false);
});

describe('what a check of the feed leaves alone', () => {
  const newer = () => ({ ...release, runtime: { ...release.runtime, id: 'f'.repeat(64) }, version: '0.3.0' }) as Release;
  it('keeps why an update failed readable, and the release it failed on', async () => {
    save({ phase: 'failed', error: "The update to 0.2.0 didn't start, so Ri went back.", rejected: candidate });
    mocked.check.mockResolvedValue(release);
    const updater = coordinator();
    await updater.check();
    expect(updater.status()).toMatchObject({ phase: 'failed', error: "The update to 0.2.0 didn't start, so Ri went back.", rejected: candidate });
    // A newer one is a new chance.
    mocked.check.mockResolvedValue(newer());
    await updater.check();
    expect(updater.status().phase).toBe('available');
    expect(updater.status().error).toBeUndefined();
  });
  it('keeps a finished update on record, so the CLI can say it happened', async () => {
    save({ phase: 'committed', committedAt: new Date().toISOString() });
    mocked.check.mockResolvedValue(release);
    const updater = coordinator();
    await updater.check();
    expect(updater.status().phase).toBe('committed');
  });
  it('never offers an older release, whatever the channel says', async () => {
    fs.rmSync(path.join(directory, 'update.json'), { force: true });
    fs.writeFileSync(path.join(directory, 'active-release'), `${candidate}\n`);
    mocked.check.mockResolvedValue({ ...release, runtime: { ...release.runtime, id: prior }, version: '0.1.0' } as Release);
    const updater = coordinator();
    await updater.check();
    expect(updater.status().phase).toBe('idle');
  });
  it('keeps a nightly ahead of the current release and offers its later stable release', async () => {
    // An actual staged runtime, so check() reads its installed package version.
    const resources = path.join(root, 'resources');
    fs.writeFileSync(path.join(resources, 'server/package.json'), '{"version":"0.1.12-nightly.20270101.9"}');
    const nightly = createRuntimeManifest(resources).id;
    stageRuntime(resources);
    fs.writeFileSync(path.join(directory, 'active-release'), `${nightly}\n`);
    fs.rmSync(path.join(directory, 'update.json'), { force: true });
    mocked.check.mockResolvedValue({ ...release, version: '0.1.11' });
    const updater = coordinator();
    await updater.check();
    expect(updater.status().phase).toBe('idle');
    expect(backend.stop).not.toHaveBeenCalled();
    mocked.check.mockResolvedValue({ ...release, version: '0.1.12' });
    await updater.check();
    expect(updater.status()).toMatchObject({ phase: 'available', release: { version: '0.1.12' } });
  });
  it('leaves a rolled back release where it is, and says why it stayed', async () => {
    save({ phase: 'idle', release: undefined, rejected: candidate, reason: 'Rolled back from 0.2.0.' });
    fs.writeFileSync(path.join(directory, 'active-release'), `${prior}\n`);
    mocked.check.mockResolvedValue(release);
    const updater = coordinator();
    await updater.check();
    expect(updater.status()).toMatchObject({ phase: 'available', reason: 'Rolled back from 0.2.0.', rejected: candidate });
  });
});

describe('a newer release while one waits', () => {
  const next = 'f'.repeat(64);
  const newer = () => ({ ...release, runtime: { ...release.runtime, id: next }, version: '0.3.0' }) as Release;
  beforeEach(() => { mocked.check.mockResolvedValue(newer()); backend.download = vi.fn(async () => {}); });

  it('takes its place in Update when idle, and is fetched without asking again', async () => {
    const waitingSince = '2026-12-26T09:00:00.000Z';
    const window = { hour: 3, durationHours: 2, timeZone: 'UTC' };
    save({ phase: 'waiting', approved: true, automatic: false, now: false, reason: 'a quiet moment', waitingSince, window });
    const updater = coordinator();
    await updater.check(true);
    expect(backend.download).toHaveBeenCalledOnce();
    expect(updater.status()).toMatchObject({ phase: 'waiting', release: { version: '0.3.0' }, approved: true, automatic: false, now: false, reason: 'a quiet moment', waitingSince, window });
  });

  it('says so when it cannot be fetched, rather than dropping what they asked for quietly', async () => {
    save({ phase: 'waiting', approved: true, automatic: false, now: false });
    backend.download = vi.fn(async () => { throw new Error('offline'); });
    const updater = coordinator();
    await expect(updater.check(true)).rejects.toThrow('offline');
    expect(updater.status()).toMatchObject({ phase: 'failed', approved: false, error: 'offline', release: { version: '0.3.0' } });
  });

  it.each([
    ['Update now, which was about the one on screen', { automatic: false, now: true }],
    ['the rule, which takes it on by itself after the download', { automatic: true }],
    ['Update when idle, when the newer one already failed here', { automatic: false, now: false, rejected: next }],
  ])('asks again after %s', async (_, record) => {
    save({ phase: 'waiting', approved: true, ...record });
    const updater = coordinator();
    await updater.check(true);
    expect(backend.download).not.toHaveBeenCalled();
    expect(updater.status()).toMatchObject({ phase: 'available', approved: false, release: { version: '0.3.0' } });
  });
});

describe('a check that fails', () => {
  it('stops showing once the next one works', async () => {
    save({ phase: 'committed', committedAt: new Date().toISOString() });
    const updater = coordinator();
    mocked.check.mockRejectedValue(new Error('fetch failed'));
    await updater.check().catch(() => {});
    expect(updater.status().error).toBe('fetch failed');
    mocked.check.mockResolvedValue(release);
    await updater.check();
    expect(updater.status().error).toBeUndefined();
    expect(updater.status().phase).toBe('committed');
  });
  it('shows nothing when no one asked', async () => {
    save({ phase: 'committed', committedAt: new Date().toISOString() });
    const updater = coordinator();
    mocked.check.mockRejectedValue(new Error('fetch failed'));
    await updater.check(true).catch(() => {});
    expect(updater.status().error).toBeUndefined();
  });
});

describe('Update now before the release has downloaded', () => {
  it('fetches it, then goes ahead', async () => {
    save({ phase: 'available' });
    fs.rmSync(path.join(root, 'installed/releases', candidate), { recursive: true, force: true });
    mocked.check.mockResolvedValue(release);
    let finish!: () => void;
    backend.download = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const updater = coordinator();
    updater.approve();
    expect(updater.status()).toMatchObject({ phase: 'available', approved: true, now: true });
    await vi.waitFor(() => expect(backend.download).toHaveBeenCalled());
    expect(updater.status().phase).toBe('downloading');
    finish();
    await vi.waitFor(() => expect(updater.status().phase).toBe('waiting'));
    expect(updater.status()).toMatchObject({ approved: true });
  });
  it('goes on as soon as it has it, without reading every file the download just checked', async () => {
    save({ phase: 'available' });
    const installed = path.join(root, 'installed/releases', candidate);
    fs.renameSync(installed, `${installed}-kept`);
    backend.download = vi.fn(async () => { fs.renameSync(`${installed}-kept`, installed); });
    backend.verify = vi.fn(async (resources: string) => verifyRuntime(resources));
    const updater = coordinator();
    updater.approve();
    await updater.fetched;
    await updater.tick();
    expect(updater.status().phase).toBe('committed');
    expect(backend.verify).not.toHaveBeenCalled();
  });
  it('reads them all when another Home on this computer fetched it', async () => {
    save({ phase: 'available' });
    backend.verify = vi.fn(async (resources: string) => verifyRuntime(resources));
    const updater = coordinator();
    updater.approve();
    await updater.fetched;
    await updater.tick();
    expect(updater.status().phase).toBe('committed');
    expect(backend.verify).toHaveBeenCalledOnce();
  });
  it('gives up the approval if the release can\'t even be looked up', async () => {
    save({ phase: 'failed', error: 'offline' });
    fs.rmSync(path.join(root, 'installed/releases', candidate), { recursive: true, force: true });
    mocked.check.mockRejectedValue(new Error('still offline'));
    const updater = coordinator();
    updater.approve();
    await vi.waitFor(() => expect(updater.status()).toMatchObject({ phase: 'failed', approved: false, error: 'still offline' }));
    expect(updater.status().now).toBeUndefined();
  });
  it('gives up the approval if the download fails', async () => {
    save({ phase: 'failed', error: 'offline' });
    fs.rmSync(path.join(root, 'installed/releases', candidate), { recursive: true, force: true });
    mocked.check.mockResolvedValue(release);
    backend.download = vi.fn(async () => { throw new Error('still offline'); });
    const updater = coordinator();
    updater.approve();
    await vi.waitFor(() => expect(updater.status()).toMatchObject({ phase: 'failed', approved: false, error: 'still offline' }));
  });
});

