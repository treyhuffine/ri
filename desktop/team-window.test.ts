import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events');
  class BrowserWindow extends EventEmitter {
    static made: BrowserWindow[] = [];
    destroyed = false;
    /** What its page has: nothing unsaved, text on its way or that can't be saved, or no answer at all. */
    page: 'saved' | 'saving' | 'unsaved' | 'stuck' = 'saved';
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, mainFrame: { executeJavaScript: async () => {
      if (this.page === 'stuck') await new Promise(() => {});
      const holds = this.page !== 'saved';
      if (this.page === 'saving') this.page = 'saved';
      return holds;
    } } });
    constructor() { super(); BrowserWindow.made.push(this); }
    async loadURL() {}
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    show() {}
    getTitle() { return 'Team'; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    close() {
      let leaves = this.page === 'saved';
      if (!leaves) this.webContents.emit('will-prevent-unload', { preventDefault: () => { leaves = true; } });
      if (leaves) this.destroy();
    }
  }
  const session = { setCertificateVerifyProc() {}, setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, fetch() {} };
  return { BrowserWindow, dialog: { showMessageBoxSync: vi.fn((..._asked: unknown[]) => 0) }, shell: {}, session: { fromPartition: () => session } };
});
vi.mock('electron', () => electron);
vi.mock('./session-auth', () => ({ signInDesktopSession: async () => {} }));
const { teamWindows } = await import('./team-window');

const [STAY, LEAVE] = [0, 1];
const asked = electron.dialog.showMessageBoxSync;
beforeEach(() => { vi.useFakeTimers(); electron.BrowserWindow.made = []; asked.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

async function open(...pages: ('saved' | 'saving' | 'unsaved' | 'stuck')[]) {
  const teams = teamWindows({ background: () => '#fff' });
  for (const [index, page] of pages.entries()) {
    await teams.open({ id: `team-${index}`, name: `Team ${index}`, origin: 'https://team.example', token: 'token' } as never);
    electron.BrowserWindow.made[index].page = page;
  }
  const windows = electron.BrowserWindow.made;
  return {
    teams, windows, stillOpen: () => windows.map(({ destroyed }) => !destroyed),
    settle: async () => { const settled = teams.settle(); await vi.advanceTimersByTimeAsync(20_000); return settled; },
  };
}

it('asks only about text that could not be saved, and closes nothing itself', async () => {
  const { settle, stillOpen } = await open('saved', 'saving', 'unsaved');
  asked.mockReturnValue(LEAVE);
  expect(await settle()).toBe(true);
  expect(asked).toHaveBeenCalledTimes(1);
  expect(stillOpen()).toEqual([true, true, true]);
});

it('keeps every team open when someone stays, and asks again next time', async () => {
  const { settle, stillOpen, windows } = await open('saved', 'unsaved');
  asked.mockReturnValue(STAY);
  expect(await settle()).toBe(false);
  expect(stillOpen()).toEqual([true, true]);
  // Its own close button still asks.
  windows[1].close();
  expect(asked).toHaveBeenCalledTimes(2);
  expect(stillOpen()).toEqual([true, true]);
  asked.mockReturnValue(LEAVE);
  expect(await settle()).toBe(true);
});

it('closes without asking twice once everyone agreed, and asks again when the update failed', async () => {
  const { teams, settle, stillOpen, windows } = await open('unsaved', 'unsaved');
  asked.mockReturnValue(LEAVE);
  expect(await settle()).toBe(true);
  expect(asked).toHaveBeenCalledTimes(2);
  windows[0].close();
  expect(asked).toHaveBeenCalledTimes(2);
  teams.resume();
  asked.mockReturnValue(STAY);
  windows[1].close();
  expect(asked).toHaveBeenCalledTimes(3);
  expect(stillOpen()).toEqual([false, true]);
});

it('asks about a page that has stopped answering instead of closing it', async () => {
  const { settle, stillOpen } = await open('stuck');
  asked.mockReturnValue(STAY);
  expect(await settle()).toBe(false);
  expect(asked.mock.calls.at(-1)).toMatchObject([{}, { message: "Team isn't answering" }]);
  expect(stillOpen()).toEqual([true]);
});
