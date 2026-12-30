import { expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {}, screen: {}, shell: {} }));
const { savedWindows, windowPath } = await import('./ri-windows');
const { wantsWindow } = await import('./viewer-links');

const origin = 'https://localhost:42242';

it('remembers where a window is without what its address carries', () => {
  expect(windowPath(`${origin}/note/abc?panel=chat`, origin)).toBe('/note/abc?panel=chat');
  expect(windowPath(`${origin}/#token=secret`, origin)).toBe('/');
  // Not a place to come back to: the sign-in page, a file, another site, or nothing at all.
  for (const url of [`${origin}/pair`, `${origin}/api/attachments/a.pdf`, 'https://example.com/note/abc', 'about:blank', '']) expect(windowPath(url, origin)).toBeNull();
});

it('reopens only what this Home left open, and nothing that does not read as that', () => {
  const bounds = { x: 0, y: 0, width: 900, height: 700 };
  const note = { id: 'a1b2c3d4', path: '/note/abc', bounds };
  expect(savedWindows({ home: 'home-1', windows: [note] }, 'home-1')).toEqual([note]);
  expect(savedWindows({ home: 'home-2', windows: [note] }, 'home-1')).toEqual([]);
  expect(savedWindows({ home: 'home-1', windows: [
    { ...note, id: 'main' }, { ...note, id: '../../x' }, { ...note, path: 'https://example.com' }, { ...note, path: '//example.com' }, { ...note, path: 4 }, null, 'window', note,
  ] }, 'home-1')).toEqual([note]);
  for (const raw of [undefined, null, [], 'windows', { home: 'home-1' }, { home: 'home-1', windows: {} }]) expect(savedWindows(raw, 'home-1')).toEqual([]);
});

it('opens a window for ⌘-click and shift-click, and not for a link that only wants a tab', () => {
  expect(['background-tab', 'new-window'].every(each => wantsWindow(each as never))).toBe(true);
  expect(['foreground-tab', 'default', 'other'].some(each => wantsWindow(each as never))).toBe(false);
});
