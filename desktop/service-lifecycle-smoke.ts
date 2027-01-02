import { writeDesktopHomeIntent } from '../src/lib/service/desktop-role-intent';
/** Ordinary-Node lifecycle qualification using only disposable application
 * data. Default mode never changes login jobs. --os-supervisor additionally
 * exercises real launchd/systemd adapters on an opted-in hosted CI account. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { stageRuntime } from '../src/lib/service/runtime';
import { servicePaths } from '../src/lib/service/paths';
import { ensureService, serviceRequest, serviceStatus, stopService, type ServiceSession, type ServiceStatus } from '../src/lib/service/client';
import { hasLoginSupervision, installService, uninstallService } from '../src/lib/service/install';
import { markStopped, readStopped } from '../src/lib/service/stopped';
import { HANG_LIMIT_MS, PROBE_INTERVAL_MS, PROBE_TIMEOUT_MS } from '../src/lib/service/supervisor';
import { assertDisposableSupervisorAccount, fixtureEnvironment } from './platform-qualification';
import { PACKAGED_STARTUP_MS } from './acceptance-readiness';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'os-supervisor': { type: 'boolean' }, report: { type: 'string' } } });
assert(positionals.length <= 1, 'Supply at most one unpacked runtime directory');
const packageVersion = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version as string;
const source = fs.realpathSync(path.resolve(positionals[0] ?? path.join(__dirname, '../release', `ri-runtime-${packageVersion}-${process.platform}-${process.arch}`)));
const reportFile = values.report ? path.resolve(values.report) : undefined;
const native = values['os-supervisor'] === true;
// On CI, in the runner's temporary folder, where the job uploads service logs from.
const parent = native ? process.env.RUNNER_TEMP : process.env.RUNNER_TEMP ?? os.tmpdir();
assert(parent, 'OS supervision requires RUNNER_TEMP');
const temporary = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'ri-service-lifecycle-')));
if (native) assertDisposableSupervisorAccount(process.env, temporary, os.userInfo().homedir);
const environment = fixtureEnvironment(process.env, { temporary, ...(native ? { accountHome: os.userInfo().homedir } : {}) });
// The controller's hang limit and probe interval, shortened so the hung-server
// check takes seconds instead of three minutes (docs/always-on-spec.md 6.2).
// Under the OS they reach only a controller this script starts itself: launchd
// and systemd start theirs with the login job's own environment, so the hung-
// server check there waits the real limit.
const HANG_MS = 20_000;
Object.assign(environment, { RI_SERVICE_HANG_MS: String(HANG_MS), RI_SERVICE_PROBE_MS: '2000' });
// Helpers discover the same isolated identity as child processes. Deliberately
// remove every inherited app override and provider credential first.
for (const name of Object.keys(process.env)) delete process.env[name];
Object.assign(process.env, environment);
writeDesktopHomeIntent();
fs.mkdirSync(process.env.HOME!, { recursive: true });
const paths = servicePaths();
const observed = new Set<number>();
const checks: string[] = [];
let runtime: ReturnType<typeof stageRuntime> | undefined;
let job: Awaited<ReturnType<typeof installService>> | undefined;
let failure: unknown;
/** How long a server start may take before the controller gives up on it (`startBackend` in src/service/main.ts). */
const STARTUP_DEADLINE_MS = PACKAGED_STARTUP_MS;
let cliStatusMs: number | undefined;
/** The kill -9 restart, in parts, for the report. */
let crashRestart: { backMs: number; noticedMs: number; waitedMs: number; serverStartMs: number } | undefined;
let clean = false;

