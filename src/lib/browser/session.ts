/**
 * The agent browser: connect-or-launch over CDP.
 *
 * The persistent, stateful thing is the browser process itself (its cookies,
 * its tabs). Ri is a thin client that connects to it, it does not own a
 * browser daemon. See docs/browser-capability-proposal.md, section 3.
 *
 * Detection is unambiguous because Ri owns the profile. We launch the chosen
 * Chromium with remote debugging pointed at the agent profile dir, and Chromium
 * writes the live port into `<profile>/DevToolsActivePort`. "Is one open?" is
 * then: read that file, probe `/json/version` on the port. A DevTools response
 * means a browser is open and it is definitively ours, because the port came
 * from our own profile dir.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { ensureBrowserProfileDir, getBrowserProfileDir, ensureBrowserWorkDir } from '@/lib/config/paths';
import { ActionError } from '@/lib/actions/types';
import { resolveChromium } from './chromium';
import { getConfiguredChromiumPath } from './config';
import { findProfileBrowserPids, isProfileBrowserPid } from './profile-processes';
import { HIDDEN_PAGE } from './sign-ins/jar';
import { SOUND_ARGS } from './sound';
import { untraced } from '@/lib/utils/untraced';

/** Chromium writes the active DevTools port here inside the user-data-dir. */
const DEVTOOLS_PORT_FILE = 'DevToolsActivePort';
const LAUNCH_TIMEOUT_MS = 20_000;
const PROBE_TIMEOUT_MS = 1_500;
/**
 * Bound the CDP connect. Playwright's default is 30s, and a wedged handshake
 * (the WebSocket connects, then the browser never finishes attaching to its
 * targets) eats all of it on every call. Well under 30s so a stall surfaces
 * fast enough to relaunch and retry instead of hanging the action.
 */
const CONNECT_TIMEOUT_MS = 10_000;

export interface AgentBrowser {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  /** Started for this connection, rather than found running. */
  launched: boolean;
}

export interface OpenOptions {
  /** Headless for unattended runs, headed for interactive login. */
  headless?: boolean;
  /** Named profile. Defaults to the single `agent` profile. */
  profile?: string;
  /** Explicit Chromium executable, else autodetect. */
  executablePath?: string | null;
  /** Off only when retrying after a reopened tab is what stalled the connection. */
  reopenTabs?: boolean;
}

interface PortFile {
  port: number;
  wsPath?: string;
}

function readPortFile(profileDir: string): PortFile | null {
  const file = path.join(/* turbopackIgnore: true */ profileDir, DEVTOOLS_PORT_FILE);
  let raw: string;
  try {
    raw = fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8').trim();
  } catch {
    return null;
  }
  if (!raw) return null;
  const [portLine, wsPath] = raw.split('\n');
  const port = Number(portLine.trim());
  if (!Number.isInteger(port) || port <= 0) return null;
  return { port, wsPath: wsPath?.trim() };
}

function clearPortFile(profileDir: string): void {
  try {
    fs.rmSync(path.join(/* turbopackIgnore: true */ profileDir, DEVTOOLS_PORT_FILE));
  } catch {
    // already gone
  }
}

// ─── Process ownership: a pidfile so the kill switch is reliable and a locked
// profile can be recovered before relaunch. ─────────────────────────────────

function pidfilePath(profile?: string): string {
  return path.join(/* turbopackIgnore: true */ ensureBrowserWorkDir(), `${profile ?? 'agent'}.pid`);
}

function writePidfile(profile: string | undefined, pid: number): void {
  try {
    fs.writeFileSync(pidfilePath(profile), String(pid), { mode: 0o600 });
  } catch {
    // best-effort
  }
}

