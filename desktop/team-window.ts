/**
 * A team in its own window (docs/homes-spec.md §3.1, §9.1, P6.2/P6.3).
 *
 * Each team gets a cookie and storage partition of its own, so its member
 * session, caches and drafts never mix with the personal Ri or another team.
 * Its navigation-only preload exposes no bridge: a team's member or owner never
 * reaches this computer's native capabilities, local service or worker,
 * even when the team is hosted here. Navigation stays on the team's origin,
 * other links open in the browser, and a team hosted here is trusted only by
 * its own pinned certificate.
 */

import path from 'node:path';
import { BrowserWindow, dialog, session, shell } from 'electron';
import { PAIRING_TOKEN_FRAGMENT_KEY } from '../src/constants/app';
import { HOLDS_CHANGES } from './close-guard';
import { signInDesktopSession } from './session-auth';
import { certificateDecision, externalLinkUrl, sameOrigin } from './trust';
import type { SavedTeam } from './teams';

export interface TeamWindowOptions {
  icon?: Electron.NativeImage;
  background: () => string;
}

/** How long a page has to answer before the person is asked about it anyway. */
const ANSWER_MS = 5_000;
/** How long text that's being saved has to get there, and how often that's looked at. */
const SAVING_MS = 3_000;
const LOOK_MS = 250;

const wait = <Result,>(ms: number, result: Result) => new Promise<Result>(resolve => setTimeout(resolve, ms, result));

/** What leaving a page would lose. Asking has it save what it can. */
async function holdOf(win: BrowserWindow): Promise<'unsaved' | 'no-answer' | null> {
  for (const until = Date.now() + SAVING_MS; !win.isDestroyed();) {
    const holds = await Promise.race([win.webContents.mainFrame.executeJavaScript(HOLDS_CHANGES).catch(() => false), wait(ANSWER_MS, 'no-answer' as const)]);
    if (holds === 'no-answer') return holds;
    if (!holds) return null;
    if (Date.now() >= until) return 'unsaved';
    await wait(LOOK_MS, undefined);
  }
  return null;
}

export function teamPartition(teamId: string): string {
  return `persist:ri-team-${teamId.replace(/[^A-Za-z0-9-]/g, '')}`;
}

export function teamWindows(options: TeamWindowOptions) {
  const windows = new Map<string, BrowserWindow>();
  /** Windows a quit or an update may close without asking about them again. */
  const agreed = new Set<BrowserWindow>();

  function openExternal(url: string) {
    const safe = externalLinkUrl(url);
    if (safe) void shell.openExternal(safe);
  }

  /** The person's answer about a page that would lose something. True leaves it. */
  function askToLeave(win: BrowserWindow, hold: 'unsaved' | 'no-answer' = 'unsaved'): boolean {
    if (win.isMinimized()) win.restore();
    win.show();
    return dialog.showMessageBoxSync(win, {
      type: 'question',
      message: hold === 'unsaved' ? 'Leave with unsaved changes?' : `${win.getTitle()} isn't answering`,
      detail: hold === 'unsaved' ? 'Your text is kept on this computer and offered again when you reopen it.' : 'Anything typed there in the last moment may be lost if you leave.',
      buttons: ['Stay', 'Leave'],
      defaultId: 0,
      cancelId: 0,
    }) === 1;
  }

  return {
    has(id: string) {
      const win = windows.get(id);
      return !!win && !win.isDestroyed();
    },
    focus(id: string) {
      const win = windows.get(id);
      if (!win || win.isDestroyed()) return false;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return true;
    },
    /**
     * Whether every team can be left, before a quit, a restart or an update.
     * Nothing closes here, so when someone stays, or the update then fails, they
     * all still have their teams. False when someone stays.
     */
    async settle(): Promise<boolean> {
      for (const win of [...windows.values()]) {
        const hold = await holdOf(win);
        if (win.isDestroyed()) continue;
        if (hold && !askToLeave(win, hold)) { agreed.clear(); return false; }
        agreed.add(win);
      }
      return true;
    },
    /** What they were asked for didn't happen, so closing one asks again. */
    resume() { agreed.clear(); },
    /** Open a team, signed in as this desktop's member. A team hosted here passes its pinned certificate. */
    async open(team: SavedTeam, local?: { certificate: string }) {
      if (this.focus(team.id)) return;
      const ses = session.fromPartition(teamPartition(team.id));
      if (local) {
        ses.setCertificateVerifyProc((request, callback) =>
          callback(certificateDecision(request.hostname, request.certificate.data, { origin: team.origin, certificate: local.certificate })));
      }
      // A team page asks for nothing native.
      ses.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
      ses.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write');
      const win = new BrowserWindow({
        width: 1280,
        height: 860,
        minWidth: 640,
        minHeight: 480,
        title: team.name,
        show: false,
        backgroundColor: options.background(),
        ...(options.icon ? { icon: options.icon } : {}),
        // A standard title bar: a team page has no desktop chrome to make
        // room for inset window controls, and the title names the space.
        webPreferences: { preload: path.join(__dirname, 'team-navigation.cjs'), session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
      });
      windows.set(team.id, win);
      win.on('closed', () => { windows.delete(team.id); agreed.delete(win); });
      win.on('page-title-updated', (event) => event.preventDefault());
      win.webContents.setWindowOpenHandler(({ url }) => {
        openExternal(url);
        return { action: 'deny' };
      });
      win.webContents.on('will-navigate', (event, url) => {
        if (sameOrigin(url, team.origin)) return;
        event.preventDefault();
        openExternal(url);
      });
      // A page holding unsaved shared text asks before it closes, as a browser would.
      win.webContents.on('will-prevent-unload', (event) => {
        if (agreed.has(win) || askToLeave(win)) event.preventDefault();
      });
      win.once('ready-to-show', () => win.show());
      try {
        await signInDesktopSession({ origin: team.origin, token: team.token, local: !!local, fetch: (url, init) => ses.fetch(url, init) });
        await win.loadURL(`${team.origin}/#${PAIRING_TOKEN_FRAGMENT_KEY}=${encodeURIComponent(team.token)}`);
      } catch (error) {
        if (!win.isDestroyed()) win.destroy();
        const code = (error as { code?: string }).code;
        if (code === 'credential') {
          throw Object.assign(new Error(`${team.name} signed this computer out. To use it again, paste a new invitation or sign-in link in Connect to Ri.`), { code: 'signed_out' });
        }
        throw new Error(`Couldn't reach ${team.name}. ${local ? 'Its service on this computer may still be starting.' : 'The computer hosting it may be asleep or offline.'} Try again.`);
      }
    },
    closeAll() {
      for (const win of windows.values()) if (!win.isDestroyed()) win.destroy();
      windows.clear();
    },
  };
}
