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
import { ordinaryUserAgent, resolveChromium } from './chromium';
import { INCOGNITO } from './agent-profile';
import { getConfiguredChromiumPath, getHeadlessDefault } from './config';
import { findProfileBrowserPids, isProfileBrowserPid } from './profile-processes';
import { HIDDEN_PAGE, type CookieAccess } from './sign-ins/jar';
import { SOUND_ARGS } from './sound';
import { holdWaitingTabs, openDevtools } from './waiting-tabs';
import { untraced } from '@/lib/utils/untraced';

/** Chromium writes the active DevTools port here inside the user-data-dir. */
const DEVTOOLS_PORT_FILE = 'DevToolsActivePort';
const HIDDEN_FILE = 'ri-hidden';
const LAUNCH_TIMEOUT_MS = 20_000;
const PROBE_TIMEOUT_MS = 1_500;
/**
 * Bound the CDP connect. Playwright's default is 30s, and a wedged handshake
 * (the WebSocket connects, then the browser never finishes attaching to its
 * targets) eats all of it on every call. Well under 30s so a stall surfaces
 * fast enough to relaunch and retry instead of hanging the action.
 */
const CONNECT_TIMEOUT_MS = 10_000;
/** They come together, but a busy computer takes a while over them, and that's when a page gets stuck. */
const REOPEN_MS = 5_000;

export interface AgentBrowser {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  /** Started for this connection, rather than found running. */
  launched: boolean;
  /** Has the tabs that were held for the connection load their sites. Call it once something is listening to them. */
  askAgain: () => void;
}

export interface OpenOptions {
  /** Headless for unattended runs, headed for interactive login. */
  headless?: boolean;
  /** Named profile. Defaults to the single `agent` profile. */
  profile?: string;
  /** Explicit Chromium executable, else autodetect. */
  executablePath?: string | null;
  /** Its tabs come back once there's a window, so none of them can keep it from being connected to. */
  startWindowless?: boolean;
  /** Whether it was closed since it was asked for. Nothing is started then. */
  closed?: () => boolean;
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
  if (!version) return null;
  const profileDir = getBrowserProfileDir(profile);
  // One whose version Ri couldn't tell, or that a Ri from before this started, says so itself.
  return readPortFile(profileDir)?.wsPath === hiddenBrowser(profileDir) || /HeadlessChrome/.test(version['User-Agent'] ?? '');
}

/** Which run of the browser Ri started without a window, by its own address. It can outlive Ri, and nothing it answers tells. */
function hiddenBrowser(profileDir: string): string | null {
  try {
    return fs.readFileSync(path.join(/* turbopackIgnore: true */ profileDir, HIDDEN_FILE), 'utf8') || null;
  } catch { return null; }
}

function noteHidden(profileDir: string): void {
  const address = readPortFile(profileDir)?.wsPath;
  if (!address) return;
  try {
    fs.writeFileSync(path.join(/* turbopackIgnore: true */ profileDir, HIDDEN_FILE), address, { mode: 0o600 });
  } catch {
    // It's taken for one with a window, which works without its sound.
  }
}

/** Tabs by DevTools id, the one last in front first, so reconnecting lands on the page someone was using. */
export async function tabsByUse(profile?: string): Promise<string[]> {
  const targets = await devtools<Array<{ id: string; type: string; url: string }>>(profile, 'list');
  return (targets ?? []).filter(target => target.type === 'page' && target.url !== HIDDEN_PAGE).map(({ id }) => id);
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

export const browserClosed = () => new ActionError('conflict', 'The browser was closed.');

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
  // Checked again right before it starts, so what closes it always finds it.
  if (opts.closed?.()) throw browserClosed();
  await recoverProfile(opts, profileDir, resolved.executablePath);
  // Ri or the computer can stop before it had closed.
  if (opts.profile === INCOGNITO) { forgetIncognito(); ensureBrowserProfileDir(INCOGNITO); }
  if (opts.closed?.()) throw browserClosed();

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
    // A site can tie a sign-in to the browser it was made in. The desktop app's would then be turned
    // away with the same one, and that signs out both. Without this, sites use ordinary cookies.
    '--disable-features=DeviceBoundSessions,EnableBoundSessionCredentials',
  ];
  // Reopen the tabs from last time. This also keeps sign-ins a site ties to the
  // session, which would otherwise end each time an idle browser closes.
  if (opts.profile !== INCOGNITO) args.push('--restore-last-session');
  if (opts.startWindowless) args.push('--no-startup-window');
  // Each new profile fetches about 25 MB of these, which one run of the tests leaves behind many times over.
  // A Mac also asks for its keychain password, on screen, when a test uses a browser it hasn't let in.
  if (process.env.VITEST) args.push('--disable-component-update', '--use-mock-keychain');
  // Hidden, Chromium's own window is 756 by 419, which sites lay out as a phone.
  if (opts.headless) {
    args.push('--headless=new', '--window-size=1280,960', ...SOUND_ARGS);
    const userAgent = await ordinaryUserAgent(resolved.executablePath);
    if (userAgent) args.push(`--user-agent=${userAgent}`);
    if (opts.closed?.()) throw browserClosed();
  }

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

  const endpoint = await waitForPortFile(profileDir, () => !exited);
  if (opts.headless) noteHidden(profileDir);
  if (!opts.startWindowless) await firstTab(opts.profile);
  return endpoint;
}