function readPid(profile?: string): number | null {
  try {
    const n = Number(fs.readFileSync(/* turbopackIgnore: true */ pidfilePath(profile), 'utf8').trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function clearPidfile(profile?: string): void {
  try {
    fs.rmSync(pidfilePath(profile));
  } catch {
    // already gone
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** How long a browser gets to save its tabs and quit before it's stopped. */
const QUIT_MS = 3_000;

/** SIGTERM, wait, then SIGKILL. Returns once the process is gone or unkillable. */
async function killPid(pid: number, executablePath: string, profileDir: string): Promise<void> {
  if (!(await isProfileBrowserPid(pid, executablePath, profileDir))) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return; // already gone
  }
  const deadline = Date.now() + 4_000;
  while (pidAlive(pid) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (pidAlive(pid) && await isProfileBrowserPid(pid, executablePath, profileDir)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone between checks
    }
    const killDeadline = Date.now() + 1_000;
    while (pidAlive(pid) && Date.now() < killDeadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  if (pidAlive(pid) && await isProfileBrowserPid(pid, executablePath, profileDir)) {
    throw new ActionError('conflict', 'The agent browser is still stopping. Try the browser action again.');
  }
}

/** Remove Chromium single-instance lock files left by a crashed session. */
function clearSingletonLocks(profileDir: string): void {
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    try {
      fs.rmSync(path.join(/* turbopackIgnore: true */ profileDir, name), { force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * Probe a candidate port. Returns the CDP endpoint URL when a live Chromium
 * DevTools endpoint answers, else null (the port file is stale or foreign).
 */
async function probeEndpoint(port: number): Promise<string | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { webSocketDebuggerUrl?: string };
    // Prefer the exact ws url; the http base also works for connectOverCDP.
    return body.webSocketDebuggerUrl ?? `http://127.0.0.1:${port}`;
  } catch {
    return null;
  }
}

/**
 * The CDP endpoint of a running agent browser on this profile, or null. Clears
 * a stale port file (browser exited or crashed) as a side effect so the next
 * launch starts clean.
 */
export async function getRunningEndpoint(profile?: string): Promise<string | null> {
  const profileDir = getBrowserProfileDir(profile);
  const portFile = readPortFile(profileDir);
  if (!portFile) return null;
  const endpoint = await probeEndpoint(portFile.port);
  if (!endpoint) {
    clearPortFile(profileDir);
    return null;
  }
  return endpoint;
}

/** Whether the browser running on this profile has no window on the computer. Null when none is. */
export async function isRunningHidden(profile?: string): Promise<boolean | null> {
  const version = await devtools<{ 'User-Agent'?: string }>(profile, 'version');
  return version ? /HeadlessChrome/.test(version['User-Agent'] ?? '') : null;
}

/** The tab last in front, by DevTools id, so reconnecting lands on the page someone was using. */
export async function frontTabId(profile?: string): Promise<string | null> {
  // DevTools lists the most recently used first.
  const targets = await devtools<Array<{ id: string; type: string; url: string }>>(profile, 'list');
  return targets?.find(target => target.type === 'page' && target.url !== HIDDEN_PAGE)?.id ?? null;
}

async function devtools<T>(profile: string | undefined, path: 'version' | 'list'): Promise<T | null> {
  const port = readPortFile(getBrowserProfileDir(profile))?.port;
  if (!port) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/${path}`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.ok ? await res.json() as T : null;
  } catch { return null; }
}

/** Whether an agent browser is currently open on this profile. */
export async function isBrowserOpen(profile?: string): Promise<boolean> {
  return (await getRunningEndpoint(profile)) !== null;
}

async function waitForPortFile(profileDir: string, aliveCheck?: () => boolean): Promise<string> {
  const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const portFile = readPortFile(profileDir);
    if (portFile) {
      const endpoint = await probeEndpoint(portFile.port);
      if (endpoint) return endpoint;
    }
    if (aliveCheck && !aliveCheck()) {
      throw new ActionError(
        'unsupported',
        'The agent browser exited before it became ready.',
        'Run `ri browser doctor` to check the browser install.',
      );
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new ActionError(
    'unsupported',
    'The agent browser did not become ready in time.',
    'Run `ri browser doctor` to check the browser install.',
  );
}

/**
 * Recover a locked profile before (re)launching. If a prior browser is orphaned
 * (holding the single-instance lock but not reachable over CDP) or wedged (its
 * `/json/version` still answers but the CDP connect stalls), a fresh launch
 * would just forward to it and exit without a usable debug port. Kill the
 * tracked pid and clear stale locks + the port file so the next launch starts
 * clean. Also the teardown a stalled-connect relaunch depends on.
 */
async function recoverProfile(opts: OpenOptions, profileDir: string, executablePath: string): Promise<void> {
  const orphanPid = readPid(opts.profile);
  // A browser opened directly (rather than through Ri) has no pidfile and may
  // have no debugging port. Stop that exact profile's browser before clearing
  // its lock. Clearing a live lock lets two browsers write the same profile.
  const pids = new Set(await findProfileBrowserPids(executablePath, profileDir));
  if (orphanPid) pids.add(orphanPid);
  for (const pid of pids) {
    if (pidAlive(pid)) await killPid(pid, executablePath, profileDir);
  }
  clearPidfile(opts.profile);
  clearPortFile(profileDir);
  clearSingletonLocks(profileDir);
}

/**
 * Spawn the chosen Chromium detached, pointed at the agent profile, with a
 * DevTools port. Detached + unref so the browser outlives this process, which
 * is what makes it a browser Ri connects to rather than a child it owns.
 */
async function launch(opts: OpenOptions): Promise<string> {
  const resolved = resolveChromium(opts.executablePath ?? getConfiguredChromiumPath());
  if (!resolved) {
    throw new ActionError(
      'unsupported',
      'No Chromium-family browser found (Chrome, Brave, Edge, or Chromium).',
      'Install one, or enable the consented Playwright Chromium download.',
    );
  }
  const profileDir = ensureBrowserProfileDir(opts.profile);
  await recoverProfile(opts, profileDir, resolved.executablePath);

  const args = [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0', // let Chromium pick, it records the choice in DevToolsActivePort
    '--remote-allow-origins=*', // required for the CDP websocket handshake on recent Chromium
    '--no-first-run',
    '--no-default-browser-check',
    // Suppress navigator.webdriver. Without this, remote-debugging makes Chromium
    // report webdriver=true, which Cloudflare/Medium bot detection blocks on. A real
    // user's browser reports false; this makes ours match so logged-in reads go through.
    '--disable-blink-features=AutomationControlled',
  ];
  // Reopen the tabs from last time. This also keeps sign-ins a site ties to the
  // session, which would otherwise end each time an idle browser closes.
  args.push(opts.reopenTabs === false ? '--no-startup-window' : '--restore-last-session');
  // Hidden, Chromium's own window is 756 by 419, which sites lay out as a phone.
  if (opts.headless) args.push('--headless=new', '--window-size=1280,960', ...SOUND_ARGS);

  const child = spawn(untraced(resolved.executablePath), args, {
    detached: true,
    stdio: 'ignore',
  });
  let exited = false;
  child.on('error', () => {
    exited = true;
  });
  child.on('exit', () => {
    exited = true;
  });
  child.unref();
  if (child.pid) writePidfile(opts.profile, child.pid);

  return waitForPortFile(profileDir, () => !exited);
}

/**
 * `chromium.connectOverCDP` with a bounded timeout. Playwright defaults to 30s;
 * a wedged handshake burns the whole budget, so we cap it and let the caller
 * relaunch instead. Exported for tests.
 */
export function connectWithTimeout(endpoint: string, timeoutMs = CONNECT_TIMEOUT_MS): Promise<Browser> {
  // On this computer, so a file goes to a page by its path. Otherwise Playwright sends it whole, 50 MB at most.
  return chromium.connectOverCDP(endpoint, { timeout: timeoutMs, isLocal: true });
}

/**
 * Connect to the agent browser, launching it first if none is open. This is the
 * single entry point every browser action uses. Reads and acts call it
 * transparently, so the browser just appears when the agent needs it.
 *
 * The connect is bounded and self-healing: if the endpoint probes healthy but
 * the CDP handshake stalls (an unresponsive pre-existing target, e.g. a
 * challenge iframe), the connect throws fast, we relaunch the browser clean, and
 * retry once. `launch()` kills the tracked pid and clears the port file +
 * singleton locks, so the fresh instance does not just forward to the wedged
 * one. Without this a stall was unrecoverable from inside the tool.
 */
export async function openOrConnect(opts: OpenOptions = {}): Promise<AgentBrowser> {
  const running = await getRunningEndpoint(opts.profile);
  let launched = !running;
  const endpoint = running ?? (await launch(opts));
  let browser: Browser;
  try {
    browser = await connectWithTimeout(endpoint);
  } catch {
    // Endpoint answered /json/version but the connect stalled (or the browser
    // died between probe and connect). Tear it down and relaunch, then retry.
    // A reopened tab can itself be what stalled, so this time start without them.
    launched = true;
    const fresh = await launch({ ...opts, reopenTabs: false });
    try {
      browser = await connectWithTimeout(fresh);
    } catch {
      throw new ActionError(
        'unsupported',
        'Could not connect to the agent browser: the CDP handshake stalled twice, once against a relaunched browser.',
        'Automatic reconnection and relaunch have already been attempted. Run `ri browser doctor` to diagnose the connection. An already-open profile is supported, so do not ask the user to close it merely because it is open.',
      );
    }
  }
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = context.pages().find((open) => open.url() !== HIDDEN_PAGE) ?? (await context.newPage());
  return { browser, context, page, launched };
}

/**
 * The kill switch: close the agent browser and everything in it. Idempotent, a
 * no-op when nothing is open. It's asked to quit first, and stopped only if
 * it doesn't.
 */
export async function closeBrowser(profile?: string): Promise<{ closed: boolean }> {
  let closed = false;

  // Bounded connect: a wedged browser must fall through to the pid backstop
  // fast, not hang the close for Playwright's 30s default.
  const endpoint = await getRunningEndpoint(profile);
  if (endpoint) {
    try {
      const browser = await connectWithTimeout(endpoint);
      // Playwright's own close only disconnects from a browser it didn't start. Asked
      // to quit, the browser saves its cookies and its open tabs before it goes.
      void browser.newBrowserCDPSession().then((cdp) => cdp.send('Browser.close')).catch(() => {});
      const pid = readPid(profile);
      const until = Date.now() + QUIT_MS;
      while (pid && pidAlive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      await browser.close();
      closed = true;
    } catch {
      // fall through to the pid backstop
    }
  }

  // Backstop: make sure the process is actually gone, even if CDP close failed
  // or the browser was orphaned with no reachable endpoint.
  const profileDir = getBrowserProfileDir(profile);
  const resolved = resolveChromium(getConfiguredChromiumPath());
  if (resolved) {
    const pids = new Set(await findProfileBrowserPids(resolved.executablePath, profileDir));
    const trackedPid = readPid(profile);
    if (trackedPid) pids.add(trackedPid);
    for (const pid of pids) {
      if (pidAlive(pid) && await isProfileBrowserPid(pid, resolved.executablePath, profileDir)) {
        await killPid(pid, resolved.executablePath, profileDir);
        closed = true;
      }
    }
  }

  clearPidfile(profile);
  clearPortFile(profileDir);
  clearSingletonLocks(profileDir);
  return { closed };
}
