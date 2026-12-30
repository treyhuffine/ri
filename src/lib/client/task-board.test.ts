import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { boardFromSearch, openBoard, openTaskBoard, closeTaskBoard, clearBoardFocus, setBoardShowOlder, syncBoardFromUrl, toggleBoard, BOARD_VIEW_KEY, keepingBoard, showBoardChat, withoutBoard } from './task-board';
import { viewFromSearchParams, viewKey } from './active-view';

const storage = new Map<string, string>();
let url: URL;
beforeEach(() => {
  url = new URL('http://localhost/executions/example?keep=yes#context');
  storage.clear();
  vi.stubGlobal('window', {
    get location() { return { href: url.href, search: url.search }; },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
    history: { replaceState: (_state: unknown, _title: string, next: string) => { url = new URL(next, url); } },
  });
  syncBoardFromUrl();
});
afterEach(() => { closeTaskBoard(); vi.unstubAllGlobals(); });

describe('Board entry contract', () => {
  it('defaults the general entry to Agent Activity and remembers explicit Tasks', () => {
    openBoard();
    expect(url.searchParams.get('board')).toBe('activity');
    expect(url.searchParams.get('keep')).toBe('yes');
    expect(url.hash).toBe('#context');
    closeTaskBoard();
    openTaskBoard();
    expect(storage.get(BOARD_VIEW_KEY)).toBe('tasks');
    closeTaskBoard();
    openBoard();
    expect(url.searchParams.get('board')).toBe('tasks');
  });
  it('opens over an app without moving it, since the Board closes when the view changes', () => {
    url = new URL('http://localhost/apps/finance/views/view-1?period=October');
    const view = () => viewKey(viewFromSearchParams(url.searchParams, url.pathname));
    const before = view();
    openBoard({ focusBucket: 'unread' });
    expect(url.searchParams.get('board')).toBe('activity');
    expect(view()).toBe(before);
    closeTaskBoard();
    expect(url.search).toBe('?period=October');
  });
  it('preserves legacy Tasks links and validates activity focus', () => {
    expect(boardFromSearch('?board=1')).toEqual({ open: true, view: 'tasks', focusBucket: null, showOlder: false, chatId: null });
    expect(boardFromSearch('?board=activity&boardFocus=unread')?.focusBucket).toBe('unread');
    expect(boardFromSearch('?board=tasks&boardFocus=unread')?.focusBucket).toBeNull();
    expect(boardFromSearch('?board=activity&boardFocus=invalid')?.focusBucket).toBeNull();
    expect(boardFromSearch('?other=1')).toBeNull();
  });
  it('restores a linked view on reload and lets HUD expansion override the remembered view', () => {
    url.searchParams.set('board', 'tasks');
    syncBoardFromUrl();
    expect(storage.get(BOARD_VIEW_KEY)).toBe('tasks');
    openBoard({ focusBucket: 'needsApproval' });
    expect(url.searchParams.get('board')).toBe('activity');
    expect(url.searchParams.get('boardFocus')).toBe('needsApproval');
    clearBoardFocus();
    expect(url.searchParams.has('boardFocus')).toBe(false);
    closeTaskBoard();
    expect(url.searchParams.has('board')).toBe(false);
    expect(url.searchParams.get('keep')).toBe('yes');
  });
  it('carries older chats from HUD to Board and reload, without changing the underlying app view', () => {
    url = new URL('http://localhost/apps/finance/views/view-1?period=October');
    const view = () => viewKey(viewFromSearchParams(url.searchParams, url.pathname));
    const before = view();
    openBoard({ focusBucket: 'waiting', showOlder: true });
    expect(view()).toBe(before);
    expect(boardFromSearch(url.search)).toEqual({ open: true, view: 'activity', focusBucket: 'waiting', showOlder: true, chatId: null });
    syncBoardFromUrl();
    clearBoardFocus();
    expect(url.searchParams.get('boardOlder')).toBe('1');
    setBoardShowOlder(false);
    expect(url.searchParams.has('boardOlder')).toBe(false);
    setBoardShowOlder(true);
    openTaskBoard();
    expect(url.searchParams.has('boardOlder')).toBe(false);
    expect(boardFromSearch('?board=tasks&boardOlder=1')?.showOlder).toBe(false);
    openBoard({ showOlder: true });
    closeTaskBoard();
    expect(url.search).toBe('?period=October');
    openBoard();
    expect(url.searchParams.has('boardOlder')).toBe(false);
  });
});

describe('a chat over the Board', () => {
  const at = (name: string) => url.searchParams.get(name);

  it('is in the address, so a reload brings it back, and goes with the Board', () => {
    showBoardChat('chat-1');
    expect(at('boardChat')).toBeNull();
    openBoard({ view: 'activity' });
    showBoardChat('chat-1');
    expect(boardFromSearch(url.search)?.chatId).toBe('chat-1');
    showBoardChat(null);
    expect(at('boardChat')).toBeNull();
    expect(at('board')).toBe('activity');
    showBoardChat('chat-2');
    openTaskBoard();
    expect(at('boardChat')).toBeNull();
    openBoard({ view: 'activity' });
    showBoardChat('chat-3');
    closeTaskBoard();
    expect(url.search).toBe('?keep=yes');
  });

  /** Somewhere new, as the dashboard writes it: a new address without the Board. */
  const goTo = (session: string) => {
    const params = withoutBoard(new URLSearchParams(url.search));
    params.set('session', session);
    url = new URL(`http://localhost/?${params}`);
    syncBoardFromUrl();
  };
  const isOpen = () => { const was = url.href; clearBoardFocus(); showBoardChat('probe'); const open = at('boardChat') === 'probe'; url = new URL(was); syncBoardFromUrl(); return open; };

  it('leaves with the page, and Back brings both up again', () => {
    openBoard({ view: 'activity' });
    showBoardChat('chat-1');
    const left = url.href;
    goTo('chat-1');
    expect(url.search).toBe('?keep=yes&session=chat-1');
    expect(isOpen()).toBe(false);

    url = new URL(left);
    syncBoardFromUrl();
    expect(at('board')).toBe('activity');
    expect(at('boardChat')).toBe('chat-1');
    expect(isOpen()).toBe(true);
  });

  it('stays for a page change made from the Board itself', () => {
    openBoard({ view: 'activity' });
    keepingBoard(() => goTo('agent-page'));
    expect(at('board')).toBe('activity');
    expect(at('session')).toBe('agent-page');
    goTo('elsewhere');
    expect(at('board')).toBeNull();
  });
});

describe('Board keys', () => {
  const board = () => new URLSearchParams(url.search).get('board');

  it('open the Board on their own view, switch to it, and close it when it already shows', () => {
    toggleBoard('activity');
    expect(board()).toBe('activity');
    toggleBoard('tasks');
    expect(board()).toBe('tasks');
    expect(storage.get(BOARD_VIEW_KEY)).toBe('tasks');
    toggleBoard('tasks');
    expect(board()).toBeNull();
    // Closed, a key still opens its own view, not the one the rail remembers.
    toggleBoard('activity');
    expect(board()).toBe('activity');
    toggleBoard('activity');
    expect(board()).toBeNull();
    expect(url.searchParams.get('keep')).toBe('yes');
  });

  it('close a Board the HUD opened on one bucket of Agent Activity', () => {
    openBoard({ focusBucket: 'working' });
    toggleBoard('activity');
    expect(board()).toBeNull();
    expect(url.searchParams.has('boardFocus')).toBe(false);
  });
});
