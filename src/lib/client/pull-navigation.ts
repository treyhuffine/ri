'use client';

import { useSyncExternalStore } from 'react';
import type { WorkResultWalkthrough } from '@/db/types';
import { attachmentUrl } from '@/lib/attachments/view';
import { extractPullRequestUrl, type PrRef } from '@/lib/executions/pr-link';

const KEY = 'ri.client.pullRequestLinks';
const CHANGE = 'ri:pull-links-changed';

function read() {
  try { return localStorage.getItem(KEY) === 'github' ? 'github' : 'panel'; }
  catch { return 'panel'; }
}
function subscribe(change: () => void) {
  window.addEventListener('storage', change);
  window.addEventListener(CHANGE, change);
  return () => {
    window.removeEventListener('storage', change);
    window.removeEventListener(CHANGE, change);
  };
}
export function usePullLinks() {
  return useSyncExternalStore(subscribe, read, () => 'panel');
}
export function setPullLinks(value: string) {
  try { localStorage.setItem(KEY, value); } catch { return; }
  window.dispatchEvent(new Event(CHANGE));
}

type Snapshot = NonNullable<WorkResultWalkthrough['changes']>[number];
export type PullTarget = PrRef & { pinned?: Pick<Snapshot, 'headSha' | 'baseSha' | 'base'> };
export type SavedTarget = { url: string; local: string; sha: string };
export type ReviewTarget = PullTarget | SavedTarget;

export function changeUrl(change: Snapshot) {
  return change.number ? 'https://github.com/' + change.repo + '/pull/' + change.number : attachmentUrl(change.fileName);
}

export function changeAttributes(change: Snapshot) {
  return change.number ? {
    'data-review-head': change.headSha, 'data-review-base': change.baseSha, 'data-review-branch': change.base,
  } : {
    'data-local-change': change.fileName, 'data-review-head': change.headSha,
    'data-review-label': change.repo + ' · ' + change.branch,
  };
}

/** Only intercept a bare permalink. GitHub knows how to land on a specific
 * comment, file or check, and modifier clicks keep the browser's meaning.
 * Inside a dialog (the Results window, a slideout), Code review would open
 * behind it and the click would seem to do nothing, so the link opens as it is. */
export function chatPullLink(event: MouseEvent): ReviewTarget | null {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href]');
  if (!link || link.hasAttribute('download') || !link.closest('[data-chat-links], [data-handoff="links"], [data-handoff="action"]')
    || link.closest('[data-code-review], [contenteditable=true], [role="dialog"], [role="alertdialog"]')) return null;
  const { localChange, reviewHead, reviewBase, reviewBranch, reviewLabel } = link.dataset;
  if (localChange && reviewLabel && reviewHead && /^[a-f0-9-]+\.patch$/.test(localChange)) {
    return { url: attachmentUrl(localChange), local: reviewLabel, sha: reviewHead };
  }
  if (read() === 'github') return null;
  const url = link.href.replace(/\/$/, '');
  const ref = extractPullRequestUrl(url);
  if (!ref || ref.url !== url.replace(/^http:/, 'https:')) return null;
  return reviewHead && reviewBase ? { ...ref, pinned: { headSha: reviewHead, baseSha: reviewBase, base: reviewBranch } } : ref;
}

// An explicit click must override an already selected PR, including after
// Back. Hold one request through lazy loading and consume it only in its panel.
// No `ref` asks for everyone's list, which is what the sidebar opens.
type Destination = { scope: string; ref: ReviewTarget | null };
let pending: Destination | null = null;
const listeners = new Set<() => void>();
function listen(change: () => void) {
  listeners.add(change);
  return () => { listeners.delete(change); };
}
export function requestPull(scope: string, ref: ReviewTarget | null) {
  pending = { scope, ref };
  listeners.forEach(change => change());
}
export function useRequestedPull(scope: string, active: boolean) {
  return useSyncExternalStore(listen, () => active && pending?.scope === scope ? pending : null, () => null);
}
export function takePull(destination: Destination) {
  if (pending !== destination) return;
  pending = null;
  listeners.forEach(change => change());
}