/**
 * It answers while it's still reading last time's tabs from the disk. Whoever
 * connects then finds none, and an empty one opened for them stays beside the
 * real ones.
 */
async function firstTab(profile: string | undefined): Promise<void> {
  for (const until = Date.now() + REOPEN_MS; Date.now() < until && !(await tabsByUse(profile)).length;) await new Promise((r) => setTimeout(r, 50));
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

/** Connect with every tab in place, including one whose site never answers. */
async function connect(endpoint: string, justStarted: boolean): Promise<{ browser: Browser; askAgain: () => void }> {
  const askAgain = await holdWaitingTabs(endpoint, justStarted);
  try {
    return { browser: await connectWithTimeout(endpoint), askAgain };
  } catch (error) {
    askAgain();
    throw error;
  }
}

/** A window brings last time's tabs back with it. What it opens on is only in their way then. */
async function reopenTabs(context: BrowserContext): Promise<void> {
  const blank = await context.newPage();
  const reopened = context.pages().length > 1 || (await context.waitForEvent('page', { timeout: REOPEN_MS }).catch(() => null));
  if (reopened) await blank.close().catch(() => {});
}

/**
 * Connect to the agent browser, launching it first if none is open. This is the
 * single entry point every browser action uses. Reads and acts call it
 * transparently, so the browser just appears when the agent needs it.
 *
 * A browser can say it's there and still not let anyone connect, because of a
 * page in it that's stuck. Then it's started again without a window, connected
 * to, and given its tabs back. `launch()` stops the old one first, so the new
 * one doesn't just hand over to it.
 */
export async function openOrConnect(opts: OpenOptions = {}): Promise<AgentBrowser> {
  const running = await getRunningEndpoint(opts.profile);
  const endpoint = running ?? (await launch(opts));
  const connected = await connect(endpoint, !running).catch(() => null);
  let browser = connected?.browser;
  if (!browser) {
    browser = await connectWithTimeout(await launch({ ...opts, startWindowless: true })).catch(() => {
      throw new ActionError(
        'unsupported',
        'Could not connect to the agent browser: the CDP handshake stalled twice, once against a relaunched browser.',
        'Automatic reconnection and relaunch have already been attempted. Run `ri browser doctor` to diagnose the connection. An already-open profile is supported, so do not ask the user to close it merely because it is open.',
      );
    });
    await reopenTabs(browser.contexts()[0]);
  }
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = context.pages().find((open) => open.url() !== HIDDEN_PAGE) ?? (await context.newPage());
  return { browser, context, page, launched: !running || !connected, askAgain: connected?.askAgain ?? (() => {}) };
}

/**
 * Read and write a browser's cookies, opening it first if it isn't. No tab of it
 * is used: whose they are is known only where Ri runs, and a command can be asking.
 */
export async function withCookies<T>(profile: string, work: (cookies: CookieAccess) => Promise<T>): Promise<T> {
  const endpoint = (await getRunningEndpoint(profile)) ?? (await launch({ profile, headless: getHeadlessDefault() }));
  const browser = await openDevtools(endpoint);
  try {
    return await work({
      read: async () => ((await browser.send('Storage.getCookies')) as { cookies: Awaited<ReturnType<CookieAccess['read']>> }).cookies,
      write: cookies => browser.send('Storage.setCookies', { cookies }),
    });
  } finally { browser.close(); }
}

/**
 * The kill switch: close the agent browser and everything in it. Idempotent, a
 * no-op when nothing is open. It's asked to quit first, and stopped only if
 * it doesn't.
 */
export async function closeBrowser(profile?: string): Promise<{ closed: boolean }> {
  let closed = false;

  // Asked directly. Playwright would first wait for every tab, and one may be why it's being closed.
  const endpoint = await getRunningEndpoint(profile);
  if (endpoint) {
    try {
      const browser = await openDevtools(endpoint);
      // Asked to quit, the browser saves its cookies and its open tabs before it goes.
      void browser.send('Browser.close').catch(() => {});
      const pid = readPid(profile);
      const until = Date.now() + QUIT_MS;
      while (pid && pidAlive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      browser.close();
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
  if (profile === INCOGNITO) forgetIncognito();
  return { closed };
}

/** Everything Incognito left on the disk. Only once it has closed. */
function forgetIncognito(): void {
  fs.rmSync(/* turbopackIgnore: true */ getBrowserProfileDir(INCOGNITO), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** What it left if Ri or the computer stopped while it was open. Whether it still is. */
export async function forgetClosedIncognito(): Promise<boolean> {
  if (!fs.existsSync(/* turbopackIgnore: true */ getBrowserProfileDir(INCOGNITO))) return false;
  if (await isBrowserOpen(INCOGNITO)) return true;
  forgetIncognito();
  return false;
}
