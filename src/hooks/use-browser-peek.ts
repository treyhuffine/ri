'use client';

import { useEffect, useState } from 'react';
import type { BrowserPeek, BrowserPeekInput } from '@/lib/browser/viewer-contract';
import { browserTRPCClient } from '@/lib/trpc/client';

const RETRY_MS = 5_000;

/** The page a chat's agent is on, as it goes, until it's stopped. Null when there's nothing to see, or no connection for the moment. */
export function followPeek(input: BrowserPeekInput, onPeek: (peek: BrowserPeek | null) => void): () => void {
  let subscription: { unsubscribe: () => void } | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const start = () => {
    const again = () => {
      if (stopped) return;
      subscription?.unsubscribe();
      onPeek(null);
      clearTimeout(retry);
      retry = setTimeout(start, RETRY_MS);
    };
    subscription = browserTRPCClient.browserView.peek.subscribe(input, { onData: onPeek, onError: again, onComplete: again });
  };
  start();
  return () => {
    stopped = true;
    clearTimeout(retry);
    subscription?.unsubscribe();
  };
}

/** The same, for showing on the screen. Pass no chat while nobody can see it. */
export function useBrowserPeek(chat: string | null): BrowserPeek | null {
  const [peek, setPeek] = useState<BrowserPeek | null>(null);
  useEffect(() => {
    if (!chat) return;
    let stop: (() => void) | null = null;
    const look = () => {
      stop?.();
      stop = document.visibilityState === 'hidden' ? null : followPeek({ chat }, setPeek);
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
      stop?.();
      setPeek(null);
    };
  }, [chat]);
  return peek;
}
