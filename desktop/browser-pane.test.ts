import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { appLink, pageFailure } from './browser-failure';
import { freeName } from './browser-files';
import { browserKey } from './browser-keys';
import { pageMenu, type PageMenuActions } from './browser-menu';
import { findBarBounds } from './find-bar';

vi.mock('electron', () => ({ ipcMain: { on: () => {} }, WebContentsView: class {} }));

const press = (key: string, ...held: Array<'meta' | 'control' | 'alt' | 'shift'>) => ({ type: 'keyDown', key, code: '', meta: false, control: false, alt: false, shift: false, ...Object.fromEntries(held.map(name => [name, true])) }) as Parameters<typeof browserKey>[0];

describe('browser shortcuts', () => {
  it('reads a Mac\'s keys and leaves the rest to the page', () => {
    const mac = (...of: Parameters<typeof press>) => browserKey(press(...of), 'darwin');
    expect([mac('l', 'meta'), mac('t', 'meta'), mac('w', 'meta'), mac('T', 'meta', 'shift'), mac('r', 'meta'), mac('[', 'meta'), mac('f', 'meta')]).toEqual(['address', 'new-tab', 'close-tab', 'reopen-tab', 'reload', 'back', 'find']);
    expect([mac('3', 'meta'), mac('9', 'meta'), mac('Tab', 'control'), mac('Tab', 'control', 'shift')]).toEqual([{ tab: 3 }, { tab: 9 }, 'next-tab', 'previous-tab']);
    expect([mac('=', 'meta'), mac('+', 'meta', 'shift'), mac('-', 'meta'), mac('0', 'meta')]).toEqual(['zoom-in', 'zoom-in', 'zoom-out', 'zoom-reset']);
    // Copy, paste and a site's own ⌘K. ⌃F and ⌃L edit text on a Mac.
    expect([mac('c', 'meta'), mac('v', 'meta'), mac('k', 'meta'), mac('f', 'control'), mac('l', 'control'), mac('l'), mac('ArrowLeft', 'alt')]).toEqual(Array(7).fill(null));
    expect(browserKey({ ...press('w', 'meta'), type: 'keyUp' }, 'darwin')).toBeNull();
  });
  it('reads a PC\'s keys', () => {
    const pc = (...of: Parameters<typeof press>) => browserKey(press(...of), 'win32');
    expect([pc('l', 'control'), pc('w', 'control'), pc('ArrowLeft', 'alt'), pc('ArrowRight', 'alt'), pc('F5')]).toEqual(['address', 'close-tab', 'back', 'forward', 'reload']);
    expect([pc('l', 'meta'), pc('c', 'control')]).toEqual([null, null]);
  });
  it('keeps Ri\'s own panel keys working from inside a page', () => {
    expect([browserKey(press('.', 'control'), 'darwin'), browserKey(press('`', 'control'), 'linux'), browserKey(press('\\', 'meta'), 'darwin'), browserKey(press('\\', 'control'), 'win32')]).toEqual(Array(4).fill('ri'));
  });
});

describe('downloads', () => {
  it('names a file the site chose, only ever inside the folder', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-names-'));
    try {
      fs.writeFileSync(path.join(folder, 'plan.pdf'), '');
      const name = (from: string) => path.relative(folder, freeName(folder, from));
      expect([name('plan.pdf'), name('../../.ssh/config'), name('.zshrc'), name('a:b?.txt'), name('')]).toEqual(['plan (1).pdf', '_.._.ssh_config', 'zshrc', 'a_b_.txt', 'download']);
    } finally { fs.rmSync(folder, { recursive: true }); }
  });
});

describe('what a page can start', () => {
  it('asks about other apps and refuses what no page should open', () => {
    expect([appLink('zoommtg://zoom.us/join?confno=1'), appLink('mailto:sam@example.com'), appLink('slack://open')]).toEqual(['zoommtg', 'mailto', 'slack']);
    expect(['file:///etc/passwd', 'ms-msdt:/id', 'ri://oauth/callback', 'javascript:alert(1)', 'https://example.com', 'nothing'].map(appLink)).toEqual(Array(6).fill(null));
  });
  it('says why a page didn\'t open', () => {
    expect(pageFailure(-105, 'https://nowhere.example/a').title).toBe('Can\'t find nowhere.example');
    expect(pageFailure(-202, 'https://self-signed.example/').title).toBe('This connection isn\'t private');
    expect(pageFailure(-106, 'https://example.com/').title).toBe('You\'re offline');
  });
});

describe('the menu on a page', () => {
  const actions = (over: Partial<PageMenuActions> = {}) => ({ platform: 'darwin', canGoBack: true, canGoForward: false, ...Object.fromEntries(['back', 'forward', 'reload', 'open', 'search', 'copy', 'copyImage', 'save', 'replace', 'learn', 'look', 'print', 'inspect'].map(name => [name, vi.fn()])), ...over }) as PageMenuActions;
  const params = { linkURL: '', srcURL: '', mediaType: 'none', selectionText: '', isEditable: false, editFlags: {}, misspelledWord: '', dictionarySuggestions: [] } as unknown as Parameters<typeof pageMenu>[0];
  const labels = (items: MenuItemConstructorOptions[]) => items.map(item => item.label ?? item.role ?? '-');

  it('offers what fits what was clicked', () => {
    expect(labels(pageMenu(params, actions()))).toEqual(['Back', 'Forward', 'Reload', '-', 'Print…', '-', 'Inspect']);
    const link = pageMenu({ ...params, linkURL: 'https://example.com/a' }, actions());
    expect(labels(link)).toEqual(['Open Link in New Tab', 'Copy Link', 'Download Linked File', '-', 'Inspect']);
    expect(labels(pageMenu({ ...params, linkURL: 'javascript:alert(1)' }, actions()))[0]).toBe('Back');
    expect(labels(pageMenu({ ...params, selectionText: ' two words ' }, actions({ platform: 'linux' })))).toEqual(['Search Google for “two words”', '-', 'copy', '-', 'Inspect']);
    expect(labels(pageMenu({ ...params, isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the'] }, actions()))).toEqual(['the', 'Add to Dictionary', '-', 'undo', 'redo', '-', 'cut', 'copy', 'paste', 'selectAll', '-', 'Inspect']);
  });
});

describe('find in a page that has part of the window', () => {
  it('sits at that page\'s own top right, and fits a narrow one', () => {
    expect(findBarBounds({ width: 1200, height: 800 }, { x: 700, y: 120, width: 500, height: 600 })).toEqual({ x: 812, y: 120, width: 380, height: 56 });
    expect(findBarBounds({ width: 1200, height: 800 }, { x: 900, y: 120, width: 300, height: 600 })).toEqual({ x: 900, y: 120, width: 300, height: 56 });
  });
});
