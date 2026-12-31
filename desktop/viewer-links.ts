/** Where a link in one of Ri's windows goes: this window, a new one, or out of Ri. */
import { shell, type BrowserWindow } from 'electron';
import { agentInstallUrl, externalLinkUrl, sameOrigin } from './trust';
import { isViewerReload } from './viewer-trust';

export interface ViewerLinks {
  origin(): string | undefined;
  /** Moves this window to another of Ri's addresses, saving first. */
  go(url: string): void;
  /** Opens one of Ri's addresses in a new window. False when it isn't a page of Ri's, such as a file. */
  openWindow(url: string): boolean;
}

/** ⌘-click and shift-click ask for a new window, as in a browser. A plain click on a link that would open a tab stays in this one. */
export function wantsWindow(disposition: Electron.HandlerDetails['disposition']) {
  return disposition === 'background-tab' || disposition === 'new-window';
}

export function connectViewerLinks({ webContents }: BrowserWindow, links: ViewerLinks) {
  const inside = (url: string) => { const origin = links.origin(); return !!origin && sameOrigin(url, origin); };
  const openExternal = (url: string) => {
    const safe = externalLinkUrl(url);
    if (safe) void shell.openExternal(safe).catch(() => {});
  };
  webContents.setWindowOpenHandler(({ url, disposition }) => {
    if (!inside(url)) openExternal(url);
    else if (!wantsWindow(disposition) || !links.openWindow(url)) links.go(url);
    return { action: 'deny' };
  });
  webContents.removeAllListeners('will-navigate');
  webContents.on('will-navigate', (event, url) => {
    const origin = links.origin();
    if (origin && isViewerReload(url, webContents.getURL(), origin)) return;
    event.preventDefault();
    if (inside(url)) return links.go(url);
    // Settings → Connect your agent opens an agent's install link from the main frame.
    const install = agentInstallUrl(url);
    if (install) void shell.openExternal(install).catch(() => {});
    else openExternal(url);
  });
}