function alive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; }
}
async function waitFor<T>(read: () => T | Promise<T>, ready: (value: T) => boolean, label: string, timeout = 180_000): Promise<T> {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (ready(value)) return value;
    await delay(200);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}. Inspect ${paths.log}`);
}
function track(session: ServiceSession) {
  assert.deepEqual(session.identity, paths.identity);
  assert.equal(session.phase, 'running');
  observed.add(session.pid);
  const child = JSON.parse(fs.readFileSync(path.join(paths.identity.work, 'service-child.json'), 'utf8')) as { pid: number; runId: string };
  assert.equal(child.runId, session.runId, 'Only signal a backend identified by this controller');
  assert(Number.isInteger(child.pid) && child.pid > 1 && child.pid !== process.pid && child.pid !== session.pid);
  observed.add(child.pid);
  return child.pid;
}
async function start(env: NodeJS.ProcessEnv = environment) {
  assert(runtime);
  const session = await ensureService({ repo: runtime.repo, node: runtime.node, env });
  track(session);
  return session;
}
/**
 * Start a controller with settings of its own. Under the OS, `start` asks
 * launchd or systemd, which run the login job's fixed environment, so this
 * starts the controller directly, logging where the job would.
 */
async function startWith(env: NodeJS.ProcessEnv) {
  if (!native) return start(env);
  assert(runtime);
  const log = fs.openSync(paths.log, 'a', 0o600);
  try {
    const controller = spawn(runtime.node, [path.join(runtime.repo, 'dist/service/main.cjs')], { cwd: runtime.repo, env: { ...env, RI_RUNTIME_REPO: runtime.repo }, stdio: ['ignore', log, log], detached: true });
    controller.unref();
    if (controller.pid) observed.add(controller.pid);
  } finally { fs.closeSync(log); }
  await waitFor(serviceStatus, value => value?.phase === 'running', 'controller started with its own settings', 180_000);
  const session = await serviceRequest<ServiceSession>('/session');
  track(session);
  return session;
}
/**
 * Wait for the controller to bring its own server back. Returns the new
 * session, the status it came back with, and the restart the controller
 * scheduled while it waited, when it was seen.
 */
async function restartedBy(session: ServiceSession, reason: RegExp, timeout: number) {
  const count = (await serviceStatus())?.restarts?.count ?? 0;
  let scheduled: ServiceStatus['restarts'];
  const status = await waitFor(serviceStatus, value => {
    if (!scheduled && value?.phase === 'restarting' && (value.restarts?.count ?? 0) > count && value.restarts?.nextAttemptAt) scheduled = value.restarts;
    return value?.phase === 'running' && (value.restarts?.count ?? 0) > count;
  }, `controller restarts its server (${reason})`, timeout);
  assert.equal(status!.runId, session.runId, 'The controller restarts its server instead of exiting');
  assert.equal(status!.pid, session.pid);
  assert.match(status!.restarts!.last.reason, reason);
  const next = await serviceRequest<ServiceSession>('/session');
  assert.equal(next.origin, session.origin);
  assert.equal((await api(next, '/api/health')).status, 200);
  return { session: next, status: status!, scheduled };
}
async function api(session: ServiceSession, route: string, body?: object, authenticated = true) {
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const request = https.request(new URL(route, session.origin), {
      ca: session.certificate, allowPartialTrustChain: true, agent: false,
      method: body ? 'POST' : 'GET', headers: { ...(authenticated ? { authorization: `Bearer ${session.token}` } : {}), 'content-type': 'application/json' },
    }, response => {
      let data = '';
      response.on('data', chunk => { data += chunk; if (data.length > 1024 * 1024) request.destroy(new Error('Oversized fixture response')); });
      response.on('error', reject);
      response.on('end', () => { try { resolve({ status: response.statusCode!, body: data ? JSON.parse(data) : {} }); } catch (error) { reject(error); } });
    });
    request.setTimeout(15_000, () => request.destroy(new Error('Fixture HTTPS request timed out')));
    request.on('error', reject); request.end(body && JSON.stringify(body));
  });
}
async function reconnect(previous: ServiceSession) {
  if (native) {
    // Do not call ensureService here: qualification must prove the OS itself
    // relaunches a failed controller without help from an open GUI or CLI.
    await waitFor(serviceStatus, status => status?.phase === 'running' && status.runId !== previous.runId, 'automatic supervisor restart');
  } else {
    await waitFor(serviceStatus, status => status === null, 'failed controller exit');
  }
  const next = native ? await serviceRequest<ServiceSession>('/session') : await start();
  track(next);
  assert.notEqual(next.pid, previous.pid); assert.notEqual(next.runId, previous.runId);
  assert.equal(next.origin, previous.origin, 'Stable origin must survive reconnect');
  assert.equal(next.certificate, previous.certificate, 'Reconnection must keep the pinned local certificate');
  assert.equal((await api(next, '/api/health')).status, 200);
  return next;
}
function passed(check: string) { checks.push(check); console.info(`Passed: ${check}`); }

async function main() {
  try {
    assert.equal(await serviceStatus(), null, 'Fixture must not attach to an existing home');
    runtime = stageRuntime(source);
    job = await installService(true);
    assert(!fs.existsSync(job.file), 'The random fixture identity must not have an existing login job');
    let session = await start();
    const initial = session;
    const clients = await Promise.all([start(), start(), start()]);
    assert(clients.every(client => client.pid === session.pid && client.runId === session.runId && client.origin === session.origin));
    // A cold packaged CLI loads its module graph before making the control
    // request. Give that startup the same bounded budget as a server start;
    // the control request itself still has its normal three-second timeout.
    const cliStarted = Date.now();
    const cliStatus = JSON.parse(execFileSync(runtime.launcher, ['cli', 'service', 'status'], { env: environment, encoding: 'utf8', timeout: STARTUP_DEADLINE_MS }));
    cliStatusMs = Date.now() - cliStarted;
    console.info(`Packaged CLI service status: ${cliStatusMs} ms including cold startup`);
    assert.equal(cliStatus.runId, session.runId); assert.deepEqual(cliStatus.identity, paths.identity);
    passed('desktop/CLI clients attach to one identity and ordinary-Node owner');
    assert.equal((await api(session, '/api/notes', undefined, false)).status, 401);
    const note = await api(session, '/api/notes', { body: 'Retain this disposable note through service failures and uninstall.' });
    assert.equal(note.status, 201); assert.equal(typeof note.body.id, 'string');
    const noteRoute = `/api/notes/${note.body.id}`;
    passed('pinned HTTPS works without installing trust and unauthenticated data requests fail');

    if (native) {
      await installService();
      session = await start();
      assert.notEqual(session.runId, initial.runId, 'Installing supervision must transfer ownership');
      assert.equal(session.origin, initial.origin);
      assert(hasLoginSupervision());
      await installService();
      assert.equal((await serviceStatus())?.runId, session.runId, 'Repeated installation must leave the healthy controller running');
      passed('native install transfers the idle backend and is idempotent');
    } else {
      assert(!fs.existsSync(job.file)); assert(!hasLoginSupervision());
      passed('local qualification never installs a login job');
    }

    const stopped = session;
    await stopService();
    await waitFor(() => !alive(stopped.pid), value => value, 'stopped controller exit', 30_000);
    // A successful exit must remain stopped beyond the adapter's 30s backoff.
    await delay(native ? 32_000 : 1000);
    assert.equal(await serviceStatus(), null);
    session = await start();
    assert.notEqual(session.runId, stopped.runId); assert.equal(session.origin, initial.origin);
    assert.equal((await api(session, noteRoute)).body.body, note.body.body);
    passed('explicit stop remains stopped, restart retains data and origin');

    const failedBackend = track(session);
    console.info('Fault injection: terminating only the fixture backend');
    let started = Date.now();
    process.kill(failedBackend, 'SIGKILL');
    // The spec's 10 s (docs/always-on-spec.md section 12) is the controller's
    // part, seeing the exit and trying again 1 s later, plus the server's own
    // start. That start is the machine's: about 3 s on the hosted Linux and
    // Apple-chip runners, and nearly 9 s on the hosted Intel Mac, which then
    // missed 10 s with nothing wrong. So the controller's part is checked
    // exactly, and the start may take as long as any start may.
    const crash = await restartedBy(session, /exited|SIGKILL/, STARTUP_DEADLINE_MS);
    session = crash.session;
    const back = Date.now() - started;
    assert(crash.scheduled?.nextAttemptAt, 'The controller says when it will try again');
    const noticed = Date.parse(crash.scheduled.last.at) - started;
    const waited = Date.parse(crash.scheduled.nextAttemptAt) - Date.parse(crash.scheduled.last.at);
    const serverStart = Date.parse(crash.status.since!) - Date.parse(crash.scheduled.nextAttemptAt);
    console.info(`Back ${(back / 1000).toFixed(1)} s after kill -9: the controller saw the exit in ${(noticed / 1000).toFixed(1)} s, tried again ${(waited / 1000).toFixed(1)} s later, and the server took ${(serverStart / 1000).toFixed(1)} s to start`);
    crashRestart = { backMs: back, noticedMs: noticed, waitedMs: waited, serverStartMs: serverStart };
    assert(noticed < 2000, `The controller took ${noticed} ms to see its server exit`);
    assert(Math.abs(waited - 1000) < 50, `The first restart after a crash waits 1 s, not ${waited} ms`);
    track(session);
    await waitFor(() => !alive(failedBackend), value => value, 'failed backend reaped', 30_000);
    assert.equal((await api(session, noteRoute)).body.body, note.body.body);
    passed('a crashed server is restarted by its controller 1 s after it exits, keeping data and origin');

    const hungBackend = track(session);
    // The OS's controller probes every 15 s and waits 3 minutes: the limits
    // Ri ships with, under the supervisor it ships with.
    const hangLimit = native ? HANG_LIMIT_MS : HANG_MS;
    const probeWindow = native ? PROBE_INTERVAL_MS + PROBE_TIMEOUT_MS : 2_000 + PROBE_TIMEOUT_MS;
    console.info(`Fault injection: freezing only the fixture backend (hang limit ${hangLimit / 1000} s)`);
    started = Date.now();
    process.kill(hungBackend, 'SIGSTOP');
    session = (await restartedBy(session, /stopped answering/, hangLimit + probeWindow + 60_000)).session;
    console.info(`Back ${((Date.now() - started) / 1000).toFixed(1)} s after kill -STOP (hang limit ${hangLimit / 1000} s)`);
    track(session);
    await waitFor(() => !alive(hungBackend), value => value, 'hung backend killed', 30_000);
    passed('a frozen server is stopped and restarted after the hang limit');

    // A server past the idle line restarts at the next idle moment, with the
    // reason recorded. The line is lowered under its real heap for this
    // controller run only, which then stops. Squeezing the heap limit instead
    // makes the server run out of memory while it boots.
    await stopService();
    session = await startWith({ ...environment, RI_SERVICE_MEMORY_IDLE_SHARE: '0.01', RI_SERVICE_MEMORY_GRACE_MS: '0' });
    const memoryBefore = (await serviceStatus())?.restarts?.count ?? 0;
    const memory = await waitFor(serviceStatus, value => (value?.restarts?.count ?? 0) > memoryBefore && value?.phase === 'running', 'memory restart', 120_000);
    assert.match(memory!.restarts!.last.reason, /its memory reached \d+% of Node's limit/);
    console.info(`Memory restart: ${memory!.restarts!.last.reason}`);
    await stopService();
    session = await start();
    passed('a server past 75% of its heap restarts when idle, with the reason recorded');

    // A first start that fails stays alive and keeps trying. Its port is held,
    // then comes free, with nobody touching it.
    await stopService();
    const port = Number(new URL(initial.origin).port);
    const holder = net.createServer();
    await new Promise<void>((resolve, reject) => { holder.once('error', reject); holder.listen(port, '127.0.0.1', resolve); });
    assert(runtime);
    const retrying = spawn(runtime.node, [path.join(runtime.repo, 'dist/service/main.cjs')], { cwd: runtime.repo, env: { ...environment, RI_RUNTIME_REPO: runtime.repo }, stdio: 'ignore', detached: true });
    retrying.unref();
    if (retrying.pid) observed.add(retrying.pid);
    const failing = await waitFor(serviceStatus, value => value?.phase === 'restarting', 'first start failing and retrying', 60_000);
    assert(failing!.restarts!.nextAttemptAt, 'A failed first start schedules its next try');
    assert.match(failing!.error ?? '', /EADDRINUSE|address already in use|in use/i);
    await new Promise<void>(resolve => holder.close(() => resolve()));
    await waitFor(serviceStatus, value => value?.phase === 'running', 'first start succeeding once the port is free', 180_000);
    session = await serviceRequest<ServiceSession>('/session');
    assert.equal((await api(session, noteRoute)).body.body, note.body.body);
    await stopService();
    session = await start();
    passed('a failed first start keeps retrying and comes up by itself');

    // A restart asked for during a first start is that start: one server, tracked.
    await stopService();
    const firstStart = spawn(runtime.node, [path.join(runtime.repo, 'dist/service/main.cjs')], { cwd: runtime.repo, env: { ...environment, RI_RUNTIME_REPO: runtime.repo }, stdio: 'ignore', detached: true });
    firstStart.unref();
    if (firstStart.pid) observed.add(firstStart.pid);
    await waitFor(serviceStatus, value => value !== null, 'control socket during a first start', 60_000);
    await Promise.allSettled([1, 2, 3].map(() => serviceRequest('/restart', 'POST', 5000, { now: true })));
    await waitFor(serviceStatus, value => value?.phase === 'running', 'first start finishing', 180_000);
    const servers = execFileSync('/bin/ps', ['-axo', 'ppid=,command='], { encoding: 'utf8' }).split('\n').filter(line => line.trim().startsWith(`${firstStart.pid} `) && line.includes('http-server'));
    assert.equal(servers.length, 1, 'Restarts during a first start must not launch a second server');
    session = await serviceRequest<ServiceSession>('/session');
    track(session);
    passed('restarts asked for during a first start leave one server');

    // A controller started from anywhere else, a checkout say, gives the Home
    // to the selected release. Under the OS, `ri start` never takes this path.
    if (!native) {
      await stopService();
      const elsewhere = path.join(temporary, 'elsewhere');
      fs.mkdirSync(elsewhere);
      fs.symlinkSync(path.join(runtime.repo, 'dist'), path.join(elsewhere, 'dist'));
      fs.copyFileSync(path.join(runtime.repo, 'package.json'), path.join(elsewhere, 'package.json'));
      const stray = spawn(runtime.node, [path.join(elsewhere, 'dist/service/main.cjs')], { cwd: elsewhere, env: { ...environment, RI_RUNTIME_REPO: elsewhere }, stdio: 'ignore', detached: true });
      stray.unref();
      if (stray.pid) observed.add(stray.pid);
      const handedOver = await waitFor(serviceStatus, value => value?.phase === 'running', 'the selected release running under its own controller', 180_000);
      assert.notEqual(handedOver!.pid, stray.pid, 'The stray controller must not keep the Home');
      assert.equal(fs.realpathSync(handedOver!.repo), fs.realpathSync(runtime.repo));
      session = await serviceRequest<ServiceSession>('/session');
      track(session);
      assert.equal((await api(session, noteRoute)).body.body, note.body.body);
      passed('a controller started from elsewhere hands the Home to the selected release');
    }

    // `ri stop` under supervision: the OS starting the controller at login
    // finds the record and exits successfully, so it stays down.
    await stopService();
    markStopped();
    assert(runtime);
    const atLogin = spawn(runtime.node, [path.join(runtime.repo, 'dist/service/main.cjs')], { cwd: runtime.repo, env: { ...environment, RI_RUNTIME_REPO: runtime.repo }, stdio: 'ignore' });
    const [code] = await new Promise<[number | null]>(resolve => atLogin.once('exit', exitCode => resolve([exitCode])));
    assert.equal(code, 0, 'A stopped Home exits successfully, so the OS does not restart it');
    assert.equal(await serviceStatus(), null);
    session = await start();
    assert.equal(readStopped(), null, 'An explicit start clears the recorded stop');
    passed('a recorded stop keeps the Home down at login until an explicit start');

    const orphan = track(session);
    const failedController = session.pid;
    console.info('Fault injection: terminating only the fixture controller');
    process.kill(failedController, 'SIGKILL');
    await waitFor(() => !alive(orphan), value => value, 'parent-disconnect watchdog reaps backend', 30_000);
    session = await reconnect(session);
    assert.equal((await api(session, noteRoute)).body.body, note.body.body);
    passed('controller failure leaves no orphan backend and reconnect retains data');

    if (native) {
      await uninstallService();
      assert(!hasLoginSupervision()); assert(!fs.existsSync(job.file));
      assert(fs.existsSync(paths.identity.database)); assert(fs.existsSync(runtime.launcher));
      assert.equal(await serviceStatus(), null);
      session = await start();
      assert.equal((await api(session, noteRoute)).body.body, note.body.body);
      passed('uninstall removes only supervision, preserving usable data and runtime');
    }
    await stopService();
    await waitFor(() => [...observed].every(pid => !alive(pid)), value => value, 'all fixture processes exited', 30_000);
    assert(!fs.existsSync(path.join(paths.identity.work, 'service-child.json')));
    assert(!fs.existsSync(job.file));
    passed('all observed controllers and backend children exit cleanly');
  } catch (error) { failure = error; }
  finally {
    try {
      if (native && job && fs.existsSync(job.file)) await uninstallService();
      await stopService();
      await waitFor(() => [...observed].every(pid => !alive(pid)), value => value, 'fixture cleanup', 30_000);
      clean = true;
    } catch (error) { console.error('Fixture cleanup failed:', error); failure ??= error; }
    const result = { passed: !failure, platform: process.platform, arch: process.arch, node: process.versions.node,
      runtime: runtime?.id, nativeSupervisor: native, checks, cliStatusMs, crashRestart, cleanupComplete: clean,
      ...(failure ? { error: failure instanceof Error ? failure.message : String(failure), artifacts: temporary } : {}) };
    if (reportFile) { fs.mkdirSync(path.dirname(reportFile), { recursive: true }); fs.writeFileSync(reportFile, JSON.stringify(result, null, 2)); }
    console.info(JSON.stringify(result, null, 2));
    // Failed runs preserve private fixture logs. Never remove live process data.
    if (!failure && clean) { fs.rmSync(paths.socket, { force: true }); fs.rmSync(temporary, { recursive: true, force: true }); }
  }
  if (failure) throw failure;
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
