import type { BaseWindow, BrowserWindow, MenuItemConstructorOptions } from 'electron';
/** `taken` acts on the page in Ri's own browser instead, while the person is in it. */
export function historyMenuItems(taken?: (direction: 'back' | 'forward', window: BaseWindow | undefined) => boolean): MenuItemConstructorOptions[] {
  return (['back', 'forward'] as const).map(direction => ({
    id: `history-${direction}`, label: direction === 'back' ? 'Back' : 'Forward',
    click: (_item, focused) => { if (!taken?.(direction, focused)) void (focused as BrowserWindow | undefined)?.webContents?.executeJavaScript(`window.dispatchEvent(new CustomEvent('ri-history-navigation',{detail:'${direction}'}))`); },
  }));
}
