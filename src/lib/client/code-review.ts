'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { composerWithin } from '@/components/chat/editor/composer-focus';

export const OPEN_CODE_REVIEW = 'ri:open-code-review';
export function openCodeReview() {
  window.dispatchEvent(new Event(OPEN_CODE_REVIEW));
}

let visible = 0;
const listeners = new Set<() => void>();
function mark(delta: number) {
  visible += delta;
  for (const listener of listeners) listener();
}

export function useReviewVisibility(active: boolean) {
  useEffect(() => {
    if (!active) return;
    mark(1);
    return () => mark(-1);
  }, [active]);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCodeReviewOpen() {
  return useSyncExternalStore(subscribe, () => visible > 0, () => false);
}

/** Wait for the requested chat to come forward. Never put a private question
 * in a different composer, or send anything on the person's behalf. */
export function referencePull(url: string, root: () => Element | null) {
  let tries = 0;
  const focus = () => {
    const target = root();
    const composer = target && composerWithin(target);
    if (composer) {
      if (composer.el.textContent?.includes(url)) composer.focus();
      else composer.insert(url + ' ');
    } else if (tries++ < 20 && target?.isConnected) {
      window.setTimeout(focus, 50);
    } else toast.error('Open a writable chat to ask about this pull request.');
  };
  requestAnimationFrame(focus);
}
