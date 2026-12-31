import { contextBridge, ipcRenderer } from 'electron';
import { observeDesktopTheme } from './appearance-observer';
import type { DesktopBrowserAction, DesktopBrowserEvent } from '../src/lib/client/desktop-browser';
import type { DesktopConnectionAction, DesktopConnectionState } from '../src/lib/connection/desktop-contract';

// No Node, filesystem, arbitrary IPC, or credentials cross this bridge.
if (process.isMainFrame) {
  if (typeof document !== 'undefined') observeDesktopTheme(document, theme => ipcRenderer.send('desktop:appearance', theme));
  const binding = ipcRenderer.sendSync('desktop:bridge-mode') as { mode?: unknown; document?: unknown; windowId?: unknown };
  const local = binding?.mode === 'local';
  const windowId = typeof binding?.windowId === 'string' ? binding.windowId : undefined;
  // Ri's other windows are plain views. What there can be only one of stays with the main one (docs/multi-window.md).
  const main = windowId === undefined || windowId === 'main';
  const viewerDocument = typeof binding?.document === 'string' ? binding.document : undefined;
  // What the page does before it closes. One that has nothing here has nothing to save: a plain page with
  // no script (docs/vite-interface.md), or one that never started. It lets go at once.
  let prepare: () => Promise<boolean | string> = async () => true;
  ipcRenderer.on('desktop:prepare-close', (_event, nonce: string) => {
    void Promise.resolve().then(() => prepare()).then(result => {
      ipcRenderer.send('desktop:prepared', { nonce, ok: result === true, ...(typeof result === 'string' ? { waitingFor: result } : {}) });
    }, () => ipcRenderer.send('desktop:prepared', { nonce, ok: false }));
  });
  contextBridge.exposeInMainWorld('riDesktop', Object.freeze({
    platform: process.platform,
    ...(windowId ? { windowId, openWindow: (href: string): Promise<void> => ipcRenderer.invoke('desktop:open-window', href) } : {}),
    openExternal: (url: string): Promise<void> => ipcRenderer.invoke('desktop:open-external', url),
    notificationStatus: () => ipcRenderer.invoke('desktop:notifications', 'status'),
    // A connected Home's page may ask. The main process asks the person natively before enabling.
    notifications: (action: unknown) => ipcRenderer.invoke('desktop:notifications', action),
    openNotificationSettings: (): Promise<void> => ipcRenderer.invoke('desktop:notification-settings'),
    connection: (action: DesktopConnectionAction): Promise<DesktopConnectionState> => ipcRenderer.invoke('desktop:connection', action),
    deviceSettings: (action: unknown) => ipcRenderer.invoke('desktop:device-settings', action),
    onConnectionChange: (callback: (state: DesktopConnectionState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: DesktopConnectionState) => callback(state);
      ipcRenderer.on('desktop:connection', listener);
      return () => ipcRenderer.removeListener('desktop:connection', listener);
    },
    ...(local ? {
      settings: (action: unknown) => ipcRenderer.invoke('desktop:settings', action),
      computer: (action: unknown) => ipcRenderer.invoke('desktop:computer', action),
      setupHarness: (request: unknown) => ipcRenderer.invoke('desktop:harness-setup', request),
    } : {}),
    ...(main ? {
      // The person's own browser, whose pages the main process owns. Its cookies and passwords never cross this bridge.
      browser: {
        profiles: true,
        imports: true,
        sharing: true,
        act: (action: DesktopBrowserAction, profile: string | null = null): Promise<unknown> => ipcRenderer.invoke('desktop:browser', action, profile),
        onEvent: (callback: (event: DesktopBrowserEvent & { profile: string | null }) => void) => {
          const listener = (_event: Electron.IpcRendererEvent, event: DesktopBrowserEvent & { profile: string | null }) => callback(event);
          ipcRenderer.on('desktop:browser', listener);
          return () => { ipcRenderer.removeListener('desktop:browser', listener); };
        },
      },
      onOpenSettings: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on('desktop:open-settings', listener);
        ipcRenderer.send('desktop:settings-ready', viewerDocument);
        return () => { ipcRenderer.removeListener('desktop:open-settings', listener); ipcRenderer.send('desktop:settings-closed', viewerDocument); };
      },
      onQuickCapture: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on('desktop:quick-capture', listener);
        ipcRenderer.send('desktop:capture-ready', viewerDocument);
        return () => ipcRenderer.removeListener('desktop:quick-capture', listener);
      },
      onPrepareBackground: (callback: () => boolean) => {
        const listener = (_event: Electron.IpcRendererEvent, nonce: string) => {
          let ok = false;
          try { ok = callback() === true; } catch { /* Keep the window reachable. */ }
          ipcRenderer.send('desktop:background-ready', { nonce, ok });
        };
        ipcRenderer.on('desktop:prepare-background', listener);
        return () => ipcRenderer.removeListener('desktop:prepare-background', listener);
      },
    } : {}),
    onResume: (callback: () => void) => {
      // Never pass Electron's IPC event (and its sender) into page callbacks.
      const listener = () => callback();
      ipcRenderer.on('desktop:resume', listener);
      return () => ipcRenderer.removeListener('desktop:resume', listener);
    },
    // True once nothing would be lost. Otherwise the page names what would be
    // (a page from before it could says false), and the app shows that name.
    onPrepareClose: (callback: () => Promise<boolean | string>) => {
      prepare = callback;
      ipcRenderer.send('desktop:saves');
      return () => { if (prepare === callback) prepare = async () => true; };
    },
  }));
}
