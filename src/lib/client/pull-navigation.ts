'use client';

import { useSyncExternalStore } from 'react';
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

/** Only intercept a bare permalink. GitHub knows how to land on a specific
 * comment, file or check, and modifier clicks keep the browser's meaning. */
export function chatPullLink(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href]');
  if (!link || link.hasAttribute('download') || !link.closest('[data-chat-links], [data-handoff="links"]')
    || link.closest('[data-code-review], [contenteditable=true]') || read() === 'github') return null;
  const url = link.href.replace(/\/$/, '');
  const ref = extractPullRequestUrl(url);
  return ref && ref.url === url.replace(/^http:/, 'https:') ? ref : null;
}

// An explicit click must override an already selected PR, including after
// Back. Hold one request through lazy loading and consume it only in its panel.
type Destination = { scope: string; ref: PrRef };
let pending: Destination | null = null;
const listeners = new Set<() => void>();
function listen(change: () => void) {
  listeners.add(change);
  return () => { listeners.delete(change); };
}
export function requestPull(scope: string, ref: PrRef) {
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
