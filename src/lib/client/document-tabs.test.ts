import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDocumentTab, closeOtherDocumentTabs, documentKey, documentTabs, moveDocumentTab, showDocumentTab } from './document-tabs';
import { _resetWindowState } from './window-state';

const note = (id: string) => ({ type: 'note' as const, id });
const task = (id: string) => ({ type: 'task' as const, id });
const open = () => documentTabs().tabs.map(documentKey);

let stored: Record<string, string>;
const windowNamed = (windowId: string) => {
  _resetWindowState();
  const area = { getItem: (key: string) => stored[key] ?? null, setItem: (key: string, value: string) => { stored[key] = value; }, removeItem: (key: string) => { delete stored[key]; } };
  vi.stubGlobal('window', { localStorage: area, sessionStorage: area, riDesktop: { windowId } });
};
beforeEach(() => { stored = {}; windowNamed('one'); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('note tabs', () => {
  it('opens a tab at the end, and goes to the one a document already has', () => {
    showDocumentTab(note('a')); showDocumentTab(task('b')); showDocumentTab(note('c')); showDocumentTab(note('a'));
    expect(open()).toEqual(['note:a', 'task:b', 'note:c']);
    expect(documentTabs().last).toEqual(note('a'));
  });

  it('shows the next tab when the one showing closes, or the last when it was at the end', () => {
    for (const id of ['a', 'b', 'c']) showDocumentTab(note(id));
    showDocumentTab(note('b'));
    expect(closeDocumentTab(note('b'))).toEqual(note('c'));
    expect(closeDocumentTab(note('c'))).toEqual(note('a'));
    expect(closeDocumentTab(note('a'))).toBeNull();
    expect(documentTabs()).toEqual({ tabs: [], last: null });
  });

  it('keeps what is showing when another tab closes', () => {
    for (const id of ['a', 'b', 'c']) showDocumentTab(note(id));
    closeDocumentTab(note('a'));
    expect(documentTabs().last).toEqual(note('c'));
  });

  it('closes every other tab', () => {
    for (const id of ['a', 'b', 'c']) showDocumentTab(note(id));
    closeOtherDocumentTabs(note('b'));
    expect(open()).toEqual(['note:b']);
  });

  it('moves a tab to where it was dropped, either way', () => {
    for (const id of ['a', 'b', 'c']) showDocumentTab(note(id));
    moveDocumentTab('note:a', 'note:c');
    expect(open()).toEqual(['note:b', 'note:c', 'note:a']);
    moveDocumentTab('note:a', 'note:b');
    expect(open()).toEqual(['note:a', 'note:b', 'note:c']);
  });

  it('come back after a restart, in this window only', () => {
    showDocumentTab(note('a')); showDocumentTab(task('b')); showDocumentTab(note('a'));
    windowNamed('two');
    expect(open()).toEqual([]);
    showDocumentTab(note('z'));
    windowNamed('one');
    expect(open()).toEqual(['note:a', 'task:b']);
    expect(documentTabs().last).toEqual(note('a'));
  });
});
