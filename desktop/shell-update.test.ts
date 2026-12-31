import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';

const mocks = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events');
  return {
    native: Object.assign(new EventEmitter(), { checkForUpdates: vi.fn() }),
    updater: Object.assign(new EventEmitter(), { setFeedURL: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn() }),
    dialog: { showMessageBox: vi.fn(), showErrorBox: vi.fn() },
    checkRelease: vi.fn(),
    appleSigned: vi.fn(async () => true),
  };
});
vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '1.0.0', getPath: () => '/Applications/Ri.app/Contents/MacOS/Ri' }, autoUpdater: mocks.native, dialog: mocks.dialog }));
vi.mock('./app-signature', () => ({ appleSigned: mocks.appleSigned }));
vi.mock('electron-updater', () => ({ autoUpdater: mocks.updater }));
vi.mock('../src/lib/service/release-trust', () => ({ checkRelease: mocks.checkRelease, releasePolicy: () => ({ auto: true, metered: false }) }));
import { downloadDesktopUpdateInBackground, relaunchWithHome, updateDesktop } from './shell-update';

const release = { version: '1.0.1', channel: 'stable', notes: 'Update', shell: { url: 'https://releases.example/Ri.zip', sha512: 'digest', size: 100 } };
const window = { setProgressBar: vi.fn(), isDestroyed: () => false };
const resume = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  mocks.appleSigned.mockResolvedValue(true);
  vi.stubGlobal('process', { ...process, platform: 'darwin' });
  mocks.native.removeAllListeners();
  mocks.updater.removeAllListeners();
  mocks.dialog.showMessageBox.mockResolvedValue({ response: 0 });
  mocks.checkRelease.mockResolvedValue(release);
  mocks.updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: release.version, files: [release.shell] } });
  mocks.updater.downloadUpdate.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllGlobals());

it('does not resume editing or tear down the viewer during asynchronous native staging', async () => {
  const prepare = vi.fn().mockResolvedValue(true);
  const commit = vi.fn();
  const pending = updateDesktop(window as unknown as BrowserWindow, { prepare, install: commit, resume });
  await vi.waitFor(() => expect(mocks.native.checkForUpdates).toHaveBeenCalledOnce());
  expect(commit).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled();
  mocks.native.emit('update-downloaded');
  await vi.waitFor(() => expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce());
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(commit).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
  mocks.native.emit('before-quit-for-update');
  await pending;
  expect(commit).toHaveBeenCalledOnce();
  expect(resume).not.toHaveBeenCalled();
});

it('resumes the intact viewer when Squirrel rejects the staged app', async () => {
  const commit = vi.fn();
  const pending = updateDesktop(window as unknown as BrowserWindow, { prepare: async () => true, install: commit, resume });
  await vi.waitFor(() => expect(mocks.native.checkForUpdates).toHaveBeenCalledOnce());
  mocks.native.emit('error', new Error('Code signature rejected'));
  await pending;
  expect(commit).not.toHaveBeenCalled();
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled();
  expect(mocks.dialog.showErrorBox).toHaveBeenCalledWith('Desktop update', 'Code signature rejected');
  expect(resume).toHaveBeenCalledOnce();
  expect(mocks.native.listenerCount('update-downloaded')).toBe(0);
});

it('passes only the signed artifact into the downloader, removing unsigned selection metadata', async () => {
  const info = { version: release.version, files: [
    { ...release.shell, sha2: 'unsigned-secondary-hash' },
    { url: 'https://attacker.example/arm64.bin', sha512: 'unsigned', size: 50 },
  ], packages: { arm64: { path: 'https://attacker.example/package' } } };
  mocks.updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: info });
  mocks.native.checkForUpdates.mockImplementationOnce(() => mocks.native.emit('update-downloaded'));
  mocks.updater.quitAndInstall.mockImplementationOnce(() => mocks.native.emit('before-quit-for-update'));
  await updateDesktop(window as unknown as BrowserWindow, { prepare: async () => true, install: vi.fn(), resume });
  expect(info.files).toEqual([release.shell]);
  expect(info).not.toHaveProperty('packages');
  expect(mocks.updater.downloadUpdate).toHaveBeenCalledOnce();
});

it('does not reuse a previous download when the native updater rejects a downgrade', async () => {
  mocks.updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false, updateInfo: { version: release.version, files: [release.shell] } });
  await updateDesktop(window as unknown as BrowserWindow, { prepare: async () => true, install: vi.fn(), resume });
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled();
  expect(mocks.native.checkForUpdates).not.toHaveBeenCalled();
});

it.each(['withdrawn', 'expired'])('refreshes eligibility after downloading and refuses %s metadata before native staging', async reason => {
  mocks.checkRelease.mockResolvedValueOnce(release).mockRejectedValueOnce(new Error(`Release metadata ${reason}`));
  const commit = vi.fn();
  await updateDesktop(window as unknown as BrowserWindow, { prepare: async () => true, install: commit, resume });
  expect(mocks.updater.downloadUpdate).toHaveBeenCalledOnce();
  expect(mocks.checkRelease).toHaveBeenCalledTimes(2);
  expect(mocks.native.checkForUpdates).not.toHaveBeenCalled();
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  expect(resume).toHaveBeenCalledOnce();
});

it.each([
  { ...release, version: '1.0.2' },
  { ...release, shell: { ...release.shell, sha512: 'replacement-digest' } },
  { ...release, shell: { ...release.shell, url: 'https://releases.example/replaced.zip' } },
  { ...release, shell: { ...release.shell, size: 101 } },
])('refuses a changed publisher release after download', async current => {
  mocks.checkRelease.mockResolvedValueOnce(release).mockResolvedValueOnce(current);
  await updateDesktop(window as unknown as BrowserWindow, { prepare: async () => true, install: vi.fn(), resume });
  expect(mocks.updater.downloadUpdate).toHaveBeenCalledOnce();
  expect(mocks.native.checkForUpdates).not.toHaveBeenCalled();
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled();
  expect(mocks.dialog.showErrorBox).toHaveBeenCalledWith('Desktop update', expect.stringContaining('publisher changed'));
});

