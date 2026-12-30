'use client';

import { useSyncExternalStore } from 'react';
import type { BucketId } from '@/lib/sessions/classification';

export type BoardView = 'activity' | 'tasks';
export const BOARD_VIEW_KEY = 'ri.board.view';
export interface BoardState {
  open: boolean;
  view: BoardView;
  focusBucket: BucketId | null;
  showOlder: boolean;
  /** The chat open over the agents view (docs/board-trial.md). */
  chatId: string | null;
}
const initial: BoardState = { open: false, view: 'activity', focusBucket: null, showOlder: false, chatId: null };
let state = initial;
const listeners = new Set<() => void>();
const buckets: readonly string[] = ['needsApproval', 'unread', 'working', 'waiting'];

/** Old task-board bookmarks keep their meaning. New links name the view. */
export function boardFromSearch(search: string): BoardState | null {
  const params = new URLSearchParams(search);
  if (!params.has('board')) return null;
  const view = params.get('board') === 'activity' ? 'activity' : 'tasks';
  const bucket = params.get('boardFocus');
  return { open: true, view, focusBucket: view === 'activity' && bucket && buckets.includes(bucket) ? bucket as BucketId : null, showOlder: view === 'activity' && params.get('boardOlder') === '1', chatId: view === 'activity' ? params.get('boardChat') || null : null };
}

function emit(next: BoardState) {
  state = next;
  for (const listener of listeners) listener();
}
function remember(view: BoardView) {
  try { window.localStorage.setItem(BOARD_VIEW_KEY, view); } catch { /* Browser preference is best effort. */ }
}
function remembered(): BoardView {
  try { return window.localStorage.getItem(BOARD_VIEW_KEY) === 'tasks' ? 'tasks' : 'activity'; } catch { return 'activity'; }
}
let keeping = false;
/**
 * The address without the Board. Going somewhere new leaves the Board, while
 * the address you left keeps it, so Back brings it up again as it was.
 */
export function withoutBoard(params: URLSearchParams): URLSearchParams {
  if (keeping) return params;
  for (const key of ['board', 'boardFocus', 'boardOlder', 'boardChat']) params.delete(key);
  return params;
}
/** Board query names are reserved from app queries (`active-view.ts`). */
function writeUrl() {
  const url = new URL(window.location.href);
  if (state.open) url.searchParams.set('board', state.view);
  else url.searchParams.delete('board');
  if (state.open && state.focusBucket) url.searchParams.set('boardFocus', state.focusBucket);
  else url.searchParams.delete('boardFocus');
  if (state.open && state.view === 'activity' && state.showOlder) url.searchParams.set('boardOlder', '1');
  else url.searchParams.delete('boardOlder');
  if (state.open && state.view === 'activity' && state.chatId) url.searchParams.set('boardChat', state.chatId);
  else url.searchParams.delete('boardChat');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}

/** The rail remembers the last view. The palette and the Board keys name one, and HUD expansion selects a bucket. */
export function openBoard(options: { view?: BoardView; focusBucket?: BucketId; showOlder?: boolean } = {}): void {
  const view = options.focusBucket ? 'activity' : options.view ?? remembered();
  remember(view);
  emit({ open: true, view, focusBucket: options.focusBucket ?? null, showOlder: view === 'activity' && (options.showOlder ?? false), chatId: null });
  writeUrl();
}
export function setBoardShowOlder(showOlder: boolean): void {
  emit({ ...state, showOlder });
  writeUrl();
}
/** Show a chat over the board, or put it away. */
export function showBoardChat(chatId: string | null): void {
  if (!state.open || state.chatId === chatId) return;
  emit({ ...state, chatId });
  writeUrl();
}
export function clearBoardFocus(): void {
  if (!state.focusBucket) return;
  emit({ ...state, focusBucket: null });
  writeUrl();
}
/** Deliberate task-context entry, kept for existing callers. */
export function openTaskBoard(): void { openBoard({ view: 'tasks' }); }
/** The Board keys: open the Board on this view, switch to it, or close the Board when it's already showing. */
export function toggleBoard(view: BoardView): void {
  if (state.open && state.view === view) closeTaskBoard();
  else openBoard({ view });
}

/**
 * Move the page underneath without leaving the Board: a chat archived from
 * the Board may be the one that page is on.
 */
export function keepingBoard(move: () => void): void {
  keeping = true;
  try { move(); } finally { keeping = false; }
}

export function closeTaskBoard(): void {
  if (!state.open) return;
  emit({ ...state, open: false, focusBucket: null, showOlder: false, chatId: null });
  writeUrl();
}
export function syncBoardFromUrl(): void {
  const next = boardFromSearch(window.location.search);
  if (next) remember(next.view);
  if (next?.open === state.open && next?.view === state.view && next?.focusBucket === state.focusBucket && next?.showOlder === state.showOlder && next?.chatId === state.chatId) return;
  emit(next ?? { ...state, open: false, focusBucket: null, showOlder: false, chatId: null });
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useBoardState(): BoardState { return useSyncExternalStore(subscribe, () => state, () => initial); }
export function useTaskBoardOpen(): boolean { return useBoardState().open; }
