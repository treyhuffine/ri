import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultBrowser } from './default-browser';
import { electronFuses, MAC_DOCUMENT_TYPES, PROTOCOLS } from './package-files.mjs';

/** A computer where `mine` are the kinds of link Ri opens. Nothing here touches the real one. */
function computer(platform: NodeJS.Platform, { packaged = true, mine = [] as string[], accept = true } = {}) {
  const has = new Set(mine);
  const app = {
    isPackaged: packaged,
    isDefaultProtocolClient: vi.fn((scheme: string) => has.has(scheme)),
    setAsDefaultProtocolClient: vi.fn((scheme: string) => { if (platform === 'linux' && accept) has.add(scheme); return accept; }),
    getApplicationInfoForProtocol: vi.fn(async (url: string) => ({ path: has.has(url.split(':')[0]) ? 'C:\\Users\\sam\\AppData\\Local\\Programs\\Ri\\RI.exe' : 'C:\\Edge\\msedge.exe', name: '', icon: null as never })),
    getPath: () => 'C:\\Users\\sam\\AppData\\Local\\Programs\\Ri\\Ri.exe',
  };
  const shell = { openExternal: vi.fn(async () => {}) };
  return { app, shell, has, browser: createDefaultBrowser({ app, shell, platform }) };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('being the default browser', () => {
  it('is only for an installed copy', async () => {
    const { app, browser } = computer('darwin', { packaged: false });
    expect(await browser.status()).toBeNull();
    await expect(browser.choose()).rejects.toThrow('installed copy');
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });
  it('counts once both kinds of link open here', async () => {
    expect(await computer('darwin', { mine: ['http'] }).browser.status()).toBe('no');
    expect(await computer('darwin', { mine: ['http', 'https'] }).browser.status()).toBe('yes');
    expect(await computer('win32', { mine: ['http', 'https'] }).browser.status()).toBe('yes');
    expect(await computer('win32').browser.status()).toBe('no');
  });
  it('asks a Mac once, and for the rest after a yes', async () => {
    const { app, browser, has } = computer('darwin');
    await browser.choose();
    expect(app.setAsDefaultProtocolClient.mock.calls).toEqual([['http']]);
    vi.advanceTimersByTime(5_000);
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledOnce();
    has.add('http');
    vi.advanceTimersByTime(1_000);
    expect(app.setAsDefaultProtocolClient.mock.calls).toEqual([['http'], ['https']]);
    vi.advanceTimersByTime(300_000);
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledTimes(2);
  });
  it('leaves a Mac alone after a no', async () => {
    const { app, browser } = computer('darwin');
    await browser.choose();
    vi.advanceTimersByTime(300_000);
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('sends Windows to its own settings, and says so when Linux won\'t', async () => {
    const windows = computer('win32');
    await windows.browser.choose();
    expect(windows.shell.openExternal).toHaveBeenCalledExactlyOnceWith('ms-settings:defaultapps?registeredAppUser=Ri');
    expect(windows.app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    const linux = computer('linux');
    await linux.browser.choose();
    expect(await linux.browser.status()).toBe('yes');
    await expect(computer('linux', { accept: false }).browser.choose()).rejects.toThrow('Choose Ri under default apps');
  });
});

describe('being one of the choices', () => {
  it('is registered for the web on a Mac and Linux, and for saved pages on a Mac', () => {
    expect(PROTOCOLS.flatMap(({ schemes }) => schemes).sort()).toEqual(['http', 'https', 'ri']);
    expect(MAC_DOCUMENT_TYPES.flatMap(({ LSItemContentTypes }) => LSItemContentTypes)).toEqual(['public.html', 'public.xhtml']);
    const packaging = fs.readFileSync(path.join(__dirname, 'package.mjs'), 'utf8');
    expect(packaging).toContain('protocols: PROTOCOLS,');
    expect(packaging).toContain('CFBundleDocumentTypes: MAC_DOCUMENT_TYPES');
  });
  it('gives a saved page no more than Chrome would, in an app that still starts', () => {
    expect(electronFuses({ platform: 'darwin', identity: 'Example Inc. (ABCDE12345)' })).toEqual({ grantFileProtocolExtraPrivileges: false, resetAdHocDarwinSignature: false });
    expect(electronFuses({ platform: 'darwin', identity: null }).resetAdHocDarwinSignature).toBe(true);
    expect(electronFuses({ platform: 'linux', identity: null }).resetAdHocDarwinSignature).toBe(false);
    expect(fs.readFileSync(path.join(__dirname, 'package.mjs'), 'utf8')).toContain('electronFuses: electronFuses(signing),');
  });
  it('is registered on Windows under the name its settings open to, and uninstalling leaves nothing', () => {
    const script = fs.readFileSync(path.join(__dirname, 'windows-installer.nsh'), 'utf8');
    const [, install] = /!macro customInstall\n([\s\S]*?)!macroend/.exec(script)!;
    const [, uninstall] = /!macro customUnInstall\n([\s\S]*?)!macroend/.exec(script)!;
    const written = [...install.matchAll(/WriteRegStr HKCU "([^"]+)" "([^"]*)"/g)].map(([, key, name]) => ({ key, name }));
    expect(written).toContainEqual({ key: 'Software\\RegisteredApplications', name: 'Ri' });
    for (const scheme of ['http', 'https']) expect(install).toContain(`Capabilities\\URLAssociations" "${scheme}" "RiURL"`);
    const removed = [...uninstall.matchAll(/DeleteRegKey HKCU "([^"]+)"/g)].map(([, key]) => key);
    const left = written.filter(({ key }) => !removed.some(gone => key === gone || key.startsWith(`${gone}\\`)));
    expect(left).toEqual([{ key: 'Software\\RegisteredApplications', name: 'Ri' }]);
    expect(uninstall).toContain('DeleteRegValue HKCU "Software\\RegisteredApplications" "Ri"');
    // Shared with every other app.
    expect(removed).not.toContain('Software\\RegisteredApplications');
    expect(uninstall).toContain('${ifNot} ${isUpdated}');
  });
});
