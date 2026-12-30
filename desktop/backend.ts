/** Ordinary Node connection helper. Its IPC lifetime is independent of the
 * background service, which belongs to the selected data root. */
import { demoEnvironment, bundledCliCommand, type BackendMessage, type BackendReady } from './config';
import { getAppRoot } from '../src/lib/config/paths';
import { serviceIdentity } from '../src/lib/service/paths';
import { execFile } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import type { InstallationInspection } from './installation';
import { awaitingRetry, ensureServiceStatus, serviceStatus, serviceRequest, stopService, type ServiceSession, type ServiceStatus } from '../src/lib/service/client';
import { attachExistingOwner, runtimeForOwner } from './backend-selection';
import { installedRuntime } from '../src/lib/service/runtime';
import { latestRelease, releaseDirectory, stageRelease } from '../src/lib/service/store';
import { releasePolicyFile } from '../src/lib/service/release-trust';
import { compareVersions } from '../src/lib/service/version-order';
import { stageFirstDesktopRuntime } from '../src/lib/service/initialization';
import { connectionSetup, type ConnectionSetupStatus, type ConnectedViewerSession } from './connection-setup';
import { assertBridge, remoteViewerOrigin } from './viewer-trust';
import { connectionFailure, retryingStartIssue } from './connection-failure';
import { DesktopSessionError } from './session-auth';
import { readConnection } from '../src/lib/connection/config';
import type { HomeRequestError } from '../src/lib/connection/home-client';

/**
 * The app carries a release, and hands it to this computer's store unless that
 * already holds a newer one (docs/always-on-spec.md section 5). A Home that was here
 * first gets its publisher this way too. Costs a full check, so only when it's needed.
 */
function offerOwnRelease() {
  const resources = process.env.RI_DESKTOP_RESOURCES;
  // Windows runs its installer bundle directly until OS supervision is added.
  if (!resources || process.platform === 'win32') return;
  const version = (folder: string) => JSON.parse(fs.readFileSync(path.join(folder, 'server/package.json'), 'utf8')).version as string;
  const latest = latestRelease();
  const needsPublisher = !fs.existsSync(releasePolicyFile()) && fs.existsSync(path.join(resources, 'release-policy.json'));
  if (!needsPublisher && latest && compareVersions(version(resources), version(releaseDirectory(latest))) <= 0) return;
  stageRelease(resources);
}

const repo = process.env.RI_DESKTOP_REPO!;
const mode = process.env.RI_DESKTOP_MODE === 'development' ? 'development' : 'production';
const env = demoEnvironment(repo, process.env, mode);
Object.assign(process.env, env);
const send = (message: BackendMessage) => { if (process.connected) process.send?.(message); };
/** Resolves once the message is handed to the IPC channel, before a long synchronous step. */
const sent = (message: BackendMessage) => new Promise<void>(resolve => {
  if (!process.connected || !process.send) resolve();
  else process.send(message, () => resolve());
});

/** Staging hashes and copies the whole bundled release, minutes on a slow disk,
 * and blocks this helper meanwhile. The app gives it its own time limit. */
async function stageFirstRuntime(resources: string) {
  await sent({ type: 'preparing' });
  try { return stageFirstDesktopRuntime(resources); }
  finally { send({ type: 'prepared' }); }
}
/** Which Home it was, when the Home itself said this computer was removed. */
const removedFrom = (error: unknown) => ((error as Partial<HomeRequestError> | null)?.removed ? readConnection()?.homeId : undefined);
/** It has been told. A refusal reads the same whatever is behind it, so that alone doesn't say. */
let toldRemoved = false;
let retrySession = false;
let ownsService = false;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try { if (ownsService) await stopService(); }
  finally { process.exit(0); }
}
process.on('message', message => {
  const type = (message as { type?: string }).type;
  if (type === 'stop') void stop();
  if (type === 'retry-session') retrySession = true;
});
process.once('disconnect', () => void stop());
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());

