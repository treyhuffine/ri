'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import type { PrMentionItem } from '@/components/chat/editor/github-refs/types';
import { pullRequestRefs } from '@/lib/executions/pr-link';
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
export function referencePull(pull: PrMentionItem, root: () => Element | null) {
  let tries = 0;
  const focus = () => {
    const target = root();
    const composer = target && composerWithin(target);
    if (composer && composer.el.contentEditable !== 'false') {
      const url = pull.url;
      if (pullRequestRefs(composer.el.textContent ?? '').some(ref => ref.url.toLowerCase() === url.toLowerCase())) composer.focus();
      else if (composer.insertPull) composer.insertPull(pull);
      else composer.insert(url + ' ');
      // On a narrow agent view or the phone, the chat's pane is still hidden
      // behind Code review until React shows it, so focusing above can miss.
      // The insert stays synchronous (a later one would let a quick Space
      // press the button again). Focus once more when the pane is showing.
      requestAnimationFrame(() => {
        if (composer.el.isConnected && !composer.el.contains(document.activeElement)) composer.focus();
      });
    } else if (tries++ < 20 && (!target || target.isConnected)) {
      window.setTimeout(focus, 50);
    } else toast.error('Open a writable chat to ask about this pull request.');
  };
  focus();
}
