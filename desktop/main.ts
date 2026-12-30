import { historyMenuItems } from './history-menu';
import { createBrowserPane } from './browser-pane';
import { createBrowserSignIns } from './browser-sign-ins';
import { helpMenu } from './help-menu';
import { app, BrowserWindow, dialog, type BaseWindow, ipcMain, Menu, nativeImage, nativeTheme, Notification, session, shell, screen, clipboard, globalShortcut, webContents } from 'electron';
import { fork, execFile, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { protectWindowsDirectories } from '../src/lib/config/private-paths';
import { createInterface } from 'node:readline';
import { APP_NAME, PAIRING_TOKEN_FRAGMENT_KEY } from '../src/constants/app';
import { getConfigDir, getProductionAppRoot } from '../src/lib/config/paths';
import { demoEnvironment, demoRoot, type BackendMessage, type BackendReady } from './config';
import { certificateDecision, desktopRequestHeaders, externalWebUrl, sameOrigin } from './trust';
import { removeTerminalCommand, type CliInstallation } from './cli-install';
import { downloadDesktopUpdateInBackground, relaunchWithHome, updateDesktop } from './shell-update';
import { updateCheckIntervalMs } from '../src/lib/service/update-timing';
import { HarnessToolSetup } from './harness-tools';
import type { DesktopComputerStatus } from '../src/lib/client/desktop';
import { parseDeepLink, resultLocation, watchOAuthResults } from './oauth-client';
import { servicePaths } from '../src/lib/service/paths';
import { serviceRequest, serviceStatus, type ServiceStatus } from '../src/lib/service/client';
import { redactServiceLine } from '../src/lib/service/logging';
import { assertExistingInstallation, installationEnvironment, localInstallation, readInstallation, saveInstallation, type InstallationInspection } from './installation';
import { maintenanceWindow } from './maintenance-window';
import { RemoteNotificationPermission } from './notification-permission';
import { remoteNotificationChanges } from './notification-consent';
import { appleSigned } from './app-signature';
import { DesktopNotifications } from './notifications';
import { backgroundWindow, revealWindow } from './window-visibility';
import { initialWindowBounds, MIN_WINDOW_SIZE } from './window-bounds';
import { createDefaultBrowser } from './default-browser';
import { createOutsideLinks, linksIn } from './outside-links';
import { SUPERVISOR_OPT_IN } from './platform-qualification';
import { createDesktopTray, desktopMenuCommands, activityMenuItems, updateDesktopTray } from './tray';
import { CaptureShortcut } from './shortcut';
import { ensureDesktopPortalIdentity } from './portal';
import { createDesktopLogin } from './login';
import { desktopSettingsAction } from './settings';
import { DesktopActivity } from './activity';
import { desktopActivityPath, type DesktopActivitySnapshot } from '../src/lib/sessions/desktop-activity-contract';
import { companionWindow, type CompanionAction } from './companion-window';
import { deviceSettingsRequests } from './device-settings';
import type { DesktopDeviceSettingsStatus } from '../src/lib/client/desktop-device-settings';
import type { UpdateCoordinator } from '../src/lib/service/update';
import { createLocalWindow } from './local-window';
import { createFindBars, editMenu } from './find-bar';
import { desktopAppearance, localPageAssets } from './appearance';
import { startingPage } from './local-page-style';
import { createStartupVisibility } from './startup-visibility';
import { discoverInstallation, type DiscoveredInstallation } from './discover-installation';
import { setupRequest } from './setup-client';
import type { ConnectionSetupStatus, ConnectionSetupRequest } from './connection-setup';
import { hasLoginSupervision } from '../src/lib/service/supervision-state';
import { localDeviceMenu } from './local-device-menu';
import { isLocalViewer, trustedViewerFrame, viewerPermission, viewerNotificationAction } from './viewer-trust';
import { ViewerTransitions } from './viewer-transitions';
import { createViewerReadiness } from './viewer-readiness';
import { signInDesktopSession } from './session-auth';
import { automatedFailure, connectionFailure } from './connection-failure';
import { closeDialogDetail, closeHandshake, closeHoldLog, type CloseHold } from './close-guard';
import { prepareRetry } from './retry-connection';
import { DesktopConnection } from './connection-state';
import { teamsFile } from './teams';
import { teamFlow } from './team-flow';
import { teamWindows } from './team-window';
import { createRiWindows, MAIN_WINDOW, savedMainPath, windowPath, type RiWindows } from './ri-windows';
import { connectViewerLinks } from './viewer-links';
import { describeOpen, exitWatchdog, finishQuit, liveContents, startExitBackstop, uncaughtErrors, writeLine } from './app-exit';

const repo = app.isPackaged ? path.join(process.resourcesPath, 'server') : process.env.RI_DESKTOP_REPO || path.resolve(__dirname, '../..');
// An explicit state directory isolates saved installation choices as well as
// the default home. Useful for portable/test launches without OS-global state.
const desktopState = path.resolve(process.env.RI_DESKTOP_STATE_DIR || (app.isPackaged ? path.join(app.getPath('appData'), APP_NAME) : path.join(repo, '.electron-demo')));
const installationFile = path.join(desktopState, app.isPackaged ? 'desktop-installation.json' : 'installation.json');
// A packaged app's own home, else a source launch's (`demoRoot`: the dev
// home in development, a throwaway one for the production demo).
const defaultDesktopRoot = app.isPackaged ? path.join(desktopState, 'home')
  : demoRoot(repo, { RI_DESKTOP_STATE_DIR: process.env.RI_DESKTOP_STATE_DIR }, process.env.RI_DESKTOP_MODE === 'development' ? 'development' : 'production');
const macLoginLaunch = (() => {
  try { return app.isPackaged && process.platform === 'darwin' && app.getLoginItemSettings({ type: 'mainAppService' }).wasOpenedAtLogin; }
  catch { return false; }
})();
// A genuine OS login uses the saved choice. A caller's --ri-background flag
// only affects visibility and must retain an explicitly selected data root.
const useSavedInstallation = process.argv.includes('--ri-use-saved-installation') || macLoginLaunch;
const useDefaultInstallation = process.argv.includes('--ri-default-installation');
let selectionError: string | undefined;
let selectionInvalid = false;
let connecting = false;
let connectionNeedsRefresh = false;
if (useSavedInstallation || useDefaultInstallation) {
  for (const key of ['RI_DESKTOP_ROOT', 'RI_DESKTOP_DATABASE', 'RI_DESKTOP_CONFIG', 'RI_DESKTOP_WORK', 'RI_DESKTOP_ASSOCIATED']) delete process.env[key];
}
if (!useDefaultInstallation && (!process.env.RI_DESKTOP_ROOT || useSavedInstallation)) {
  try { const selected = readInstallation(installationFile); if (selected) Object.assign(process.env, installationEnvironment(selected)); }
  catch (error) { selectionInvalid = true; selectionError = error instanceof Error ? error.message : 'Could not read the selected installation.'; }
}
if (app.isPackaged) {
  const configFile = path.join(process.resourcesPath, 'desktop-config.json');
  if (fs.existsSync(configFile)) {
    const defaults = JSON.parse(fs.readFileSync(configFile, 'utf8')) as { callbackUrl?: string; relayProviders?: string };
    if (defaults.callbackUrl) process.env.RI_DESKTOP_OAUTH_RELAY_URL ||= defaults.callbackUrl;
    if (defaults.relayProviders) process.env.RI_DESKTOP_OAUTH_RELAY_PROVIDERS ||= defaults.relayProviders;
  }
  process.env.RI_DESKTOP_NODE = path.join(process.resourcesPath, 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node');
  process.env.RI_DESKTOP_RESOURCES = process.resourcesPath;
  process.env.RI_DESKTOP_ROOT ||= defaultDesktopRoot;
  process.env.RI_DESKTOP_MODE = 'production';
}
const mode = process.env.RI_DESKTOP_MODE === 'development' ? 'development' : 'production';
const env = demoEnvironment(repo, process.env, mode);
for (const key of ['RI_DB_PATH', 'RI_CONFIG_DIR', 'RI_WORK_DIR']) delete process.env[key];
Object.assign(process.env, env);
const identity = servicePaths().identity;
const defaults = localInstallation({ root: identity.root });
const advanced = ['database', 'config', 'work'].some(key => identity[key as keyof typeof identity] !== defaults[key as keyof typeof defaults]);
let profile = path.join(getConfigDir(), 'electron-demo', ...(advanced ? [servicePaths().id] : []));
try {
  // The ordinary Node inspector decides whether a missing DB has a valid
  // first-initialization permit. This pass only establishes a safe profile.
  if (process.env.RI_DESKTOP_ASSOCIATED === '1') assertExistingInstallation(identity, { allowMissingDatabase: true });
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  protectWindowsDirectories([desktopState, identity.root, identity.config, identity.work]);
} catch (error) {
  selectionInvalid = true;
  selectionError = error instanceof Error ? error.message : 'The selected installation profile cannot be opened.';
  profile = path.join(path.dirname(installationFile), 'recovery-profile');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
}
app.setName(app.isPackaged ? APP_NAME : `${APP_NAME} Demo`);
if (process.platform === 'win32') app.setAppUserModelId('app.ri.desktop');
app.setPath('userData', profile);
let window: BrowserWindow | undefined;
/** Ri's other windows (desktop/ri-windows.ts). `window` above is the main one. */
let riWindows: RiWindows | undefined;
/** The page the main window shows and its Home, as the last run left it until then (`savedMainPath`). */
let mainPlace: unknown;
/** The Home the main window is showing. */
let viewerHome: string | undefined;
let backend: ChildProcess | undefined;
let quitting = false;
let finished = false;
let exitCode = 0;
let startupTimer: ReturnType<typeof setTimeout> | undefined;
const STARTUP_LIMIT_MS = 4 * 60_000;
const STARTUP_LIMIT_MESSAGE = 'The app did not finish starting within four minutes. Check the backend output and retry.';
const PREPARE_LIMIT_MS = 30 * 60_000;
function startupLimit(ms: number, message: string) {
  clearStartupLimit();
  startupTimer = setTimeout(() => { startupTimer = undefined; fail(message); }, ms);
}
function clearStartupLimit() {
  clearTimeout(startupTimer);
  startupTimer = undefined;
}
let appOrigin: string | undefined;
let appToken: string | undefined;
let localViewer = false;
// In place of Electron's handler, whose error box holds the main thread until someone
// answers it and keeps app.exit from finishing (desktop/app-exit.ts). Ri writes the error
// to its output, and shows the box only to a person, never while quitting.
process.on('uncaughtException', uncaughtErrors({
  quitting: () => quitting || finished,
  automated: !!process.env.RI_DESKTOP_SMOKE,
  redact: text => redactServiceLine(text, [appToken ?? '']).replace(new RegExp(`#${PAIRING_TOKEN_FRAGMENT_KEY}=[^\\s]+`, 'g'), '#[pairing token redacted]'),
  log: line => console.error(line),
  show: (title, content) => dialog.showErrorBox(title, content),
}));
/** The viewer's page while its window is open. A destroyed window throws from every property,
 * and the hooks on the viewer's session still run after it is gone. */
function viewerContents() { return liveContents(window); }
/** Lets the pages carry on after a close or navigation they prepared for did not happen. */
function resumeViewer() { viewerContents()?.send('desktop:resume'); riWindows?.resume(); teamWindowSet?.resume(); }
/** Every window showing Ri, the main one first. */
function allWindows() { return [...(window && !window.isDestroyed() ? [window] : []), ...(riWindows?.windows() ?? [])]; }
/** The window a page of Ri's is in, for the hooks on the session all of them share. */
function windowOf(pageId: number | undefined) {
  if (pageId === undefined) return undefined;
  const main = viewerContents();
  return main?.id === pageId ? { id: MAIN_WINDOW, window: window! } : riWindows?.of(pageId);
}
/** Which of Ri's windows a message came from, if the page Ri loaded there sent it. */
function senderWindow(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  const from = windowOf(event.sender.id);
  return from && trustedViewerFrame({ senderId: event.sender.id, windowId: from.window.webContents.id,
    mainFrame: event.senderFrame === from.window.webContents.mainFrame, url: event.senderFrame?.url ?? '', origin: appOrigin }) ? from : undefined;
}
/** The same, for what only the main window's page may do. */
function fromMain(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) { return senderWindow(event)?.id === MAIN_WINDOW; }
// A relaunch into a chosen installation carries this across (switchInstallation).
let keepNewHomeRunning = process.argv.includes('--ri-keep-running');
const viewerTransitions = new ViewerTransitions<BackendReady>();
let localService: ServiceStatus | undefined;
let installedRuntime: BackendReady['runtime'];
let preparingClose = false;
const closing = closeHandshake(randomUUID);
let preparation: Promise<boolean> | undefined;
let backgroundGuard: { nonce: string; resolve: (ok: boolean) => void } | undefined;
let backgroundPending = false;
let visibilityRevision = 0;
let oauthAbort = new AbortController();
let notifications: DesktopNotifications | undefined;
let notificationPermission: RemoteNotificationPermission | undefined;
let notificationAbort = new AbortController();
// On macOS, whether this app carries an Apple-issued signature, read once at startup. macOS shows
// notifications only from such an app, so an unsigned build reports them unavailable.
let appSigned: boolean | undefined;
let navigating = false;
let tray: ReturnType<typeof createDesktopTray>;
let updatingShell = false;
const desktopLogin = createDesktopLogin({ app });
let captureShortcut: CaptureShortcut | undefined;
const viewerReadiness = createViewerReadiness();
let capturePending = false;
let activity: DesktopActivity | undefined;
let activityState: DesktopActivitySnapshot = { connection: 'connecting' };
let menuActions: Parameters<typeof desktopMenuCommands>[0] | undefined;
let refreshApplicationMenu: (() => void) | undefined;
let activityPresentation = '';
const pendingLinks: string[] = [];
let setupView: 'auto' | 'settings' | 'connect' | 'create-team' | 'notifications' = 'auto';
const desktopConnection = new DesktopConnection({
  hasViewer: () => !!viewerTransitions.current,
  publish: state => {
    for (const each of allWindows()) each.webContents.send('desktop:connection', state);
  },
  startup: () => {
    // Automatic recovery never raises a hidden window or displaces settings
    // the person deliberately opened. There is no accepted viewer here.
    if (!quitting && !localSurface.get('maintenance') && setupView === 'auto') {
      void companion.show(setupPageOptions('auto'));
    }
  },
});

// Local setup has its own sandbox and session inside the persistent window.
const appearance = desktopAppearance(path.join(profile, 'appearance.json'), () => nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
let pageAssets: ReturnType<typeof localPageAssets> | undefined;
/** What a window shows before its page does. */
function windowBackground() { return appearance.get() === 'dark' ? '#09090b' : '#ffffff'; }
const localSurface = createLocalWindow({
  window: () => window,
  onShow: () => { if (window) findBars.close(window); if (quitting) localSurface.close(); else sendLocalTheme(); },
  onError: error => { if (!quitting) dialog.showErrorBox('Desktop settings', error.message); },
});
/** The person's own browser: real pages in this window, on this computer (desktop/browser-pane.ts). */
const browserPane = createBrowserPane({
  window: () => window,
  directory: path.join(profile, 'browser'),
  downloads: () => app.getPath('downloads'),
  tell: event => { viewerContents()?.send('desktop:browser', event); },
  find: () => { if (window) void findBars.open(window); },
  moved: () => { if (window) findBars.close(window, 'clearSelection'); },
  visited: (url, title, from) => browserSignIns.visited(url, title, from),
  forget: () => browserSignIns.forgetVisits(),
  returned: url => void handleDeepLink(url),
});
/** Signed in here, signed in on the Home, and the other way around (desktop/browser-sign-ins.ts). */
const browserSignIns = createBrowserSignIns({ directory: path.join(profile, 'browser'), front: () => browserPane.front(), open: () => browserPane.open() });
// Find in page searches the app, or a team's page in its own window, never the
// local settings or startup page covering the app.
const findBars = createFindBars({
  target: win => {
    if (win !== window) return win.webContents;
    return appOrigin && !localSurface.isPresented() ? browserPane.page() ?? win.webContents : undefined;
  },
  area: win => (win === window ? browserPane.bounds() ?? undefined : undefined),
  page: localStyleOptions,
});
function findWindow(focused: BaseWindow | undefined) {
  const win = focused ?? BrowserWindow.getFocusedWindow();
  return win instanceof BrowserWindow && !win.isDestroyed() ? win : undefined;
}
const startupVisibility = createStartupVisibility({
  viewer: () => window, local: localSurface, quitting: () => quitting,
  revealWindow: () => { visibilityRevision++; revealWindow(window); },
  focusViewer: () => { if (window && !window.isDestroyed()) window.webContents.focus(); },
  backgroundWindow: () => backgroundWindow(window, process.platform, !!tray && !tray.isDestroyed()),
  canCoverViewer,
});
/** Where a question about Ri goes: the window the person is in, else the main one. */
function dialogWindow() { return allWindows().find(each => each.isFocused()) ?? window!; }
function showAppWindow() {
  if (appOrigin) startupVisibility.showViewer();
  else showWindow();
}
function localStyleOptions() {
  pageAssets ??= localPageAssets(repo);
  return { ...pageAssets, theme: appearance.get(), platform: process.platform };
}
function sendLocalTheme() {
  for (const id of ['loading', 'companion', 'maintenance'] as const) {
    localSurface.get(id)?.webContents.send('desktop:theme', appearance.get());
  }
  findBars.theme(appearance.get());
}
let discovered: DiscoveredInstallation | null = null;
let discovery: { expires: number; result: Promise<DiscoveredInstallation | null> } | undefined;
function detectedInstallation() {
  // Source/demo launches never discover or offer to adopt a production Home.
  if (!app.isPackaged) return Promise.resolve(null);
  if (!discovery || discovery.expires < Date.now()) discovery = {
    expires: Date.now() + 30_000,
    result: discoverInstallation({ currentRoot: identity.root, candidateRoot: getProductionAppRoot(), inspect: inspectInstallation }).then(result => { discovered = result; return result; }),
  };
  return discovery.result;
}
function setupPageOptions(view: 'auto' | 'settings' | 'connect' | 'create-team' | 'notifications' = 'auto') {
  return { ...localStyleOptions(), view };
}

async function showSetup(view: 'auto' | 'settings' | 'connect' | 'create-team' | 'notifications' = 'auto') {
  setupView = view;
  await startupVisibility.showLocal(() => companion.show(setupPageOptions(view)));
}
async function showRecovery() {
  await startupVisibility.showLocal(() => maintenance.show(localStyleOptions()));
}

function requestQuickCapture() {
  if (quitting || preparation || preparingClose || navigating || updatingShell) return;
  if (appOrigin && !selectionError) showAppWindow(); else showWindow();
  capturePending = true;
  deliverCapture();
}

function deliverCapture() {
  if (!capturePending || !viewerReadiness.has('capture') || !window || window.isDestroyed() || quitting || preparation || preparingClose || navigating || updatingShell) return;
  capturePending = false;
  window.webContents.send('desktop:quick-capture');
}

function openActivity(sessionId: string) {
  if (!appOrigin || quitting || !activityState.activity?.targets.some(target => target.sessionId === sessionId)) return;
  showAppWindow(); void navigateSafely(`${appOrigin}${desktopActivityPath(sessionId)}`);
}

function updateActivity(snapshot: DesktopActivitySnapshot) {
  activityState = snapshot;
  if (quitting) return;
  const presentation = JSON.stringify({ connection: snapshot.connection, activity: snapshot.activity });
  if (presentation === activityPresentation) return;
  activityPresentation = presentation;
  if (tray && !tray.isDestroyed() && menuActions) updateDesktopTray(tray, menuActions, snapshot, openActivity, localDeviceMenu(localService, action => void localWorkerCommand(action).catch(error => dialog.showErrorBox('Local execution', error.message))));
  // Electron makes MenuItem.submenu read-only. Rebuild from the template only
  // when visible activity changes, keeping ordinary polls from replacing menus.
  refreshApplicationMenu?.();
  app.dock?.setBadge(snapshot.connection === 'connected' && snapshot.activity?.attention ? String(snapshot.activity.attention) : '');
}

function showWindow() {
  visibilityRevision++;
  startupVisibility.show();
}

async function hideWindow() {
  await startupVisibility.hide();
}

async function canCoverViewer(): Promise<boolean> {
  if (quitting || preparingClose || navigating || updatingShell || preparation || backgroundPending || !window || window.isDestroyed()) return false;
  backgroundPending = true;
  const current = window;
  const revision = visibilityRevision;
  try {
    let ready = true;
    if (appOrigin && sameOrigin(current.webContents.getURL(), appOrigin)) {
      ready = await new Promise<boolean>(resolve => {
        const nonce = randomUUID();
        const timer = setTimeout(() => { backgroundGuard = undefined; resolve(false); }, 3000);
        backgroundGuard = { nonce, resolve: ok => { clearTimeout(timer); backgroundGuard = undefined; resolve(ok); } };
        current.webContents.send('desktop:prepare-background', nonce);
      });
    }
    if (quitting || preparingClose || navigating || updatingShell || preparation || current.isDestroyed() || revision !== visibilityRevision) return false;
    if (!ready) {
      showAppWindow();
      await dialog.showMessageBox(current, { type: 'info', message: 'Keep Ri visible while voice input is active',
        detail: 'Finish or cancel voice input before opening desktop settings or hiding Ri. If Ri is still loading, try again shortly.', buttons: ['Keep open'] });
      return false;
    }
    return true;
  } finally { backgroundPending = false; }
}

function quitForAppUpdate() {
  // Before the installer closes the window, or every page would count as a tab they closed.
  riWindows?.leave();
  browserPane.stopDownloads();
  browserPane.close();
  void browserSignIns.close();
  quitting = true; finished = true; oauthAbort.abort(); notifications?.stop(); notificationAbort.abort();
  activity?.stop(); captureShortcut?.stop();
  tray?.destroy(); tray = undefined;
  if (backend?.connected) backend.send({ type: 'stop' });
}

async function checkDesktopUpdate() {
  if (!window || quitting || updatingShell) return;
  updatingShell = true;
  showAppWindow();
  try {
    // The Home's own update shows in its Settings, in this same window.
    if (localViewer && appOrigin) {
      await serviceRequest('/update', 'POST', 3000, { action: 'check' }).catch(() => {});
      void navigateSafely(`${appOrigin}/?settings=updates`);
    }
    await updateDesktop(dialogWindow(), updatingWindows());
  } finally { updatingShell = false; }
}

/** What another app opened with Ri: a sign-in coming back, or a link for the person's own browser. */
function openFromOutside(raw: string) {
  if (quitting) return;
  if (!outsideLinks.receive(raw)) return void handleDeepLink(raw);
  if (appOrigin) showAppWindow(); else if (app.isReady()) showWindow();
}

const outsideLinks = createOutsideLinks({
  open: url => {
    if (!browserPane.openLink(url)) return false;
    showLink();
    return true;
  },
});
let linkTimer: ReturnType<typeof setTimeout> | undefined;
/** Ri's page brings the Browser up. One that has no Browser, such as a saved result, gives way to Home. */
function showLink() {
  clearTimeout(linkTimer);
  linkTimer = setTimeout(() => {
    if (quitting || !browserPane.linkWaits() || !appOrigin || !window || window.isDestroyed()) return;
    if (window.webContents.isLoading()) showLink(); else void navigateSafely(`${appOrigin}/`);
  }, 5_000);
}

async function handleDeepLink(raw: string) {
  // Native OAuth completes only for our pinned local Home. Remote Home
  // authorization uses its ordinary web callback and never our native channel.
  if (appOrigin && !localViewer) return;
  const params = parseDeepLink(raw);
  if (!params) return;
  if (!appOrigin || !window) { if (pendingLinks.length < 8) pendingLinks.push(raw); return; }
  try {
    const response = await window.webContents.session.fetch(`${appOrigin}/api/desktop/oauth/complete`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Bearer ${appToken}` }, body: params.toString(), signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) console.info('[desktop] Sign-in link expired or belongs to another app instance. Start the connection again.');
  } catch { console.info('[desktop] Could not finish sign-in. Start the connection again.'); }
}

function cliInstallation(): CliInstallation {
  if (selectionInvalid || !installedRuntime) throw new Error('This service does not report its runtime executable. Use its existing CLI to manage it. No bundled runtime was adopted.');
  const runtimeRepo = installedRuntime.repo;
  return { node: installedRuntime.node, cli: path.join(runtimeRepo, 'dist/cli/index.mjs'), root: env.RI_DESKTOP_ROOT!, server: runtimeRepo, launcher: installedRuntime.launcher, locations: servicePaths().identity };
}

async function inspectInstallation(value: unknown): Promise<InstallationInspection> {
  const identity = localInstallation(value);
  const inspectEnv = demoEnvironment(repo, { ...env, ...installationEnvironment(identity) }, mode);
  return new Promise((resolve, reject) => execFile(process.env.RI_DESKTOP_NODE!, [path.join(repo, 'dist/desktop/inspect-installation.cjs')],
    { env: inspectEnv, timeout: 15_000, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr || error.message));
      else { try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Could not verify this installation.')); } }
    }));
}

async function diagnostics() {
  let connectionError: string | undefined;
  const status = await serviceStatus().catch(error => { connectionError = error instanceof Error ? error.message : 'Service status is unavailable.'; return null; });
  const safe = status as typeof status & { update?: { phase: string; reason?: string; error?: string; release?: { version: string } } };
  return { desktop: app.getVersion(), platform: process.platform, arch: process.arch, identity: servicePaths().identity,
    phase: status?.phase ?? (connectionError ? 'unreachable' : 'stopped'), version: status?.version,
    failure: redactServiceLine(selectionError ?? connectionError ?? status?.error ?? '', [appToken ?? '']),
    update: safe?.update && { phase: safe.update.phase, version: safe.update.release?.version,
      reason: redactServiceLine(safe.update.reason ?? '', [appToken ?? '']), error: redactServiceLine(safe.update.error ?? '', [appToken ?? '']) } };
}

async function detachConnection() {
  const child = backend;
  backend = undefined;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  if (child.connected) child.send({ type: 'stop' }); else child.kill('SIGTERM');
  const timeout = setTimeout(() => stopTree(child), 10_000);
  try { await exited; } finally { clearTimeout(timeout); }
}

async function retryConnection() {
  if (selectionInvalid) throw new Error('Choose and verify an installation before retrying. The saved selection could not be opened.');
  await prepareRetry({ status: serviceStatus, restart: () => serviceRequest('/restart', 'POST', 10_000) });
  selectionError = undefined;
  connecting = true;
  try {
    await detachConnection();
    startConnection();
  } catch (error) {
    connecting = false;
    selectionError = error instanceof Error ? error.message : 'Could not reconnect. Try again.';
    throw error;
  }
  return {};
}

async function switchInstallation(value?: unknown, keepRunning = false) {
  const inspected = value === undefined ? undefined : await inspectInstallation(value);
  if (inspected && !inspected.canUse) throw new Error(inspected.reason ?? 'This installation is not ready.');
  const identity = inspected?.identity ?? localInstallation({ root: defaultDesktopRoot });
  const choice = await dialog.showMessageBox({ type: 'question', message: 'Use this local installation?',
    detail: `Data: ${identity.root}\nDatabase: ${identity.database}\nConfiguration: ${identity.config}\nWork: ${identity.work}\n\nRi will save this window and restart it. Existing services and files stay in place.`,
    buttons: ['Cancel', 'Use installation'], defaultId: 0, cancelId: 0 });
  if (choice.response !== 1 || !(await leaveDownloads('restart') && await leavePages('restart') && await prepareWindows() && await leaveTeams())) return {};
  try {
    // Recheck after the dialog, since a service or migration may have changed.
    if (inspected && !(await inspectInstallation(inspected.identity)).canUse) throw new Error('The installation changed. Verify it again before switching.');
    if (inspected) saveInstallation(installationFile, identity);
    else fs.rmSync(installationFile, { force: true });
    const args = process.argv.slice(1).filter(arg => !['--ri-use-saved-installation', '--ri-default-installation', '--ri-keep-running'].includes(arg));
    app.relaunch({ args: [...args, inspected ? '--ri-use-saved-installation' : '--ri-default-installation', ...(keepRunning ? ['--ri-keep-running'] : [])] });
    await quit(true);
  } catch (error) { if (!quitting) resumeViewer(); throw error; }
  return {};
}

const maintenance = maintenanceWindow({
  status: diagnostics,
  retry: retryConnection,
  recover: async () => {
    const status = await serviceStatus();
    if (status?.phase !== 'failed') throw new Error('Recovery is available only for a stopped, failed backend.');
    const choice = await dialog.showMessageBox({ type: 'warning', message: 'Recover the background service?',
      detail: 'Ri follows the saved update record and preserves any database that already accepted new writes. Recovery never forces active work to stop. If the problem remains, inspect the log before retrying.',
      buttons: ['Cancel', 'Recover'], defaultId: 0, cancelId: 0 });
    if (choice.response !== 1) return {};
    await serviceRequest('/recover', 'POST', 120_000);
    const deadline = Date.now() + 30_000;
    while (await serviceStatus()) {
      if (Date.now() >= deadline) throw new Error('The recovering service is still stopping. Refresh its status before retrying.');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    return retryConnection();
  },
  logs: async () => {
    const log = servicePaths().log;
    if (!fs.existsSync(log)) throw new Error('No service log exists yet.');
    shell.showItemInFolder(log);
    return {};
  },
  copy: async () => { clipboard.writeText(JSON.stringify(await diagnostics(), null, 2)); return {}; },
  inspect: inspectInstallation,
  use: switchInstallation,
  default: () => switchInstallation(),
  back: async () => {
    if (appOrigin && !selectionError) showAppWindow();
    else await showSetup();
  },
}, localSurface);

function connectionRequest<T>(request: ConnectionSetupRequest, options: { root?: string; timeoutMs?: number } = {}) {
  const setupEnv: NodeJS.ProcessEnv = { ...env, RI_DESKTOP_SETUP_DEVELOPMENT: !app.isPackaged && mode === 'development' ? '1' : '' };
  // A team's own root: its own data, config, work folder and service, never
  // the personal installation's (docs/homes-spec.md §9.1).
  if (options.root) {
    Object.assign(setupEnv, { RI_ROOT: options.root, RI_DESKTOP_ROOT: options.root, RI_DB_PATH: '', RI_CONFIG_DIR: '', RI_WORK_DIR: '', RI_DESKTOP_ASSOCIATED: '' });
    if (mode === 'development') setupEnv.NEXT_DIST_DIR = '.next-desktop-team-dev';
  }
  return setupRequest<T>(process.env.RI_DESKTOP_NODE!, repo, setupEnv, request, options.timeoutMs);
}

// Teams this desktop joined or hosts (desktop/team-flow.ts), each in its own window.
const teamsPath = teamsFile(desktopState);
let teams: ReturnType<typeof teamFlow> | undefined;
let teamWindowSet: ReturnType<typeof teamWindows> | undefined;
let teamOpenedOnLaunch = false;

/** The Window menu's teams: each one by name, then joining or creating another. */
function teamMenuItems(): Electron.MenuItemConstructorOptions[] {
  const saved = (() => { try { return teams?.status().teams ?? []; } catch { return []; } })();
  return [
    { type: 'separator' },
    ...saved.map(team => ({ label: team.name, click: () => void teams?.open(team.id).catch(error => dialog.showErrorBox(team.name, error instanceof Error ? error.message : String(error))) })),
    // With a personal Ri here, joining happens inside it: the team connects
    // to My Ri, with its disclosure (docs/homes-spec.md §3.1). Without one,
    // the team opens on its own.
    {
      label: 'Join a Team…',
      click: () => {
        if (appOrigin && viewerTransitions.current) {
          showAppWindow();
          void navigateSafely(`${appOrigin}/?settings=teams`);
        } else {
          showWindow();
          void showSetup('connect');
        }
      },
    },
    { label: 'Create a Team…', click: () => { showWindow(); void showSetup('create-team'); } },
  ];
}

/** After a team opens in its own window: a desktop with no personal Ri tucks
 * its welcome away, and one with a personal Ri uncovers it, behind the team. */
function afterTeamOpened(id: string) {
  if (!appOrigin) { void hideWindow(); return; }
  if (viewerTransitions.current) startupVisibility.showViewer();
  teamWindowSet?.focus(id);
}

/** A desktop with no personal Ri opens the team it used last (docs/homes-spec.md §3.1). */
async function openSavedTeamOnLaunch(): Promise<boolean> {
  if (teamOpenedOnLaunch || !teams) return false;
  const last = (() => { try { return teams.lastOpened(); } catch { return null; } })();
  if (!last) return false;
  teamOpenedOnLaunch = true;
  try {
    await teams.open(last.id);
    return true;
  } catch (error) {
    console.warn('[desktop] could not open a saved team:', error instanceof Error ? error.message : error);
    return false;
  }
}

async function runLocalServiceCommand(action: 'install' | 'uninstall') {
  const options = cliInstallation();
  if (!options.launcher) throw new Error('Start at login requires the packaged app and a staged runtime.');
  await new Promise<void>((resolve, reject) => execFile(options.launcher!, ['cli', 'service', action], { env, timeout: 240_000, maxBuffer: 128 * 1024 },
    error => error ? reject(new Error('Could not change login startup. Check this device’s service log and retry.')) : resolve()));
}

async function refreshRole() {
  connecting = true;
  try {
    const status = await serviceStatus();
    if (status) await serviceRequest('/role/refresh', 'POST', 200_000);
    await detachConnection();
    selectionError = undefined;
    startConnection();
    connectionNeedsRefresh = false;
  } catch (error) {
    // The choice may already be saved. Keep it and offer Retry instead of
    // leaving first-run setup on an indefinite Starting screen.
    connecting = false;
    selectionError = error instanceof Error ? error.message : 'Could not start this connection. Try again.';
    throw error;
  }
}

async function localWorkerCommand(action: 'stop' | 'resume') {
  if (action === 'stop') {
    const choice = await dialog.showMessageBox({ type: 'question', message: 'Stop execution on this device?',
      detail: 'Local agent sessions stop. Your Ri and work on other devices keep running. Local execution stays stopped until you resume it.',
      buttons: ['Keep running', 'Stop local execution'], defaultId: 0, cancelId: 0 });
    if (choice.response !== 1) return;
  }
  await serviceRequest('/worker/' + action, 'POST', 60_000);
}

function changeDesktopPreferences(raw: unknown) {
  if (quitting || preparingClose || updatingShell) throw new Error('Ri is restarting. Try again after it reconnects.');
  const action = desktopSettingsAction(raw);
  if (!captureShortcut) throw new Error('Desktop settings are still loading.');
  if (action.type === 'shortcut') captureShortcut.configure(action);
  const login = action.type === 'login' ? desktopLogin.setEnabled(action.enabled) : desktopLogin.status();
  return { shortcut: captureShortcut.status(), login };
}

/** Turn this computer's notifications on or off, or send a test, once the person has decided. */
async function changeNotifications(kind: 'enable' | 'disable' | 'test') {
  if (!notifications) throw new Error('Open your Ri before configuring notifications.');
  if (kind !== 'test') notificationPermission?.set(kind === 'enable');
  try { return await notifications.action(kind); }
  catch (error) { if (kind === 'enable') notificationPermission?.set(false); throw error; }
}

/** The person's answer, in a native dialog over the app window. A page in the background can't raise it. */
async function confirmNotificationsHere(): Promise<boolean> {
  const asking = window && !window.isDestroyed() ? dialogWindow() : undefined;
  if (!asking?.isVisible() || !asking.isFocused() || !appOrigin) return false;
  const { response } = await dialog.showMessageBox(asking, {
    type: 'question', buttons: ['Allow', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
    message: 'Show notifications from Ri on this computer?',
    detail: `Alerts from ${new URL(appOrigin).host} appear here when an agent needs you or finishes a chat. You can turn them off in notification settings at any time.`,
  });
  return response === 0;
}

const remoteNotifications = remoteNotificationChanges({
  confirm: confirmNotificationsHere,
  permitted: () => !!notificationPermission?.enabled(),
  change: changeNotifications,
  status: async () => {
    if (!notifications) throw new Error('Open your Ri before configuring notifications.');
    return notifications.action('status');
  },
});

async function companionStatus(includeNotifications = true) {
    const setup = await connectionRequest<ConnectionSetupStatus>({ action: 'inspect' }).catch(error => ({
      role: 'conflict' as const, homeSelected: false, home: null, deviceId: null, workerEnrolled: false,
      reason: error instanceof Error ? error.message : 'This installation needs attention.',
    }));
    const service = await serviceStatus().catch(() => null);
    const discover = setup.role === 'first-run' && !setup.homeSelected;
    if (discover) void detectedInstallation();
    const update = service ? await serviceRequest<{ update: ReturnType<UpdateCoordinator['status']> }>('/update').catch(() => null) : null;
    const teamStatus = (() => { try { return teams?.status(); } catch { return undefined; } })();
    return { ...setup, ...teamStatus, desktop: app.getVersion(), platform: process.platform, service, worker: service?.worker, update: update?.update, connectionError: selectionError, connection: desktopConnection.snapshot(), connecting, hasViewer: !!viewerTransitions.current,
      detectedInstallation: discover ? discovered : null,
      login: { enabled: hasLoginSupervision() }, preferences: captureShortcut ? { shortcut: captureShortcut.status(), login: desktopLogin.status() } : null,
      notifications: includeNotifications && notifications ? await notifications.action('status').catch(() => ({ supported: Notification.isSupported(), enabled: notificationPermission?.enabled() ?? false, error: 'Waiting for your Ri to reconnect.' })) : null };
}
async function companionAction(action: CompanionAction, value?: unknown): Promise<unknown> {
  if (action === 'status') return companionStatus();
  if (action === 'preferences') return changeDesktopPreferences(value);
  if (action === 'use-detected') {
    const setup = await connectionRequest<ConnectionSetupStatus>({ action: 'inspect' });
    if (setup.role !== 'first-run' || setup.homeSelected) throw new Error('This device already has a selected Ri. Use Advanced settings to change it.');
    discovery = undefined;
    const detected = await detectedInstallation();
    if (!detected?.canUse) throw new Error(detected?.reason ?? 'The existing Ri is no longer available. Open Advanced settings to choose it.');
    return switchInstallation({ root: detected.root }, true);
  }
  if (action === 'create-home') {
    await connectionRequest({ action: 'create-home' });
    // Creating a Home keeps it running, with no separate step (section 4.2).
    keepNewHomeRunning = true;
    await refreshRole();
    return {};
  }
  if (action === 'connect') {
    if (!value || typeof value !== 'object' || typeof (value as { pairingLink?: unknown }).pairingLink !== 'string' || typeof (value as { runWork?: unknown }).runWork !== 'boolean') throw new Error('Enter a pairing link and choose whether to run work here.');
    const input = value as { pairingLink: string; runWork: boolean };
    await connectionRequest({ action: 'connect', pairingLink: input.pairingLink });
    // If enrollment fails, the valid connection remains and Enable local
    // execution is a retry, never an implicit new Home or duplicate device.
    if (input.runWork) {
      try { await connectionRequest({ action: 'enable-worker', consent: true }); }
      catch (error) {
        // Pairing succeeded. Let the user retry execution or open this Ri as a
        // viewer without submitting another invitation or losing the consent.
        connecting = false;
        connectionNeedsRefresh = true;
        selectionError = undefined;
        return { executionError: error instanceof Error ? error.message : 'Local agents could not be enabled.' };
      }
    }
    await refreshRole();
    return {};
  }
  if (action === 'inspect-link') {
    if (!value || typeof value !== 'object' || typeof (value as { link?: unknown }).link !== 'string') throw new Error('Paste a Ri link.');
    return connectionRequest({ action: 'inspect-link', link: (value as { link: string }).link });
  }
  if (action === 'join-team') {
    const input = value as { link?: unknown; name?: unknown } | undefined;
    if (!teams || typeof input?.link !== 'string') throw new Error('Paste a team link.');
    // A team connection never replaces this desktop's personal Ri, its worker or its drafts.
    const joined = await teams.join(input.link, typeof input.name === 'string' ? input.name : undefined);
    refreshApplicationMenu?.();
    afterTeamOpened(joined.id);
    return joined;
  }
  if (action === 'create-team') {
    if (!teams) throw new Error('Ri is still starting. Try again in a moment.');
    const input = value as { teamName?: unknown; ownerName?: unknown; root?: unknown; port?: unknown; resume?: unknown } | undefined;
    const created = input?.resume === true
      ? await teams.create({ resume: true })
      : await teams.create({
        teamName: typeof input?.teamName === 'string' ? input.teamName : '',
        ownerName: typeof input?.ownerName === 'string' ? input.ownerName : '',
        root: typeof input?.root === 'string' && input.root ? input.root : undefined,
        port: typeof input?.port === 'number' && Number.isInteger(input.port) ? input.port : undefined,
      });
    refreshApplicationMenu?.();
    afterTeamOpened(created.id);
    return created;
  }
  if (action === 'cancel-team-creation') { teams?.cancel(); return {}; }
  if (action === 'open-team') {
    const id = (value as { id?: unknown } | undefined)?.id;
    if (!teams || typeof id !== 'string') throw new Error('Choose a team to open.');
    await teams.open(id);
    afterTeamOpened(id);
    return {};
  }
  if (action === 'enable-worker') {
    const choice = await dialog.showMessageBox({ type: 'question', message: 'Run agents on this device?',
      detail: 'Your Ri will be able to run work in the agent folders you set up here, using this device’s tools and harness sign-ins.',
      buttons: ['Cancel', 'Enable local execution'], defaultId: 0, cancelId: 0 });
    if (choice.response === 1) { await connectionRequest({ action: 'enable-worker', consent: true }); await refreshRole(); }
    return {};
  }
  if (action === 'stop-worker' || action === 'resume-worker') { await localWorkerCommand(action === 'stop-worker' ? 'stop' : 'resume'); return {}; }
  if (action === 'login') {
    if (!value || typeof value !== 'object' || typeof (value as { enabled?: unknown }).enabled !== 'boolean') throw new Error('Choose whether to start at login.');
    await runLocalServiceCommand((value as { enabled: boolean }).enabled ? 'install' : 'uninstall');
    return {};
  }
  if (action === 'return-to-app') { if (viewerTransitions.current) showAppWindow(); return {}; }
  if (action === 'update-app') { await checkDesktopUpdate(); return {}; }
  if (action === 'open') {
    if (connectionNeedsRefresh) { await refreshRole(); return {}; }
    if (connecting) {
      if (desktopConnection.snapshot().showNotice) await retryConnection();
      return {};
    }
    if (viewerTransitions.pending) {
      await openApp(viewerTransitions.pending);
      showAppWindow();
      return {};
    }
    if (selectionError) { await retryConnection(); return {}; }
    if (appOrigin) showAppWindow(); else await retryConnection();
    return {};
  }
  if (action === 'notification-enable' || action === 'notification-disable' || action === 'notification-test') {
    return changeNotifications(action.slice(13) as 'enable' | 'disable' | 'test');
  }
  if (action === 'recovery') { await showRecovery(); return {}; }
  if (action === 'updates') return serviceRequest('/update');
  if (action.startsWith('update-')) {
    const guarded = action === 'update-apply' && localViewer;
    if (guarded && !(await prepareWindows())) return {};
    try { return await serviceRequest('/update', 'POST', 30_000, { action: action === 'update-apply' ? 'when-idle' : action.slice(7) }); }
    finally { if (guarded && !quitting) resumeViewer(); }
  }
  throw new Error('Unknown companion action.');
}
const companion = companionWindow(companionAction, localSurface);
const defaultBrowser = createDefaultBrowser({ app, shell, platform: process.platform });
const viewerDeviceSettings = deviceSettingsRequests({
  local: () => localViewer,
  status: async (): Promise<DesktopDeviceSettingsStatus> => {
    // The in-app local controls do not wait for a notification fetch from the Home.
    const state = await companionStatus(false);
    return {
      role: state.role, appVersion: state.desktop, runtimeVersion: state.service?.version,
      home: state.home ? { name: state.home.name, hostName: state.home.hostName } : null,
      serviceAvailable: !!state.service, startsAtLogin: state.login.enabled, preferences: state.preferences,
      worker: state.worker ? { state: state.worker.state, enabled: state.worker.enabled, reason: state.worker.reason, error: state.worker.error } : undefined,
      update: state.update ? { phase: state.update.phase, configured: state.update.configured, reason: state.update.reason, error: state.update.error } : null,
      defaultBrowser: await defaultBrowser.status(),
    };
  },
  request: companionAction,
  chooseBrowser: defaultBrowser.choose,
  platform: process.platform,
  openConnection: () => showSetup('connect'),
  confirm: async (message, detail) => (await dialog.showMessageBox(dialogWindow(), {
    type: 'question', message, detail, buttons: ['Cancel', 'Confirm change'], defaultId: 0, cancelId: 0,
  })).response === 1,
});

/** The `ri-desktop` command an earlier app wrote, which `ri` replaces (section 4.2). */
function removeOldTerminalCommand() {
  const record = path.join(profile, 'terminal-command.json');
  if (!fs.existsSync(record)) return;
  const installed = JSON.parse(fs.readFileSync(record, 'utf8')) as { target: string; options: CliInstallation };
  removeTerminalCommand(installed.target, installed.options);
  fs.unlinkSync(record);
}

const harnessTools = new HarnessToolSetup(process.env.RI_DESKTOP_NODE ?? process.execPath);
/** The switch needs a release to supervise, and an OS job to do it with. */
const canKeepRunning = () => process.platform !== 'win32' && !!installedRuntime?.launcher;
/** Change login supervision through this installation's own CLI. */
function runServiceCli(action: 'install' | 'uninstall' | 'start' | 'stop' | 'add-to-terminal') {
  const options = cliInstallation();
  if (action === 'install' && !options.launcher) throw new Error('Keeping Ri running needs an installed release.');
  // A login job belongs to the computer's account, not to the temporary Home a
  // check runs in. Run on someone's computer, a check would leave a real launchd
  // or systemd job behind, so only a disposable CI account that opted in gets one.
  if (action === 'install' && process.env.RI_DESKTOP_SMOKE && process.env.RI_SERVICE_SMOKE_SUPERVISOR !== SUPERVISOR_OPT_IN) {
    return Promise.reject(new Error('This automated run does not install login jobs.'));
  }
  const command = options.launcher ?? options.node;
  const args = options.launcher ? ['cli', 'service', action] : [options.cli, 'service', action];
  return new Promise<string>((resolve, reject) => execFile(command, args, { env, timeout: 240_000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => error ? reject(new Error(stderr || error.message)) : resolve(stdout)));
}
function computerStatus(message?: string): DesktopComputerStatus {
  return { appVersion: app.getVersion(), keepRunning: hasLoginSupervision(), canKeepRunning: canKeepRunning(), ...(message ? { message } : {}) };
}
async function changeComputer(raw: unknown): Promise<DesktopComputerStatus> {
  const action = raw as { type?: string; on?: unknown } | null;
  if (action?.type === 'status') return computerStatus();
  if (action?.type === 'add-to-terminal') {
    removeOldTerminalCommand();
    // In the separate Node runtime: this code reaches the database driver, which the shell can't load.
    return computerStatus((await runServiceCli('add-to-terminal')).trim());
  }
  if (action?.type === 'keep-running' && typeof action.on === 'boolean') {
    if (!canKeepRunning()) throw new Error('Ri can only keep running on a Mac or Linux computer with a release installed.');
    if (action.on) await runServiceCli('install');
    // Turning it off removes the OS job and stops the Home with it, so start it again.
    else { await runServiceCli('uninstall'); await runServiceCli('start'); }
    return computerStatus(action.on ? 'Ri now keeps running on this computer, after restarts too.' : 'Ri runs until this computer restarts or it stops. Nothing brings it back by itself.');
  }
  throw new Error('Unknown action');
}

async function serviceCommand(action: 'start' | 'stop' | 'status') {
  if (!window || quitting) return;
  showAppWindow();
  if (action !== 'status' && !(await prepareWindows())) return;
  try {
    if (action === 'status') {
      const output = JSON.stringify(await diagnostics(), null, 2);
      const result = await dialog.showMessageBox(dialogWindow(), { message: 'Ri service', detail: output, buttons: ['Close', 'Copy diagnostics'] });
      if (result.response === 1) clipboard.writeText(output);
      return;
    }
    const output = await runServiceCli(action);
    await dialog.showMessageBox(dialogWindow(), { message: action === 'start' ? 'Service started' : 'Service stopped', detail: output.trim() });
  } catch (error) { dialog.showErrorBox('Ri service', error instanceof Error ? error.message : String(error)); }
  finally { resumeViewer(); }
}

function stopTree(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F']);
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
}

function prepareClose(intent: 'quit' | 'continue' = 'continue'): Promise<boolean> {
  preparation ??= prepareCloseOnce(intent).finally(() => { preparation = undefined; });
  return preparation;
}

async function prepareCloseOnce(intent: 'quit' | 'continue'): Promise<boolean> {
  if (!window || window.isDestroyed() || !appOrigin || !sameOrigin(window.webContents.getURL(), appOrigin)) return true;
  const hold = await closing.ask(window.webContents);
  if (!hold) return true;
  // A Quit from the menu bar must not leave its save/recording dialog attached
  // to a hidden window. Reopening alone never resumes a guarded renderer.
  showAppWindow();
  const leave = await confirmLeaving(window, hold, intent);
  if (!leave) resumeViewer();
  return leave;
}

/** The person's answer about a window with something unsaved. True goes ahead. */
async function confirmLeaving(asking: BrowserWindow, hold: CloseHold, intent: 'quit' | 'continue' | 'close'): Promise<boolean> {
  console.warn(`[desktop] ${closeHoldLog(hold)}`);
  const result = await dialog.showMessageBox(asking, {
    type: 'warning', message: 'Some changes have not finished saving',
    detail: closeDialogDetail(hold, intent === 'close' ? 'this window' : undefined),
    buttons: ['Keep open', intent === 'quit' ? 'Quit anyway' : intent === 'close' ? 'Close anyway' : 'Continue without saving'], defaultId: 0, cancelId: 0,
  });
  return result.response === 1;
}

/** Every window, before anything that ends or replaces them all. */
async function prepareWindows(intent: 'quit' | 'continue' = 'continue', mainGone = false): Promise<boolean> {
  if ((mainGone || await prepareClose(intent)) && await (riWindows?.settle(intent) ?? true)) return true;
  resumeViewer();
  return false;
}

/** Teams have windows of their own, which ending the app closes too. */
async function leaveTeams(): Promise<boolean> {
  if (await (teamWindowSet?.settle() ?? true)) return true;
  resumeViewer();
  return false;
}

/** What closes the browser's pages, as the question about them puts it. */
const LEAVING = { quit: ['Quitting Ri', 'Quit'], update: ['Updating Ri', 'Update'], restart: ['Restarting Ri', 'Restart'], connect: ['Connecting to another Home', 'Connect'] } as const;

/** Ask before quitting stops a download. */
async function leaveDownloads(why: keyof typeof LEAVING = 'quit'): Promise<boolean> {
  const names = browserPane.downloading();
  if (!names.length || !window || window.isDestroyed()) return true;
  showAppWindow();
  const { response } = await dialog.showMessageBox(window, {
    type: 'question', message: names.length === 1 ? `${names[0]} is still downloading` : `${names.length} files are still downloading`,
    detail: `${LEAVING[why][0]} stops ${names.length === 1 ? 'it' : 'them'}.`, buttons: ['Keep downloading', `${LEAVING[why][1]} anyway`], defaultId: 0, cancelId: 0,
  });
  return response === 1;
}
/** Tabs come back after quitting, but not what someone was writing in one. Every page is still open while this asks. */
async function leavePages(why: keyof typeof LEAVING = 'quit', agreed = new Set<string>()): Promise<boolean> {
  const unsaved = (await browserPane.unsaved()).filter(({ id }) => !agreed.has(id));
  if (!unsaved.length || !window || window.isDestroyed()) return true;
  showAppWindow();
  const { response } = await dialog.showMessageBox(window, {
    type: 'question', message: unsaved.length === 1 ? `${unsaved[0].title} has changes that may not be saved` : `${unsaved.length} pages have changes that may not be saved`,
    detail: `${LEAVING[why][0]} closes ${unsaved.length === 1 ? 'it' : `them: ${unsaved.map(({ title }) => title).join(', ')}`}.`, buttons: ['Keep open', `${LEAVING[why][1]} anyway`], defaultId: 0, cancelId: 0,
  });
  if (response !== 1) { browserPane.bringUp(unsaved[0].id); return false; }
  for (const { id } of unsaved) agreed.add(id);
  return true;
}
/** For an app update, which quits Ri too. It checks twice, before it downloads and before it installs, and asks about each thing once. */
const prepareAppUpdate = () => {
  let asked = false;
  const agreed = new Set<string>();
  return async (installing = false) => {
    if (!asked && browserPane.downloading().length) { if (!await leaveDownloads('update')) return false; asked = true; }
    if (!(await leavePages('update', agreed) && await prepareWindows() && (!installing || await leaveTeams()))) return false;
    await browserSignIns.settle();
    return true;
  };
};

const updatingWindows = () => ({ prepare: prepareAppUpdate(), install: quitForAppUpdate, resume: resumeViewer });

/** False when someone stayed for something unsaved. `mainGone`: the main window's page crashed, so it has nothing left to ask. */
async function quit(skipGuard = false, mainGone = false): Promise<boolean> {
  // Each stage says where it got to, so a Quit that never finishes shows which.
  if (quitting || preparingClose) { console.info(`[desktop] Quit is already ${quitting ? 'under way' : 'checking for unsaved changes'}`); return true; }
  const started = Date.now();
  preparingClose = true;
  if (!skipGuard) console.info('[desktop] Quit asked. Checking for unsaved changes.');
  if (!skipGuard && !(await leaveDownloads() && await leavePages() && await prepareWindows('quit', mainGone) && await leaveTeams())) { preparingClose = false; console.info('[desktop] Quit cancelled with changes still saving'); return false; }
  preparingClose = false;
  quitting = true;
  console.info(skipGuard ? '[desktop] Quitting' : `[desktop] Quitting after ${Date.now() - started} ms checking for unsaved changes`);
  desktopConnection.stop();
  activity?.stop(); captureShortcut?.stop();
  tray?.destroy(); tray = undefined;
  oauthAbort.abort();
  notifications?.stop(); notificationAbort.abort();
  clearStartupLimit();
  browserPane.stopDownloads();
  await browserSignIns.close();
  if (backend && backend.exitCode === null && backend.signalCode === null) {
    const child = backend;
    const stopping = Date.now();
    const exited = once(child, 'exit').then(() => true, () => true);
    if (child.connected) child.send({ type: 'stop' });
    const limit = process.platform === 'win32' ? 75_000 : 10_000;
    const force = setTimeout(() => { console.warn(`[desktop] The backend did not stop within ${limit / 1000} s. Killing it.`); stopTree(child); }, limit);
    // A killed backend is gone even if its exit event never arrives, which
    // macOS can hold back during a quit. Don't let Quit wait for it forever.
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const stopped = await Promise.race([exited, new Promise<false>(resolve => { giveUp = setTimeout(() => resolve(false), limit + 5_000); })]);
    clearTimeout(force); clearTimeout(giveUp);
    console.info(stopped ? `[desktop] The backend stopped in ${Date.now() - stopping} ms` : '[desktop] No exit event from the killed backend. Quitting anyway.');
  }
  finished = true;
  finishQuit({
    code: exitCode,
    stages: [
      // The page's last requests reach the session's hooks after the window is gone.
      // Chromium's defaults handle them from here.
      ['release the viewer session', () => configureViewerSession(undefined)],
      ['close the browser', () => browserPane.close()],
      ['close the local page', () => localSurface.close()],
      ['close the other windows', () => riWindows?.leave()],
      // Keep the native window alive until the helper exits. On macOS, destroying
      // the last window during app.quit can suspend delivery of child exit events.
      ['close the window', () => window?.destroy()],
    ],
    exit: code => app.exit(code),
    log: line => console.info(line),
    // The backend has stopped and the window is gone, so nothing is left that saves
    // Ri's data. A process still running seconds later is stuck, and ending it loses
    // nothing a hang would have kept.
    watchdog: () => exitWatchdog({
      describe: () => describeOpen({ windows: BrowserWindow.getAllWindows().length, pages: webContents.getAllWebContents().length, resources: process.getActiveResourcesInfo() }),
      log: writeLine,
      kill: () => process.kill(process.pid, 'SIGKILL'),
      backstop: startExitBackstop,
    }),
  });
  return true;
}

function fail(error: unknown, issue = connectionFailure(error)) {
  if (quitting) return;
  const message = redactServiceLine(issue.detail, [appToken ?? '']);
  console.error(`[desktop] ${message}`);
  // An automated run ends here, or keeps its startup limit while Ri retries.
  const automated = automatedFailure(process.env, issue, startupTimer !== undefined);
  if (automated !== 'wait') clearStartupLimit();
  selectionError = message;
  connecting = false;
  updateActivity({ connection: 'disconnected' });
  if (automated === 'quit') { exitCode = 1; void quit(true); return; }
  desktopConnection.failed({ ...issue, detail: message });
}

async function navigateSafely(url: string) {
  if (navigating || quitting || !window) return;
  navigating = true;
  try {
    if (await prepareClose() && !quitting && !preparingClose) await loadPreparedPage(url);
  } catch { resumeViewer(); }
  finally { navigating = false; }
}

/** Only a completed save/discard decision may override beforeunload for the
 * single navigation it approved. Ordinary renderer reloads keep their guard. */
async function loadPreparedPage(url: string) {
  if (!window || window.isDestroyed()) return;
  const contents = window.webContents;
  const approved = (event: Electron.Event) => event.preventDefault();
  contents.once('will-prevent-unload', approved);
  try { await window.loadURL(url); }
  finally { if (!contents.isDestroyed()) contents.removeListener('will-prevent-unload', approved); }
}

function configureViewerSession(ready: BackendReady | undefined) {
  if (!window || window.isDestroyed()) return;
  if (!ready) {
    const ses = window.webContents.session;
    ses.webRequest.onBeforeSendHeaders(null);
    ses.setCertificateVerifyProc((_request, callback) => callback(-3));
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.removeAllListeners('will-navigate');
    window.webContents.on('will-navigate', event => event.preventDefault());
    return;
  }
  const ses = window!.webContents.session;
  // These hooks run for the page's last requests after its window is destroyed, so they
  // reach a window only through windowOf. Reading a destroyed one throws, and an
  // error box over a Quit kept Ri from exiting (desktop/app-exit.ts).
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const viewer = windowOf(details.webContentsId)?.window.webContents;
    const headers = desktopRequestHeaders({ headers: details.requestHeaders, url: details.url,
      origin: ready.origin, capability: ready.desktopClient,
      nativeRequest: !details.webContentsId || details.webContentsId === -1,
      trustedMainFrame: !!viewer && details.frame === viewer.mainFrame && details.initiatorOrigin === ready.origin,
    });
    callback({ requestHeaders: headers });
  });
  ses.setCertificateVerifyProc((request, callback) => {
    callback(isLocalViewer(ready) ? certificateDecision(request.hostname, request.certificate.data, ready) : -3);
  });
  // Both hooks enforce actual main-frame ownership. OS notifications only
  // use the separate native pipeline and its trusted local permission.
  const contentsId = (contents: Electron.WebContents | null) => contents && !contents.isDestroyed() ? contents.id : undefined;
  ses.setPermissionCheckHandler((contents, permission, _origin, details) => viewerPermission({
    permission, senderId: contentsId(contents), windowId: windowOf(contentsId(contents))?.window.webContents.id,
    isMainFrame: details.isMainFrame, requestingUrl: details.requestingUrl, origin: ready.origin,
  }));
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(viewerPermission({ permission, senderId: contentsId(contents), windowId: windowOf(contentsId(contents))?.window.webContents.id,
      isMainFrame: details.isMainFrame, requestingUrl: details.requestingUrl, origin: ready.origin }));
  });
  connectViewerLinks(window, { origin: () => ready.origin, go: url => void navigateSafely(url), openWindow: url => openRiWindow(url, window) });
}

/** One of Ri's addresses in a new window, beside the one it was opened from. */
function openRiWindow(href?: string, from?: BrowserWindow) {
  if (quitting || preparingClose || updatingShell) return false;
  return riWindows?.open(href, from) ?? false;
}

function publishViewerIdentity(ready: BackendReady | undefined) {
  appOrigin = ready?.origin;
  appToken = ready?.token;
  localViewer = !!ready && isLocalViewer(ready);
  installedRuntime = ready?.runtime;
  viewerHome = ready && (ready.homeId ?? 'local');
}

async function openApp(ready: BackendReady) {
  // Handing the service to the OS replaces its controller, and the backend then
  // reports the new one here, so the window loads once, under the OS already.
  if (keepNewHomeRunning && isLocalViewer(ready)) {
    keepNewHomeRunning = false;
    installedRuntime = ready.runtime;
    if (canKeepRunning() && !hasLoginSupervision()) {
      try { await runServiceCli('install'); return; }
      catch (error) {
        console.warn('[desktop] Could not keep the new Home running:', error instanceof Error ? error.message : 'Failed');
        // Installing hands the running service to the OS before the OS starts its
        // own, so a failure can leave nothing serving the Home and this address
        // gone. Connecting again starts the Home the ordinary way when it isn't
        // running, and keeps the one that is.
        await retryConnection();
        return;
      }
    }
  }
  let revealViewer = false;
  await viewerTransitions.run(ready, {
    prepare: async previous => {
      if (quitting || preparingClose || !window || window.isDestroyed()) return false;
      const left = async () => (browserPane.keepsPages(ready.homeId ?? 'local') || await leavePages('connect')) && await prepareWindows();
      if (previous && (previous.origin !== ready.origin || previous.token !== ready.token) && !(await left())) {
        selectionError = 'Your connection is ready. Finish saving, then choose Open Ri to use the new sign-in.';
        connecting = false;
        desktopConnection.failed(connectionFailure(selectionError)); return false;
      }
      return !quitting && !preparingClose && !!window && !window.isDestroyed();
    },
    stage: async () => {
      configureViewerSession(ready);
      // The existing renderer and its monitors stay alive until the candidate
      // session has been accepted. A failed sign-in never strands a frozen view.
      await signInDesktopSession({ origin: ready.origin, token: ready.token, local: isLocalViewer(ready),
        fetch: (url, init) => window!.webContents.session.fetch(url, init),
      });
    },
    open: async previous => {
      if (quitting || preparingClose || !window || window.isDestroyed()) throw new Error('Ri stopped opening this connection.');
      const reconnecting = previous?.origin === ready.origin;
      const reload = !reconnecting || previous?.token !== ready.token;
      revealViewer = reload;
      const oldUrl = reconnecting ? new URL(window.webContents.getURL()) : null;
      // Preload must see the candidate's privilege level on the new document.
      // A failed navigation restores the last accepted identity below.
      publishViewerIdentity(ready);
      if (reload) await loadPreparedPage(`${ready.origin}${oldUrl ? oldUrl.pathname + oldUrl.search : savedMainPath(mainPlace, ready.homeId ?? 'local') ?? '/'}#${PAIRING_TOKEN_FRAGMENT_KEY}=${encodeURIComponent(ready.token)}`);
    },
    rollback: previous => {
      publishViewerIdentity(previous);
      configureViewerSession(previous);
      resumeViewer();
    },
    commit: () => {
      selectionError = undefined;
      connecting = false;
      clearStartupLimit();
      desktopConnection.connected();
      activateViewerMonitors(ready, revealViewer);
      riWindows?.connected({ id: ready.homeId ?? 'local', origin: ready.origin, token: ready.token });
      // Behind the main window, once there is one to be behind. A login launch waits in the menu bar.
      if (window?.isVisible()) riWindows?.restore(); else window?.once('show', () => riWindows?.restore());
    },
  });
}

function activateViewerMonitors(ready: BackendReady, revealViewer: boolean) {
  if (quitting || preparingClose || !window || window.isDestroyed()) return;
  oauthAbort.abort(); oauthAbort = new AbortController();
  notifications?.stop(); notificationAbort.abort(); notificationAbort = new AbortController();
  activity?.stop();
  const ses = window.webContents.session;
  if (ready.desktopClient) {
    activity = new DesktopActivity({
      request: async signal => {
        const response = await ses.fetch(`${ready.origin}/api/desktop/activity`, { signal, headers: { authorization: `Bearer ${ready.token}`, 'x-ri-desktop-client': ready.desktopClient! } });
        if (!response.ok) throw new Error('Activity is unavailable.');
        return response.json();
      },
      onChange: updateActivity,
    });
    activity.start();
  }
  notificationPermission = !localViewer && ready.homeId && ready.deviceId ? new RemoteNotificationPermission(path.join(profile, 'remote-notifications.json'), ready.homeId, ready.deviceId) : undefined;
  if (localViewer || notificationPermission) {
    const endpoint = localViewer ? '/api/desktop/notifications' : '/api/devices/me/desktop-notifications';
    const signal = notificationAbort.signal;
    notifications = new DesktopNotifications({
      supported: () => Notification.isSupported() && appSigned !== false,
      appSigned: () => appSigned,
      permitted: () => localViewer || !!notificationPermission?.enabled(),
      request: async <T>(body?: object): Promise<T> => {
        const response = await ses.fetch(`${ready.origin}${endpoint}`, {
          method: body ? 'POST' : 'GET', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          headers: { authorization: `Bearer ${ready.token}`, ...(localViewer ? { 'x-ri-desktop-client': ready.desktopClient! } : {}), 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? 'Desktop notifications are unavailable.');
        return data as T;
      },
      create: (id, title, body) => new Notification({ id, title, body, icon: path.join(repo, 'public/brand/ri-desktop-icon.png') }),
      ...(process.platform === 'darwin' ? { history: () => Notification.getHistory() } : {}),
      navigate: target => {
        if (quitting || !window || appOrigin !== ready.origin) return;
        showAppWindow(); void navigateSafely(`${ready.origin}${target}`);
      },
    });
    notifications.start();
  }
  const cursorFile = path.join(profile, 'oauth-cursor.json');
  let cursor = 0;
  try {
    const saved = JSON.parse(fs.readFileSync(cursorFile, 'utf8'));
    if (ready.serviceRunId && saved.runId === ready.serviceRunId && Number.isSafeInteger(saved.sequence)) cursor = saved.sequence;
  } catch { /* first connection to this service */ }
  if (localViewer) void watchOAuthResults(ses, ready.origin, oauthAbort.signal, (result) => {
    if (quitting || !window) return;
    fs.writeFileSync(`${cursorFile}.tmp`, JSON.stringify({ runId: ready.serviceRunId, sequence: result.sequence }), { mode: 0o600 });
    fs.renameSync(`${cursorFile}.tmp`, cursorFile);
    showAppWindow();
    void navigateSafely(resultLocation(ready.origin, result));
  }, cursor);
  // This installation's own Home, or the one it's paired with.
  const browsing = browserPane.connect(ready.homeId ?? 'local');
  const signedIn = browserSignIns.start({
    ...browsing, origin: ready.origin, here: localViewer,
    request: (endpoint, init) => ses.fetch(`${ready.origin}${endpoint}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${ready.token}` } }),
  });
  browserPane.holdPages(signedIn);
  for (const raw of pendingLinks.splice(0)) void handleDeepLink(raw);
  outsideLinks.flush();
  if (!localViewer) updateActivity({ connection: 'connected' });
  // A login launch stays in the menu bar. A visible setup/recovery window
  // hands its place back to the authenticated viewer after a successful retry.
  startupVisibility.connected({ preserveView: !revealViewer });
  console.info(localViewer ? '[desktop] Local Home connected with a pinned certificate.' : '[desktop] Remote Home connected with standard TLS and no local native capability.');
}

/** macOS System Settings, opened at Notifications. */
const MAC_NOTIFICATION_SETTINGS = 'x-apple.systempreferences:com.apple.Notifications-Settings.extension';

async function start() {
  await app.whenReady();
  // Read before any viewer connects. The bundle is three levels above Contents/MacOS/<executable>.
  if (process.platform === 'darwin') appSigned = await appleSigned(path.resolve(app.getPath('exe'), '../../..'));
  if (process.platform === 'linux') app.setDesktopName('app.ri.desktop.desktop');
  const backgroundLaunch = desktopLogin.launchedInBackground();
  // The window icon for Windows and Linux. On a Mac the Dock shows the bundle's
  // icon.icns, which macOS draws like every other app's icon. Setting this PNG
  // as the Dock icon replaced that and drew Ri bigger than its neighbors.
  const icon = nativeImage.createFromPath(path.join(repo, 'public/brand/ri-desktop-icon.png'));
  const ses = session.fromPartition('persist:ri-desktop-demo');
  let saved: unknown;
  try { saved = JSON.parse(fs.readFileSync(path.join(profile, 'window.json'), 'utf8')); } catch { /* first window */ }
  const bounds = initialWindowBounds(saved, screen.getAllDisplays().map(display => display.workArea), screen.getPrimaryDisplay().workArea);
  window = new BrowserWindow({ ...bounds, show: false, minWidth: MIN_WINDOW_SIZE.width, minHeight: MIN_WINDOW_SIZE.height, title: APP_NAME, icon,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 12 } } : {}),
    backgroundColor: windowBackground(), webPreferences: { preload: path.join(__dirname, 'preload.cjs'), session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false } });
  let boundsTimer: ReturnType<typeof setTimeout> | undefined;
  let place = bounds;
  mainPlace = saved;
  const savePlace = () => {
    fs.writeFileSync(path.join(profile, 'window.json.tmp'), JSON.stringify({ ...mainPlace as object, ...place }), { mode: 0o600 });
    fs.renameSync(path.join(profile, 'window.json.tmp'), path.join(profile, 'window.json'));
  };
  const saveBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!window || window.isDestroyed() || window.isMinimized() || window.isMaximized()) return;
      place = window.getBounds();
      savePlace();
    }, 500);
  };
  window.on('resize', saveBounds); window.on('move', saveBounds);
  const moved = (url: string) => {
    const next = appOrigin && viewerHome ? windowPath(url, appOrigin) : null;
    if (!next || savedMainPath(mainPlace, viewerHome!) === next) return;
    mainPlace = { home: viewerHome, path: next };
    savePlace();
  };
  window.webContents.on('did-navigate', (_event, url) => moved(url));
  window.webContents.on('did-navigate-in-page', (_event, url, mainFrame) => { if (mainFrame) moved(url); });
  window.webContents.on('render-process-gone', async (_event, details) => {
    if (quitting || details.reason === 'clean-exit') return;
    showWindow();
    const result = await dialog.showMessageBox({ type: 'error', message: 'Ri’s window stopped responding', detail: 'The background service is still independent. Reload to recover retained drafts.', buttons: ['Reload', 'Quit Ri'], defaultId: 0 });
    // The other windows are as they were, so Quit still has them save. Staying for one of them brings this one back.
    if (result.response !== 0 && await quit(false, true)) return;
    if (appOrigin) await window?.loadURL(appOrigin);
    else void quit(true);
  });
  window.on('close', event => { if (!quitting) { event.preventDefault(); if (process.platform === 'win32') void quit(); else void hideWindow(); } });
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) viewerReadiness.reset(); });
  ipcMain.on('desktop:appearance', (event, theme: unknown) => {
    if (!senderWindow(event)) return;
    if (appearance.set(theme)) {
      for (const each of allWindows()) each.setBackgroundColor(windowBackground());
      sendLocalTheme();
    }
  });
  ipcMain.on('desktop:capture-ready', (event, document: unknown) => {
    if (!fromMain(event)) return;
    if (viewerReadiness.update(document, 'capture', true)) deliverCapture();
  });
  ipcMain.on('desktop:bridge-mode', event => {
    const from = senderWindow(event);
    // Only the main window has jobs to say it's ready for.
    event.returnValue = from ? { mode: localViewer ? 'local' : 'viewer', windowId: from.id,
      ...(from.id === MAIN_WINDOW ? { document: viewerReadiness.begin(randomUUID()) } : {}) } : { mode: 'viewer' };
  });
  for (const channel of ['desktop:settings-ready', 'desktop:settings-closed']) ipcMain.on(channel, (event, document: unknown) => {
    if (!fromMain(event)) return;
    viewerReadiness.update(document, 'settings', channel === 'desktop:settings-ready');
  });
  ipcMain.handle('desktop:device-settings', (event, raw: unknown) => {
    if (!senderWindow(event)) throw new Error('Untrusted window');
    return viewerDeviceSettings(raw);
  });
  ipcMain.handle('desktop:browser', (event, raw: unknown) => {
    if (!fromMain(event)) throw new Error('Untrusted window');
    return browserPane.handle(raw);
  });
  ipcMain.handle('desktop:settings', (event, raw: unknown) => {
    if (!localViewer) throw new Error('Use Ri on this device in the application menu to change local settings.');
    if (!senderWindow(event)) throw new Error('Untrusted window');
    return changeDesktopPreferences(raw);
  });
  const assertLocalFrame = (event: Electron.IpcMainInvokeEvent) => {
    if (!localViewer || !senderWindow(event)) throw new Error('Use Ri on this computer for this.');
  };
  ipcMain.handle('desktop:computer', (event, raw: unknown) => { assertLocalFrame(event); return changeComputer(raw); });
  ipcMain.handle('desktop:harness-setup', (event, raw: unknown) => { assertLocalFrame(event); return harnessTools.run(raw); });
  ipcMain.handle('desktop:connection', async (event, action: unknown) => {
    if (!senderWindow(event)) throw new Error('Untrusted window');
    if (action === 'status') return desktopConnection.snapshot();
    if (action === 'retry') {
      if (!connecting || desktopConnection.snapshot().showNotice) {
        try {
          if (viewerTransitions.pending) await openApp(viewerTransitions.pending);
          else await retryConnection();
        } catch (error) { fail(error); }
      }
    } else if (action === 'settings' || action === 'connect' || action === 'notifications') await showSetup(action);
    // Settings, Teams in My Ri: a team made on this computer (docs/homes-spec.md §3.1).
    else if (action === 'create-team') await showSetup('create-team');
    else throw new Error('Invalid connection action');
    return desktopConnection.snapshot();
  });
  ipcMain.on('desktop:background-ready', (event, message: unknown) => {
    if (!fromMain(event)) return;
    if (!message || typeof message !== 'object') return;
    const reply = message as { nonce?: unknown; ok?: unknown };
    if (reply.nonce === backgroundGuard?.nonce) backgroundGuard?.resolve(reply.ok === true);
  });
  ipcMain.on('desktop:prepared', (event, message: unknown) => {
    if (senderWindow(event)) closing.answered(event.sender.id, message);
  });
  ipcMain.on('desktop:saves', event => { if (senderWindow(event)) riWindows?.saves(event.sender.id); });
  ipcMain.handle('desktop:open-window', (event, href: unknown) => {
    const from = senderWindow(event);
    if (!from) throw new Error('Untrusted window');
    if (typeof href !== 'string' || !openRiWindow(href, from.window)) throw new Error('This can’t open in a new window.');
  });
  ipcMain.handle('desktop:open-external', async (event, raw: unknown) => {
    if (!senderWindow(event)) throw new Error('Untrusted window');
    const url = typeof raw === 'string' ? externalWebUrl(raw) : null;
    if (!url) throw new Error('Invalid web address');
    await shell.openExternal(url);
  });
  ipcMain.handle('desktop:notifications', async (event, action: unknown) => {
    if (!senderWindow(event)) throw new Error('Untrusted window');
    const kind = viewerNotificationAction(action);
    if (!notifications) throw new Error('This computer has not connected to Ri yet.');
    // A local Home's page acts for this computer. A connected Home's page may only ask: the
    // person turns alerts on in a native dialog, in place, without leaving the page.
    return localViewer ? notifications.action(kind) : remoteNotifications(kind);
  });
  ipcMain.handle('desktop:notification-settings', async event => {
    if (!senderWindow(event)) throw new Error('Untrusted window');
    if (process.platform !== 'darwin') throw new Error('Open your computer’s notification settings to allow Ri.');
    await shell.openExternal(MAC_NOTIFICATION_SETTINGS);
  });
  riWindows = createRiWindows({
    file: path.join(profile, 'windows.json'), preload: path.join(__dirname, 'preload.cjs'), session: ses, icon, background: windowBackground,
    main: () => window, ask: page => closing.ask(page), confirm: confirmLeaving,
    connect: (each, go) => connectViewerLinks(each, { origin: () => appOrigin, go, openWindow: url => openRiWindow(url, each) }),
  });
  // Give the covered viewer a document before the local setup view appears.
  // A never-navigated WebContents cannot finish attaching a DevTools client.
  await window.loadURL('about:blank');
  await localSurface.show({ id: 'loading', html: startingPage(randomUUID().replaceAll('-', ''), localStyleOptions()) });
  teams = teamFlow({
    personalRoot: () => identity.root,
    teamsPath,
    stateDir: desktopState,
    setup: (request, options) => connectionRequest(request as ConnectionSetupRequest, options),
    windows: teamWindowSet = teamWindows({ icon, background: windowBackground }),
  });
  const actions = {
    show: showWindow, hide: hideWindow, quit: () => { void quit(); },
    capture: requestQuickCapture,
    preferences: () => {
      if (viewerReadiness.has('settings') && window && !window.isDestroyed()) { showAppWindow(); window.webContents.send('desktop:open-settings'); }
      else void showSetup('settings');
    },
    notifications: () => { if (appOrigin) showAppWindow(); else showWindow(); if (appOrigin) void navigateSafely(`${appOrigin}/?settings=notifications`); },
    update: () => { void checkDesktopUpdate(); }, status: () => { void serviceCommand('status'); },
    recovery: () => { if (!quitting) void showRecovery(); },
  };
  menuActions = actions;
  const commands = desktopMenuCommands(actions);
  tray = process.platform === 'win32' ? undefined : createDesktopTray(repo, actions);
  const wayland = process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY);
  captureShortcut = new CaptureShortcut(path.join(profile, 'capture-shortcut.json'), globalShortcut, requestQuickCapture, wayland, () => {
    if (!wayland) return;
    if (!app.isPackaged) throw new Error('Install the packaged Ri app before enabling its Wayland global shortcut.');
    ensureDesktopPortalIdentity();
  });
  captureShortcut.start();
  // A fixed https address of Ri's own, so it opens as is in the default browser.
  const openInBrowser = (url: string) => { void shell.openExternal(url).catch(() => {}); };
  const newWindow: Electron.MenuItemConstructorOptions = { id: 'ri-new-window', label: 'New Window', accelerator: 'CmdOrCtrl+N', click: (_item, focused) => {
    // With no Ri to show yet, the main window says what it's waiting for.
    if (!openRiWindow('/', focused instanceof BrowserWindow ? focused : undefined)) showWindow();
  } };
  app.dock?.setMenu(Menu.buildFromTemplate([{ label: 'New Window', click: () => { if (!openRiWindow()) showWindow(); } }]));
  refreshApplicationMenu = () => Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: APP_NAME, submenu: [
      ...(process.platform === 'darwin' ? [
        { role: 'about' as const }, commands.update, { type: 'separator' as const }, { role: 'services' as const },
        { type: 'separator' as const }, { role: 'hide' as const }, { role: 'hideOthers' as const }, { role: 'unhide' as const }, { type: 'separator' as const },
      ] : []),
      { ...commands.quit, accelerator: 'CmdOrCtrl+Q' },
    ] },
    editMenu(process.platform, {
      find: focused => { const win = findWindow(focused); if (win) void findBars.open(win); },
      next: focused => { const win = findWindow(focused); if (win) void findBars.step(win, true); },
      previous: focused => { const win = findWindow(focused); if (win) void findBars.step(win, false); },
    }),
    { label: 'View', submenu: [...historyMenuItems((direction, focused) => { if (focused !== window || !browserPane.engaged()) return false; browserPane.act(direction); return true; }), { type: 'separator' }, { id: 'ri-reload', label: 'Reload', accelerator: 'CmdOrCtrl+R', click: (_item, focused) => {
      if (focused === window && browserPane.engaged()) browserPane.act('reload'); else (focused as BrowserWindow | undefined)?.webContents?.reload();
    } }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Window', role: 'windowMenu', submenu: [
      newWindow, { type: 'separator' },
      { role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, commands.show,
      // Teams open in windows of their own (desktop/team-window.ts).
      ...teamMenuItems(),
      { ...commands.hide, accelerator: 'CmdOrCtrl+W', click: (_item, focused) => {
        const front = focused ?? BrowserWindow.getFocusedWindow() ?? window;
        // While they're in the browser it closes the tab, as it does in any browser.
        if (front === window && browserPane.engaged()) browserPane.act('close-tab'); else front?.close();
      } },
      ...(process.platform === 'darwin' ? [{ type: 'separator' as const }, { role: 'front' as const }] : []),
    ] },
    { label: 'Tools', submenu: [
      commands.capture, { id: 'ri-activity-menu', label: 'Activity', submenu: activityMenuItems(activityState, openActivity) }, commands.preferences,
      commands.notifications, ...(['darwin', 'win32'].includes(process.platform) ? [] : [commands.update]), commands.status, commands.recovery,
      ...(localService?.role === 'worker' ? [{ label: localService.worker?.enabled === false ? 'Resume Local Execution' : 'Stop Local Execution', click: () => void localWorkerCommand(localService?.worker?.enabled === false ? 'resume' : 'stop').catch(error => dialog.showErrorBox('Local execution', error.message)) }] : []),
      ...(process.platform === 'win32' ? [] : [
        { label: 'Start This Device’s Service', click: () => void serviceCommand('start') },
        { label: 'Stop This Device’s Service', click: () => void serviceCommand('stop') },
      ]),
    ] },
    helpMenu(openInBrowser),
  ]));
  refreshApplicationMenu();
  updateActivity(activityState);
  const checkAppUpdate = () => { if (!quitting) void downloadDesktopUpdateInBackground(); };
  const firstAppCheck = setTimeout(checkAppUpdate, 5 * 60_000); firstAppCheck.unref();
  const appChecks = setInterval(checkAppUpdate, updateCheckIntervalMs()); appChecks.unref();
  if (!backgroundLaunch || !tray || process.platform !== 'darwin') {
    showWindow();
    if (backgroundLaunch && process.platform !== 'darwin') backgroundWindow(window, process.platform, !!tray);
  }
  if (!process.env.RI_DESKTOP_NODE || process.env.RI_DESKTOP_NODE === process.execPath) {
    throw new Error('Launch with pnpm desktop:demo or pnpm desktop:dev so the backend uses ordinary Node.');
  }
  if (selectionError) { fail(selectionError); return; }
  startConnection();
}