void (async () => {
  // Read role before inspecting or initializing a database. A connected viewer
  // owns credentials and worker journals, never a local tasks database.
  const setup = await connectionSetup({ action: 'inspect' }, { development: mode === 'development' }) as ConnectionSetupStatus;
  const running = await serviceStatus();
  if ((setup.role === 'first-run' && !setup.homeSelected) || ['retired', 'conflict'].includes(setup.role)) {
    send({ type: 'setup', status: setup });
    return;
  }
  const remote = setup.role === 'worker' || setup.role === 'viewer';
  const existingInstallation = process.env.RI_DESKTOP_ASSOCIATED === '1' || fs.existsSync(serviceIdentity().database) || (!running && !!installedRuntime());
  if (!remote && !running && existingInstallation) {
    const inspection = await new Promise<InstallationInspection>((resolve, reject) => execFile(process.execPath,
      [path.join(repo, 'dist/desktop/inspect-installation.cjs')], { env: process.env, timeout: 15_000, maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr || error.message));
        else { try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Invalid installation inspection.')); } }
      }));
    if (!inspection.canUse) throw new Error(inspection.reason ?? 'This installation cannot be started safely.');
  }
  let status: ServiceStatus;
  if (running) {
    status = await attachExistingOwner({ status: serviceStatus, retrying: owner => owner, session: async () => {
      const current = await serviceStatus();
      if (!current) throw new Error('The service stopped while connecting. Retry.');
      return current;
    } });
  } else {
    const active = installedRuntime();
    // A development launch runs its own checkout, the way `pnpm dev` does, so
    // it starts the dev home's service itself (the inspection above passed).
    if (process.platform !== 'win32' && !remote && existingInstallation && !active && mode !== 'development') throw new Error('Start this installation with its existing CLI service before connecting.');
    // The Windows preview runs the installer bundle directly. Reinstalling
    // replaces software while the Home stays in the user's AppData folder.
    const runtime = process.platform === 'win32' ? undefined : active ?? (process.env.RI_DESKTOP_RESOURCES ? await stageFirstRuntime(process.env.RI_DESKTOP_RESOURCES) : undefined);
    const serviceRepo = runtime?.repo ?? repo;
    ownsService = process.platform === 'win32';
    status = await ensureServiceStatus({ repo: serviceRepo, node: runtime?.node ?? process.execPath, desktopOwned: ownsService, untilRetrying: true,
      env: { ...process.env, RI_RUNTIME_REPO: serviceRepo, RI_DESKTOP_REPO: serviceRepo } });
  }
  const ownerRuntime = (owner: ServiceStatus) => {
    let active: ReturnType<typeof installedRuntime> = null;
    try { active = installedRuntime(); } catch { /* A bad selection cannot replace a live owner. */ }
    return runtimeForOwner(owner, active);
  };
  async function ready(owner: ServiceStatus): Promise<BackendReady> {
    const runtime = ownerRuntime(owner);
    if (runtime) process.env.RI_CLI_COMMAND = bundledCliCommand(runtime.node, runtime.repo, getAppRoot(), serviceIdentity());
    if (owner.role === 'worker' || owner.role === 'viewer') {
      const connected = await connectionSetup({ action: 'session' }, { development: mode === 'development' }) as ConnectedViewerSession;
      assertBridge(connected.nativeBridge);
      return { type: 'ready', connection: 'remote', serviceRunId: owner.runId, runtime,
        origin: remoteViewerOrigin(connected.homeUrl, mode === 'development'), certificate: '', token: connected.signInKey,
        homeId: connected.homeId, homeName: connected.homeName, deviceId: connected.deviceId };
    }
    assertBridge(owner.release?.compatibility.nativeBridge);
    const local = await serviceRequest<ServiceSession>('/session');
    return { type: 'ready', connection: 'home', serviceRunId: local.runId, desktopClient: local.desktopClient, runtime,
      origin: local.origin, certificate: local.certificate, token: local.token };
  }
  let last: BackendReady | undefined;
  let checking = false;
  let reportedFailure: string | undefined;
  async function connect(owner: ServiceStatus) {
    send({ type: 'status', status: owner });
    const next = await ready(owner);
    if (!last || reportedFailure || retrySession || next.serviceRunId !== last.serviceRunId || next.origin !== last.origin || next.token !== last.token || next.connection !== last.connection) send(next);
    else if (next.certificate !== last.certificate) send({ type: 'certificate', origin: next.origin, certificate: next.certificate });
    last = next; reportedFailure = undefined; retrySession = false;
  }
  // A start that failed waits for its controller's next try, which never stops
  // (docs/always-on-spec.md section 6.2). Say why now. The monitor below
  // connects once it's up, whether by itself or after the cause is fixed.
  function startRetrying(owner: ServiceStatus & { error: string }) {
    if (owner.error === reportedFailure) return;
    reportedFailure = owner.error;
    send({ type: 'status', status: owner });
    send({ type: 'error', message: owner.error, issue: retryingStartIssue(owner.error) });
  }
  // An unavailable Home does not stop its local worker/controller. Retry the
  // verified connection while retaining the existing renderer and its drafts.
  try { if (awaitingRetry(status)) startRetrying(status); else await connect(status); }
  catch (error) { const issue = connectionFailure(error); reportedFailure = issue.detail; const from = removedFrom(error); toldRemoved = !!from; send({ type: 'error', message: reportedFailure, issue, removedFrom: from }); }
  // Once the window is up: it's minutes of hashing when there's anything to do, and nothing waits on it.
  setTimeout(() => { try { offerOwnRelease(); } catch (error) { console.warn('[desktop] Could not store this app\'s release:', error instanceof Error ? error.message : 'Failed'); } }, 60_000).unref();
  const monitor = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      const current = await serviceStatus();
      if (current?.phase === 'running') {
        if (last && !reportedFailure && !retrySession && current.runId === last.serviceRunId && current.role !== 'worker' && current.role !== 'viewer') {
          send({ type: 'status', status: current });
          const local = await serviceRequest<ServiceSession>('/session');
          if (local.certificate !== last.certificate) { last.certificate = local.certificate; send({ type: 'certificate', origin: local.origin, certificate: local.certificate }); }
        } else await connect(current);
      } else if (current?.phase === 'failed') throw new Error(current.error ?? 'The background service needs recovery.');
      else if (!current) throw new DesktopSessionError('This computer’s Ri service is not responding. Checking again automatically. If it stays unavailable, review Desktop Settings.', 'network');
      // Before the first connection only. A Home that was serving here and
      // crashed is back in seconds, and the viewer covers that itself.
      else if (!last && awaitingRetry(current)) startRetrying(current);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Cannot reach your Ri.';
      const from = removedFrom(error);
      if (message !== reportedFailure || (from && !toldRemoved)) send({ type: 'error', message, issue: connectionFailure(error), removedFrom: from });
      reportedFailure = message;
      toldRemoved = !!from;
    } finally { checking = false; }
  }, remote ? 5000 : 2000);
  monitor.unref();
})().catch(error => {
  const issue = connectionFailure(error);
  send({ type: 'error', message: issue.detail, issue });
  process.exitCode = 1;
  process.disconnect?.();
});
