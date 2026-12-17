'use client';

import { useSyncExternalStore } from 'react';

let open = false;
const listeners = new Set<() => void>();

export function setCodeReviewOpen(value: boolean) {
  if (value === open) return;
  const url = new URL(window.location.href);
  if (value) url.searchParams.set('codeReview', '1');
  else url.searchParams.delete('codeReview');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  open = value;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCodeReviewOpen() {
  return useSyncExternalStore(subscribe, () => open, () => false);
}
