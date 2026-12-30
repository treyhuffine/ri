import type { BrowserWindow as ElectronWindow } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';

const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events');
  class BrowserWindow extends EventEmitter {
    static made: BrowserWindow[] = [];
    destroyed = false;
    /** What its page does when asked to close: nothing unsaved, unsaved text, or no answer at all. */
    page: 'saved' | 'unsaved' | 'stuck' = 'saved';
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
    constructor() { super(); BrowserWindow.made.push(this); }
    async loadURL() {}
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    show() {}
    destroy() { this.destroyed = true; this.emit('closed'); }
    close() {
      if (this.page === 'stuck') return;
      let leaves = this.page === 'saved';
      if (!leaves) this.webContents.emit('will-prevent-unload', { preventDefault: () => { leaves = true; } });
      if (leaves) this.destroy();
    }
  }
  const session = { setCertificateVerifyProc() {}, setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, fetch() {} };
  return { BrowserWindow, dialog: { showMessageBoxSync: vi.fn(() => 0) }, shell: {}, session: { fromPartition: () => session } };
});
vi.mock('electron', () => electron);
vi.mock('./session-auth', () => ({ signInDesktopSession: async () => {} }));
const { teamWindows } = await import('./team-window');

const [STAY, LEAVE] = [0, 1];
beforeEach(() => { electron.BrowserWindow.made = []; electron.dialog.showMessageBoxSync.mockClear(); });

async function open(...pages: ('saved' | 'unsaved' | 'stuck')[]) {
  const teams = teamWindows({ background: () => '#fff' });
  for (const [index, page] of pages.entries()) {
    await teams.open({ id: `team-${index}`, name: `Team ${index}`, origin: 'https://team.example', token: 'token' } as never);
    electron.BrowserWindow.made[index].page = page;
  }
  return { teams, windows: electron.BrowserWindow.made as unknown as (ElectronWindow & { destroyed: boolean })[] };
}

it('closes every team for a quit, asking only about text that is not saved', async () => {
  const { teams, windows } = await open('saved', 'unsaved');
  electron.dialog.showMessageBoxSync.mockReturnValue(LEAVE);
  expect(await teams.close()).toBe(true);
  expect(windows.map(({ destroyed }) => destroyed)).toEqual([true, true]);
  expect(electron.dialog.showMessageBoxSync).toHaveBeenCalledTimes(1);
});

it('stops the quit when someone stays, and asks again next time', async () => {
  const { teams, windows } = await open('unsaved');
  electron.dialog.showMessageBoxSync.mockReturnValue(STAY);
  expect(await teams.close()).toBe(false);
  expect(windows[0].destroyed).toBe(false);
  electron.dialog.showMessageBoxSync.mockReturnValue(LEAVE);
  expect(await teams.close()).toBe(true);
});

it('does not wait for a page that has stopped answering', async () => {
  const { teams, windows } = await open('stuck');
  vi.useFakeTimers();
  try {
    const closing = teams.close();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await closing).toBe(true);
    expect(windows[0].destroyed).toBe(true);
  } finally { vi.useRealTimers(); }
});
