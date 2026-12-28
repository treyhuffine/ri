'use client';

import { useSyncExternalStore } from 'react';

/**
 * Open/close store for the Results window (`ResultsModal`): saved handoffs
 * over whatever you're doing, from ⌘K, a task or a review, instead of
 * leaving for a page. A chat's own results open in its side panel.
 *
 * Opening needs the window on the page. Pages outside the dashboard (a
 * handoff's own address, a task's page) don't have it, so `openResultsModal`
 * says whether it opened and the caller follows its link instead.
 */

/** What to show: one handoff, a task's handoffs, or all of them. */
export interface ResultsTarget {
  resultId?: string;
  taskId?: string;
}

export interface ResultsModalState {
  open: boolean;
  resultId: string | null;
  taskId: string | null;
}

const CLOSED: ResultsModalState = { open: false, resultId: null, taskId: null };

let state: ResultsModalState = CLOSED;
let hosts = 0;
const listeners = new Set<() => void>();

function set(next: ResultsModalState) {
  state = next;
  for (const listener of listeners) listener();
}

/** Show it, and say whether this page has the window to show. */
export function openResultsModal(target: ResultsTarget = {}): boolean {
  if (hosts === 0) return false;
  set({ open: true, resultId: target.resultId ?? null, taskId: target.taskId ?? null });
  return true;
}

/** Move within the open window: to a handoff, or back to the list. */
export function showResult(resultId: string | null): void {
  if (state.open) set({ ...state, resultId });
}

export function closeResultsModal(): void {
  // What it showed stays until the next open, so it doesn't change as it fades out.
  if (state.open) set({ ...state, open: false });
}

/** The mounted window registers itself. Returns its cleanup. */
export function registerResultsModal(): () => void {
  hosts += 1;
  return () => {
    hosts -= 1;
    if (hosts === 0) set(CLOSED);
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useResultsModal(): ResultsModalState {
  return useSyncExternalStore(subscribe, () => state, () => CLOSED);
}