function startConnection() {
  connecting = true;
  desktopConnection.begin();
  clearStartupLimit();
  const child = fork(path.join(repo, 'dist/desktop/backend.cjs'), [], { cwd: repo, execPath: process.env.RI_DESKTOP_NODE,
    execArgv: [], env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  backend = child;
  // Next prints its browser pairing URL at boot. Desktop pairing happens over
  // private IPC, so avoid copying that credential into terminal/test logs.
  for (const [input, output] of [[backend.stdout, process.stdout], [backend.stderr, process.stderr]] as const) {
    if (input) createInterface({ input }).on('line', (line) => {
      output.write(line.replace(new RegExp(`#${PAIRING_TOKEN_FRAGMENT_KEY}=[^\\s]+`, 'g'), '#[pairing token redacted]') + '\n');
    });
  }
  backend.on('message', (message: BackendMessage) => {
    if (backend !== child || quitting) return;
    // A first launch stages the bundled release before anything else: minutes
    // on a slow disk, so it has its own limit and the startup clock starts after.
    if (message.type === 'preparing' && connecting) startupLimit(PREPARE_LIMIT_MS, 'Ri is still preparing its first start after 30 minutes. Check the backend output and retry.');
    if (message.type === 'prepared' && connecting) startupLimit(STARTUP_LIMIT_MS, STARTUP_LIMIT_MESSAGE);
    if (message.type === 'setup') {
      connecting = false; clearStartupLimit();
      if (viewerTransitions.current) fail(message.status.reason ?? 'Review this computer’s connection in Desktop Settings.');
      else {
        desktopConnection.reset(); void showSetup();
        // No personal Ri here yet: a team this desktop uses opens directly.
        if (message.status.role === 'first-run') void openSavedTeamOnLaunch().then(opened => { if (opened && !appOrigin) void hideWindow(); });
      }
    }
    if (message.type === 'status') {
      const changed = JSON.stringify(localService) !== JSON.stringify(message.status);
      const moved = !!localService && !!message.status && localService.version !== message.status.version;
      localService = message.status;
      if (moved && localViewer && !updatingShell) void relaunchWithHome(message.status!.version, updatingWindows());
      if (changed) { refreshApplicationMenu?.(); if (tray && !tray.isDestroyed() && menuActions) updateDesktopTray(tray, menuActions, activityState, openActivity, localDeviceMenu(localService, action => void localWorkerCommand(action).catch(error => dialog.showErrorBox('Local execution', error.message)))); }
    }
    if (message.type === 'certificate' && localViewer && window && message.origin === appOrigin) window.webContents.session.setCertificateVerifyProc((request, callback) => callback(certificateDecision(request.hostname, request.certificate.data, message)));
    if (message.type === 'error') fail(message.message, message.issue);
    if (message.type === 'ready') void openApp(message).catch(error => {
      fail(error, connectionFailure(error, isLocalViewer(message)));
      if (backend === child && child.connected) child.send({ type: 'retry-session' });
    });
  });
  child.once('error', (error) => { if (backend === child) fail(error); });
  child.once('exit', (code) => { if (!quitting && backend === child && !selectionError) fail(`The desktop connection helper stopped (${code ?? 'signal'}). Inspect the service and retry.`); });
  startupLimit(STARTUP_LIMIT_MS, STARTUP_LIMIT_MESSAGE);
}

app.on('before-quit', (event) => { if (!finished) { event.preventDefault(); void quit(); } });
app.on('window-all-closed', () => void quit());
// Clicking the Dock icon brings the main window back when it's put away. With it
// already open, the window the person was last in stays in front.
app.on('activate', () => { if (!riWindows?.windows().length || !window?.isVisible() || window.isMinimized()) showWindow(); });
process.once('SIGINT', () => void quit());
process.once('SIGTERM', () => void quit());
app.on('open-url', (event, url) => { event.preventDefault(); openFromOutside(url); });
app.on('open-file', (event, file) => { event.preventDefault(); openFromOutside(file); });
if (app.isPackaged && process.platform !== 'darwin') app.setAsDefaultProtocolClient('ri');
for (const link of linksIn(process.argv)) openFromOutside(link);
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv) => {
    for (const link of linksIn(argv)) openFromOutside(link);
    showWindow();
  });
  void start().catch(error => fail(error));
}