it('refreshes eligibility again before an explicit native quit after staging', async () => {
  mocks.checkRelease.mockResolvedValueOnce(release).mockResolvedValueOnce(release).mockRejectedValueOnce(new Error('Release withdrawn after staging'));
  mocks.native.checkForUpdates.mockImplementationOnce(() => mocks.native.emit('update-downloaded'));
  const commit = vi.fn();
  await updateDesktop(window as unknown as BrowserWindow, { prepare: async () => true, install: commit, resume });
  expect(mocks.native.checkForUpdates).toHaveBeenCalledOnce();
  expect(mocks.checkRelease).toHaveBeenCalledTimes(3);
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  expect(resume).toHaveBeenCalledOnce();
});

it('also refreshes Linux eligibility after downloading and before AppImage installation', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux', env: { ...process.env, APPIMAGE: '/home/me/Ri.AppImage' } });
  const linuxRelease = { ...release, shell: { ...release.shell, url: 'https://releases.example/Ri.AppImage' } };
  mocks.checkRelease.mockResolvedValueOnce(linuxRelease).mockRejectedValueOnce(new Error('Release expired during download'));
  mocks.updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: release.version, files: [linuxRelease.shell] } });
  const commit = vi.fn();
  await updateDesktop(window as unknown as BrowserWindow, { prepare: async () => true, install: commit, resume });
  expect(mocks.updater.downloadUpdate).toHaveBeenCalledOnce();
  expect(mocks.checkRelease).toHaveBeenCalledTimes(2);
  expect(mocks.native.checkForUpdates).not.toHaveBeenCalled();
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

it('tells an unsigned Mac copy plainly that it can\'t replace itself, and touches nothing', async () => {
  mocks.appleSigned.mockResolvedValue(false);
  await updateDesktop(window as unknown as BrowserWindow, { prepare: vi.fn(), install: vi.fn(), resume });
  expect(mocks.dialog.showMessageBox).toHaveBeenCalledWith(window, expect.objectContaining({ message: "This copy of the app can't update itself" }));
  expect(mocks.checkRelease).not.toHaveBeenCalled();
  expect(mocks.dialog.showErrorBox).not.toHaveBeenCalled();
  await downloadDesktopUpdateInBackground();
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled();
});

it('leaves a copy installed from a .deb to the package manager, and touches nothing', async () => {
  // Only an AppImage has APPIMAGE set (the test above is one).
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'APPIMAGE'));
  vi.stubGlobal('process', { ...process, platform: 'linux', env });
  await updateDesktop(window as unknown as BrowserWindow, { prepare: vi.fn(), install: vi.fn(), resume });
  expect(mocks.dialog.showMessageBox).toHaveBeenCalledWith(window, expect.objectContaining({
    message: "This copy of the app can't update itself", detail: expect.stringContaining('installed from a .deb updates when you install the newer .deb'),
  }));
  await downloadDesktopUpdateInBackground();
  expect(mocks.checkRelease).not.toHaveBeenCalled();
  expect(mocks.updater.setFeedURL).not.toHaveBeenCalled();
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled();
});

it('sends a copy installed from the Arch package to the system update instead of a .deb', async () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'APPIMAGE'));
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-package-type-'));
  try {
    fs.writeFileSync(path.join(resources, 'package-type'), 'pacman\n');
    vi.stubGlobal('process', { ...process, platform: 'linux', env, resourcesPath: resources });
    await updateDesktop(window as unknown as BrowserWindow, { prepare: vi.fn(), install: vi.fn(), resume });
    expect(mocks.dialog.showMessageBox).toHaveBeenCalledWith(window, expect.objectContaining({
      message: "This copy of the app can't update itself", detail: expect.stringContaining('your AUR helper updates it, as in yay -Syu'),
    }));
    await downloadDesktopUpdateInBackground();
    expect(mocks.checkRelease).not.toHaveBeenCalled();
    expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled();
  } finally { fs.rmSync(resources, { recursive: true, force: true }); }
});

it('relaunches with the Home only once it moved to the version that downloaded', async () => {
  const prepare = vi.fn().mockResolvedValue(true);
  const commit = vi.fn();
  await relaunchWithHome('1.0.1', { prepare, install: commit, resume });
  expect(prepare).not.toHaveBeenCalled();
  await downloadDesktopUpdateInBackground();
  expect(mocks.updater.downloadUpdate).toHaveBeenCalledOnce();
  await relaunchWithHome('1.0.0', { prepare, install: commit, resume });
  expect(prepare).not.toHaveBeenCalled();
  const relaunching = relaunchWithHome('1.0.1', { prepare, install: commit, resume });
  await vi.waitFor(() => expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce());
  mocks.native.emit('before-quit-for-update');
  await relaunching;
  expect(commit).toHaveBeenCalledOnce();
  expect(resume).not.toHaveBeenCalled();
});

it('lets every window take input again when the installer refuses to relaunch', async () => {
  await downloadDesktopUpdateInBackground();
  mocks.updater.quitAndInstall.mockImplementationOnce(() => mocks.updater.emit('error', new Error('Code signature rejected')));
  const commit = vi.fn();
  await relaunchWithHome('1.0.1', { prepare: async () => true, install: commit, resume });
  expect(commit).not.toHaveBeenCalled();
  expect(resume).toHaveBeenCalledOnce();
});

